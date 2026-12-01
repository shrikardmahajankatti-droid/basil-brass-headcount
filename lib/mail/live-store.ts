/**
 * Live-mode storage: the outbound ledger, the send queue, the daily quota counter and per-run tick locks.
 * Production requires Upstash Redis (live mode fails fast without it); the memory store exists for tests.
 * Keys: sent:{runId} (hash), queue:{runId} (list), quota:{YYYY-MM-DD} (counter), quota-paused:{date},
 *       thread:{runId}:{guestId} (list of Message-IDs), live:runs (set), lock:{runId}.
 */
import { Redis } from "@upstash/redis";

export type LedgerState = "queued" | "sent" | "test_address" | "failed";

export interface LedgerEntry {
  /** Idempotency key: runId:type:guestId:n. */
  key: string;
  engineId: number;
  minute: number;
  kind: string;
  guestId: string | null;
  to: string;
  subject: string;
  messageId: string;
  state: LedgerState;
  resendId: string | null;
  attempts: number;
  nextAttemptAt: number;
  lastError: string | null;
  queuedAt: number;
  sentAt: number | null;
}

export interface LiveStore {
  getLedger(runId: string): Promise<Record<string, LedgerEntry>>;
  putLedger(runId: string, entry: LedgerEntry): Promise<void>;
  enqueue(runId: string, keys: string[]): Promise<void>;
  getQueue(runId: string): Promise<string[]>;
  dequeue(runId: string, key: string): Promise<void>;
  quotaUsed(date: string): Promise<number>;
  addQuota(date: string, n: number): Promise<number>;
  isPaused(date: string): Promise<boolean>;
  pause(date: string): Promise<void>;
  appendThread(runId: string, guestId: string, messageId: string): Promise<void>;
  getThread(runId: string, guestId: string): Promise<string[]>;
  addLiveRun(runId: string): Promise<void>;
  liveRuns(): Promise<string[]>;
  /** Returns true if the lock was taken. */
  lock(runId: string, seconds: number): Promise<boolean>;
  unlock(runId: string): Promise<void>;
}

const TTL = 60 * 60 * 24 * 14;
const DAY_TTL = 60 * 60 * 48;

export class RedisLiveStore implements LiveStore {
  constructor(private readonly r: Redis) {}

  async getLedger(runId: string) {
    return ((await this.r.hgetall<Record<string, LedgerEntry>>(`sent:${runId}`)) ?? {}) as Record<string, LedgerEntry>;
  }
  async putLedger(runId: string, e: LedgerEntry) {
    await this.r.hset(`sent:${runId}`, { [e.key]: e });
    await this.r.expire(`sent:${runId}`, TTL);
  }
  async enqueue(runId: string, keys: string[]) {
    if (keys.length === 0) return;
    await this.r.rpush(`queue:${runId}`, ...keys);
    await this.r.expire(`queue:${runId}`, TTL);
  }
  async getQueue(runId: string) {
    return (await this.r.lrange<string>(`queue:${runId}`, 0, -1)) ?? [];
  }
  async dequeue(runId: string, key: string) {
    await this.r.lrem(`queue:${runId}`, 0, key);
  }
  async quotaUsed(date: string) {
    return Number((await this.r.get<number>(`quota:${date}`)) ?? 0);
  }
  async addQuota(date: string, n: number) {
    const v = await this.r.incrby(`quota:${date}`, n);
    await this.r.expire(`quota:${date}`, DAY_TTL);
    return v;
  }
  async isPaused(date: string) {
    return (await this.r.get(`quota-paused:${date}`)) !== null;
  }
  async pause(date: string) {
    await this.r.set(`quota-paused:${date}`, 1, { ex: DAY_TTL });
  }
  async appendThread(runId: string, guestId: string, messageId: string) {
    await this.r.rpush(`thread:${runId}:${guestId}`, messageId);
    await this.r.expire(`thread:${runId}:${guestId}`, TTL);
  }
  async getThread(runId: string, guestId: string) {
    return (await this.r.lrange<string>(`thread:${runId}:${guestId}`, 0, -1)) ?? [];
  }
  async addLiveRun(runId: string) {
    await this.r.sadd("live:runs", runId);
  }
  async liveRuns() {
    return (await this.r.smembers<string[]>("live:runs")) ?? [];
  }
  async lock(runId: string, seconds: number) {
    return (await this.r.set(`lock:${runId}`, 1, { nx: true, ex: seconds })) === "OK";
  }
  async unlock(runId: string) {
    await this.r.del(`lock:${runId}`);
  }
}

export class MemoryLiveStore implements LiveStore {
  ledgers = new Map<string, Record<string, LedgerEntry>>();
  queues = new Map<string, string[]>();
  quota = new Map<string, number>();
  paused = new Set<string>();
  threads = new Map<string, string[]>();
  runs = new Set<string>();
  locks = new Set<string>();

  async getLedger(runId: string) {
    return structuredClone(this.ledgers.get(runId) ?? {});
  }
  async putLedger(runId: string, e: LedgerEntry) {
    this.ledgers.set(runId, { ...(this.ledgers.get(runId) ?? {}), [e.key]: structuredClone(e) });
  }
  async enqueue(runId: string, keys: string[]) {
    this.queues.set(runId, [...(this.queues.get(runId) ?? []), ...keys]);
  }
  async getQueue(runId: string) {
    return [...(this.queues.get(runId) ?? [])];
  }
  async dequeue(runId: string, key: string) {
    this.queues.set(runId, (this.queues.get(runId) ?? []).filter((k) => k !== key));
  }
  async quotaUsed(date: string) {
    return this.quota.get(date) ?? 0;
  }
  async addQuota(date: string, n: number) {
    const v = (this.quota.get(date) ?? 0) + n;
    this.quota.set(date, v);
    return v;
  }
  async isPaused(date: string) {
    return this.paused.has(date);
  }
  async pause(date: string) {
    this.paused.add(date);
  }
  async appendThread(runId: string, guestId: string, messageId: string) {
    const k = `${runId}:${guestId}`;
    this.threads.set(k, [...(this.threads.get(k) ?? []), messageId]);
  }
  async getThread(runId: string, guestId: string) {
    return [...(this.threads.get(`${runId}:${guestId}`) ?? [])];
  }
  async addLiveRun(runId: string) {
    this.runs.add(runId);
  }
  async liveRuns() {
    return [...this.runs];
  }
  async lock(runId: string) {
    if (this.locks.has(runId)) return false;
    this.locks.add(runId);
    return true;
  }
  async unlock(runId: string) {
    this.locks.delete(runId);
  }
}
