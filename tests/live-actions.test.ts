import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as getEvent } from "@/app/api/events/[runId]/route";
import { POST as confirm } from "@/app/api/events/[runId]/confirm/route";
import { POST as tick } from "@/app/api/events/[runId]/tick/route";
import { POST as postReply } from "@/app/api/events/[runId]/replies/route";
import { POST as webhook } from "@/app/api/webhooks/resend/route";
import { setInboundFetchForTests, type ReceivedEmail } from "@/lib/mail/inbound";
import { setLiveDepsForTests, type LiveStatus } from "@/lib/mail/live";
import { MemoryLiveStore } from "@/lib/mail/live-store";
import type { MailTransport, OutgoingMail, SendResult } from "@/lib/mail/transport";
import { clarificationBody } from "@/lib/strings";
import type { Email, GuestView } from "@/lib/types";

const BASE = "http://localhost";
const ctx = (runId: string) => ({ params: Promise.resolve({ runId }) });
const FROM = "events@stackin4u.shop";
const SECRET = "whsec_" + Buffer.from("actions-test-key-0123456789").toString("base64");
const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);

const GUESTS = [
  { guest_id: "G001", name: "Aarav Mehta", email: "aarav@gmail.com", vip: "Yes" },
  { guest_id: "G002", name: "Diya Sharma", email: "diya@gmail.com", vip: "No" },
  { guest_id: "G003", name: "Kabir Rao", email: "kabir@gmail.com", vip: "No" },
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

const at = (minute: number) => (now = T0 + minute * 60_000 + 5_000);

let n = 0;
async function replyFrom(email: string, text: string) {
  n++;
  const e: ReceivedEmail = {
    id: `9b3b6c3e-0000-4000-8000-${String(n).padStart(12, "0")}`,
    from: email,
    subject: "Re: [EV-01] RSVP: Basil & Brass Diwali Dinner",
    text,
    created_at: new Date(now).toISOString(),
    message_id: `<reply-${n}@mail.gmail.com>`,
    in_reply_to: null,
    references: [],
  };
  mailbox.set(e.id, e);
  const body = JSON.stringify({ type: "email.received", data: { email_id: e.id, from: e.from, subject: e.subject, message_id: e.message_id } });
  const id = `msg_a${n}`;
  const ts = Math.floor(now / 1000);
  const key = Buffer.from(SECRET.slice(6), "base64");
  const sig = "v1," + createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
  const res = await webhook(
    new Request(`${BASE}/api/webhooks/resend`, { method: "POST", body, headers: { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": sig } }),
  );
  expect(res.status).toBe(200);
}

async function liveRun() {
  const res = await createEvent(
    new Request(`${BASE}/api/events`, { method: "POST", body: JSON.stringify({ guests: GUESTS, event: EVENT }), headers: { "content-type": "application/json" } }),
  );
  const { runId } = (await res.json()) as { runId: string };
  await confirm(new Request(`${BASE}/api/events/${runId}/confirm`, { method: "POST" }), ctx(runId));
  return runId;
}
async function state(runId: string) {
  return (await (await getEvent(new Request(`${BASE}/api/events/${runId}`), ctx(runId))).json()) as {
    guests: GuestView[];
    outbox: Email[];
    live: LiveStatus;
  };
}
const guest = (s: { guests: GuestView[] }, id: string) => s.guests.find((g) => g.id === id)!;
const pending = async (runId: string) => (await store.listActions(runId)).filter((a) => a.state === "pending");

describe("draft actions from inbound replies", () => {
  it("a first maybe drafts exactly the engine's clarification and sends nothing", async () => {
    const runId = await liveRun();
    const sentBefore = transport.sent.length;
    at(3);
    await replyFrom("diya@gmail.com", "maybe, let me check");
    const [a] = await pending(runId);
    expect(a).toMatchObject({
      guestId: "G002",
      parsed: { intent: "maybe", plus_ones: 0, dietary: [] },
      proposedStatus: "CLARIFYING",
      state: "pending",
      draftEmail: { kind: "clarification", body: clarificationBody("Diya Sharma", "Basil & Brass Diwali Dinner") },
    });
    await tick(new Request(`${BASE}/api/events/${runId}/tick`, { method: "POST" }), ctx(runId));
    expect(transport.sent.length).toBe(sentBefore);
    expect(guest(await state(runId), "G002").status).toBe("INVITED"); // no status change before approval
  });

  it("a second maybe drafts no second clarification", async () => {
    const runId = await liveRun();
    at(3);
    await replyFrom("diya@gmail.com", "maybe");
    at(6);
    await replyFrom("diya@gmail.com", "hmm not sure yet");
    const actions = await pending(runId);
    expect(actions).toHaveLength(2);
    expect(actions[0].draftEmail?.kind).toBe("clarification");
    expect(actions[1]).toMatchObject({ draftEmail: null, proposedStatus: "UNRESOLVED" });
  });

  it.each([
    ["Sorry, can't make it", "declined", "DECLINED"],
    ["please stop emailing me", "stop", "STOPPED"],
    ["Yes, coming with my wife, she's vegan", "attending", "YES"],
  ])("%s drafts no email (intent %s, proposed %s)", async (text, intent, proposed) => {
    const runId = await liveRun();
    at(4);
    await replyFrom("kabir@gmail.com", text);
    const [a] = await pending(runId);
    expect(a).toMatchObject({ guestId: "G003", parsed: { intent }, proposedStatus: proposed, draftEmail: null });
  });

  it("an unmatched reply gets no action", async () => {
    const runId = await liveRun();
    await replyFrom("stranger@gmail.com", "yes");
    expect(await store.listActions(runId)).toEqual([]);
    expect(await store.listInbound("unmatched")).toHaveLength(1);
  });

  it("the tick drafts an action for any stored reply that does not have one yet", async () => {
    const runId = await liveRun();
    at(5);
    await store.saveInbound(runId, {
      id: "r-manual",
      runId,
      guestId: "G001",
      from: "aarav@gmail.com",
      subject: "Re: [EV-01] RSVP",
      text: "Sorry, can't come",
      received_at: new Date(now).toISOString(),
      message_id: "<m@x>",
      in_reply_to: null,
      references: [],
      unread: true,
      email_id: "e1",
    });
    await tick(new Request(`${BASE}/api/events/${runId}/tick`, { method: "POST" }), ctx(runId));
    await tick(new Request(`${BASE}/api/events/${runId}/tick`, { method: "POST" }), ctx(runId));
    expect(await store.listActions(runId)).toEqual([expect.objectContaining({ replyId: "r-manual", proposedStatus: "DECLINED" })]);
  });
});

describe("reminder rule in live mode", () => {
  it("any stored reply, approved or not, stops that guest's reminders", async () => {
    const runId = await liveRun();
    at(4);
    await replyFrom("diya@gmail.com", "maybe"); // pending, not approved
    at(15);
    await tick(new Request(`${BASE}/api/events/${runId}/tick`, { method: "POST" }), ctx(runId));
    const reminders = transport.sent.filter((m) => m.subject.includes("Reminder 1")).map((m) => m.to);
    expect(reminders).toEqual(["aarav@gmail.com", "kabir@gmail.com"]);
    const s = await state(runId);
    const diyaReminder = s.outbox.find((e) => e.kind === "reminder" && e.guest_id === "G002")!;
    expect(s.live.delivery[diyaReminder.id]).toMatchObject({ state: "skipped_replied", note: "not sent (guest already replied)", status: "not sent (guest already replied)", resendId: null });
  });

  it("a reply the host types in (e.g. a phone RSVP) is host-approved: it commits directly with no action", async () => {
    const runId = await liveRun();
    at(4);
    const res = await postReply(
      new Request(`${BASE}/api/events/${runId}/replies`, { method: "POST", body: JSON.stringify({ guest_id: "G001", text: "yes" }), headers: { "content-type": "application/json" } }),
      ctx(runId),
    );
    expect(res.status).toBe(200);
    expect(guest(await state(runId), "G001").status).toBe("YES");
    expect(await store.listActions(runId)).toEqual([]);
  });
});
