import { describe, expect, it } from "vitest";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as getEvent } from "@/app/api/events/[runId]/route";
import { POST as postReply } from "@/app/api/events/[runId]/replies/route";
import { POST as advance } from "@/app/api/events/[runId]/advance/route";
import { GET as finalTxt } from "@/app/api/events/[runId]/final.txt/route";
import { POST as simulateRoute } from "@/app/api/simulate/route";
import { GET as health } from "@/app/api/health/route";
import { GET as template } from "@/app/api/template/route";
import { GET as sample } from "@/app/api/sample/route";
import { buildXlsx, INVALID_CASES, longWindowSpec, SAMPLE_EVENT, SAMPLE_FINAL_REPORT, SAMPLE_GUESTS, SAMPLE_REPLIES, sampleSpec } from "@/lib/fixtures";
import { parseRosterFile } from "@/lib/roster";
import type { Email } from "@/lib/types";

const BASE = "http://localhost";
const ctx = (runId: string) => ({ params: Promise.resolve({ runId }) });

function multipart(bytes: Uint8Array, filename: string, extra: Record<string, string> = {}): FormData {
  const fd = new FormData();
  fd.append("file", new Blob([bytes.slice().buffer as ArrayBuffer]), filename);
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  return fd;
}
const post = (path: string, body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Request(`${BASE}${path}`, { method: "POST", body, headers });
const postJson = (path: string, data: unknown) => post(path, JSON.stringify(data), { "content-type": "application/json" });
const get = (path: string) => new Request(`${BASE}${path}`);

async function body<T = Record<string, unknown>>(res: Response): Promise<T> {
  expect(res.headers.get("content-type")).toContain("application/json");
  return (await res.json()) as T;
}

async function createSample(speed = 0) {
  const res = await createEvent(post(`/api/events?speed=${speed}`, multipart(await buildXlsx(sampleSpec()), "sample.xlsx")));
  expect(res.status).toBe(201);
  return body<{ ok: boolean; runId: string; eventId: string; virtualNow: number; outbox: Email[] }>(res);
}

const guestEmails = new Set(SAMPLE_GUESTS.map((g) => g.email));

describe("POST /api/events", () => {
  it("creates a run from an uploaded xlsx and sends 9 invites", async () => {
    const b = await createSample();
    expect(b.ok).toBe(true);
    expect(b.eventId).toBe("EV-01");
    expect(b.virtualNow).toBe(0);
    expect(b.outbox).toHaveLength(9);
    expect(b.outbox.every((e) => e.kind === "invite" && e.subject === "[EV-01] RSVP: Basil & Brass Diwali Dinner")).toBe(true);
  });

  it("accepts the JSON form", async () => {
    const res = await createEvent(postJson("/api/events?speed=0", { guests: SAMPLE_GUESTS, event: SAMPLE_EVENT }));
    expect(res.status).toBe(201);
    expect((await body<{ outbox: Email[] }>(res)).outbox).toHaveLength(9);
  });

  it("rejects a bad speed with JSON 400", async () => {
    const res = await createEvent(post("/api/events?speed=fast", multipart(await buildXlsx(sampleSpec()), "s.xlsx")));
    expect(res.status).toBe(400);
    expect((await body(res)).ok).toBe(false);
  });
});

// Test 12
describe("invalid input (test 12)", () => {
  it.each(INVALID_CASES.map((c) => [c.key, c] as const))("%s -> 422, no guest email, input-error email to host", async (_k, c) => {
    const { buffer, filename } = await c.build();
    for (const path of ["/api/events", "/api/simulate"]) {
      const res = path === "/api/events" ? await createEvent(post(path, multipart(buffer, filename))) : await simulateRoute(post(path, multipart(buffer, filename)));
      expect(res.status).toBe(422);
      const b = await body<{ ok: boolean; errors: string[]; outbox: Email[]; runId?: string }>(res);
      expect(b.ok).toBe(false);
      expect(b.errors.join("\n")).toContain(c.expectError);
      for (const line of b.errors) expect(line).toMatch(/ \(row \d+\)$/);
      expect(b.outbox.filter((e) => guestEmails.has(e.to))).toHaveLength(0);
      const errMails = b.outbox.filter((e) => e.kind === "input_error");
      expect(errMails).toHaveLength(c.hostEmailValid ? 1 : 0);
      expect(b.outbox).toHaveLength(errMails.length);
      if (c.hostEmailValid) {
        expect(errMails[0].to).toBe(SAMPLE_EVENT.host_email);
        const prefix = c.key === "missing-event-id" ? "[NO-EVENT-ID] " : "[EV-01] ";
        expect(errMails[0].subject).toBe(`${prefix}Input error: guest list not processed`);
        for (const e of b.errors) expect(errMails[0].body).toContain(`- ${e}`);
      }
      if (path === "/api/events") {
        expect(b.runId).toBeTruthy();
        const state = await body<{ status: string }>(await getEvent(get(`/api/events/${b.runId}`), ctx(b.runId as string)));
        expect(state.status).toBe("invalid");
      }
    }
  });

  it("garbage, empty and odd requests give 422, never 500", async () => {
    const requests = [
      post("/api/events", null),
      post("/api/events", "", { "content-type": "application/octet-stream" }),
      post("/api/events", new Uint8Array(1000).fill(7), { "content-type": "application/octet-stream" }),
      post("/api/events", "not json", { "content-type": "application/json" }),
      post("/api/events", "--x\r\ngarbage", { "content-type": "multipart/form-data; boundary=x" }),
      post("/api/events", (() => { const f = new FormData(); f.append("other", "1"); return f; })()),
      post("/api/events", (() => { const f = new FormData(); f.append("file", "just a string"); return f; })()),
      postJson("/api/events", [1, 2, 3]),
      postJson("/api/events", { guests: [], event: {} }),
    ];
    for (const req of requests) {
      const res = await createEvent(req);
      expect(res.status).toBe(422);
      const b = await body<{ ok: boolean; errors: string[] }>(res);
      expect(b.ok).toBe(false);
      expect(b.errors.length).toBeGreaterThan(0);
    }
  });
});

describe("stateful flow (test 16)", () => {
  it("replies + advance to close produce the golden final report exactly once", async () => {
    const { runId } = await createSample();
    for (const r of SAMPLE_REPLIES) {
      const res = await postReply(postJson(`/api/events/${runId}/replies`, r), ctx(runId));
      expect(res.status).toBe(200);
      expect((await body<{ ok: boolean }>(res)).ok).toBe(true);
    }
    const before = await finalTxt(get(`/api/events/${runId}/final.txt`), ctx(runId));
    expect(before.status).toBe(404);
    expect((await body(before)).ok).toBe(false);

    const step = await body<{ virtualNow: number; outbox_delta: Email[] }>(
      await advance(postJson(`/api/events/${runId}/advance`, { minutes: 15 }), ctx(runId)),
    );
    expect(step.virtualNow).toBe(15);
    expect(step.outbox_delta.filter((e) => e.kind === "reminder").map((e) => e.guest_id)).toEqual(["G004", "G009"]);

    for (let i = 0; i < 3; i++) {
      const res = await advance(postJson(`/api/events/${runId}/advance`, { to: "close" }), ctx(runId));
      expect(res.status).toBe(200);
    }
    const state = await body<{ status: string; virtualNow: number; finalReport: string; outbox: Email[]; guests: { id: string; status: string; party: number; emailsSent: number }[] }>(
      await getEvent(get(`/api/events/${runId}`), ctx(runId)),
    );
    expect(state.status).toBe("closed");
    expect(state.virtualNow).toBe(45);
    expect(state.finalReport).toBe(SAMPLE_FINAL_REPORT);
    expect(state.outbox.filter((e) => e.kind === "final")).toHaveLength(1);
    expect(state.guests.find((g) => g.id === "G003")).toMatchObject({ status: "WAITLISTED", party: 0 });
    for (const e of state.outbox) expect(e.subject.startsWith("[EV-01] ")).toBe(true);

    const txt = await finalTxt(get(`/api/events/${runId}/final.txt`), ctx(runId));
    expect(txt.status).toBe(200);
    expect(txt.headers.get("content-type")).toContain("text/plain");
    expect(await txt.text()).toBe(SAMPLE_FINAL_REPORT);

    // A late reply after close is logged and ignored; the report does not change.
    const late = await body<{ ignored: string; outbox_delta: Email[] }>(
      await postReply(postJson(`/api/events/${runId}/replies`, { guest_id: "G009", text: "yes coming!" }), ctx(runId)),
    );
    expect(late.ignored).toBe("late");
    expect(late.outbox_delta).toEqual([]);
    const again = await body<{ finalReport: string; outbox: Email[] }>(await getEvent(get(`/api/events/${runId}`), ctx(runId)));
    expect(again.finalReport).toBe(SAMPLE_FINAL_REPORT);
    expect(again.outbox.filter((e) => e.kind === "final")).toHaveLength(1);
  });

  it("returns the parsed reply and the clarification in outbox_delta; accepts 'from' email", async () => {
    const { runId } = await createSample();
    const res = await postReply(postJson(`/api/events/${runId}/replies`, { from: "Kabir <KABIR.RAO@example.com>", text: "maybe, let me check" }), ctx(runId));
    const b = await body<{ guest_id: string; parsed: { intent: string }; outbox_delta: Email[] }>(res);
    expect(b.guest_id).toBe("G003");
    expect(b.parsed).toEqual({ intent: "maybe", plus_ones: 0, dietary: [] });
    expect(b.outbox_delta.map((e) => e.subject)).toEqual(["[EV-01] Quick clarification: Basil & Brass Diwali Dinner"]);
  });

  it("unknown guest -> 404 JSON; past at_minute -> 400; bad body -> 400; unknown run -> 404", async () => {
    const { runId } = await createSample();
    let res = await postReply(postJson(`/api/events/${runId}/replies`, { guest_id: "G999", text: "yes" }), ctx(runId));
    expect(res.status).toBe(404);
    expect((await body(res)).ok).toBe(false);
    res = await postReply(postJson(`/api/events/${runId}/replies`, { from: "stranger@example.com", text: "yes" }), ctx(runId));
    expect(res.status).toBe(404);

    await advance(postJson(`/api/events/${runId}/advance`, { minutes: 10 }), ctx(runId));
    res = await postReply(postJson(`/api/events/${runId}/replies`, { guest_id: "G001", text: "yes", at_minute: 3 }), ctx(runId));
    expect(res.status).toBe(400);

    for (const bad of [{}, { guest_id: "G001" }, { text: "yes" }, { guest_id: "G001", text: 5 }]) {
      res = await postReply(postJson(`/api/events/${runId}/replies`, bad), ctx(runId));
      expect(res.status).toBe(400);
      expect((await body(res)).ok).toBe(false);
    }
    res = await postReply(post(`/api/events/${runId}/replies`, "{oops", { "content-type": "application/json" }), ctx(runId));
    expect(res.status).toBe(400);

    for (const bad of [{}, { minutes: 0 }, { minutes: "5" }, { to: "open" }]) {
      res = await advance(postJson(`/api/events/${runId}/advance`, bad), ctx(runId));
      expect(res.status).toBe(400);
    }

    res = await getEvent(get("/api/events/nope"), ctx("nope"));
    expect(res.status).toBe(404);
    res = await postReply(postJson("/api/events/nope/replies", { guest_id: "G001", text: "yes" }), ctx("nope"));
    expect(res.status).toBe(404);
    res = await finalTxt(get("/api/events/nope/final.txt"), ctx("nope"));
    expect(res.status).toBe(404);
  });

  it("an invalid run cannot take replies (409 JSON)", async () => {
    const c = INVALID_CASES.find((x) => x.key === "invalid-email");
    if (!c) throw new Error("missing case");
    const { buffer, filename } = await c.build();
    const { runId } = await body<{ runId: string }>(await createEvent(post("/api/events", multipart(buffer, filename))));
    const res = await postReply(postJson(`/api/events/${runId}/replies`, { guest_id: "G001", text: "yes" }), ctx(runId));
    expect(res.status).toBe(409);
  });

  it("GET accepts the eventId as an alias for the latest run", async () => {
    const { runId } = await createSample();
    const b = await body<{ runId: string; eventId: string }>(await getEvent(get("/api/events/EV-01"), ctx("EV-01")));
    expect(b.runId).toBe(runId);
    expect(b.eventId).toBe("EV-01");
  });

  it("the real-time clock advances with speed", async () => {
    const res = await createEvent(post("/api/events?speed=6000", multipart(await buildXlsx(sampleSpec()), "s.xlsx")));
    const { runId } = await body<{ runId: string }>(res);
    await new Promise((r) => setTimeout(r, 1200)); // 6000 vmin/min = 100 vmin/s -> past W=45
    const b = await body<{ status: string; virtualNow: number }>(await getEvent(get(`/api/events/${runId}`), ctx(runId)));
    expect(b.virtualNow).toBe(45);
    expect(b.status).toBe("closed");
  });
});

describe("review regressions", () => {
  it("concurrent advances never move the clock backwards", async () => {
    const { runId } = await createSample();
    await Promise.all([
      advance(postJson(`/api/events/${runId}/advance`, { minutes: 30 }), ctx(runId)),
      advance(postJson(`/api/events/${runId}/advance`, { minutes: 5 }), ctx(runId)),
      advance(postJson(`/api/events/${runId}/advance`, { minutes: 1 }), ctx(runId)),
    ]);
    const b = await body<{ virtualNow: number }>(await getEvent(get(`/api/events/${runId}`), ctx(runId)));
    expect(b.virtualNow).toBeGreaterThanOrEqual(30);

    const { runId: r2 } = await createSample();
    await Promise.all([
      advance(postJson(`/api/events/${r2}/advance`, { to: "close" }), ctx(r2)),
      advance(postJson(`/api/events/${r2}/advance`, { minutes: 1 }), ctx(r2)),
    ]);
    const c = await body<{ status: string }>(await getEvent(get(`/api/events/${r2}`), ctx(r2)));
    expect(c.status).toBe("closed");
  });

  it("an invalid upload does not take over the eventId alias", async () => {
    const { runId } = await createSample();
    const bad = INVALID_CASES.find((x) => x.key === "invalid-email");
    if (!bad) throw new Error("missing case");
    const { buffer, filename } = await bad.build();
    expect((await createEvent(post("/api/events", multipart(buffer, filename)))).status).toBe(422);
    const b = await body<{ runId: string; status: string }>(await getEvent(get("/api/events/EV-01"), ctx("EV-01")));
    expect(b.runId).toBe(runId);
    expect(b.status).toBe("open");
  });

  it("sniffs a JSON body without a JSON content-type, and a multipart file under another field name", async () => {
    let res = await createEvent(post("/api/events?speed=0", JSON.stringify({ guests: SAMPLE_GUESTS, event: SAMPLE_EVENT }), { "content-type": "text/plain" }));
    expect(res.status).toBe(201);
    const fd = new FormData();
    fd.append("upload", new Blob([(await buildXlsx(sampleSpec())).slice().buffer as ArrayBuffer]), "sample.xlsx");
    res = await createEvent(post("/api/events?speed=0", fd));
    expect(res.status).toBe(201);
  });

  it("a malformed percent-encoded id gives 404 JSON", async () => {
    const res = await getEvent(get("/api/events/100%"), ctx("100%"));
    expect(res.status).toBe(404);
  });
});

describe("POST /api/simulate (test 16)", () => {
  it("multipart file + replies string -> full outbox and golden final report", async () => {
    const res = await simulateRoute(
      post("/api/simulate", multipart(await buildXlsx(sampleSpec()), "sample.xlsx", { replies: JSON.stringify(SAMPLE_REPLIES) })),
    );
    expect(res.status).toBe(200);
    const b = await body<{ finalReport: string; outbox: Email[] }>(res);
    expect(b.finalReport).toBe(SAMPLE_FINAL_REPORT);
    expect(b.outbox.filter((e) => e.kind === "final")).toHaveLength(1);
    expect(b.outbox.filter((e) => e.kind === "escalation").map((e) => e.subject)).toEqual(["[EV-01] ESCALATION [G004]"]);
  });

  it("accepts the JSON equivalent", async () => {
    const res = await simulateRoute(postJson("/api/simulate", { guests: SAMPLE_GUESTS, event: SAMPLE_EVENT, replies: SAMPLE_REPLIES }));
    expect(res.status).toBe(200);
    expect((await body<{ finalReport: string }>(res)).finalReport).toBe(SAMPLE_FINAL_REPORT);
  });

  it("with no replies everyone is NO_REPLY and both VIPs are escalated", async () => {
    const res = await simulateRoute(post("/api/simulate", multipart(await buildXlsx(sampleSpec()), "sample.xlsx")));
    const b = await body<{ finalReport: string }>(res);
    expect(b.finalReport).toContain("Escalated VIPs (not counted): G001, G004");
    expect(b.finalReport).toContain("Total headcount: 0");
  });

  it("a window above 120 minutes runs instead of failing with 422", async () => {
    const bytes = await buildXlsx(longWindowSpec());
    const created = await createEvent(post("/api/events?speed=0", multipart(bytes, "long-window.xlsx")));
    expect(created.status).toBe(201);
    const res = await simulateRoute(post("/api/simulate", multipart(bytes, "long-window.xlsx", { replies: JSON.stringify(SAMPLE_REPLIES) })));
    expect(res.status).toBe(200);
    const b = await body<{ virtualNow: number; finalReport: string; outbox: Email[] }>(res);
    expect(b.virtualNow).toBe(180);
    expect(b.finalReport).toBe(SAMPLE_FINAL_REPORT);
    expect(b.outbox.filter((e) => e.kind === "final")).toHaveLength(1);
  });

  it("unknown guest in replies -> 404; malformed replies -> 400", async () => {
    let res = await simulateRoute(postJson("/api/simulate", { guests: SAMPLE_GUESTS, event: SAMPLE_EVENT, replies: [{ guest_id: "G404", text: "yes" }] }));
    expect(res.status).toBe(404);
    res = await simulateRoute(post("/api/simulate", multipart(await buildXlsx(sampleSpec()), "s.xlsx", { replies: "[{" })));
    expect(res.status).toBe(400);
    res = await simulateRoute(postJson("/api/simulate", { guests: SAMPLE_GUESTS, event: SAMPLE_EVENT, replies: [{ text: "yes" }] }));
    expect(res.status).toBe(400);
  });
});

describe("health and downloads", () => {
  it("GET /api/health", async () => {
    const res = await health();
    expect(await body(res)).toEqual({ ok: true, storage: "memory" }); // tests run without Redis env vars
  });

  it("GET /api/sample returns the valid sample workbook", async () => {
    const res = await sample();
    expect(res.headers.get("content-type")).toContain("spreadsheetml");
    const r = await parseRosterFile(new Uint8Array(await res.arrayBuffer()), "sample.xlsx");
    expect(r.ok).toBe(true);
  });

  it("GET /api/template returns headers only (rejected as an empty guest list)", async () => {
    const res = await template();
    const r = await parseRosterFile(new Uint8Array(await res.arrayBuffer()), "template.xlsx");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => e.message).sort()).toEqual(["Event sheet has no data row", "Guests: guest list is empty"]);
  });
});
