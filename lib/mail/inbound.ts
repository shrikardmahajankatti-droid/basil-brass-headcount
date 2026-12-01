/**
 * Inbound replies: Resend `email.received` webhooks.
 * - Signature: Resend signs webhooks with Svix. Signed content is `${svix-id}.${svix-timestamp}.${raw body}`,
 *   HMAC-SHA256 keyed with the base64 part of the `whsec_` secret, base64 digest, compared against each `v1,` entry.
 *   Sources: https://resend.com/docs/dashboard/webhooks/verify-webhooks-requests
 *            https://docs.svix.com/receiving/verifying-payloads/how-manual
 * - The webhook carries metadata only, so the body and headers come from the Receiving API:
 *   GET https://api.resend.com/emails/receiving/{email_id}
 *   Source: https://resend.com/docs/api-reference/emails/retrieve-received-email
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { HttpError } from "@/lib/http";
import { utcDate, type LiveDeps } from "@/lib/mail/live";
import type { InboundReply } from "@/lib/mail/live-store";

/** Not stated in Resend's docs; 5 minutes is the Svix libraries' default tolerance. */
export const TIMESTAMP_TOLERANCE_SECONDS = 300;
export const MAX_WEBHOOK_BYTES = 256 * 1024;
const USER_AGENT = "basil-brass-headcount/1.0";

export function verifyWebhook(rawBody: string, headers: Headers, secret: string, nowSeconds: number): boolean {
  const id = headers.get("svix-id");
  const ts = headers.get("svix-timestamp");
  const sigs = headers.get("svix-signature");
  if (!id || !ts || !sigs || !/^\d+$/.test(ts)) return false;
  if (Math.abs(nowSeconds - Number(ts)) > TIMESTAMP_TOLERANCE_SECONDS) return false;
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  if (key.length === 0) return false;
  const expected = createHmac("sha256", key).update(`${id}.${ts}.${rawBody}`).digest();
  return sigs.split(" ").some((part) => {
    const [version, sig] = part.split(",", 2);
    if (version !== "v1" || !sig) return false;
    const given = Buffer.from(sig, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** The reply above the quoted history: cut at "On ... wrote:" (may wrap one line), drop "> " lines. */
export function stripQuoted(text: string): string {
  const t = text.replace(/\r\n?/g, "\n");
  const cut = /(^|\n)[ \t]*On\s[^\n]*(\n[^\n]*)?\bwrote:[ \t]*(\n|$)/.exec(t);
  const head = cut ? t.slice(0, cut.index) : t;
  return head
    .split("\n")
    .filter((line) => !/^\s*>/.test(line))
    .join("\n")
    .trim();
}

export interface ReceivedEmail {
  id: string;
  from: string;
  subject: string;
  text: string;
  created_at: string;
  message_id: string | null;
  in_reply_to: string | null;
  references: string[];
}

const EMAIL_ID = /^[A-Za-z0-9_-]{1,100}$/;
const msgIds = (value: unknown): string[] => (typeof value === "string" ? value.match(/<[^<>\s]+>/g) ?? [] : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/** Receiving API: the full received email. Header keys are lowercase in the response. */
export async function fetchReceivedEmail(id: string, apiKey: string, doFetch: typeof fetch = fetch): Promise<ReceivedEmail> {
  if (!EMAIL_ID.test(id)) throw new Error("invalid email_id");
  const res = await doFetch(`https://api.resend.com/emails/receiving/${id}`, {
    headers: { Authorization: `Bearer ${apiKey}`, "User-Agent": USER_AGENT },
  });
  if (!res.ok) throw new Error(`Receiving API returned HTTP ${res.status}`);
  const d = (await res.json()) as Record<string, unknown>;
  const headers = d.headers && typeof d.headers === "object" ? (d.headers as Record<string, unknown>) : {};
  return {
    id,
    from: str(d.from) ?? "",
    subject: str(d.subject) ?? "",
    text: typeof d.text === "string" ? d.text : "",
    created_at: str(d.created_at) ?? new Date().toISOString(),
    message_id: str(d.message_id) ?? msgIds(headers["message-id"])[0] ?? null,
    in_reply_to: str(d.in_reply_to) ?? msgIds(headers["in-reply-to"])[0] ?? null,
    references: msgIds(d.references ?? headers["references"]),
  };
}

type FetchEmail = (id: string) => Promise<ReceivedEmail>;
let testFetch: FetchEmail | null = null;
/** Tests only: replace the Receiving API call. */
export function setInboundFetchForTests(fn: FetchEmail | null) {
  testFetch = fn;
}

export interface MappingRun {
  runId: string;
  eventId: string;
  /** Live t=0 (host confirmation), else upload time. */
  startedAt: number;
  guests: { guest_id: string; email: string }[];
}

const addressOf = (from: string) => (/<([^>]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();

async function mapToGuest(
  email: ReceivedEmail,
  from: string,
  deps: LiveDeps,
  runs: () => Promise<MappingRun[]>,
): Promise<{ runId: string; guestId: string; via: "in-reply-to" | "references" | "subject+sender" } | null> {
  // 1. Threading headers that point at one of our Message-IDs.
  if (email.in_reply_to) {
    const hit = await deps.store.lookupMessage(email.in_reply_to);
    if (hit) return { ...hit, via: "in-reply-to" };
  }
  for (const id of [...email.references].reverse()) {
    const hit = await deps.store.lookupMessage(id);
    if (hit) return { ...hit, via: "references" };
  }
  // 2. [EV-xx] subject tag + sender address: the latest live run for that event that has this guest.
  const tag = /\[([^\]\s]+)\]/.exec(email.subject)?.[1]?.toUpperCase();
  if (!tag) return null;
  const candidates = (await runs())
    .filter((r) => r.eventId.toUpperCase() === tag)
    .sort((a, b) => b.startedAt - a.startedAt);
  for (const r of candidates) {
    const g = r.guests.find((x) => x.email.toLowerCase() === from);
    if (g) return { runId: r.runId, guestId: g.guest_id, via: "subject+sender" };
  }
  return null;
}

/**
 * Resend delivery events, matched to our ledger by data.email_id (the id POST /emails returned).
 * Arrival order is not guaranteed, so a status never moves down: delayed < delivered = bounced (first final wins);
 * email.sent only confirms what the send call already recorded.
 * Source: https://resend.com/docs/dashboard/webhooks/event-types
 */
const DELIVERY_STATUS: Record<string, "sent" | "delayed" | "delivered" | "bounced"> = {
  "email.sent": "sent",
  "email.delivery_delayed": "delayed",
  "email.delivered": "delivered",
  "email.bounced": "bounced",
};
const RANK = { sent: 0, delayed: 1, delivered: 2, bounced: 2 } as const;

interface DeliveryEvent {
  created_at?: string;
  data?: { email_id?: unknown; created_at?: unknown; message_id?: unknown; bounce?: { message?: unknown; type?: unknown } };
}

/**
 * Resend sends through Amazon SES, which replaces our Message-ID (observed in production), so guests' replies point
 * at SES's id. Every delivery event carries the real one in data.message_id: index it for the guest so In-Reply-To /
 * References map, and remember it for threading. Source: https://resend.com/docs/webhooks/emails/sent
 */
async function learnProviderMessageId(event: DeliveryEvent, deps: LiveDeps): Promise<void> {
  const emailId = str(event.data?.email_id);
  const messageId = msgIds(event.data?.message_id)[0];
  if (!emailId || !messageId) return;
  const hit = await deps.store.lookupResendId(emailId);
  if (!hit) return;
  const entry = (await deps.store.getLedger(hit.runId))[hit.key];
  if (!entry) return;
  if (entry.guestId && entry.kind !== "escalation" && entry.kind !== "final") {
    await deps.store.indexMessage(messageId, hit.runId, entry.guestId);
  }
  if (entry.providerMessageId !== messageId) {
    entry.providerMessageId = messageId;
    await deps.store.putLedger(hit.runId, entry);
  }
}

async function applyDeliveryEvent(type: string, event: DeliveryEvent, deps: LiveDeps): Promise<Record<string, unknown>> {
  const emailId = str(event.data?.email_id);
  if (!emailId) return { ignored: "no email_id" };
  const hit = await deps.store.lookupResendId(emailId);
  if (!hit) return { ignored: "unknown email id" };
  const entry = (await deps.store.getLedger(hit.runId))[hit.key];
  if (!entry) return { ignored: "unknown email id" };
  const next = DELIVERY_STATUS[type];
  const current = entry.deliveryStatus ?? "sent";
  const final = current === "delivered" || current === "bounced";
  if (next === "sent" || final || RANK[next] <= RANK[current]) return { unchanged: current };
  entry.deliveryStatus = next;
  entry.deliveryAt = str(event.created_at) ?? str(event.data?.created_at) ?? new Date(deps.now()).toISOString();
  if (next === "bounced") {
    const b = event.data?.bounce;
    entry.bounceReason = [str(b?.type), str(b?.message)].filter(Boolean).join(": ") || "bounced";
  }
  await deps.store.putLedger(hit.runId, entry);
  return { updated: next };
}

/** A stable reply id from the email's Message-ID (uuid-shaped). */
export function replyIdFor(messageId: string): string {
  const h = createHash("sha256").update(messageId).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** Handles one verified-or-not webhook delivery. Returns the HTTP status and body; never stores on a bad signature. */
export async function handleInboundWebhook(
  rawBody: string,
  headers: Headers,
  deps: LiveDeps,
  runs: () => Promise<MappingRun[]>,
  /** Called after a matched reply is stored (drafts its action). Failures are logged; the tick retries. */
  onStored: (reply: InboundReply) => Promise<void> = async () => {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
  if (!secret) throw new HttpError(503, "RESEND_WEBHOOK_SECRET is not configured");
  if (rawBody.length > MAX_WEBHOOK_BYTES) throw new HttpError(413, "Payload too large");
  if (!verifyWebhook(rawBody, headers, secret, Math.floor(deps.now() / 1000))) {
    throw new HttpError(401, "Invalid webhook signature");
  }

  let event: { type?: unknown; data?: Record<string, unknown> };
  try {
    event = JSON.parse(rawBody) as typeof event;
  } catch {
    return { status: 200, body: { ok: true, ignored: "not json" } };
  }
  const svixId = headers.get("svix-id") ?? "";
  if (typeof event.type === "string" && event.type in DELIVERY_STATUS) {
    // Idempotent, so it runs even for a redelivered/replayed event (which keeps its svix-id).
    await learnProviderMessageId(event as DeliveryEvent, deps);
    if (await deps.store.hasClaim(`svix:${svixId}`)) return { status: 200, body: { ok: true, duplicate: "svix-id" } };
    const result = await applyDeliveryEvent(event.type, event as DeliveryEvent, deps);
    await deps.store.claim(`svix:${svixId}`);
    return { status: 200, body: { ok: true, ...result } };
  }
  if (event.type !== "email.received") return { status: 200, body: { ok: true, ignored: String(event.type) } };
  if (await deps.store.hasClaim(`svix:${svixId}`)) return { status: 200, body: { ok: true, duplicate: "svix-id" } };
  const emailId = str(event.data?.email_id);
  if (!emailId || !EMAIL_ID.test(emailId)) return { status: 200, body: { ok: true, ignored: "no email_id" } };

  let email: ReceivedEmail;
  try {
    const apiKey = process.env.RESEND_API_KEY?.trim() ?? "";
    email = await (testFetch ?? ((id: string) => fetchReceivedEmail(id, apiKey)))(emailId);
  } catch {
    // Nothing stored: a non-2xx makes Resend retry the delivery later.
    throw new HttpError(503, "Could not fetch the received email; please retry");
  }
  const messageId = email.message_id ?? str(event.data?.message_id);
  if (!messageId) {
    await deps.store.claim(`svix:${svixId}`);
    return { status: 200, body: { ok: true, ignored: "no message_id" } };
  }
  if (await deps.store.hasClaim(`msg:${messageId}`)) {
    await deps.store.claim(`svix:${svixId}`);
    return { status: 200, body: { ok: true, duplicate: "message_id" } };
  }

  const from = addressOf(email.from || str(event.data?.from) || "");
  const hit = await mapToGuest(email, from, deps, runs);
  const reply: InboundReply = {
    // Derived from message_id, so storing the same email again is an idempotent upsert.
    id: replyIdFor(messageId),
    runId: hit?.runId ?? null,
    guestId: hit?.guestId ?? null,
    from,
    subject: email.subject || str(event.data?.subject) || "",
    text: stripQuoted(email.text),
    received_at: email.created_at,
    message_id: messageId,
    in_reply_to: email.in_reply_to,
    references: email.references,
    unread: true,
    email_id: emailId,
    mappedBy: hit?.via ?? "unmatched",
  };
  // Store first; only then mark it seen. If storing fails, the non-2xx makes Resend retry and the retry stores it.
  await deps.store.saveInbound(hit?.runId ?? "unmatched", reply);
  if (await deps.store.claim(`msg:${messageId}`)) {
    if (hit) await deps.store.appendThread(hit.runId, hit.guestId, messageId);
    // Resend counts received emails against the same daily quota.
    await deps.store.addQuota(utcDate(deps.now()), 1, "received");
  }
  await deps.store.claim(`svix:${svixId}`);
  if (hit) {
    try {
      await onStored(reply);
    } catch (err) {
      console.error("[webhook] drafting failed; the next tick retries:", err instanceof Error ? err.message : String(err));
    }
  }
  return { status: 200, body: { ok: true, id: reply.id, matched: !!hit } };
}
