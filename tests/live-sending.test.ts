/** Live mode on basil-brass-live: real uploaded addresses, exact sends, quota acknowledgement, key prefixes. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as getEvent } from "@/app/api/events/[runId]/route";
import { POST as confirm } from "@/app/api/events/[runId]/confirm/route";
import { simulate } from "@/lib/engine";
import { DAILY_LIMIT, setLiveDepsForTests, utcDate, type LiveStatus } from "@/lib/mail/live";
import { MemoryLiveStore } from "@/lib/mail/live-store";
import { isTestAddress, type MailTransport, type OutgoingMail, type SendResult } from "@/lib/mail/transport";
import { parseRosterJson } from "@/lib/roster";
import { keysFor, RedisStore, type RedisLike } from "@/lib/store";
import type { Email } from "@/lib/types";

const BASE = "http://localhost";
const ctx = (runId: string) => ({ params: Promise.resolve({ runId }) });
const FROM = "events@stackin4u.shop";
const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);

class FakeTransport implements MailTransport {
  sent: OutgoingMail[] = [];
  async send(msg: OutgoingMail): Promise<SendResult> {
    this.sent.push(msg);
    return { ok: true, id: `re_${this.sent.length}` };
  }
}
let store: MemoryLiveStore;
let transport: FakeTransport;
let now = T0;
beforeEach(() => {
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.RESEND_FROM = FROM;
  now = T0;
  store = new MemoryLiveStore();
  transport = new FakeTransport();
  setLiveDepsForTests({ store, transport, from: FROM, now: () => now, sleep: async () => {} });
});
afterEach(() => {
  setLiveDepsForTests(null);
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM;
  delete process.env.STORE_PREFIX;
});

const EVENT = { event_id: "EV-90", event_name: "Arbitrary Real Event", venue_capacity: 10, host_email: "Organiser.Host@Outlook.com", reminder_gap_minutes: 15, rsvp_window_minutes: 45 };
async function create(guests: unknown[], event: object = EVENT) {
  const res = await createEvent(new Request(`${BASE}/api/events`, { method: "POST", body: JSON.stringify({ guests, event }), headers: { "content-type": "application/json" } }));
  return { status: res.status, body: (await res.json()) as { runId: string; live: LiveStatus; outbox: Email[] } };
}
const doConfirm = (runId: string, body?: unknown) =>
  confirm(new Request(`${BASE}/api/events/${runId}/confirm`, { method: "POST", ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) }), ctx(runId));
async function state(runId: string) {
  return (await (await getEvent(new Request(`${BASE}/api/events/${runId}`), ctx(runId))).json()) as { event: Record<string, unknown>; live: LiveStatus; outbox: Email[] };
}

describe("live upload of an arbitrary real guest list", () => {
  const guests = [
    { guest_id: "A1", name: "Neha Gupta", email: "  Neha.Gupta@Gmail.com ", vip: "No" },
    { guest_id: "A2", name: "Vikram Nair", email: "vikram@infosys.com", vip: "Yes" },
    { guest_id: "A3", name: "Meera Joshi", email: "meera+rsvp@yahoo.in", vip: "No" },
    { guest_id: "A4", name: "Meera Joshi (work)", email: "meera+work@yahoo.in", vip: "No" },
    { guest_id: "A5", name: "QA Test", email: "qa@shop.test", vip: "No" },
  ];

  it("sends each invite to the exact address in the sheet, with the engine's exact subject and body", async () => {
    const { body } = await create(guests);
    expect(transport.sent).toHaveLength(0);
    expect(body.live.recipients).toEqual([
      { guest_id: "A1", name: "Neha Gupta", email: "Neha.Gupta@Gmail.com", test: false },
      { guest_id: "A2", name: "Vikram Nair", email: "vikram@infosys.com", test: false },
      { guest_id: "A3", name: "Meera Joshi", email: "meera+rsvp@yahoo.in", test: false },
      { guest_id: "A4", name: "Meera Joshi (work)", email: "meera+work@yahoo.in", test: false },
      { guest_id: "A5", name: "QA Test", email: "qa@shop.test", test: true },
    ]);
    expect((await doConfirm(body.runId)).status).toBe(200);

    const r = parseRosterJson({ guests, event: EVENT });
    if (!r.ok) throw new Error("roster");
    const invites = simulate(r.roster, [], 0).outbox.filter((e) => e.kind === "invite" && !isTestAddress(e.to));
    expect(transport.sent.map((m) => [m.subject, m.text])).toEqual(invites.map((e) => [e.subject, e.body]));
    expect(transport.sent.map((m) => m.to)).toEqual(["Neha.Gupta@Gmail.com", "vikram@infosys.com", "meera+rsvp@yahoo.in", "meera+work@yahoo.in"]);
  });

  it("keeps plus-addresses as distinct guests and never strips +tag", async () => {
    const { status } = await create(guests);
    expect(status).toBe(201);
    const r = parseRosterJson({ guests, event: EVENT });
    expect(r.ok && r.roster.guests.map((g) => g.email)).toEqual(["neha.gupta@gmail.com", "vikram@infosys.com", "meera+rsvp@yahoo.in", "meera+work@yahoo.in", "qa@shop.test"]);
  });

  it("skips reserved test domains and localhost, but lists them in the outbox as not sent", async () => {
    const { body } = await create(guests);
    await doConfirm(body.runId);
    const s = await state(body.runId);
    const qa = s.outbox.find((e) => e.to === "qa@shop.test")!;
    expect(s.live.delivery[qa.id]).toMatchObject({ state: "test_address", status: "not sent (test address)" });
    expect(transport.sent.some((m) => m.to.endsWith(".test"))).toBe(false);
    // localhost addresses fail the existing email validation (no TLD), and are also treated as test addresses.
    expect(isTestAddress("dev@localhost")).toBe(true);
  });

  it("the final headcount and escalations go to the host address as written", async () => {
    const { body } = await create(guests);
    await doConfirm(body.runId);
    now = T0 + 45 * 60_000 + 1000;
    await (await import("@/app/api/events/[runId]/tick/route")).POST(new Request(`${BASE}/t`, { method: "POST" }), ctx(body.runId));
    expect(transport.sent.filter((m) => m.subject === "[EV-90] Final headcount").map((m) => m.to)).toEqual(["Organiser.Host@Outlook.com"]);
  });

  it("demo-mode responses never carry the as-written fields", async () => {
    delete process.env.RESEND_API_KEY;
    setLiveDepsForTests(null);
    const { body } = await create(guests);
    const s = await state(body.runId);
    expect(JSON.stringify(s)).not.toContain("as_written");
  });
});

describe("quota acknowledgement on confirm", () => {
  const many = Array.from({ length: 6 }, (_, i) => ({ guest_id: `B${i + 1}`, name: `Guest ${i + 1}`, email: `guest${i + 1}@gmail.com`, vip: "No" }));

  it("refuses to start when the invites exceed today's remaining quota unless acknowledged", async () => {
    await store.addQuota(utcDate(T0), DAILY_LIMIT - 4, "sent");
    const { body } = await create(many);
    expect(body.live.quota.left).toBe(4);
    const res = await doConfirm(body.runId);
    expect(res.status).toBe(409);
    expect((await res.json()) as object).toMatchObject({
      ok: false,
      needsAcknowledgement: true,
      error: "Only 4 can go out today; the rest queue until the quota resets, which may be after the RSVP window closes.",
    });
    expect(transport.sent).toHaveLength(0);
    expect((await state(body.runId)).live.confirmed).toBe(false);

    expect((await doConfirm(body.runId, { acknowledgeQuota: true })).status).toBe(200);
    expect(transport.sent).toHaveLength(4);
    const s = await state(body.runId);
    expect(s.live.quota).toMatchObject({ paused: true });
    expect(Object.values(s.live.delivery).filter((d) => d.status === "paused (quota)")).toHaveLength(2);
  });

  it("needs no acknowledgement when the invites fit", async () => {
    const { body } = await create(many.slice(0, 2));
    expect((await doConfirm(body.runId)).status).toBe(200);
    expect(transport.sent).toHaveLength(2);
  });

  it("counts sent and received separately in the quota", async () => {
    await store.addQuota(utcDate(T0), 3, "sent");
    await store.addQuota(utcDate(T0), 2, "received");
    const { body } = await create(many.slice(0, 1));
    expect(body.live.quota).toMatchObject({ used: 5, sent: 3, received: 2, left: DAILY_LIMIT - 5 });
  });
});

describe("STORE_PREFIX", () => {
  function recordingRedis() {
    const keys: string[] = [];
    const r: RedisLike = {
      get: async (k: string) => (keys.push(k), null),
      set: async (k: string) => (keys.push(k), "OK"),
      incr: async (k: string) => (keys.push(k), 1),
      rpush: async (k: string) => (keys.push(k), 1),
      lrange: async (k: string) => (keys.push(k), []),
      expire: async (k: string) => (keys.push(k), 1),
      eval: async (_s: string, ks: string[]) => (keys.push(...ks), 0),
    };
    return { r, keys };
  }

  it("defaults to the original key names, so the graded project's data is untouched", async () => {
    const { r, keys } = recordingRedis();
    await new RedisStore(r).getRun("abc");
    expect(keys).toEqual(["bb:run:abc", "bb:offset:abc"]);
    expect(keysFor().event("ev-01")).toBe("bb:event:EV-01");
  });

  it("prefixes every key when set (basil-brass-live uses live:)", async () => {
    const { r, keys } = recordingRedis();
    await new RedisStore(r, { prefix: "live:" }).getRun("abc");
    expect(keys).toEqual(["live:bb:run:abc", "live:bb:offset:abc"]);
  });
});
