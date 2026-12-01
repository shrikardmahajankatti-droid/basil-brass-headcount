import { Redis } from "@upstash/redis";
import type { Email, Roster, RosterError, StoredReply } from "@/lib/types";

export interface ValidRun {
  kind: "valid";
  runId: string;
  roster: Roster;
  createdAt: number;
  speed: number;
  manualOffset: number;
  /** Present only for live-mode runs (RESEND_API_KEY set). confirmedAt = t0, when the host confirmed sending. */
  live?: { confirmedAt: number | null };
}

export interface InvalidRun {
  kind: "invalid";
  runId: string;
  eventId: string;
  createdAt: number;
  errors: RosterError[];
  outbox: Email[];
}

export type RunRecord = ValidRun | InvalidRun;

export interface Store {
  readonly backend: "redis" | "memory";
  saveRun(run: RunRecord): Promise<void>;
  getRun(runId: string): Promise<RunRecord | null>;
  /** Atomically raises the run's manual clock offset to at least `minute`; returns the new offset. */
  raiseOffset(runId: string, minute: number): Promise<number>;
  appendReply(runId: string, reply: Omit<StoredReply, "seq">): Promise<StoredReply>;
  getReplies(runId: string): Promise<StoredReply[]>;
  latestRunForEvent(eventId: string): Promise<string | null>;
}

const TTL_SECONDS = 60 * 60 * 24 * 14;
const RAISE_SCRIPT = `
local cur = tonumber(redis.call('GET', KEYS[1]) or '0')
local want = tonumber(ARGV[1])
if want > cur then cur = want end
redis.call('SET', KEYS[1], cur, 'EX', tonumber(ARGV[2]))
return cur`;

/** Only valid runs own the eventId alias, so a bad re-upload can't hide a live event. */
function aliasOf(run: RunRecord): string | null {
  return run.kind === "valid" && run.roster.event.event_id ? run.roster.event.event_id : null;
}
const k = {
  run: (id: string) => `bb:run:${id}`,
  replies: (id: string) => `bb:replies:${id}`,
  seq: (id: string) => `bb:seq:${id}`,
  offset: (id: string) => `bb:offset:${id}`,
  event: (eventId: string) => `bb:event:${eventId.toUpperCase()}`,
};

class RedisStore implements Store {
  readonly backend = "redis" as const;
  constructor(private readonly redis: Redis) {}

  async saveRun(run: RunRecord) {
    await this.redis.set(k.run(run.runId), run, { ex: TTL_SECONDS });
    const alias = aliasOf(run);
    if (alias) await this.redis.set(k.event(alias), run.runId, { ex: TTL_SECONDS });
  }
  async getRun(runId: string) {
    const [run, offset] = await Promise.all([
      this.redis.get<RunRecord>(k.run(runId)),
      this.redis.get<number | string>(k.offset(runId)),
    ]);
    if (!run) return null;
    if (run.kind === "valid") run.manualOffset = Math.max(run.manualOffset, Number(offset ?? 0) || 0);
    return run;
  }
  async raiseOffset(runId: string, minute: number) {
    const v = await this.redis.eval(RAISE_SCRIPT, [k.offset(runId)], [String(minute), String(TTL_SECONDS)]);
    return Number(v);
  }
  async appendReply(runId: string, reply: Omit<StoredReply, "seq">) {
    const seq = await this.redis.incr(k.seq(runId));
    const stored: StoredReply = { ...reply, seq };
    await this.redis.rpush(k.replies(runId), stored);
    await Promise.all([this.redis.expire(k.seq(runId), TTL_SECONDS), this.redis.expire(k.replies(runId), TTL_SECONDS)]);
    return stored;
  }
  async getReplies(runId: string) {
    return (await this.redis.lrange<StoredReply>(k.replies(runId), 0, -1)) ?? [];
  }
  async latestRunForEvent(eventId: string) {
    return (await this.redis.get<string>(k.event(eventId))) ?? null;
  }
}

class MemoryStore implements Store {
  readonly backend = "memory" as const;
  private runs = new Map<string, RunRecord>();
  private replies = new Map<string, StoredReply[]>();
  private events = new Map<string, string>();
  private offsets = new Map<string, number>();

  async saveRun(run: RunRecord) {
    this.runs.set(run.runId, structuredClone(run));
    const alias = aliasOf(run);
    if (alias) this.events.set(alias.toUpperCase(), run.runId);
  }
  async raiseOffset(runId: string, minute: number) {
    const next = Math.max(this.offsets.get(runId) ?? 0, minute);
    this.offsets.set(runId, next);
    return next;
  }
  async getRun(runId: string) {
    const r = this.runs.get(runId);
    if (!r) return null;
    const copy = structuredClone(r);
    if (copy.kind === "valid") copy.manualOffset = Math.max(copy.manualOffset, this.offsets.get(runId) ?? 0);
    return copy;
  }
  async appendReply(runId: string, reply: Omit<StoredReply, "seq">) {
    const list = this.replies.get(runId) ?? [];
    const stored: StoredReply = { ...reply, seq: list.length + 1 };
    list.push(stored);
    this.replies.set(runId, list);
    return structuredClone(stored);
  }
  async getReplies(runId: string) {
    return structuredClone(this.replies.get(runId) ?? []);
  }
  async latestRunForEvent(eventId: string) {
    return this.events.get(eventId.toUpperCase()) ?? null;
  }
}

const globalForStore = globalThis as unknown as { __bbStore?: Store };

export function getStore(): Store {
  if (globalForStore.__bbStore) return globalForStore.__bbStore;
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  globalForStore.__bbStore = url && token ? new RedisStore(new Redis({ url, token })) : new MemoryStore();
  return globalForStore.__bbStore;
}
