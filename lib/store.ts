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
  live?: { confirmedAt: number | null; finalReleasedAt?: number | null; autoApprove?: boolean };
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
/** Redis key names. STORE_PREFIX (default "") lets two projects share one database; "" keeps the original keys. */
export const keysFor = (prefix = "") => ({
  run: (id: string) => `${prefix}bb:run:${id}`,
  replies: (id: string) => `${prefix}bb:replies:${id}`,
  seq: (id: string) => `${prefix}bb:seq:${id}`,
  offset: (id: string) => `${prefix}bb:offset:${id}`,
  event: (eventId: string) => `${prefix}bb:event:${eventId.toUpperCase()}`,
});

/** Redis failed twice (error or timeout). Routes turn this into a JSON 503. */
export class StorageUnavailableError extends Error {
  constructor(cause: unknown) {
    super("Storage temporarily unavailable");
    this.name = "StorageUnavailableError";
    this.cause = cause;
  }
}

/** The few Redis commands the store uses (the Upstash client satisfies it; tests pass a double). */
export interface RedisLike {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, opts?: { ex: number }): Promise<unknown>;
  incr(key: string): Promise<number>;
  rpush(key: string, ...values: unknown[]): Promise<number>;
  lrange<T>(key: string, start: number, stop: number): Promise<T[]>;
  expire(key: string, seconds: number): Promise<unknown>;
  eval(script: string, keys: string[], args: string[]): Promise<unknown>;
}

const DEFAULT_TIMEOUT_MS = 4000;

export class RedisStore implements Store {
  readonly backend = "redis" as const;
  private readonly timeoutMs: number;
  private readonly k: ReturnType<typeof keysFor>;
  constructor(
    private readonly redis: RedisLike,
    opts: { timeoutMs?: number; prefix?: string } = {},
  ) {
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.k = keysFor(opts.prefix ?? "");
  }

  /** One Redis call with a timeout; retried once if `retry`, then StorageUnavailableError. */
  private async call<T>(fn: () => Promise<T>, retry = true): Promise<T> {
    let last: unknown;
    for (let attempt = 0; attempt < (retry ? 2 : 1); attempt++) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          fn(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Redis timed out after ${this.timeoutMs} ms`)), this.timeoutMs);
          }),
        ]);
      } catch (err) {
        last = err;
      } finally {
        clearTimeout(timer);
      }
    }
    console.error("[store] Redis unavailable:", last instanceof Error ? last.message : String(last));
    throw new StorageUnavailableError(last);
  }

  async saveRun(run: RunRecord) {
    await this.call(() => this.redis.set(this.k.run(run.runId), run, { ex: TTL_SECONDS }));
    const alias = aliasOf(run);
    if (alias) await this.call(() => this.redis.set(this.k.event(alias), run.runId, { ex: TTL_SECONDS }));
  }
  async getRun(runId: string) {
    const [run, offset] = await Promise.all([
      this.call(() => this.redis.get<RunRecord>(this.k.run(runId))),
      this.call(() => this.redis.get<number | string>(this.k.offset(runId))),
    ]);
    if (!run) return null;
    if (run.kind === "valid") run.manualOffset = Math.max(run.manualOffset, Number(offset ?? 0) || 0);
    return run;
  }
  async raiseOffset(runId: string, minute: number) {
    // Idempotent (raises to a maximum), so safe to retry.
    const v = await this.call(() => this.redis.eval(RAISE_SCRIPT, [this.k.offset(runId)], [String(minute), String(TTL_SECONDS)]));
    return Number(v);
  }
  async appendReply(runId: string, reply: Omit<StoredReply, "seq">) {
    const seq = await this.call(() => this.redis.incr(this.k.seq(runId))); // a retried INCR only leaves a gap in seq
    const stored: StoredReply = { ...reply, seq };
    // Not retried: if a timed-out RPUSH actually landed, a retry would store the reply twice.
    await this.call(() => this.redis.rpush(this.k.replies(runId), stored), false);
    await Promise.all([
      this.call(() => this.redis.expire(this.k.seq(runId), TTL_SECONDS)),
      this.call(() => this.redis.expire(this.k.replies(runId), TTL_SECONDS)),
    ]);
    return stored;
  }
  async getReplies(runId: string) {
    return (await this.call(() => this.redis.lrange<StoredReply>(this.k.replies(runId), 0, -1))) ?? [];
  }
  async latestRunForEvent(eventId: string) {
    return (await this.call(() => this.redis.get<string>(this.k.event(eventId)))) ?? null;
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

const globalForStore = globalThis as unknown as { __bbStore?: Store; __bbMemoryWarned?: boolean };

/**
 * On Vercel production the in-memory store is a misconfiguration: every serverless instance has its own memory, so
 * runs vanish between requests. Logs one loud error per instance (requests are not blocked).
 */
export function warnIfMemoryInProduction(backend: Store["backend"], vercelEnv: string | undefined) {
  if (backend !== "memory" || vercelEnv !== "production" || globalForStore.__bbMemoryWarned) return;
  globalForStore.__bbMemoryWarned = true;
  console.error(
    "[store] STORAGE NOT CONFIGURED: production is using the in-memory store, so runs may disappear between requests. " +
      "Connect Upstash Redis (KV_REST_API_URL / KV_REST_API_TOKEN) and redeploy.",
  );
}

/** STORE_PREFIX env, e.g. "live:" on the basil-brass-live project; "" (default) on the graded project. */
export const storePrefix = () => process.env.STORE_PREFIX ?? "";

export function getStore(): Store {
  if (globalForStore.__bbStore) return globalForStore.__bbStore;
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  // The client's own retries are off: RedisStore retries once with its own timeout.
  globalForStore.__bbStore = url && token ? new RedisStore(new Redis({ url, token, retry: false }), { prefix: storePrefix() }) : new MemoryStore();
  warnIfMemoryInProduction(globalForStore.__bbStore.backend, process.env.VERCEL_ENV);
  return globalForStore.__bbStore;
}

/** Tests only: swap the store (null resets to the env-derived default). */
export function setStoreForTests(store: Store | null) {
  globalForStore.__bbStore = store ?? undefined;
}
