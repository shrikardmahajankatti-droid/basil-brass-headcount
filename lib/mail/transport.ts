/**
 * Mail delivery. The engine and string builders decide WHAT is sent; a transport only delivers it.
 * - DemoTransport: records messages in memory (the demo outbox is still the engine's own outbox).
 * - ResendTransport: POST https://api.resend.com/emails via fetch.
 *   Docs: https://resend.com/docs/api-reference/emails/send-email
 *         https://resend.com/docs/dashboard/emails/idempotency-keys
 *         https://resend.com/docs/api-reference/errors
 */
import { randomUUID } from "node:crypto";

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  /** Our own RFC 5322 Message-ID, "<uuid@domain>". */
  messageId: string;
  /** Resend Idempotency-Key (kept 24h by Resend): runId:type:guestId:n. */
  idempotencyKey: string;
  inReplyTo?: string;
  /** Oldest first; sent space-separated. */
  references?: string[];
}

/** quota: daily/monthly quota hit (pause until tomorrow). throttled: try again on the next tick, not an attempt. */
export type SendFailureKind = "quota" | "throttled" | "error";
export type SendResult =
  | { ok: true; id: string }
  | { ok: false; kind: SendFailureKind; status: number; name: string; message: string };

export interface MailTransport {
  send(msg: OutgoingMail): Promise<SendResult>;
}

export class DemoTransport implements MailTransport {
  readonly sent: OutgoingMail[] = [];
  async send(msg: OutgoingMail): Promise<SendResult> {
    this.sent.push(msg);
    return { ok: true, id: `demo-${this.sent.length}` };
  }
}

const RESEND_URL = "https://api.resend.com/emails";
// Resend requires a User-Agent on direct HTTP calls (403 / error 1010 without it).
// Source: https://resend.com/docs/api-reference/introduction
const USER_AGENT = "basil-brass-headcount/1.0";

export class ResendTransport implements MailTransport {
  constructor(private readonly cfg: { apiKey: string; from: string; fetch?: typeof fetch }) {}

  async send(msg: OutgoingMail): Promise<SendResult> {
    const headers: Record<string, string> = { "Message-ID": msg.messageId };
    if (msg.inReplyTo) headers["In-Reply-To"] = msg.inReplyTo;
    if (msg.references?.length) headers.References = msg.references.join(" ");
    const doFetch = this.cfg.fetch ?? fetch;
    let res: Response;
    try {
      res = await doFetch(RESEND_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.cfg.apiKey}`,
          "Content-Type": "application/json",
          "User-Agent": USER_AGENT,
          "Idempotency-Key": msg.idempotencyKey,
        },
        body: JSON.stringify({
          from: this.cfg.from,
          to: [msg.to],
          subject: msg.subject,
          text: msg.text,
          reply_to: this.cfg.from,
          headers,
        }),
      });
    } catch (err) {
      return { ok: false, kind: "error", status: 0, name: "network_error", message: err instanceof Error ? err.message : String(err) };
    }
    let data: Record<string, unknown> = {};
    try {
      data = (await res.json()) as Record<string, unknown>;
    } catch {
      data = {};
    }
    if (res.ok && typeof data.id === "string") return { ok: true, id: data.id };
    const name = typeof data.name === "string" ? data.name : `http_${res.status}`;
    const message = typeof data.message === "string" ? data.message : `Resend returned HTTP ${res.status}`;
    return { ok: false, kind: classify(res.status, name), status: res.status, name, message };
  }
}

function classify(status: number, name: string): SendFailureKind {
  if (status === 429 && (name === "daily_quota_exceeded" || name === "monthly_quota_exceeded")) return "quota";
  if (status === 429 || name === "concurrent_idempotent_requests") return "throttled";
  return "error";
}

/** Reserved test domains (RFC 2606 / 6761) and localhost: never sent, to protect the daily quota. */
export function isTestAddress(email: string): boolean {
  const domain = email.trim().toLowerCase().split("@").pop() ?? "";
  if (domain === "localhost" || /(^|\.)example\.(com|org|net)$/.test(domain)) return true;
  return /\.(test|invalid|example)$/.test(domain);
}

/** "<uuid@domain>" using the domain of RESEND_FROM (accepts "Name <a@b.c>"). */
export function newMessageId(from: string): string {
  const addr = /<([^>]+)>/.exec(from)?.[1] ?? from;
  const domain = addr.split("@").pop()?.trim() || "localhost";
  return `<${randomUUID()}@${domain}>`;
}
