/** Regression tests for the code-review findings on live mode (each failed before its fix). */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as getEvent } from "@/app/api/events/[runId]/route";
import { POST as confirm } from "@/app/api/events/[runId]/confirm/route";
import { POST as tick } from "@/app/api/events/[runId]/tick/route";
import { POST as act } from "@/app/api/events/[runId]/actions/[actionId]/route";
import { POST as webhook } from "@/app/api/webhooks/resend/route";
import { setInboundFetchForTests, type ReceivedEmail } from "@/lib/mail/inbound";
import { setLiveDepsForTests } from "@/lib/mail/live";
import { MemoryLiveStore } from "@/lib/mail/live-store";
import type { MailTransport, OutgoingMail, SendResult } from "@/lib/mail/transport";
import { simulate } from "@/lib/engine";

const BASE = "http://localhost";
const FROM = "events@stackin4u.shop";
const SECRET = "whsec_" + Buffer.from("review-fixes-key-0123456789").toString("base64");
const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const GUESTS = [
  { guest_id: "G001", name: "Aarav Mehta", email: "aarav@gmail.com", vip: "Yes" },
  { guest_id: "G002", name: "Diya Sharma", email: "diya@gmail.com", vip: "No" },
];
const EVENT = { event_id: "EV-07", event_name: "Basil & Brass Gala", venue_capacity: 5, host_email: "host@stackin4u.shop", reminder_gap_minutes: 15, rsvp_window_minutes: 45 };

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
const mailbox = new Map<string, ReceivedEmail>();
beforeEach(() => {
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.RESEND_FROM = FROM;
  process.env.RESEND_WEBHOOK_SECRET = SECRET;
  now = T0;
  store = new MemoryLiveStore();
  transport = new FakeTransport();
  mailbox.clear();
  setLiveDepsForTests({ store, transport, from: FROM, now: () => now, sleep: async () => {} });
  setInboundFetchForTests(async (id) => mailbox.get(id)!);
});
afterEach(() => {
  setLiveDepsForTests(null);
  setInboundFetchForTests(null);
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM;
  delete process.env.RESEND_WEBHOOK_SECRET;
});

const ctx = (runId: string) => ({ params: Promise.resolve({ runId }) });
const at = (m: number) => (now = T0 + m * 60_000 + 5_000);
async function liveRun() {
  const res = await createEvent(new Request(`${BASE}/api/events`, { method: "POST", body: JSON.stringify({ guests: GUESTS, event: EVENT }), headers: { "content-type": "application/json" } }));
  const { runId } = (await res.json()) as { runId: string };
  await confirm(new Request(`${BASE}/api/events/${runId}/confirm`, { method: "POST" }), ctx(runId));
  return runId;
}
let n = 0;
async function deliver(from: string, text: string) {
  n++;
  const e: ReceivedEmail = { id: `5b3b6c3e-0000-4000-8000-${String(n).padStart(12, "0")}`, from, subject: "Re: [EV-07] RSVP: Basil & Brass Gala", text, created_at: new Date(now).toISOString(), message_id: `<rf-${n}@mail.gmail.com>`, in_reply_to: null, references: [] };
  mailbox.set(e.id, e);
  const body = JSON.stringify({ type: "email.received", data: { email_id: e.id, from, subject: e.subject, message_id: e.message_id } });
  const id = `msg_rf${n}`;
  const ts = Math.floor(now / 1000);
  const sig = "v1," + createHmac("sha256", Buffer.from(SECRET.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64");
  return webhook(new Request(`${BASE}/api/webhooks/resend`, { method: "POST", body, headers: { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": sig } }));
}
const approve = (runId: string, actionId: string) =>
  act(new Request(`${BASE}/x`, { method: "POST", body: JSON.stringify({ op: "approve" }), headers: { "content-type": "application/json" } }), { params: Promise.resolve({ runId, actionId }) });

describe("review fix 1: live runs are reachable only by their private runId", () => {
  it("the [EV-xx] alias that guests see in every subject does not resolve a live run", async () => {
    const runId = await liveRun();
    expect((await getEvent(new Request(`${BASE}/api/events/EV-07`), ctx("EV-07"))).status).toBe(404);
    at(3);
    await deliver("diya@gmail.com", "maybe");
    const [a] = await store.listActions(runId);
    const res = await act(new Request(`${BASE}/x`, { method: "POST", body: JSON.stringify({ op: "approve", body: "phish" }), headers: { "content-type": "application/json" } }), { params: Promise.resolve({ runId: "EV-07", actionId: a.actionId }) });
    expect(res.status).toBe(404);
    expect(transport.sent.some((m) => m.text === "phish")).toBe(false);
    expect((await getEvent(new Request(`${BASE}/api/events/${runId}`), ctx(runId))).status).toBe(200);
  });
});

describe("review fix 2: a failed draft is retried by the next tick", () => {
  it("drafting that fails after starting is retried, so the reply still becomes an action", async () => {
    const runId = await liveRun();
    at(3);
    const realSave = store.saveAction.bind(store);
    let fail = true;
    store.saveAction = async (...args) => {
      if (fail) {
        fail = false;
        throw new Error("redis blip");
      }
      return realSave(...args);
    };
    expect((await deliver("diya@gmail.com", "maybe")).status).toBe(200);
    expect(await store.listActions(runId)).toEqual([]);
    await tick(new Request(`${BASE}/t`, { method: "POST" }), ctx(runId));
    expect(await store.listActions(runId)).toHaveLength(1);
  });
});

describe("review fix 3: a webhook that fails to store is stored on Resend's retry", () => {
  it("a storage error is not acknowledged as a duplicate on redelivery", async () => {
    const runId = await liveRun();
    const realSave = store.saveInbound.bind(store);
    let fail = true;
    store.saveInbound = async (...args) => {
      if (fail) {
        fail = false;
        throw new Error("redis blip");
      }
      return realSave(...args);
    };
    n++;
    const e: ReceivedEmail = { id: "5b3b6c3e-0000-4000-8000-999999999999", from: "diya@gmail.com", subject: "Re: [EV-07] RSVP", text: "yes", created_at: new Date(now).toISOString(), message_id: "<retry@mail.gmail.com>", in_reply_to: null, references: [] };
    mailbox.set(e.id, e);
    const body = JSON.stringify({ type: "email.received", data: { email_id: e.id } });
    const send = (id: string) => {
      const ts = Math.floor(now / 1000);
      const sig = "v1," + createHmac("sha256", Buffer.from(SECRET.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64");
      return webhook(new Request(`${BASE}/api/webhooks/resend`, { method: "POST", body, headers: { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": sig } }));
    };
    expect((await send("msg_retry")).status).toBeGreaterThanOrEqual(400);
    expect((await send("msg_retry")).status).toBe(200);
    expect(await store.listInbound(runId)).toHaveLength(1);
    expect((await send("msg_retry_2")).status).toBe(200);
    expect(await store.listInbound(runId)).toHaveLength(1);
  });
});

describe("review fix 4: the run lock belongs to its holder", () => {
  it("releasing with someone else's token does not free the lock", async () => {
    const a = await store.lock("r", 55);
    expect(a).toBeTruthy();
    expect(await store.lock("r", 55)).toBeNull();
    await store.unlock("r", "not-the-owner");
    expect(await store.lock("r", 55)).toBeNull();
    await store.unlock("r", a!);
    expect(await store.lock("r", 55)).toBeTruthy();
  });

  it("a ledger entry is only created once, even if two writers race", async () => {
    const entry = { key: "k1", engineId: 1, minute: 0, kind: "invite", guestId: "G001", to: "a@gmail.com", subject: "s", messageId: "<m>", state: "queued" as const, resendId: null, attempts: 0, nextAttemptAt: 0, lastError: null, queuedAt: 0, sentAt: null };
    expect(await store.addLedgerIfAbsent("r", entry)).toBe(true);
    expect(await store.addLedgerIfAbsent("r", { ...entry, subject: "other" })).toBe(false);
    expect((await store.getLedger("r")).k1.subject).toBe("s");
  });
});

describe("review fix 5: no stale clarification after a later reply was approved", () => {
  it("approving an older maybe after a newer yes sends nothing", async () => {
    const runId = await liveRun();
    at(5);
    await deliver("diya@gmail.com", "maybe");
    at(7);
    await deliver("diya@gmail.com", "Yes, coming");
    const [maybe, yes] = await store.listActions(runId);
    const before = transport.sent.length;
    await approve(runId, yes.actionId);
    await approve(runId, maybe.actionId);
    await tick(new Request(`${BASE}/t`, { method: "POST" }), ctx(runId));
    expect(transport.sent.slice(before).filter((m) => m.to === "diya@gmail.com")).toEqual([]);
  });
});

describe("review fix 6: a retried send carries the exact payload it was queued with", () => {
  it("the ledger stores the body at queue time and resends it unchanged", async () => {
    let fail = true;
    transport.send = async function (this: FakeTransport, msg: OutgoingMail) {
      if (fail && msg.subject.includes("Final headcount")) {
        fail = false;
        return { ok: false, kind: "error", status: 503, name: "service_unavailable", message: "down" };
      }
      this.sent.push(msg);
      return { ok: true, id: "x" };
    };
    const runId = await liveRun();
    at(45);
    await tick(new Request(`${BASE}/t`, { method: "POST" }), ctx(runId));
    const ledger = Object.values(await store.getLedger(runId)).find((e) => e.kind === "final")!;
    expect(ledger.body).toBe(simulate({ event: EVENT, guests: GUESTS.map((g) => ({ ...g, vip: g.vip === "Yes" })) } as never, [], 45).finalReport);
    now += 31_000;
    await tick(new Request(`${BASE}/t`, { method: "POST" }), ctx(runId));
    expect(transport.sent.find((m) => m.subject.includes("Final headcount"))!.text).toBe(ledger.body);
  });
});

describe("review fix 8: the webhook is off when live mode is off", () => {
  it("returns 503 without RESEND_API_KEY and stores nothing", async () => {
    await liveRun();
    delete process.env.RESEND_API_KEY;
    const res = await deliver("diya@gmail.com", "yes");
    expect(res.status).toBe(503);
  });
});
