/** Resend delivery events (email.sent / delivered / bounced / delivery_delayed) update each email's status. */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as getEvent } from "@/app/api/events/[runId]/route";
import { POST as confirm } from "@/app/api/events/[runId]/confirm/route";
import { POST as webhook } from "@/app/api/webhooks/resend/route";
import { setInboundFetchForTests, type ReceivedEmail } from "@/lib/mail/inbound";
import { setLiveDepsForTests, type LiveStatus } from "@/lib/mail/live";
import { MemoryLiveStore } from "@/lib/mail/live-store";
import type { MailTransport, OutgoingMail, SendResult } from "@/lib/mail/transport";
import type { Email } from "@/lib/types";

const BASE = "http://localhost";
const FROM = "events@stackin4u.shop";
const SECRET = "whsec_" + Buffer.from("delivery-events-key-0123456789").toString("base64");
const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const ctx = (runId: string) => ({ params: Promise.resolve({ runId }) });
const GUESTS = [
  { guest_id: "G001", name: "Aarav Mehta", email: "aarav@gmail.com", vip: "Yes" },
  { guest_id: "G002", name: "Diya Sharma", email: "diya@gmail.com", vip: "No" },
  { guest_id: "G003", name: "Kabir Rao", email: "kabir@gmail.com", vip: "No" },
  { guest_id: "G004", name: "Meera Nair", email: "meera@gmail.com", vip: "No" },
];
const EVENT = { event_id: "EV-55", event_name: "Delivery Test", venue_capacity: 9, host_email: "host@stackin4u.shop", reminder_gap_minutes: 15, rsvp_window_minutes: 45 };

class FakeTransport implements MailTransport {
  sent: OutgoingMail[] = [];
  async send(msg: OutgoingMail): Promise<SendResult> {
    this.sent.push(msg);
    return { ok: true, id: `re-${msg.to.split("@")[0]}` };
  }
}
let store: MemoryLiveStore;
let now = T0;
const mailbox = new Map<string, ReceivedEmail>();
beforeEach(() => {
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.RESEND_FROM = FROM;
  process.env.RESEND_WEBHOOK_SECRET = SECRET;
  now = T0;
  store = new MemoryLiveStore();
  mailbox.clear();
  setLiveDepsForTests({ store, transport: new FakeTransport(), from: FROM, now: () => now, sleep: async () => {} });
  setInboundFetchForTests(async (id) => mailbox.get(id)!);
});
afterEach(() => {
  setLiveDepsForTests(null);
  setInboundFetchForTests(null);
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM;
  delete process.env.RESEND_WEBHOOK_SECRET;
});

let n = 0;
function signed(payload: object, svixId = `msg_d${++n}`) {
  const body = JSON.stringify(payload);
  const ts = Math.floor(now / 1000);
  const sig = "v1," + createHmac("sha256", Buffer.from(SECRET.slice(6), "base64")).update(`${svixId}.${ts}.${body}`).digest("base64");
  return webhook(new Request(`${BASE}/api/webhooks/resend`, { method: "POST", body, headers: { "svix-id": svixId, "svix-timestamp": String(ts), "svix-signature": sig } }));
}
const event = (type: string, emailId: string, extra: object = {}, at = new Date(now).toISOString()) =>
  signed({ type, created_at: at, data: { email_id: emailId, created_at: at, to: ["x@gmail.com"], subject: "s", ...extra } });

async function liveRun() {
  const res = await createEvent(new Request(`${BASE}/api/events`, { method: "POST", body: JSON.stringify({ guests: GUESTS, event: EVENT }), headers: { "content-type": "application/json" } }));
  const { runId } = (await res.json()) as { runId: string };
  await confirm(new Request(`${BASE}/api/events/${runId}/confirm`, { method: "POST" }), ctx(runId));
  return runId;
}
async function state(runId: string) {
  return (await (await getEvent(new Request(`${BASE}/api/events/${runId}`), ctx(runId))).json()) as { outbox: Email[]; live: LiveStatus };
}
const inviteStatus = (s: { outbox: Email[]; live: LiveStatus }, guestId: string) =>
  s.live.delivery[s.outbox.find((e) => e.kind === "invite" && e.guest_id === guestId)!.id];

describe("delivery status webhooks", () => {
  it("queued -> sent (with the Resend id) -> delivered / bounced / delayed, matched by Resend email id", async () => {
    const runId = await liveRun();
    let s = await state(runId);
    expect(inviteStatus(s, "G001")).toMatchObject({ status: "sent", resendId: "re-aarav" });

    expect((await event("email.sent", "re-aarav")).status).toBe(200);
    expect((await event("email.delivered", "re-aarav")).status).toBe(200);
    expect((await event("email.bounced", "re-diya", { bounce: { message: "Mailbox does not exist", type: "Permanent", subType: "General" } })).status).toBe(200);
    expect((await event("email.delivery_delayed", "re-kabir")).status).toBe(200);

    s = await state(runId);
    expect(inviteStatus(s, "G001")).toMatchObject({ status: "delivered" });
    expect(inviteStatus(s, "G002")).toMatchObject({ status: "bounced", bounceReason: "Permanent: Mailbox does not exist" });
    expect(inviteStatus(s, "G003")).toMatchObject({ status: "delayed" });
    expect(inviteStatus(s, "G004")).toMatchObject({ status: "sent" });
    expect(inviteStatus(s, "G001").statusAt).toBeTruthy();
    expect(s.live.counts).toEqual({ sent: 4, delivered: 1, bounced: 1 });
  });

  it("a bounced invite flags the guest so the host can fix the address", async () => {
    const runId = await liveRun();
    await event("email.bounced", "re-meera", { bounce: { message: "No such user", type: "Permanent" } });
    expect((await state(runId)).live.bounced).toEqual(["G004"]);
  });

  it("never downgrades: a late email.sent or email.delivery_delayed does not undo delivered", async () => {
    const runId = await liveRun();
    await event("email.delivered", "re-aarav");
    await event("email.sent", "re-aarav");
    await event("email.delivery_delayed", "re-aarav");
    expect(inviteStatus(await state(runId), "G001")).toMatchObject({ status: "delivered" });
    await event("email.delivery_delayed", "re-kabir");
    await event("email.delivered", "re-kabir");
    expect(inviteStatus(await state(runId), "G003")).toMatchObject({ status: "delivered" });
  });

  it("an unknown Resend id is acknowledged and changes nothing; a redelivered event is applied once", async () => {
    const runId = await liveRun();
    const res = await event("email.delivered", "re-unknown");
    expect(res.status).toBe(200);
    expect((await res.json()) as object).toMatchObject({ ignored: "unknown email id" });
    const first = await signed({ type: "email.bounced", data: { email_id: "re-diya", bounce: { message: "x", type: "Permanent" } } }, "msg_same");
    const again = await signed({ type: "email.bounced", data: { email_id: "re-diya", bounce: { message: "x", type: "Permanent" } } }, "msg_same");
    expect([first.status, again.status]).toEqual([200, 200]);
    expect((await again.json()) as object).toMatchObject({ duplicate: "svix-id" });
    expect((await state(runId)).live.counts.bounced).toBe(1);
  });

  it("an unsigned delivery event is 401 and changes nothing", async () => {
    const runId = await liveRun();
    const res = await webhook(new Request(`${BASE}/api/webhooks/resend`, { method: "POST", body: JSON.stringify({ type: "email.bounced", data: { email_id: "re-aarav" } }) }));
    expect(res.status).toBe(401);
    expect(inviteStatus(await state(runId), "G001")).toMatchObject({ status: "sent" });
  });
});

describe("inbound replies record how they were mapped", () => {
  it("stores the mapping method for the debug block", async () => {
    const runId = await liveRun();
    const s = await state(runId);
    const inviteId = s.live.delivery[s.outbox.find((e) => e.guest_id === "G001")!.id].messageId;
    const deliver = (over: Partial<ReceivedEmail>) => {
      const e: ReceivedEmail = { id: `6b3b6c3e-0000-4000-8000-${String(++n).padStart(12, "0")}`, from: "aarav@gmail.com", subject: "Re: [EV-55] RSVP", text: "yes", created_at: new Date(now).toISOString(), message_id: `<m${n}@gmail.com>`, in_reply_to: null, references: [], ...over };
      mailbox.set(e.id, e);
      return signed({ type: "email.received", data: { email_id: e.id } });
    };
    await deliver({ in_reply_to: inviteId });
    await deliver({ from: "diya@gmail.com" });
    await deliver({ from: "nobody@gmail.com", subject: "hello" });
    expect((await store.listInbound(runId)).map((r) => r.mappedBy)).toEqual(["in-reply-to", "subject+sender"]);
    expect((await store.listInbound("unmatched")).map((r) => r.mappedBy)).toEqual(["unmatched"]);
  });
});

describe("Resend replaces our Message-ID (seen in production)", () => {
  it("indexes the real Message-ID from delivery events, even redelivered ones, so a reply's In-Reply-To maps to the guest", async () => {
    const runId = await liveRun();
    const sesId = "<010601a2315c5b5b-8ac26287-fef7-45f3-b082-52001472d56d-000000@ap-northeast-1.amazonses.com>";
    await signed({ type: "email.delivered", data: { email_id: "re-diya", message_id: sesId } }, "msg_same_twice");
    // A replay keeps the same svix-id: the status update is deduped but indexing is idempotent and still applies.
    await signed({ type: "email.sent", data: { email_id: "re-kabir", message_id: "<kabir-ses@amazonses.com>" } }, "msg_same_twice");
    const e: ReceivedEmail = {
      id: "6b3b6c3e-0000-4000-8000-999999990001",
      from: "someone.else@gmail.com",
      subject: "Re: [EV-55] RSVP: Delivery Test",
      text: "maybe",
      created_at: new Date(now).toISOString(),
      message_id: "<reply-ses@mail.gmail.com>",
      in_reply_to: sesId,
      references: [sesId],
    };
    mailbox.set(e.id, e);
    await signed({ type: "email.received", data: { email_id: e.id } });
    expect((await store.listInbound(runId)).map((r) => [r.guestId, r.mappedBy])).toEqual([["G002", "in-reply-to"]]);
    expect(await store.lookupMessage("<kabir-ses@amazonses.com>")).toEqual({ runId, guestId: "G003" });
    const s = await state(runId);
    expect(inviteStatus(s, "G002")).toMatchObject({ providerMessageId: sesId });
  });

  it("an approved follow-up threads with the real Message-IDs in References", async () => {
    const { POST: act } = await import("@/app/api/events/[runId]/actions/[actionId]/route");
    const sent: OutgoingMail[] = [];
    const t = new FakeTransport();
    const origSend = t.send.bind(t);
    t.send = async (m) => (sent.push(m), origSend(m));
    setLiveDepsForTests({ store, transport: t, from: FROM, now: () => now, sleep: async () => {} });
    const runId = await liveRun();
    const sesId = "<diya-ses@amazonses.com>";
    await signed({ type: "email.delivered", data: { email_id: "re-diya", message_id: sesId } });
    const e: ReceivedEmail = {
      id: "6b3b6c3e-0000-4000-8000-999999990002",
      from: "diya@gmail.com",
      subject: "Re: [EV-55] RSVP: Delivery Test",
      text: "maybe",
      created_at: new Date(now).toISOString(),
      message_id: "<diya-reply@mail.gmail.com>",
      in_reply_to: sesId,
      references: [sesId],
    };
    mailbox.set(e.id, e);
    await signed({ type: "email.received", data: { email_id: e.id } });
    const [a] = await store.listActions(runId);
    await act(new Request(`${BASE}/x`, { method: "POST", body: JSON.stringify({ op: "approve" }), headers: { "content-type": "application/json" } }), { params: Promise.resolve({ runId, actionId: a.actionId }) });
    const followUp = sent.at(-1)!;
    expect(followUp.inReplyTo).toBe("<diya-reply@mail.gmail.com>");
    expect(followUp.references).toEqual([sesId, "<diya-reply@mail.gmail.com>"]);
  });
});
