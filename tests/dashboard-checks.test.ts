import { describe, expect, it } from "vitest";
import { ruleChecks, summarise, type EventState } from "@/app/_dashboard/checks";
import { simulate } from "@/lib/engine";
import { parseRules } from "@/lib/parse/rules";
import { parseRosterJson } from "@/lib/roster";
import { SAMPLE_EVENT, SAMPLE_GUESTS, SAMPLE_REPLIES } from "@/lib/sample-data";
import type { Roster, StoredReply } from "@/lib/types";
import { SCENARIOS } from "../test-fixtures/scenarios";

function stateFor(roster: Roster, scripted: { guest_id: string; text: string; at_minute: number }[], until: number): EventState {
  const replies: StoredReply[] = scripted.map((r, i) => ({ seq: i + 1, ...r, parsed: parseRules(r.text).parsed }));
  const sim = simulate(roster, replies, until);
  return {
    ok: true,
    runId: "r",
    eventId: roster.event.event_id,
    status: sim.closed ? "closed" : "open",
    virtualNow: until,
    window: roster.event.rsvp_window_minutes,
    event: roster.event,
    guests: sim.guests,
    outbox: sim.outbox,
    finalReport: sim.finalReport,
    replies: sim.replyLog,
  };
}

function sampleRoster(): Roster {
  const r = parseRosterJson({ guests: SAMPLE_GUESTS, event: SAMPLE_EVENT });
  if (!r.ok) throw new Error("sample roster invalid");
  return r.roster;
}

function scenarioRoster(sc: (typeof SCENARIOS)[number]): Roster {
  const guests = sc.guests.map(([guest_id, name, email, vip]) => ({ guest_id, name, email, vip }));
  const r = parseRosterJson({ guests, event: sc.event });
  if (!r.ok) throw new Error(`${sc.file} invalid`);
  return r.roster;
}

describe("dashboard rule checks", () => {
  it("all pass on the closed sample event, and the summary matches the report", () => {
    const s = stateFor(sampleRoster(), SAMPLE_REPLIES, 45);
    const checks = ruleChecks(s);
    expect(checks.filter((c) => c.result !== "pass")).toEqual([]);
    expect(checks).toHaveLength(12);
    expect(summarise(s)).toMatchObject({ invited: 9, attendingGuests: 3, declined: 3, waitlisted: 1, headcount: 5, capacity: 5, final: true });
  });

  it.each(SCENARIOS.map((sc) => [sc.file, sc] as const))("all pass on test-pack scenario %s", (_f, sc) => {
    const checks = ruleChecks(stateFor(scenarioRoster(sc), sc.replies, 45));
    expect(checks.filter((c) => c.result !== "pass")).toEqual([]);
  });

  it("close-time checks wait while the event is open", () => {
    const checks = ruleChecks(stateFor(sampleRoster(), SAMPLE_REPLIES, 20));
    expect(checks.filter((c) => c.result === "pending").map((c) => c.id)).toEqual([
      "capacity", "waitlist-notice", "escalation", "one-final", "total-matches", "dietary",
    ]);
    expect(checks.some((c) => c.result === "fail")).toBe(false);
  });

  it("flags a tampered state: third reminder, re-emailed decliner, over capacity, missing escalation", () => {
    const s = stateFor(sampleRoster(), SAMPLE_REPLIES, 45);
    const g9 = s.outbox.find((e) => e.guest_id === "G009" && e.kind === "reminder")!;
    const g2 = s.outbox.find((e) => e.guest_id === "G002")!;
    s.outbox = [
      ...s.outbox.filter((e) => e.kind !== "escalation"),
      { ...g9, id: 900, minute: 40 },
      { ...g2, id: 901, minute: 30, kind: "reminder" },
    ];
    s.guests = s.guests.map((g) => (g.id === "G003" ? { ...g, status: "ATTENDING", party: 2 } : g));
    const failed = ruleChecks(s).filter((c) => c.result === "fail").map((c) => c.id);
    expect(failed).toEqual(expect.arrayContaining(["max-reminders", "decliners-quiet", "capacity", "escalation"]));
  });

  it("invalid upload: zero guest emails passes", () => {
    const checks = ruleChecks({
      ok: false, runId: "r", eventId: "EV-01", status: "invalid", virtualNow: 0, guests: [], finalReport: null,
      outbox: [{ id: 1, minute: 0, to: "host@x.com", subject: "[EV-01] Input error: guest list not processed", body: "", kind: "input_error", guest_id: null }],
    });
    expect(checks.map((c) => c.result)).toEqual(["pass", "pass"]);
  });
});
