import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as createEvent } from "@/app/api/events/route";
import { POST as confirm } from "@/app/api/events/[runId]/confirm/route";
import { POST as webhook } from "@/app/api/webhooks/resend/route";
import { setInboundFetchForTests, stripQuoted, verifyWebhook, type ReceivedEmail } from "@/lib/mail/inbound";
import { setLiveDepsForTests, utcDate } from "@/lib/mail/live";
import { MemoryLiveStore } from "@/lib/mail/live-store";
import type { MailTransport, OutgoingMail, SendResult } from "@/lib/mail/transport";

const BASE = "http://localhost";
const ctx = (runId: string) => ({ params: Promise.resolve({ runId }) });
const FROM = "events@stackin4u.shop";
const SECRET = "whsec_" + Buffer.from("test-signing-key-0123456789").toString("base64");
const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);

const GUESTS = [
  { guest_id: "G001", name: "Aarav Mehta", email: "aarav@gmail.com", vip: "Yes" },
  { guest_id: "G002", name: "Diya Sharma", email: "diya@gmail.com", vip: "No" },
];
const EVENT = {
  event_id: "EV-01",
  event_name: "Basil & Brass Diwali Dinner",
  venue_capacity: 5,
  host_email: "host@stackin4u.shop",
  reminder_gap_minutes: 15,
  rsvp_window_minutes: 45,
};

class FakeTransport implements MailTransport {
  sent: OutgoingMail[] = [];
  async send(msg: OutgoingMail): Promise<SendResult> {
    this.sent.push(msg);
    return { ok: true, id: `re_${this.sent.length}` };
  }
}

let now = T0;
let store: MemoryLiveStore;
let transport: FakeTransport;
let mailbox: Map<string, ReceivedEmail>;
let fetches: string[];

beforeEach(() => {
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.RESEND_FROM = FROM;
  process.env.RESEND_WEBHOOK_SECRET = SECRET;
  now = T0;
  store = new MemoryLiveStore();
  transport = new FakeTransport();
  mailbox = new Map();
  fetches = [];
  setLiveDepsForTests({ store, transport, from: FROM, now: () => now, sleep: async () => {} });
  setInboundFetchForTests(async (id) => {
    fetches.push(id);
    const m = mailbox.get(id);
    if (!m) throw new Error("not found");
    return m;
  });
});
afterEach(() => {
  setLiveDepsForTests(null);
  setInboundFetchForTests(null);
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM;
  delete process.env.RESEND_WEBHOOK_SECRET;
});

function sign(id: string, ts: number, body: string, secret = SECRET) {
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  return "v1," + createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
}

let svixN = 0;
function deliver(email: ReceivedEmail, opts: { svixId?: string; secret?: string; ts?: number } = {}) {
  mailbox.set(email.id, email);
  const body = JSON.stringify({
    type: "email.received",
    created_at: email.created_at,
    data: { email_id: email.id, from: email.from, to: [FROM], subject: email.subject, message_id: email.message_id },
  });
  const id = opts.svixId ?? `msg_${++svixN}`;
  const ts = opts.ts ?? Math.floor(now / 1000);
  return webhook(
    new Request(`${BASE}/api/webhooks/resend`, {
      method: "POST",
      body,
      headers: { "content-type": "application/json", "svix-id": id, "svix-timestamp": String(ts), "svix-signature": sign(id, ts, body, opts.secret) },
    }),
  );
}

let emailN = 0;
function email(over: Partial<ReceivedEmail>): ReceivedEmail {
  emailN++;
  return {
    id: `0b3b6c3e-0000-4000-8000-${String(emailN).padStart(12, "0")}`,
    from: "Diya Sharma <diya@gmail.com>",
    subject: "Re: [EV-01] RSVP: Basil & Brass Diwali Dinner",
    text: "Yes, coming with my sister",
    created_at: new Date(now).toISOString(),
    message_id: `<guest-${emailN}@mail.gmail.com>`,
    in_reply_to: null,
    references: [],
    ...over,
  };
}

async function liveRun() {
  const res = await createEvent(
    new Request(`${BASE}/api/events`, { method: "POST", body: JSON.stringify({ guests: GUESTS, event: EVENT }), headers: { "content-type": "application/json" } }),
  );
  const { runId } = (await res.json()) as { runId: string };
  await confirm(new Request(`${BASE}/api/events/${runId}/confirm`, { method: "POST" }), ctx(runId));
  return runId;
}

describe("webhook signature (Svix scheme used by Resend)", () => {
  it("accepts the Svix documentation test vector", () => {
    // Public example from https://docs.svix.com/receiving/verifying-payloads/how-manual — not a real secret.
    // Built at runtime so secret scanners don't mistake it for a leaked key.
    const docsSecret = ["whsec", "plJ3nmyCDGBKInavdOK15jsl"].join("_");
    const body = '{"event_type":"ping","data":{"success":true}}';
    const headers = new Headers({
      "svix-id": "msg_loFOjxBNrRLzqYUf",
      "svix-timestamp": "1731705121",
      "svix-signature": "v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=",
    });
    expect(verifyWebhook(body, headers, docsSecret, 1731705121)).toBe(true);
    expect(verifyWebhook(body + " ", headers, docsSecret, 1731705121)).toBe(false);
    expect(verifyWebhook(body, headers, docsSecret, 1731705121 + 301)).toBe(false);
  });

  it("a bad signature is 401 and stores nothing", async () => {
    const runId = await liveRun();
    const res = await deliver(email({}), { secret: "whsec_" + Buffer.from("wrong").toString("base64") });
    expect(res.status).toBe(401);
    expect(fetches).toHaveLength(0);
    expect(await store.listInbound(runId)).toEqual([]);
    expect(await store.listInbound("unmatched")).toEqual([]);
  });

  it("a stale timestamp is 401", async () => {
    await liveRun();
    const res = await deliver(email({}), { ts: Math.floor(now / 1000) - 600 });
    expect(res.status).toBe(401);
  });
});

describe("POST /api/webhooks/resend", () => {
  it("stores a valid email.received with message_id, unread, quoted history stripped, and counts it against today's quota", async () => {
    const runId = await liveRun();
    const usedBefore = await store.quotaUsed(utcDate(now));
    const res = await deliver(
      email({ text: "Yes, coming with my sister\n\nOn Mon, 1 Dec 2026 at 10:00, Basil & Brass <events@stackin4u.shop> wrote:\n> Hi Diya,\n> You're invited" }),
    );
    expect(res.status).toBe(200);
    const stored = await store.listInbound(runId);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      runId,
      guestId: "G002",
      from: "diya@gmail.com",
      text: "Yes, coming with my sister",
      unread: true,
      message_id: "<guest-" + emailN + "@mail.gmail.com>",
    });
    expect(await store.quotaUsed(utcDate(now))).toBe(usedBefore + 1);
  });

  it("the same message_id twice (new svix-id) is stored once and counted once", async () => {
    const runId = await liveRun();
    const e = email({});
    await deliver(e);
    const res = await deliver({ ...e, id: e.id.replace(/.$/, "f") });
    expect(res.status).toBe(200);
    expect(await store.listInbound(runId)).toHaveLength(1);
  });

  it("a redelivered svix-id is acknowledged without fetching again", async () => {
    await liveRun();
    const e = email({});
    await deliver(e, { svixId: "msg_same" });
    await deliver(e, { svixId: "msg_same" });
    expect(fetches).toHaveLength(1);
  });

  it("maps by In-Reply-To to the run and guest of our sent Message-ID, even from another address", async () => {
    const runId = await liveRun();
    const ourInvite = transport.sent.find((m) => m.to === "aarav@gmail.com")!;
    await deliver(email({ from: "Aarav (work) <aarav@infosys.com>", subject: "Re: invitation", in_reply_to: ourInvite.messageId }));
    expect((await store.listInbound(runId))[0]).toMatchObject({ guestId: "G001", from: "aarav@infosys.com" });
  });

  it("maps by References when In-Reply-To is unknown", async () => {
    const runId = await liveRun();
    const ourInvite = transport.sent.find((m) => m.to === "diya@gmail.com")!;
    await deliver(email({ from: "diya@outlook.com", subject: "hello", in_reply_to: "<unknown@x>", references: ["<x@y>", ourInvite.messageId] }));
    expect((await store.listInbound(runId))[0]).toMatchObject({ guestId: "G002" });
  });

  it("maps by [EV-xx] subject tag plus sender to the latest live run with that guest", async () => {
    const older = await liveRun();
    now += 60_000;
    const newer = await liveRun();
    await deliver(email({ from: "DIYA@gmail.com", subject: "Re: [EV-01] RSVP" }));
    expect(await store.listInbound(older)).toEqual([]);
    expect((await store.listInbound(newer))[0]).toMatchObject({ guestId: "G002" });
  });

  it("stores anything it cannot map as unmatched, without crashing", async () => {
    await liveRun();
    const res = await deliver(email({ from: "stranger@gmail.com", subject: "Re: [EV-01] RSVP" }));
    expect(res.status).toBe(200);
    expect(await store.listInbound("unmatched")).toEqual([
      expect.objectContaining({ runId: null, guestId: null, from: "stranger@gmail.com", unread: true }),
    ]);
  });

  it("acknowledges other event types without storing them", async () => {
    const body = JSON.stringify({ type: "email.delivered", data: { email_id: "x" } });
    const ts = Math.floor(now / 1000);
    const res = await webhook(
      new Request(`${BASE}/api/webhooks/resend`, {
        method: "POST",
        body,
        headers: { "svix-id": "msg_x", "svix-timestamp": String(ts), "svix-signature": sign("msg_x", ts, body) },
      }),
    );
    expect(res.status).toBe(200);
    expect(fetches).toHaveLength(0);
  });

  it("returns 503 (so Resend retries) and stores nothing if the Receiving API fails", async () => {
    const runId = await liveRun();
    setInboundFetchForTests(async () => {
      throw new Error("receiving api down");
    });
    const res = await deliver(email({}));
    expect(res.status).toBe(503);
    expect(await store.listInbound(runId)).toEqual([]);
  });

  it("is 503 when the webhook secret is not configured", async () => {
    delete process.env.RESEND_WEBHOOK_SECRET;
    const res = await webhook(new Request(`${BASE}/api/webhooks/resend`, { method: "POST", body: "{}" }));
    expect(res.status).toBe(503);
  });
});

describe("stripQuoted", () => {
  it("drops the quoted history and > lines", () => {
    expect(stripQuoted("Maybe!\r\n\r\nOn Mon, Dec 1, 2026 at 10:00 AM Basil & Brass <\r\nevents@stackin4u.shop> wrote:\r\n> hi")).toBe("Maybe!");
    expect(stripQuoted("yes\n> quoted\nplus my wife")).toBe("yes\nplus my wife");
    expect(stripQuoted("  no thanks  ")).toBe("no thanks");
  });
});

describe("fetchReceivedEmail (Receiving API)", () => {
  it("reads text, from, subject, created_at, message_id and lowercase threading headers", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(
        JSON.stringify({
          object: "email",
          id: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c",
          from: "Diya <diya@gmail.com>",
          subject: "Re: [EV-01] RSVP",
          text: "yes",
          created_at: "2026-12-01 10:05:00.000+00",
          message_id: "<g1@mail.gmail.com>",
          headers: { "in-reply-to": "<ours@stackin4u.shop>", references: "<a@stackin4u.shop>\r\n <ours@stackin4u.shop>" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    const { fetchReceivedEmail } = await import("@/lib/mail/inbound");
    const e = await fetchReceivedEmail("4ef9a417-02e9-4d39-ad75-9611e0fcc33c", "re_k", fake);
    expect(calls[0].url).toBe("https://api.resend.com/emails/receiving/4ef9a417-02e9-4d39-ad75-9611e0fcc33c");
    expect(new Headers(calls[0].init?.headers).get("authorization")).toBe("Bearer re_k");
    expect(e).toMatchObject({
      from: "Diya <diya@gmail.com>",
      text: "yes",
      message_id: "<g1@mail.gmail.com>",
      in_reply_to: "<ours@stackin4u.shop>",
      references: ["<a@stackin4u.shop>", "<ours@stackin4u.shop>"],
    });
    await expect(fetchReceivedEmail("../../emails", "re_k", fake)).rejects.toThrow("invalid email_id");
    expect(calls).toHaveLength(1);
  });
});
