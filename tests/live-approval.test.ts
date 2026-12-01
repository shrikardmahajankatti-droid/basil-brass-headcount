import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as getEvent } from "@/app/api/events/[runId]/route";
import { POST as confirm } from "@/app/api/events/[runId]/confirm/route";
import { POST as tick } from "@/app/api/events/[runId]/tick/route";
import { POST as act } from "@/app/api/events/[runId]/actions/[actionId]/route";
import { POST as webhook } from "@/app/api/webhooks/resend/route";
import { setInboundFetchForTests, type ReceivedEmail } from "@/lib/mail/inbound";
import { setLiveDepsForTests, type LiveStatus } from "@/lib/mail/live";
import { MemoryLiveStore } from "@/lib/mail/live-store";
import type { MailTransport, OutgoingMail, SendResult } from "@/lib/mail/transport";
import { clarificationBody } from "@/lib/strings";
import type { GuestView, ReplyLogEntry } from "@/lib/types";

const BASE = "http://localhost";
const FROM = "events@stackin4u.shop";
const SECRET = "whsec_" + Buffer.from("approval-test-key-0123456789").toString("base64");
const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const EVENT_NAME = "Basil & Brass Diwali Dinner";

const GUESTS = [
  { guest_id: "G001", name: "Aarav Mehta", email: "aarav@gmail.com", vip: "Yes" },
  { guest_id: "G002", name: "Diya Sharma", email: "diya@gmail.com", vip: "No" },
  { guest_id: "G003", name: "Kabir Rao", email: "kabir@gmail.com", vip: "No" },
  { guest_id: "G004", name: "Meera Nair", email: "meera@gmail.com", vip: "Yes" },
];
const EVENT = {
  event_id: "EV-01",
  event_name: EVENT_NAME,
  venue_capacity: 2,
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
  delete process.env.PENDING_AT_CLOSE;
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
  delete process.env.PENDING_AT_CLOSE;
});

const at = (minute: number) => (now = T0 + minute * 60_000 + 5_000);
const ctx = (runId: string) => ({ params: Promise.resolve({ runId }) });
const actCtx = (runId: string, actionId: string) => ({ params: Promise.resolve({ runId, actionId }) });

let n = 0;
async function replyFrom(email: string, text: string, subject = `Re: [EV-01] RSVP: ${EVENT_NAME}`, inReplyTo: string | null = null) {
  n++;
  const e: ReceivedEmail = {
    id: `7b3b6c3e-0000-4000-8000-${String(n).padStart(12, "0")}`,
    from: email,
    subject,
    text,
    created_at: new Date(now).toISOString(),
    message_id: `<reply-${n}@mail.gmail.com>`,
    in_reply_to: inReplyTo,
    references: inReplyTo ? [inReplyTo] : [],
  };
  mailbox.set(e.id, e);
  const body = JSON.stringify({ type: "email.received", data: { email_id: e.id, from: e.from, subject: e.subject, message_id: e.message_id } });
  const id = `msg_p${n}`;
  const ts = Math.floor(now / 1000);
  const sig = "v1," + createHmac("sha256", Buffer.from(SECRET.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64");
  const res = await webhook(
    new Request(`${BASE}/api/webhooks/resend`, { method: "POST", body, headers: { "svix-id": id, "svix-timestamp": String(ts), "svix-signature": sig } }),
  );
  expect(res.status).toBe(200);
  return e;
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
    status: string;
    guests: GuestView[];
    finalReport: string | null;
    replies: ReplyLogEntry[];
    live: LiveStatus;
  };
}
const runTick = (runId: string) => tick(new Request(`${BASE}/api/events/${runId}/tick`, { method: "POST" }), ctx(runId));
const send = (runId: string, actionId: string, body: unknown) =>
  act(new Request(`${BASE}/api/events/${runId}/actions/${actionId}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), actCtx(runId, actionId));
const actionFor = async (runId: string, guestId: string, i = 0) => (await store.listActions(runId)).filter((a) => a.guestId === guestId)[i];
const guest = (s: { guests: GuestView[] }, id: string) => s.guests.find((g) => g.id === id)!;
const inviteTo = (to: string) => transport.sent.find((m) => m.to === to && m.subject.startsWith("[EV-01] RSVP"))!;

describe("approve", () => {
  it("sends the drafted clarification in the same thread", async () => {
    const runId = await liveRun();
    const invite = inviteTo("diya@gmail.com");
    at(3);
    const reply = await replyFrom("diya@gmail.com", "maybe, let me check", `Re: [EV-01] RSVP: ${EVENT_NAME}`, invite.messageId);
    const a = await actionFor(runId, "G002");
    const before = transport.sent.length;

    at(10);
    const res = await send(runId, a.actionId, { op: "approve" });
    expect(res.status).toBe(200);
    const sent = transport.sent.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: "diya@gmail.com",
      subject: `Re: [EV-01] RSVP: ${EVENT_NAME}`,
      text: clarificationBody("Diya Sharma", EVENT_NAME),
      inReplyTo: reply.message_id,
      references: [invite.messageId, reply.message_id],
    });
    expect(sent[0].messageId).not.toBe(invite.messageId);
    expect(await store.getThread(runId, "G002")).toEqual([invite.messageId, reply.message_id, sent[0].messageId]);
    expect(guest(await state(runId), "G002").status).toBe("CLARIFYING");
    expect((await actionFor(runId, "G002")).state).toBe("approved");

    await runTick(runId); // the engine's own clarification is the same ledger entry: never sent twice
    expect(transport.sent.filter((m) => m.to === "diya@gmail.com" && m.text.includes("couldn't tell"))).toHaveLength(1);
  });

  it("never produces Re: Re:, and keeps the [EV-xx] tag", async () => {
    const runId = await liveRun();
    at(3);
    await replyFrom("diya@gmail.com", "maybe", `RE: Re: Fwd: [EV-01] RSVP: ${EVENT_NAME}`);
    await send(runId, (await actionFor(runId, "G002")).actionId, { op: "approve" });
    expect(transport.sent.at(-1)!.subject).toBe(`Re: [EV-01] RSVP: ${EVENT_NAME}`);

    // The guest rewrote the subject but replied in our thread.
    await replyFrom("kabir@gmail.com", "not sure", "Re: can I bring my dog?", inviteTo("kabir@gmail.com").messageId);
    await send(runId, (await actionFor(runId, "G003")).actionId, { op: "approve" });
    expect(transport.sent.at(-1)!.subject).toBe("Re: [EV-01] can I bring my dog?");
  });

  it("threads under the guest's latest reply with every Message-ID oldest first", async () => {
    const runId = await liveRun();
    const invite = inviteTo("kabir@gmail.com");
    at(2);
    const first = await replyFrom("kabir@gmail.com", "hmm", `Re: [EV-01] RSVP: ${EVENT_NAME}`, invite.messageId);
    at(4);
    const second = await replyFrom("kabir@gmail.com", "will confirm soon", `Re: [EV-01] RSVP: ${EVENT_NAME}`, first.message_id);
    await send(runId, (await actionFor(runId, "G003", 0)).actionId, { op: "approve" });
    const last = transport.sent.at(-1)!;
    expect(last.inReplyTo).toBe(second.message_id);
    expect(last.references).toEqual([invite.messageId, first.message_id, second.message_id]);
  });

  it("commits at the reply's received minute, so seat order follows reply time, not approval time", async () => {
    const runId = await liveRun();
    at(3);
    await replyFrom("kabir@gmail.com", "Yes, coming with my wife"); // party 2, replied first
    at(5);
    await replyFrom("diya@gmail.com", "Yes, coming with my sister"); // party 2, replied second
    at(20);
    await send(runId, (await actionFor(runId, "G002")).actionId, { op: "approve" }); // approved first
    at(21);
    await send(runId, (await actionFor(runId, "G003")).actionId, { op: "approve" });
    const s0 = await state(runId);
    expect(s0.replies.map((r) => [r.guest_id, r.at_minute])).toEqual([["G003", 3], ["G002", 5]]);
    at(45);
    await runTick(runId);
    const s = await state(runId);
    expect(guest(s, "G003").status).toBe("ATTENDING");
    expect(guest(s, "G002").status).toBe("WAITLISTED");
  });

  it("is idempotent: a double click sends once", async () => {
    const runId = await liveRun();
    at(3);
    await replyFrom("diya@gmail.com", "maybe");
    const { actionId } = await actionFor(runId, "G002");
    const before = transport.sent.length;
    const results = await Promise.all([send(runId, actionId, { op: "approve" }), send(runId, actionId, { op: "approve" })]);
    await send(runId, actionId, { op: "approve" });
    expect(results.map((r) => r.status).sort()).toEqual([200, 200]);
    expect(transport.sent.length - before).toBe(1);
    expect((await state(runId)).replies.filter((r) => r.guest_id === "G002")).toHaveLength(1);
  });
});

describe("edit then approve", () => {
  it("sends the edited body with the locked subject", async () => {
    const runId = await liveRun();
    at(3);
    await replyFrom("diya@gmail.com", "maybe");
    const { actionId } = await actionFor(runId, "G002");
    const locked = await send(runId, actionId, { op: "approve", subject: "Something else" });
    expect(locked.status).toBe(400);
    await send(runId, actionId, { op: "approve", body: "Hi Diya, are you coming? Just a yes or no is fine." });
    expect(transport.sent.at(-1)).toMatchObject({ subject: `Re: [EV-01] RSVP: ${EVENT_NAME}`, text: "Hi Diya, are you coming? Just a yes or no is fine." });
  });

  it("can change the status and plus-ones; a status with no email sends nothing", async () => {
    const runId = await liveRun();
    at(3);
    await replyFrom("diya@gmail.com", "maybe, might bring someone");
    const before = transport.sent.length;
    await send(runId, (await actionFor(runId, "G002")).actionId, { op: "approve", status: "ATTENDING", plus_ones: 1 });
    expect(transport.sent.length).toBe(before);
    const g = guest(await state(runId), "G002");
    expect(g).toMatchObject({ status: "YES", party: 2 });
  });
});

describe("reject", () => {
  it("discards the action: nothing sent, nothing committed", async () => {
    const runId = await liveRun();
    at(3);
    await replyFrom("diya@gmail.com", "maybe");
    const before = transport.sent.length;
    const res = await send(runId, (await actionFor(runId, "G002")).actionId, { op: "reject" });
    expect(res.status).toBe(200);
    expect(transport.sent.length).toBe(before);
    const s = await state(runId);
    expect(guest(s, "G002").status).toBe("INVITED");
    expect(s.replies).toEqual([]);
    expect((await actionFor(runId, "G002")).state).toBe("rejected");
    expect((await send(runId, (await actionFor(runId, "G002")).actionId, { op: "approve" })).status).toBe(409);
  });
});

describe("close with pending approvals", () => {
  it("hold (default): close emails wait until no reply is pending, then exactly one Final and one ESCALATION per silent VIP", async () => {
    const runId = await liveRun();
    at(40);
    await replyFrom("aarav@gmail.com", "Yes, coming"); // VIP G001 replied, still pending at close
    at(45);
    await runTick(runId);
    let s = await state(runId);
    expect(s.status).toBe("closed");
    // Escalations go out at close; only the Final (and the pending VIP's own escalation) wait for the approval.
    expect(transport.sent.some((m) => m.subject === "[EV-01] Final headcount")).toBe(false);
    expect(transport.sent.filter((m) => m.subject.includes("ESCALATION")).map((m) => m.subject)).toEqual(["[EV-01] ESCALATION [G004]"]);
    expect(s.live.holdingFinal).toBe(1);

    at(50);
    await send(runId, (await actionFor(runId, "G001")).actionId, { op: "approve" });
    await runTick(runId);
    await runTick(runId);
    s = await state(runId);
    expect(s.live.holdingFinal).toBe(0);
    expect(transport.sent.filter((m) => m.subject === "[EV-01] Final headcount")).toHaveLength(1);
    expect(transport.sent.filter((m) => m.subject.includes("ESCALATION")).map((m) => m.subject)).toEqual(["[EV-01] ESCALATION [G004]"]);
    expect(s.finalReport).toContain("G001 | ATTENDING | 1");
  });

  it("ignore: close emails go out on time and replies left pending do not count", async () => {
    process.env.PENDING_AT_CLOSE = "ignore";
    const runId = await liveRun();
    at(40);
    await replyFrom("aarav@gmail.com", "Yes, coming");
    at(45);
    await runTick(runId);
    expect(transport.sent.filter((m) => m.subject === "[EV-01] Final headcount")).toHaveLength(1);
    expect(transport.sent.filter((m) => m.subject.includes("ESCALATION")).map((m) => m.subject)).toEqual([
      "[EV-01] ESCALATION [G001]",
      "[EV-01] ESCALATION [G004]",
    ]);
    const finalBefore = (await state(runId)).finalReport;

    await send(runId, (await actionFor(runId, "G001")).actionId, { op: "approve" });
    await runTick(runId);
    expect((await state(runId)).finalReport).toBe(finalBefore);
    expect(transport.sent.filter((m) => m.subject === "[EV-01] Final headcount")).toHaveLength(1);
  });
});

describe("read state", () => {
  it("marks a run reply or an unmatched reply read; unknown ids are 404", async () => {
    const { POST: markRead } = await import("@/app/api/events/[runId]/inbound/[replyId]/read/route");
    const runId = await liveRun();
    await replyFrom("diya@gmail.com", "maybe");
    await replyFrom("stranger@gmail.com", "hello");
    const s = await state(runId);
    expect(s.live.inbound.map((r) => r.unread)).toEqual([true]);
    expect(s.live.unmatched.map((r) => r.unread)).toEqual([true]);
    const call = (id: string) =>
      markRead(new Request(`${BASE}/x`, { method: "POST" }), { params: Promise.resolve({ runId, replyId: id }) });
    expect((await call(s.live.inbound[0].id)).status).toBe(200);
    expect((await call(s.live.unmatched[0].id)).status).toBe(200);
    expect((await call("nope")).status).toBe(404);
    const after = await state(runId);
    expect([...after.live.inbound, ...after.live.unmatched].some((r) => r.unread)).toBe(false);
  });
});

describe("close hardening: the host always gets exactly one Final headcount", () => {
  const finals = () => transport.sent.filter((m) => m.subject === "[EV-01] Final headcount");
  const escalations = () => transport.sent.filter((m) => m.subject.includes("ESCALATION")).map((m) => m.subject);

  it("a reply still pending at close holds the final for at most HOLD_MAX_MINUTES, then sends it with that guest as NO_REPLY", async () => {
    const runId = await liveRun();
    at(40);
    await replyFrom("aarav@gmail.com", "Yes, coming"); // VIP G001, never approved
    at(45);
    await runTick(runId);
    let s = await state(runId);
    expect(finals()).toHaveLength(0);
    expect(escalations()).toEqual(["[EV-01] ESCALATION [G004]"]); // silent VIP: straight away
    expect(s.live.holdingFinal).toBe(1);
    expect(s.live.holdUntil).toBe(T0 + 55 * 60_000); // close (minute 45) + 10 minutes

    at(54);
    await runTick(runId);
    expect(finals()).toHaveLength(0);

    at(55);
    await runTick(runId);
    await runTick(runId);
    s = await state(runId);
    expect(finals()).toHaveLength(1);
    expect(finals()[0].text).toContain("G001 | NO_REPLY | 0");
    expect(finals()[0].text).toBe(s.finalReport);
    expect(escalations()).toEqual(["[EV-01] ESCALATION [G004]", "[EV-01] ESCALATION [G001]"]);
    expect(s.live.holdingFinal).toBe(0);

    // A late approval is recorded but cannot change or resend the final.
    await send(runId, (await actionFor(runId, "G001")).actionId, { op: "approve" });
    await runTick(runId);
    expect(finals()).toHaveLength(1);
    expect((await state(runId)).finalReport).toBe(s.finalReport);
  });

  it("HOLD_MAX_MINUTES is configurable", async () => {
    process.env.HOLD_MAX_MINUTES = "2";
    try {
      const runId = await liveRun();
      at(40);
      await replyFrom("aarav@gmail.com", "Yes, coming");
      at(46);
      await runTick(runId);
      expect(finals()).toHaveLength(0);
      at(47);
      await runTick(runId);
      expect(finals()).toHaveLength(1);
    } finally {
      delete process.env.HOLD_MAX_MINUTES;
    }
  });

  it("'Send final headcount now' sends it exactly once, even on a double click", async () => {
    const { POST: sendFinal } = await import("@/app/api/events/[runId]/send-final/route");
    const call = (runId: string) => sendFinal(new Request(`${BASE}/x`, { method: "POST" }), ctx(runId));
    const runId = await liveRun();
    at(40);
    await replyFrom("aarav@gmail.com", "Yes, coming");
    expect((await call(runId)).status).toBe(409); // not closed yet: nothing to send
    at(45);
    await runTick(runId);
    expect(finals()).toHaveLength(0);
    at(47);
    const results = await Promise.all([call(runId), call(runId)]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect((await call(runId)).status).toBe(200);
    await runTick(runId);
    expect(finals()).toHaveLength(1);
    expect(finals()[0].text).toContain("G001 | NO_REPLY | 0");
    expect((await state(runId)).live.holdingFinal).toBe(0);
  });

  it("with no browser open, the cron tick alone closes the event and sends exactly one final", async () => {
    const { POST: cronTick } = await import("@/app/api/cron/tick/route");
    process.env.CRON_SECRET = "cron-secret";
    try {
      const runId = await liveRun();
      const cron = () => cronTick(new Request(`${BASE}/api/cron/tick`, { method: "POST", headers: { authorization: "Bearer cron-secret" } }));
      for (const m of [15, 30, 45, 46, 47]) {
        at(m);
        expect((await cron()).status).toBe(200);
      }
      expect(finals()).toHaveLength(1);
      expect(escalations()).toEqual(["[EV-01] ESCALATION [G001]", "[EV-01] ESCALATION [G004]"]);
      expect((await state(runId)).status).toBe("closed");
    } finally {
      delete process.env.CRON_SECRET;
    }
  });
});

describe("auto-approve (confident replies)", () => {
  beforeEach(() => {
    process.env.AUTO_APPROVE = "confident";
  });
  afterEach(() => {
    process.env.AUTO_APPROVE = "off";
  });

  it("a clear yes is approved the moment it arrives; nothing waits for the host", async () => {
    const runId = await liveRun();
    at(3);
    await replyFrom("kabir@gmail.com", "Yes, coming with my wife");
    const [a] = await store.listActions(runId);
    expect(a).toMatchObject({ state: "approved", autoApproved: true, confident: true });
    const s = await state(runId);
    expect(guest(s, "G003")).toMatchObject({ status: "YES", party: 2 });
    expect(s.live.autoApprove).toBe(true);
  });

  it("a confident maybe sends the clarification immediately, threaded", async () => {
    const runId = await liveRun();
    const invite = inviteTo("diya@gmail.com");
    at(3);
    const reply = await replyFrom("diya@gmail.com", "maybe", `Re: [EV-01] RSVP: ${EVENT_NAME}`, invite.messageId);
    const sent = transport.sent.at(-1)!;
    expect(sent).toMatchObject({ to: "diya@gmail.com", subject: `Re: [EV-01] RSVP: ${EVENT_NAME}`, inReplyTo: reply.message_id });
    expect(sent.text).toBe(clarificationBody("Diya Sharma", EVENT_NAME));
    expect(guest(await state(runId), "G002").status).toBe("CLARIFYING");
  });

  it("an unclear reply (not confident) still waits for the host", async () => {
    const runId = await liveRun();
    at(3);
    await replyFrom("kabir@gmail.com", "Yes I'd love to, but sadly no, I can't come");
    const [a] = await store.listActions(runId);
    expect(a).toMatchObject({ state: "pending", confident: false });
    expect(a.autoApproved).toBeUndefined();
  });

  it("the per-event switch turns it off and on; switching on approves confident replies already waiting", async () => {
    const { POST: settings } = await import("@/app/api/events/[runId]/settings/route");
    const set = (runId: string, autoApprove: boolean) =>
      settings(new Request(`${BASE}/x`, { method: "POST", body: JSON.stringify({ autoApprove }), headers: { "content-type": "application/json" } }), ctx(runId));
    const runId = await liveRun();
    expect((await set(runId, false)).status).toBe(200);
    expect((await state(runId)).live.autoApprove).toBe(false);
    at(3);
    await replyFrom("kabir@gmail.com", "Sorry, can't make it");
    expect((await store.listActions(runId))[0].state).toBe("pending");
    const res = await set(runId, true);
    expect((await res.json()) as object).toMatchObject({ ok: true, autoApprove: true, approved: 1 });
    expect((await store.listActions(runId))[0]).toMatchObject({ state: "approved", autoApproved: true });
    expect(guest(await state(runId), "G003").status).toBe("DECLINED");
  });

  it("with auto-approve on, a confident reply never holds the final", async () => {
    const runId = await liveRun();
    at(40);
    await replyFrom("aarav@gmail.com", "Yes, coming");
    at(45);
    await runTick(runId);
    expect(transport.sent.filter((m) => m.subject === "[EV-01] Final headcount")).toHaveLength(1);
    expect((await state(runId)).finalReport).toContain("G001 | ATTENDING | 1");
  });
});
