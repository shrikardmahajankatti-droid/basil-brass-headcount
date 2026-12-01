import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as getEvent } from "@/app/api/events/[runId]/route";
import { POST as confirm } from "@/app/api/events/[runId]/confirm/route";
import { POST as tick } from "@/app/api/events/[runId]/tick/route";
import { POST as advance } from "@/app/api/events/[runId]/advance/route";
import { POST as postReply } from "@/app/api/events/[runId]/replies/route";
import { POST as cronTick } from "@/app/api/cron/tick/route";
import { simulate } from "@/lib/engine";
import { DAILY_LIMIT, setLiveDepsForTests, utcDate, type LiveStatus } from "@/lib/mail/live";
import { MemoryLiveStore } from "@/lib/mail/live-store";
import type { MailTransport, OutgoingMail, SendResult } from "@/lib/mail/transport";
import { parseRosterJson } from "@/lib/roster";
import type { Email } from "@/lib/types";

const BASE = "http://localhost";
const ctx = (runId: string) => ({ params: Promise.resolve({ runId }) });
const FROM = "events@stackin4u.shop";
const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);

/** Real-looking (non-reserved) domains so live mode would really send them; the transport here is a fake. */
const GUESTS = [
  { guest_id: "G001", name: "Aarav Mehta", email: "aarav@gmail.com", vip: "Yes" },
  { guest_id: "G002", name: "Diya Sharma", email: "diya@gmail.com", vip: "No" },
  { guest_id: "G003", name: "Kabir Rao", email: "kabir@yahoo.in", vip: "No" },
  { guest_id: "G004", name: "Test Person", email: "test@example.com", vip: "No" },
];
const EVENT = {
  event_id: "EV-01",
  event_name: "Basil & Brass Diwali Dinner",
  venue_capacity: 2,
  host_email: "host@stackin4u.shop",
  reminder_gap_minutes: 15,
  rsvp_window_minutes: 45,
};

class FakeTransport implements MailTransport {
  sent: OutgoingMail[] = [];
  attempts: OutgoingMail[] = [];
  plan: SendResult[] = [];
  async send(msg: OutgoingMail): Promise<SendResult> {
    this.attempts.push(msg);
    const next = this.plan.shift() ?? { ok: true as const, id: `re_${this.attempts.length}` };
    if (next.ok) this.sent.push(msg);
    return next;
  }
}

let now = T0;
let store: MemoryLiveStore;
let transport: FakeTransport;

beforeEach(() => {
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.RESEND_FROM = FROM;
  process.env.CRON_SECRET = "cron-secret";
  now = T0;
  store = new MemoryLiveStore();
  transport = new FakeTransport();
  setLiveDepsForTests({ store, transport, from: FROM, now: () => now, sleep: async () => {} });
});
afterEach(() => {
  setLiveDepsForTests(null);
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM;
  delete process.env.CRON_SECRET;
});

const postJson = (p: string, data: unknown, headers: Record<string, string> = {}) =>
  new Request(`${BASE}${p}`, { method: "POST", body: JSON.stringify(data), headers: { "content-type": "application/json", ...headers } });
const post = (p: string) => new Request(`${BASE}${p}`, { method: "POST" });

async function create() {
  const res = await createEvent(postJson("/api/events", { guests: GUESTS, event: EVENT }));
  expect(res.status).toBe(201);
  return (await res.json()) as { runId: string; live: LiveStatus; outbox: Email[] };
}
async function state(runId: string) {
  return (await (await getEvent(new Request(`${BASE}/api/events/${runId}`), ctx(runId))).json()) as {
    status: string;
    virtualNow: number;
    outbox: Email[];
    finalReport: string | null;
    live: LiveStatus;
  };
}
const minutes = (m: number) => (now = T0 + m * 60_000 + 1000);

function engineOutbox(replies: { guest_id: string; text: string; at_minute: number; parsed: never }[], until: number): Email[] {
  const r = parseRosterJson({ guests: GUESTS, event: EVENT });
  if (!r.ok) throw new Error("roster");
  return simulate(r.roster, replies.map((x, i) => ({ ...x, seq: i + 1 })), until).outbox;
}

describe("live mode: confirm step", () => {
  it("uploading sends nothing and reports how many emails the invites will use", async () => {
    const b = await create();
    expect(transport.attempts).toHaveLength(0);
    expect(b.live).toMatchObject({ mode: "live", confirmed: false, sendableGuests: 3, quota: { used: 0, limit: DAILY_LIMIT, left: DAILY_LIMIT } });
    await tick(post(`/api/events/${b.runId}/tick`), ctx(b.runId));
    expect(transport.attempts).toHaveLength(0);
  });

  it("confirming starts the live clock at t=0 and sends exactly the engine's invites", async () => {
    const { runId } = await create();
    now = T0 + 5 * 60_000; // upload time is not t=0
    const res = await confirm(post(`/api/events/${runId}/confirm`), ctx(runId));
    expect(res.status).toBe(200);
    const s = await state(runId);
    expect(s.virtualNow).toBe(0);
    const invites = engineOutbox([], 0).filter((e) => !e.to.endsWith("example.com"));
    expect(transport.sent.map((m) => [m.to, m.subject, m.text])).toEqual(invites.map((e) => [e.to, e.subject, e.body]));
    expect(transport.sent.every((m) => /^<[0-9a-f-]{36}@stackin4u\.shop>$/.test(m.messageId))).toBe(true);
    expect(transport.sent.map((m) => m.idempotencyKey)).toEqual(["G001", "G002", "G003"].map((g) => `${runId}:invite:${g}:1`));
    expect(s.live.quota.used).toBe(3);
  });

  it("skips reserved test domains but still lists them in the outbox as not sent", async () => {
    const { runId } = await create();
    await confirm(post(`/api/events/${runId}/confirm`), ctx(runId));
    const s = await state(runId);
    const testInvite = s.outbox.find((e) => e.to === "test@example.com")!;
    expect(testInvite).toBeDefined();
    expect(s.live.delivery[testInvite.id]).toMatchObject({ state: "test_address", note: "not sent (test address)", status: "not sent (test address)", resendId: null });
    expect(transport.attempts.some((m) => m.to === "test@example.com")).toBe(false);
  });

  it("disables the demo clock controls for live runs", async () => {
    const { runId } = await create();
    const res = await advance(postJson(`/api/events/${runId}/advance`, { to: "close" }), ctx(runId));
    expect(res.status).toBe(409);
  });
});

describe("live mode: ticking", () => {
  it("sends reminders and the close emails exactly as the engine produces them, never twice", async () => {
    const { runId } = await create();
    await confirm(post(`/api/events/${runId}/confirm`), ctx(runId));
    minutes(2);
    await postReply(postJson(`/api/events/${runId}/replies`, { guest_id: "G001", text: "Yes, coming with my wife" }), ctx(runId));
    minutes(15);
    await tick(post(`/api/events/${runId}/tick`), ctx(runId));
    await tick(post(`/api/events/${runId}/tick`), ctx(runId));
    expect(transport.sent.filter((m) => m.subject.includes("Reminder 1")).map((m) => m.to)).toEqual(["diya@gmail.com", "kabir@yahoo.in"]);

    minutes(45);
    await tick(post(`/api/events/${runId}/tick`), ctx(runId));
    await tick(post(`/api/events/${runId}/tick`), ctx(runId));
    const s = await state(runId);
    expect(s.status).toBe("closed");
    const expected = s.outbox.filter((e) => !e.to.endsWith("example.com"));
    expect(transport.sent.map((m) => [m.to, m.subject, m.text])).toEqual(expected.map((e) => [e.to, e.subject, e.body]));
    expect(transport.sent.filter((m) => m.subject === "[EV-01] Final headcount")).toHaveLength(1);
    expect(new Set(transport.sent.map((m) => m.idempotencyKey)).size).toBe(transport.sent.length);
  });

  it("the cron tick needs the Bearer secret and advances every confirmed run", async () => {
    const { runId } = await create();
    await confirm(post(`/api/events/${runId}/confirm`), ctx(runId));
    minutes(15);
    expect((await cronTick(new Request(`${BASE}/api/cron/tick`, { method: "POST" }))).status).toBe(401);
    const bad = await cronTick(new Request(`${BASE}/api/cron/tick`, { method: "POST", headers: { authorization: "Bearer nope" } }));
    expect(bad.status).toBe(401);
    expect(transport.sent.some((m) => m.subject.includes("Reminder"))).toBe(false);
    const ok = await cronTick(new Request(`${BASE}/api/cron/tick`, { method: "POST", headers: { authorization: "Bearer cron-secret" } }));
    expect(ok.status).toBe(200);
    expect(transport.sent.filter((m) => m.subject.includes("Reminder 1"))).toHaveLength(3);
  });
});

describe("live mode: quota and failures", () => {
  it("a 429 daily_quota_exceeded pauses the queue without crashing and resumes the next UTC day", async () => {
    transport.plan = [{ ok: true, id: "re_1" }, { ok: false, kind: "quota", status: 429, name: "daily_quota_exceeded", message: "quota" }];
    now = Date.UTC(2026, 11, 1, 23, 58, 0); // two minutes before the UTC day rolls over
    const { runId } = await create();
    const res = await confirm(post(`/api/events/${runId}/confirm`), ctx(runId));
    expect(res.status).toBe(200);
    let s = await state(runId);
    expect(transport.sent).toHaveLength(1);
    expect(s.live.quota.paused).toBe(true);
    expect(s.live.queued).toBe(2);

    await tick(post(`/api/events/${runId}/tick`), ctx(runId));
    expect(transport.attempts).toHaveLength(2); // paused: no new attempts today

    now = Date.UTC(2026, 11, 2, 0, 0, 30); // next UTC day, live minute 2
    expect(utcDate(now)).toBe("2026-12-02");
    await tick(post(`/api/events/${runId}/tick`), ctx(runId));
    s = await state(runId);
    expect(transport.sent.map((m) => m.to)).toEqual(["aarav@gmail.com", "diya@gmail.com", "kabir@yahoo.in"]);
    expect(s.live.quota.paused).toBe(false);
  });

  it("stops at the local daily limit before Resend refuses", async () => {
    await store.addQuota(utcDate(T0), DAILY_LIMIT - 1, "sent");
    const { runId } = await create();
    expect((await create()).live.quota.left).toBe(1);
    // 3 invites, 1 left today: the host must acknowledge that the rest will queue.
    const ack = new Request(`${BASE}/api/events/${runId}/confirm`, { method: "POST", body: JSON.stringify({ acknowledgeQuota: true }), headers: { "content-type": "application/json" } });
    expect((await confirm(ack, ctx(runId))).status).toBe(200);
    const s = await state(runId);
    expect(transport.sent).toHaveLength(1);
    expect(s.live.quota).toMatchObject({ used: DAILY_LIMIT, left: 0, paused: true });
  });

  it("a rate-limit 429 is retried on the next tick without counting as a failure", async () => {
    transport.plan = [{ ok: false, kind: "throttled", status: 429, name: "rate_limit_exceeded", message: "slow down" }];
    const { runId } = await create();
    await confirm(post(`/api/events/${runId}/confirm`), ctx(runId));
    expect(transport.sent).toHaveLength(0);
    await tick(post(`/api/events/${runId}/tick`), ctx(runId));
    expect(transport.sent).toHaveLength(3);
    expect((await state(runId)).live.failed).toEqual([]);
  });

  it("other errors retry 3 times with backoff, then show as failed", async () => {
    const err = { ok: false as const, kind: "error" as const, status: 503, name: "service_unavailable", message: "down" };
    transport.plan = [err, { ok: true, id: "a" }, { ok: true, id: "b" }, err, err];
    const { runId } = await create();
    await confirm(post(`/api/events/${runId}/confirm`), ctx(runId)); // G001 fails (1), G002 + G003 sent
    expect(transport.sent.map((m) => m.to)).toEqual(["diya@gmail.com", "kabir@yahoo.in"]);
    await tick(post(`/api/events/${runId}/tick`), ctx(runId)); // still in backoff
    expect(transport.attempts).toHaveLength(3);
    now += 31_000;
    await tick(post(`/api/events/${runId}/tick`), ctx(runId)); // fails (2)
    now += 61_000;
    await tick(post(`/api/events/${runId}/tick`), ctx(runId)); // fails (3) -> failed
    now += 600_000;
    await tick(post(`/api/events/${runId}/tick`), ctx(runId));
    expect(transport.attempts.filter((m) => m.to === "aarav@gmail.com")).toHaveLength(3);
    const s = await state(runId);
    expect(s.live.failed).toEqual([
      { key: `${runId}:invite:G001:1`, to: "aarav@gmail.com", subject: "[EV-01] RSVP: Basil & Brass Diwali Dinner", error: "service_unavailable: down" },
    ]);
    expect(s.live.queued).toBe(0);
  });
});

describe("live mode: configuration", () => {
  it("fails fast with a clear JSON error when Redis is missing", async () => {
    setLiveDepsForTests(null);
    const res = await createEvent(postJson("/api/events", { guests: GUESTS, event: EVENT }));
    expect(res.status).toBe(503);
    const b = (await res.json()) as { ok: boolean; error: string };
    expect(b.ok).toBe(false);
    expect(b.error).toMatch(/Upstash Redis/);
  });
});
