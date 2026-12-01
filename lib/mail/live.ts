/**
 * Live mode (opt-in: only when RESEND_API_KEY is set). The engine still decides every email; this module diffs the
 * engine's outbox against the sent ledger, queues what is new, and drains the queue through a MailTransport with
 * a daily quota, throttling and retries.
 */
import { Redis } from "@upstash/redis";
import { HttpError } from "@/lib/http";
import type { Email, Roster } from "@/lib/types";
import { RedisLiveStore, type Action, type InboundReply, type LedgerEntry, type LiveStore } from "@/lib/mail/live-store";
import { isTestAddress, newMessageId, ResendTransport, type MailTransport } from "@/lib/mail/transport";

/** Resend free plan: 100 emails/day, sent and received both count; resets at midnight UTC. */
export const DAILY_LIMIT = 100;
export const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [30_000, 60_000];
/** Resend allows 10 requests/second per team; one send every 150 ms stays well under. */
const SEND_SPACING_MS = 150;
const MAX_SENDS_PER_TICK = 40;

/** PENDING_AT_CLOSE=hold (default) holds the close emails while replies await approval; ignore sends them on time. */
export function pendingAtClose(): "hold" | "ignore" {
  return process.env.PENDING_AT_CLOSE?.trim().toLowerCase() === "ignore" ? "ignore" : "hold";
}
/**
 * HOLD_MAX_MINUTES (default 10): how long replies still pending at close may hold the Final headcount. After that the
 * final goes out with approved statuses only (a guest whose reply is still pending reads as NO_REPLY).
 */
export function holdMaxMinutes(): number {
  const n = Number(process.env.HOLD_MAX_MINUTES);
  return Number.isInteger(n) && n > 0 ? n : 10;
}

/** What a hold keeps back: the final and the waitlist emails, plus escalations only for VIPs whose reply is pending. */
export interface CloseHold {
  pendingGuests: Set<string>;
}

export function isLiveMode(): boolean {
  return !!process.env.RESEND_API_KEY?.trim();
}

export interface LiveDeps {
  store: LiveStore;
  transport: MailTransport;
  from: string;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

let testDeps: LiveDeps | null = null;
/** Tests only: inject a fake store/transport/clock. */
export function setLiveDepsForTests(deps: LiveDeps | null) {
  testDeps = deps;
}

let cached: LiveDeps | null = null;
/** Live-mode dependencies. Throws a clear 503 if live mode is on but misconfigured. */
export function liveDeps(): LiveDeps {
  if (testDeps) return testDeps;
  if (cached) return cached;
  const apiKey = process.env.RESEND_API_KEY?.trim() ?? "";
  const from = process.env.RESEND_FROM?.trim() ?? "";
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    throw new HttpError(503, "Live email mode needs Upstash Redis: RESEND_API_KEY is set but the Redis env vars (KV_REST_API_URL/KV_REST_API_TOKEN or UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN) are missing. Nothing was sent.");
  }
  if (!from) throw new HttpError(503, "Live email mode needs RESEND_FROM (e.g. events@stackin4u.shop). Nothing was sent.");
  cached = {
    store: new RedisLiveStore(new Redis({ url, token }), process.env.STORE_PREFIX ?? ""),
    transport: new ResendTransport({ apiKey, from }),
    from,
    now: Date.now,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
  return cached;
}

export const utcDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Live clock: real minutes since the host confirmed sending (t=0), capped at the window. 0 before confirmation. */
export function liveMinute(confirmedAt: number | null, windowMinutes: number, nowMs: number): number {
  if (confirmedAt === null) return 0;
  return Math.min(windowMinutes, Math.max(0, Math.floor((nowMs - confirmedAt) / 60_000)));
}

/** Stable key per engine email: runId:type:guestId:n (n counts that type for that guest, from 1). */
export function ledgerKeys(runId: string, outbox: Email[]): string[] {
  const seen = new Map<string, number>();
  return outbox.map((e) => {
    const who = e.guest_id && e.kind !== "final" ? e.guest_id : "host";
    const base = `${e.kind}:${who}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${runId}:${e.kind}:${who}:${n}`;
  });
}

/** Adds every engine email not yet in the ledger: test addresses are recorded as not sent, the rest are queued. */
export async function syncLedger(
  runId: string,
  roster: Roster,
  outbox: Email[],
  deps: LiveDeps,
  opts: {
    /** Live minute of each guest's first stored inbound reply: later reminders are not sent. */
    repliedAt?: Map<string, number>;
    /** Hold mode with replies pending at close (and not yet expired or released). */
    holdClose?: CloseHold | null;
  } = {},
): Promise<number> {
  const repliedAt = opts.repliedAt ?? new Map<string, number>();
  const ledger = await deps.store.getLedger(runId);
  const keys = ledgerKeys(runId, outbox);
  const allowed = new Set([roster.event.host_email, ...roster.guests.map((g) => g.email)].map((a) => a.toLowerCase()));
  // Match on the lowercased address, send to the address exactly as written in the sheet.
  const asWritten = new Map<string, string>([
    [roster.event.host_email.toLowerCase(), roster.event.host_email_as_written ?? roster.event.host_email],
    ...roster.guests.map((g): [string, string] => [g.email.toLowerCase(), g.email_as_written ?? g.email]),
  ]);
  const toQueue: string[] = [];
  for (let i = 0; i < outbox.length; i++) {
    const e = outbox[i];
    const key = keys[i];
    if (ledger[key]) continue;
    if (opts.holdClose) {
      if (e.kind === "final" || e.kind === "waitlisted") continue;
      if (e.kind === "escalation" && e.guest_id && opts.holdClose.pendingGuests.has(e.guest_id)) continue;
    }
    const testAddr = isTestAddress(e.to);
    const permitted = allowed.has(e.to.toLowerCase());
    const replied = e.kind === "reminder" && e.guest_id !== null && (repliedAt.get(e.guest_id) ?? Infinity) <= e.minute;
    const entry: LedgerEntry = {
      key,
      engineId: e.id,
      minute: e.minute,
      kind: e.kind,
      guestId: e.guest_id,
      to: asWritten.get(e.to.toLowerCase()) ?? e.to,
      subject: e.subject,
      body: e.body,
      messageId: newMessageId(deps.from),
      state: !permitted ? "failed" : testAddr ? "test_address" : replied ? "skipped_replied" : "queued",
      resendId: null,
      attempts: 0,
      nextAttemptAt: 0,
      lastError: !permitted
        ? "Recipient is not a guest or the host"
        : testAddr
          ? "not sent (test address)"
          : replied
            ? "not sent (guest already replied)"
            : null,
      queuedAt: deps.now(),
      sentAt: null,
    };
    if (!(await deps.store.addLedgerIfAbsent(runId, entry))) continue; // another writer created it first
    if (e.guest_id && e.kind !== "escalation" && e.kind !== "final") await deps.store.indexMessage(entry.messageId, runId, e.guest_id);
    if (entry.state === "queued") toQueue.push(key);
  }
  await deps.store.enqueue(runId, toQueue);
  return toQueue.length;
}

export interface DrainResult {
  sent: number;
  paused: boolean;
  stoppedBy: "empty" | "quota" | "throttled" | "limit" | null;
}

/** Sends queued emails in order. Never throws for send failures. */
export async function drainQueue(runId: string, outbox: Email[], deps: LiveDeps): Promise<DrainResult> {
  const byKey = new Map(ledgerKeys(runId, outbox).map((k, i) => [k, outbox[i]]));
  const ledger = await deps.store.getLedger(runId);
  let sent = 0;
  for (const key of await deps.store.getQueue(runId)) {
    const entry = ledger[key];
    const email = byKey.get(key);
    if (!entry || entry.state !== "queued" || !email) {
      await deps.store.dequeue(runId, key);
      continue;
    }
    if (entry.nextAttemptAt > deps.now()) continue;
    const date = utcDate(deps.now());
    if (await deps.store.isPaused(date)) return { sent, paused: true, stoppedBy: "quota" };
    if ((await deps.store.quotaUsed(date)) >= DAILY_LIMIT) {
      await deps.store.pause(date);
      return { sent, paused: true, stoppedBy: "quota" };
    }
    if (sent >= MAX_SENDS_PER_TICK) return { sent, paused: false, stoppedBy: "limit" };
    if (sent > 0) await deps.sleep(SEND_SPACING_MS);

    const res = await deps.transport.send({
      to: entry.to,
      subject: entry.subjectOverride ?? email.subject,
      text: entry.bodyOverride ?? entry.body ?? email.body,
      messageId: entry.messageId,
      idempotencyKey: key,
      ...(entry.inReplyTo ? { inReplyTo: entry.inReplyTo } : {}),
      ...(entry.references?.length ? { references: entry.references } : {}),
    });
    if (res.ok) {
      Object.assign(entry, { state: "sent", resendId: res.id, sentAt: deps.now(), lastError: null });
      await deps.store.putLedger(runId, entry);
      await deps.store.dequeue(runId, key);
      await deps.store.indexResendId(res.id, runId, key);
      await deps.store.addQuota(date, 1, "sent");
      if (entry.guestId && entry.kind !== "escalation") await deps.store.appendThread(runId, entry.guestId, entry.messageId);
      sent++;
      continue;
    }
    if (res.kind === "quota") {
      entry.lastError = `${res.name}: ${res.message}`;
      await deps.store.putLedger(runId, entry);
      await deps.store.pause(date);
      return { sent, paused: true, stoppedBy: "quota" };
    }
    if (res.kind === "throttled") return { sent, paused: false, stoppedBy: "throttled" };
    entry.attempts += 1;
    entry.lastError = `${res.name}: ${res.message}`;
    if (entry.attempts >= MAX_ATTEMPTS) {
      entry.state = "failed";
      await deps.store.dequeue(runId, key);
    } else {
      entry.nextAttemptAt = deps.now() + BACKOFF_MS[entry.attempts - 1];
    }
    await deps.store.putLedger(runId, entry);
  }
  return { sent, paused: false, stoppedBy: "empty" };
}

export type DisplayStatus =
  | "queued"
  | "paused (quota)"
  | "sent"
  | "delivered"
  | "bounced"
  | "delayed"
  | "failed"
  | "not sent (test address)"
  | "not sent (guest already replied)"
  | "not sent (a later reply was already approved)";

export interface DeliveryInfo {
  state: LedgerEntry["state"];
  /** What the host sees on the chip. */
  status: DisplayStatus;
  note: string | null;
  /** Address it went to, as written in the sheet. */
  to: string;
  sentAt?: number | null;
  /** Time of the latest delivery event (ISO), if any. */
  statusAt?: string;
  resendId?: string | null;
  messageId: string;
  /** The Message-ID recipients actually see (Resend replaces ours). */
  providerMessageId?: string;
  inReplyTo?: string;
  references?: string[];
  bounceReason?: string;
  /** Approved follow-ups are sent threaded, with the host's edits. */
  subject?: string;
  body?: string;
}

function displayStatus(e: LedgerEntry, paused: boolean): DisplayStatus {
  switch (e.state) {
    case "queued":
      return paused ? "paused (quota)" : "queued";
    case "sent":
      return e.deliveryStatus ?? "sent";
    case "test_address":
      return "not sent (test address)";
    case "skipped_replied":
      return "not sent (guest already replied)";
    case "superseded":
      return "not sent (a later reply was already approved)";
    case "failed":
      return "failed";
  }
}

export interface LiveStatus {
  mode: "live";
  confirmed: boolean;
  confirmedAt: number | null;
  /** Guests whose address is real (will use quota). */
  sendableGuests: number;
  /** Who the invitations go to, addresses as written; test addresses are never sent. */
  recipients: { guest_id: string; name: string; email: string; test: boolean }[];
  quota: { date: string; used: number; sent: number; received: number; limit: number; left: number; paused: boolean };
  /** Sent X · Delivered Y · Bounced Z (counts of real emails). */
  counts: { sent: number; delivered: number; bounced: number };
  /** Guests with a bounced email (fix their address). */
  bounced: string[];
  queued: number;
  failed: { key: string; to: string; subject: string; error: string | null }[];
  /** Ledger state per engine email id, for the outbox view. */
  delivery: Record<number, DeliveryInfo>;
  pendingAtClose: "hold" | "ignore";
  /** Replies awaiting approval that are holding the Final headcount (0 = not holding). */
  holdingFinal: number;
  /** When the held final goes out anyway (epoch ms), or null. */
  holdUntil: number | null;
  /** HOLD_MAX_MINUTES in force. */
  holdMaxMinutes: number;
  /** Confident replies approve themselves (per-event setting; filled in by the service). */
  autoApprove?: boolean;
  actions: Action[];
  inbound: InboundReply[];
  /** Replies that matched no run (newest 50, all events). */
  unmatched: InboundReply[];
}

/** Real time the RSVP window closes. */
export const closeAt = (confirmedAt: number, roster: Roster) => confirmedAt + roster.event.rsvp_window_minutes * 60_000;

/** Pending, on-time replies (they count toward the headcount once approved). */
export const blockingActions = (actions: Action[]) => actions.filter((a) => a.state === "pending" && !a.late);

export async function liveStatus(
  runId: string,
  roster: Roster,
  confirmedAt: number | null,
  deps: LiveDeps,
  closed = false,
): Promise<LiveStatus> {
  const date = utcDate(deps.now());
  const [ledger, used, breakdown, pausedFlag, actions, inbound, unmatched] = await Promise.all([
    deps.store.getLedger(runId),
    deps.store.quotaUsed(date),
    deps.store.quotaBreakdown(date),
    deps.store.isPaused(date),
    deps.store.listActions(runId),
    deps.store.listInbound(runId),
    deps.store.listInbound("unmatched"),
  ]);
  const finalQueued = Object.values(ledger).some((e) => e.kind === "final");
  const blocking = blockingActions(actions).length;
  const holding = closed && pendingAtClose() === "hold" && !finalQueued ? blocking : 0;
  const entries = Object.values(ledger);
  const paused = pausedFlag || used >= DAILY_LIMIT;
  const delivery: LiveStatus["delivery"] = {};
  for (const e of entries) {
    delivery[e.engineId] = {
      state: e.state,
      status: displayStatus(e, paused),
      note: e.lastError,
      to: e.to,
      messageId: e.messageId,
      resendId: e.resendId,
      ...(e.sentAt ? { sentAt: e.sentAt } : {}),
      ...(e.deliveryAt ? { statusAt: e.deliveryAt } : {}),
      ...(e.providerMessageId ? { providerMessageId: e.providerMessageId } : {}),
      ...(e.bounceReason ? { bounceReason: e.bounceReason } : {}),
      ...(e.inReplyTo ? { inReplyTo: e.inReplyTo } : {}),
      ...(e.references?.length ? { references: e.references } : {}),
      ...(e.subjectOverride ? { subject: e.subjectOverride } : {}),
      ...(e.bodyOverride ? { body: e.bodyOverride } : {}),
    };
  }
  const sentEntries = entries.filter((e) => e.state === "sent");
  return {
    mode: "live",
    confirmed: confirmedAt !== null,
    confirmedAt,
    sendableGuests: roster.guests.filter((g) => !isTestAddress(g.email)).length,
    recipients: roster.guests.map((g) => ({ guest_id: g.guest_id, name: g.name, email: g.email_as_written ?? g.email, test: isTestAddress(g.email) })),
    quota: { date, used, ...breakdown, limit: DAILY_LIMIT, left: Math.max(0, DAILY_LIMIT - used), paused },
    counts: {
      sent: sentEntries.length,
      delivered: sentEntries.filter((e) => e.deliveryStatus === "delivered").length,
      bounced: sentEntries.filter((e) => e.deliveryStatus === "bounced").length,
    },
    bounced: [...new Set(sentEntries.filter((e) => e.deliveryStatus === "bounced" && e.guestId && e.kind !== "escalation").map((e) => e.guestId as string))],
    queued: entries.filter((e) => e.state === "queued").length,
    failed: entries.filter((e) => e.state === "failed").map((e) => ({ key: e.key, to: e.to, subject: e.subject, error: e.lastError })),
    delivery,
    pendingAtClose: pendingAtClose(),
    holdingFinal: holding,
    holdMaxMinutes: holdMaxMinutes(),
    holdUntil: holding && confirmedAt !== null ? closeAt(confirmedAt, roster) + holdMaxMinutes() * 60_000 : null,
    actions,
    inbound,
    unmatched: unmatched.slice(-50),
  };
}
