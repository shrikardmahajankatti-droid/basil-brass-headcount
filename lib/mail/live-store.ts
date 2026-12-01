/**
 * Live-mode storage: the outbound ledger, the send queue, the daily quota counter and per-run tick locks.
 * Production requires Upstash Redis (live mode fails fast without it); the memory store exists for tests.
 * Keys: sent:{runId} (hash), queue:{runId} (list), quota:{YYYY-MM-DD} (counter), quota-paused:{date},
 *       thread:{runId}:{guestId} (list of Message-IDs), live:runs (set), lock:{runId},
 *       replies:{runId|unmatched} (hash of inbound replies), msgid:{Message-ID} (our sent id -> run/guest),
 *       once:{key} (dedupe markers for svix-id and message_id), actions:{runId} (hash of draft actions).
 */
import { randomUUID } from "node:crypto";
import { Redis } from "@upstash/redis";

import type { ParsedReply } from "@/lib/types";

export type LedgerState = "queued" | "sent" | "test_address" | "skipped_replied" | "superseded" | "failed";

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
  /** Body fixed at queue time, so a retry sends exactly the same payload under the same Idempotency-Key. */
  body?: string;
  /**
   * The Message-ID the email actually went out with. Resend (Amazon SES) replaces ours, so replies' In-Reply-To
   * carries this one; learned from data.message_id on Resend's delivery webhooks.
   */
  providerMessageId?: string;
  /** From Resend's delivery webhooks (email.delivered / bounced / delivery_delayed), matched by resendId. */
  deliveryStatus?: "delivered" | "bounced" | "delayed";
  deliveryAt?: string;
  bounceReason?: string;
  /** Approved follow-ups only: sent in the guest's thread instead of with the engine's subject/body. */
  subjectOverride?: string;
  bodyOverride?: string;
  inReplyTo?: string;
  references?: string[];
}

export interface InboundReply {
  id: string;
  runId: string | null;
  guestId: string | null;
  from: string;
  subject: string;
  text: string;
  received_at: string;
  message_id: string;
  in_reply_to: string | null;
  references: string[];
  unread: boolean;
  email_id: string;
  /** How the reply was matched to a guest (shown in the debug block). */
  mappedBy?: "in-reply-to" | "references" | "subject+sender" | "unmatched";
}

export interface DraftEmail {
  kind: "clarification";
  /** Threaded subject: "Re: [EV-xx] ..." (locked). */
  subject: string;
  body: string;
}

/** A parsed inbound reply waiting for the host. Nothing is sent and no status changes until it is approved. */
export interface Action {
  actionId: string;
  replyId: string;
  runId: string;
  guestId: string;
  parsed: ParsedReply;
  parser: string;
  /** The rules read this reply with certainty (eligible for auto-approve). */
  confident?: boolean;
  /** Approved automatically rather than by the host. */
  autoApproved?: boolean;
  /** The guest's status if this reply is approved (engine what-if). */
  proposedStatus: string;
  draftEmail: DraftEmail | null;
  state: "pending" | "approved" | "rejected";
  receivedAt: string;
  /** Live minute the reply arrived (seat order follows this, not approval time). */
  atMinute: number;
  late: boolean;
  createdAt: number;
}

export interface LiveStore {
  getLedger(runId: string): Promise<Record<string, LedgerEntry>>;
  putLedger(runId: string, entry: LedgerEntry): Promise<void>;
  /** HSETNX: creates the entry only if its key is new; false if another writer got there first. */
  addLedgerIfAbsent(runId: string, entry: LedgerEntry): Promise<boolean>;
  enqueue(runId: string, keys: string[]): Promise<void>;
  getQueue(runId: string): Promise<string[]>;
  dequeue(runId: string, key: string): Promise<void>;
  /** Total used today (sent + received). */
  quotaUsed(date: string): Promise<number>;
  quotaBreakdown(date: string): Promise<{ sent: number; received: number }>;
  addQuota(date: string, n: number, kind: "sent" | "received"): Promise<number>;
  isPaused(date: string): Promise<boolean>;
  pause(date: string): Promise<void>;
  appendThread(runId: string, guestId: string, messageId: string): Promise<void>;
  getThread(runId: string, guestId: string): Promise<string[]>;
  addLiveRun(runId: string): Promise<void>;
  liveRuns(): Promise<string[]>;
  indexMessage(messageId: string, runId: string, guestId: string): Promise<void>;
  /** Resend email id -> the ledger entry it was sent from (for delivery webhooks). */
  indexResendId(resendId: string, runId: string, key: string): Promise<void>;
  lookupResendId(resendId: string): Promise<{ runId: string; key: string } | null>;
  lookupMessage(messageId: string): Promise<{ runId: string; guestId: string } | null>;
  /** SET NX: true only for the first caller. */
  claim(key: string): Promise<boolean>;
  hasClaim(key: string): Promise<boolean>;
  saveInbound(scope: string, reply: InboundReply): Promise<void>;
  listInbound(scope: string): Promise<InboundReply[]>;
  /** Marks one stored reply read; false if it is not in that scope. */
  markRead(scope: string, replyId: string): Promise<boolean>;
  saveAction(runId: string, action: Action): Promise<void>;
  listActions(runId: string): Promise<Action[]>;
  /** Returns an owner token if the lock was taken, else null. */
  lock(runId: string, seconds: number): Promise<string | null>;
  /** Releases only if `token` still owns the lock (an expired lock may belong to someone else now). */
  unlock(runId: string, token: string): Promise<void>;
}

const TTL = 60 * 60 * 24 * 14;
const UNLOCK_SCRIPT = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`;
const DAY_TTL = 60 * 60 * 48;

export class RedisLiveStore implements LiveStore {
  /** p = STORE_PREFIX ("" keeps the original key names). */
  constructor(
    private readonly r: Redis,
    private readonly p = "",
  ) {}

  async getLedger(runId: string) {
    return ((await this.r.hgetall<Record<string, LedgerEntry>>(`${this.p}sent:${runId}`)) ?? {}) as Record<string, LedgerEntry>;
  }
  async putLedger(runId: string, e: LedgerEntry) {
    await this.r.hset(`${this.p}sent:${runId}`, { [e.key]: e });
    await this.r.expire(`${this.p}sent:${runId}`, TTL);
  }
  async addLedgerIfAbsent(runId: string, e: LedgerEntry) {
    const added = (await this.r.hsetnx(`${this.p}sent:${runId}`, e.key, e)) === 1;
    await this.r.expire(`${this.p}sent:${runId}`, TTL);
    return added;
  }
  async enqueue(runId: string, keys: string[]) {
    if (keys.length === 0) return;
    await this.r.rpush(`${this.p}queue:${runId}`, ...keys);
    await this.r.expire(`${this.p}queue:${runId}`, TTL);
  }
  async getQueue(runId: string) {
    return (await this.r.lrange<string>(`${this.p}queue:${runId}`, 0, -1)) ?? [];
  }
  async dequeue(runId: string, key: string) {
    await this.r.lrem(`${this.p}queue:${runId}`, 0, key);
  }
  async quotaUsed(date: string) {
    return Number((await this.r.get<number>(`${this.p}quota:${date}`)) ?? 0);
  }
  async quotaBreakdown(date: string) {
    const [sent, received] = await Promise.all([
      this.r.get<number>(`${this.p}quota:${date}:sent`),
      this.r.get<number>(`${this.p}quota:${date}:received`),
    ]);
    return { sent: Number(sent ?? 0), received: Number(received ?? 0) };
  }
  async addQuota(date: string, n: number, kind: "sent" | "received") {
    const v = await this.r.incrby(`${this.p}quota:${date}`, n);
    await this.r.incrby(`${this.p}quota:${date}:${kind}`, n);
    await Promise.all([this.r.expire(`${this.p}quota:${date}`, DAY_TTL), this.r.expire(`${this.p}quota:${date}:${kind}`, DAY_TTL)]);
    return v;
  }
  async isPaused(date: string) {
    return (await this.r.get(`${this.p}quota-paused:${date}`)) !== null;
  }
  async pause(date: string) {
    await this.r.set(`${this.p}quota-paused:${date}`, 1, { ex: DAY_TTL });
  }
  async appendThread(runId: string, guestId: string, messageId: string) {
    await this.r.rpush(`${this.p}thread:${runId}:${guestId}`, messageId);
    await this.r.expire(`${this.p}thread:${runId}:${guestId}`, TTL);
  }
  async getThread(runId: string, guestId: string) {
    return (await this.r.lrange<string>(`${this.p}thread:${runId}:${guestId}`, 0, -1)) ?? [];
  }
  async addLiveRun(runId: string) {
    await this.r.sadd(`${this.p}live:runs`, runId);
  }
  async liveRuns() {
    return (await this.r.smembers<string[]>(`${this.p}live:runs`)) ?? [];
  }
  async indexMessage(messageId: string, runId: string, guestId: string) {
    await this.r.set(`${this.p}msgid:${messageId}`, { runId, guestId }, { ex: TTL });
  }
  async lookupMessage(messageId: string) {
    return (await this.r.get<{ runId: string; guestId: string }>(`${this.p}msgid:${messageId}`)) ?? null;
  }
  async indexResendId(resendId: string, runId: string, key: string) {
    await this.r.set(`${this.p}resendid:${resendId}`, { runId, key }, { ex: TTL });
  }
  async lookupResendId(resendId: string) {
    return (await this.r.get<{ runId: string; key: string }>(`${this.p}resendid:${resendId}`)) ?? null;
  }
  async claim(key: string) {
    return (await this.r.set(`${this.p}once:${key}`, 1, { nx: true, ex: TTL })) === "OK";
  }
  async hasClaim(key: string) {
    return (await this.r.exists(`${this.p}once:${key}`)) === 1;
  }
  async saveInbound(scope: string, reply: InboundReply) {
    await this.r.hset(`${this.p}replies:${scope}`, { [reply.id]: reply });
    await this.r.expire(`${this.p}replies:${scope}`, TTL);
  }
  async listInbound(scope: string) {
    const all = ((await this.r.hgetall<Record<string, InboundReply>>(`${this.p}replies:${scope}`)) ?? {}) as Record<string, InboundReply>;
    return sortReplies(Object.values(all));
  }
  async markRead(scope: string, replyId: string) {
    const r = await this.r.hget<InboundReply>(`${this.p}replies:${scope}`, replyId);
    if (!r) return false;
    if (r.unread) await this.r.hset(`${this.p}replies:${scope}`, { [replyId]: { ...r, unread: false } });
    return true;
  }
  async saveAction(runId: string, a: Action) {
    await this.r.hset(`${this.p}actions:${runId}`, { [a.actionId]: a });
    await this.r.expire(`${this.p}actions:${runId}`, TTL);
  }
  async listActions(runId: string) {
    const all = ((await this.r.hgetall<Record<string, Action>>(`${this.p}actions:${runId}`)) ?? {}) as Record<string, Action>;
    return sortActions(Object.values(all));
  }
  async lock(runId: string, seconds: number) {
    const token = randomUUID();
    return (await this.r.set(`${this.p}lock:${runId}`, token, { nx: true, ex: seconds })) === "OK" ? token : null;
  }
  async unlock(runId: string, token: string) {
    await this.r.eval(UNLOCK_SCRIPT, [`${this.p}lock:${runId}`], [token]);
  }
}

export class MemoryLiveStore implements LiveStore {
  ledgers = new Map<string, Record<string, LedgerEntry>>();
  queues = new Map<string, string[]>();
  quota = new Map<string, number>();
  paused = new Set<string>();
  threads = new Map<string, string[]>();
  runs = new Set<string>();
  locks = new Map<string, { token: string; until: number }>();
  messages = new Map<string, { runId: string; guestId: string }>();
  claims = new Set<string>();
  inbound = new Map<string, Map<string, InboundReply>>();
  actions = new Map<string, Map<string, Action>>();

  async getLedger(runId: string) {
    return structuredClone(this.ledgers.get(runId) ?? {});
  }
  async putLedger(runId: string, e: LedgerEntry) {
    this.ledgers.set(runId, { ...(this.ledgers.get(runId) ?? {}), [e.key]: structuredClone(e) });
  }
  async addLedgerIfAbsent(runId: string, e: LedgerEntry) {
    if (this.ledgers.get(runId)?.[e.key]) return false;
    await this.putLedger(runId, e);
    return true;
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
  async quotaBreakdown(date: string) {
    return { sent: this.quota.get(`${date}:sent`) ?? 0, received: this.quota.get(`${date}:received`) ?? 0 };
  }
  async addQuota(date: string, n: number, kind: "sent" | "received") {
    const v = (this.quota.get(date) ?? 0) + n;
    this.quota.set(date, v);
    this.quota.set(`${date}:${kind}`, (this.quota.get(`${date}:${kind}`) ?? 0) + n);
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
  async indexMessage(messageId: string, runId: string, guestId: string) {
    this.messages.set(messageId, { runId, guestId });
  }
  async lookupMessage(messageId: string) {
    return this.messages.get(messageId) ?? null;
  }
  resendIds = new Map<string, { runId: string; key: string }>();
  async indexResendId(resendId: string, runId: string, key: string) {
    this.resendIds.set(resendId, { runId, key });
  }
  async lookupResendId(resendId: string) {
    return this.resendIds.get(resendId) ?? null;
  }
  async claim(key: string) {
    if (this.claims.has(key)) return false;
    this.claims.add(key);
    return true;
  }
  async hasClaim(key: string) {
    return this.claims.has(key);
  }
  async saveInbound(scope: string, reply: InboundReply) {
    const m = this.inbound.get(scope) ?? new Map<string, InboundReply>();
    m.set(reply.id, structuredClone(reply));
    this.inbound.set(scope, m);
  }
  async listInbound(scope: string) {
    return sortReplies(structuredClone([...(this.inbound.get(scope)?.values() ?? [])]));
  }
  async markRead(scope: string, replyId: string) {
    const r = this.inbound.get(scope)?.get(replyId);
    if (!r) return false;
    r.unread = false;
    return true;
  }
  async saveAction(runId: string, a: Action) {
    const m = this.actions.get(runId) ?? new Map<string, Action>();
    m.set(a.actionId, structuredClone(a));
    this.actions.set(runId, m);
  }
  async listActions(runId: string) {
    return sortActions(structuredClone([...(this.actions.get(runId)?.values() ?? [])]));
  }
  async lock(runId: string, seconds: number) {
    const held = this.locks.get(runId);
    if (held && held.until > Date.now()) return null;
    const token = randomUUID();
    this.locks.set(runId, { token, until: Date.now() + seconds * 1000 });
    return token;
  }
  async unlock(runId: string, token: string) {
    if (this.locks.get(runId)?.token === token) this.locks.delete(runId);
  }
}

/** Oldest first by received time (ties by id). */
function sortReplies(list: InboundReply[]): InboundReply[] {
  return list.sort((a, b) => (a.received_at < b.received_at ? -1 : a.received_at > b.received_at ? 1 : a.id < b.id ? -1 : 1));
}

/** In reply order (received time, then creation). */
function sortActions(list: Action[]): Action[] {
  return list.sort((a, b) => (a.receivedAt < b.receivedAt ? -1 : a.receivedAt > b.receivedAt ? 1 : a.createdAt - b.createdAt));
}
