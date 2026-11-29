import { describe, expect, it } from "vitest";
import { subjects, prefix, inviteBody, waitlistBody, inputErrorBody } from "@/lib/strings";
import { buildFinalReport, escalatedVipsLine, INCLUDE_ESCALATED_VIPS_LINE, REPORT_LINE_RE } from "@/lib/report";
import { SAMPLE_FINAL_REPORT } from "@/lib/sample-data";

describe("subject contract (exact match)", () => {
  it("prefixes with the event id", () => {
    expect(prefix("EV-01")).toBe("[EV-01] ");
    expect(prefix("")).toBe("[NO-EVENT-ID] ");
    expect(prefix("  ")).toBe("[NO-EVENT-ID] ");
  });

  it("builds every subject exactly", () => {
    expect(subjects.invite("EV-01", "Diwali Dinner")).toBe("[EV-01] RSVP: Diwali Dinner");
    expect(subjects.reminder("EV-01", "Diwali Dinner", 1)).toBe("[EV-01] Reminder 1: RSVP for Diwali Dinner");
    expect(subjects.reminder("EV-01", "Diwali Dinner", 2)).toBe("[EV-01] Reminder 2: RSVP for Diwali Dinner");
    expect(subjects.clarification("EV-01", "Diwali Dinner")).toBe("[EV-01] Quick clarification: Diwali Dinner");
    expect(subjects.waitlisted("EV-01", "Diwali Dinner")).toBe("[EV-01] Waitlisted: Diwali Dinner");
    expect(subjects.escalation("EV-01", "G004")).toBe("[EV-01] ESCALATION [G004]");
    expect(subjects.final("EV-01")).toBe("[EV-01] Final headcount");
    expect(subjects.inputError("EV-01")).toBe("[EV-01] Input error: guest list not processed");
    expect(subjects.inputError("")).toBe("[NO-EVENT-ID] Input error: guest list not processed");
  });

  it("has no seat-confirmed subject (attending guests get no email at close)", () => {
    expect(Object.keys(subjects).sort()).toEqual(
      ["clarification", "escalation", "final", "inputError", "invite", "reminder", "waitlisted"],
    );
  });

  it("invite body asks the three questions", () => {
    const body = inviteBody("Asha", "Diwali Dinner", 45).toLowerCase();
    expect(body).toContain("coming");
    expect(body).toContain("yes/no");
    expect(body).toContain("bringing anyone");
    expect(body).toContain("dietary");
  });

  it("waitlist body contains the required sentence", () => {
    expect(waitlistBody("Asha", "Diwali Dinner")).toContain("You are on the waitlist");
  });

  it("input error body lists every problem as '- <problem> (row N)'", () => {
    const body = inputErrorBody("EV-01", [
      { sheet: "Guests", row: 3, message: "Guests: invalid email \"x\"" },
      { sheet: "file", row: 0, message: "Missing Event sheet" },
    ]);
    const lines = body.split("\n").filter((l) => l.startsWith("- "));
    expect(lines).toEqual(['- Guests: invalid email "x" (row 3)', "- Missing Event sheet (row 0)"]);
  });
});

describe("final headcount report", () => {
  const golden = [
    "G001 | ATTENDING | 2",
    "G002 | DECLINED | 0",
    "G003 | WAITLISTED | 0",
    "G004 | NO_REPLY | 0",
    "",
    "Total headcount: 2",
    "Dietary requirements:",
    "jain: 1",
    "vegan: 1",
    "Escalated VIPs (not counted): G004",
  ].join("\n");

  it("matches the golden format exactly", () => {
    const report = buildFinalReport([
      { id: "G001", status: "ATTENDING", party: 2, dietary: ["vegan", "jain"], escalated: false },
      { id: "G002", status: "DECLINED", party: 0, dietary: ["halal"], escalated: false },
      { id: "G003", status: "WAITLISTED", party: 0, dietary: ["vegetarian"], escalated: false },
      { id: "G004", status: "NO_REPLY", party: 0, dietary: [], escalated: true },
    ]);
    expect(report).toBe(golden);
  });

  it("prints 'none' with no dietary needs and omits the escalation line", () => {
    const report = buildFinalReport([
      { id: "G001", status: "ATTENDING", party: 1, dietary: [], escalated: false },
      { id: "G002", status: "NO_REPLY", party: 0, dietary: [], escalated: false },
    ]);
    expect(report).toBe(
      ["G001 | ATTENDING | 1", "G002 | NO_REPLY | 0", "", "Total headcount: 1", "Dietary requirements:", "none"].join("\n"),
    );
  });

  it("isolates the 'Escalated VIPs' line so it can be dropped in one line", () => {
    expect(INCLUDE_ESCALATED_VIPS_LINE).toBe(true);
    expect(escalatedVipsLine(["G004"])).toBe("Escalated VIPs (not counted): G004");
    expect(escalatedVipsLine([])).toBeNull();
    // Golden sample: the line is the last line, and removing it leaves the rest byte-for-byte intact.
    const lines = SAMPLE_FINAL_REPORT.split("\n");
    expect(lines[lines.length - 1]).toBe(escalatedVipsLine(["G004"]));
    const rows = [
      { id: "G001", status: "ATTENDING" as const, party: 1, dietary: [], escalated: false },
      { id: "G004", status: "NO_REPLY" as const, party: 0, dietary: [], escalated: true },
    ];
    expect(buildFinalReport(rows, { includeEscalatedVipsLine: false })).toBe(
      ["G001 | ATTENDING | 1", "G004 | NO_REPLY | 0", "", "Total headcount: 1", "Dietary requirements:", "none"].join("\n"),
    );
    expect(buildFinalReport(rows)).toBe(buildFinalReport(rows, { includeEscalatedVipsLine: false }) + "\nEscalated VIPs (not counted): G004");
  });

  it("every guest line matches the line regex", () => {
    const lines = golden.split("\n").slice(0, 4);
    for (const line of lines) expect(line).toMatch(REPORT_LINE_RE);
    expect(REPORT_LINE_RE.source).toBe(String.raw`^G\d+ \| (ATTENDING|DECLINED|WAITLISTED|NO_REPLY) \| \d+$`);
  });
});
