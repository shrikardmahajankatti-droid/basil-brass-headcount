/** The live test event and its README runbook produce exactly the expected final headcount. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GET as sample } from "@/app/api/sample/route";
import { simulate } from "@/lib/engine";
import { LIVE_EXPECTED_FINAL, LIVE_RUNBOOK, LIVE_SAMPLE_EVENT, LIVE_SAMPLE_GUESTS } from "@/lib/live-sample";
import { parseRules } from "@/lib/parse/rules";
import { parseRosterFile, parseRosterJson } from "@/lib/roster";
import { SAMPLE_GUESTS } from "@/lib/sample-data";

afterEach(() => {
  delete process.env.RESEND_API_KEY;
});

describe("live test event (EV-LIVE1)", () => {
  it("the runbook replies give exactly the expected final headcount", () => {
    const r = parseRosterJson({ guests: LIVE_SAMPLE_GUESTS, event: LIVE_SAMPLE_EVENT });
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    for (const x of LIVE_RUNBOOK) expect(parseRules(x.text).confident).toBe(true);
    const replies = LIVE_RUNBOOK.map((x, i) => ({ ...x, seq: i + 1, parsed: parseRules(x.text).parsed }));
    const sim = simulate(r.roster, replies, LIVE_SAMPLE_EVENT.rsvp_window_minutes);
    expect(sim.finalReport).toBe(LIVE_EXPECTED_FINAL);
    expect(sim.outbox.filter((e) => e.kind === "escalation").map((e) => e.subject)).toEqual(["[EV-LIVE1] ESCALATION [G004]"]);
    expect(sim.outbox.filter((e) => e.kind === "clarification").map((e) => e.guest_id)).toEqual(["G002"]);
  });

  it("uses five distinct plus-addresses on the owner's domain", () => {
    const r = parseRosterJson({ guests: LIVE_SAMPLE_GUESTS, event: LIVE_SAMPLE_EVENT });
    expect(r.ok && new Set(r.roster.guests.map((g) => g.email)).size).toBe(5);
    expect(LIVE_SAMPLE_GUESTS.every((g) => /^shrikar_mahajankatti\+g\d@pg27\.mesaschool\.co$/.test(g.email))).toBe(true);
  });

  it("fixtures/live-test.xlsx parses to the same event", async () => {
    const bytes = readFileSync(path.resolve(__dirname, "..", "fixtures", "live-test.xlsx"));
    const r = await parseRosterFile(new Uint8Array(bytes), "live-test.xlsx");
    expect(r.ok && r.roster.event.event_id).toBe("EV-LIVE1");
    expect(r.ok && r.roster.guests.map((g) => g.email)).toEqual(LIVE_SAMPLE_GUESTS.map((g) => g.email));
  });

  it("GET /api/sample serves it only in live mode; demo mode keeps the EV-01 sample", async () => {
    const demo = await sample();
    expect(demo.headers.get("content-disposition")).toContain("sample.xlsx");
    const d = await parseRosterFile(new Uint8Array(await demo.arrayBuffer()), "sample.xlsx");
    expect(d.ok && d.roster.guests.map((g) => g.email)).toEqual(SAMPLE_GUESTS.map((g) => g.email));

    process.env.RESEND_API_KEY = "re_test";
    const live = await sample();
    expect(live.headers.get("content-disposition")).toContain("live-test.xlsx");
    const l = await parseRosterFile(new Uint8Array(await live.arrayBuffer()), "live-test.xlsx");
    expect(l.ok && l.roster.event.event_id).toBe("EV-LIVE1");
  });
});
