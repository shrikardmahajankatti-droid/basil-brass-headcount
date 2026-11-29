import { Redis } from "@upstash/redis";
import type { Email, Roster, RosterError, StoredReply } from "@/lib/types";

export interface ValidRun {
  kind: "valid";
  runId: string;
  roster: Roster;
  createdAt: number;
  speed: number;
  manualOffset: number;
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
  appendReply(runId: string, reply: Omit<StoredReply, "seq">): Promise<StoredReply>;
  getReplies(runId: string): Promise<StoredReply[]>;
  latestRunForEvent(eventId: string): Promise<string | null>;
}

const TTL_SECONDS = 60 * 60 * 24 * 14;
const k = {
  run: (id: string) => `bb:run:${id}`,
  replies: (id: string) => `bb:replies:${id}`,
  seq: (id: string) => `bb:seq:${id}`,
  event: (eventId: string) => `bb:event:${eventId.toUpperCase()}`,
};

class RedisStore implements Store {
  readonly backend = "redis" as const;
  constructor(private readonly redis: Redis) {}

  async saveRun(run: RunRecord) {
    await this.redis.set(k.run(run.runId), run, { ex: TTL_SECONDS });
    const eventId = run.kind === "valid" ? run.roster.event.event_id : run.eventId;
    if (eventId) await this.redis.set(k.event(eventId), run.runId, { ex: TTL_SECONDS });
  }
  async getRun(runId: string) {
    return (await this.redis.get<RunRecord>(k.run(runId))) ?? null;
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

  async saveRun(run: RunRecord) {
    this.runs.set(run.runId, structuredClone(run));
    const eventId = run.kind === "valid" ? run.roster.event.event_id : run.eventId;
    if (eventId) this.events.set(eventId.toUpperCase(), run.runId);
  }
  async getRun(runId: string) {
    const r = this.runs.get(runId);
    return r ? structuredClone(r) : null;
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
