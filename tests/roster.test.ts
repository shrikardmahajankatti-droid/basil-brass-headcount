import { describe, expect, it } from "vitest";
import { parseRosterFile, parseRosterJson } from "@/lib/roster";
import { buildXlsx, sampleSpec, longWindowSpec, INVALID_CASES, SAMPLE_EVENT, SAMPLE_GUESTS } from "@/lib/fixtures";
import type { RosterResult } from "@/lib/types";

function expectOk(r: RosterResult) {
  if (!r.ok) throw new Error("expected ok, got errors: " + JSON.stringify(r.errors));
  return r.roster;
}
function expectErr(r: RosterResult) {
  if (r.ok) throw new Error("expected errors, got ok");
  return r;
}

describe("roster: valid input", () => {
  it("parses the sample workbook", async () => {
    const roster = expectOk(await parseRosterFile(await buildXlsx(sampleSpec()), "sample.xlsx"));
    expect(roster.event).toEqual(SAMPLE_EVENT);
    expect(roster.guests.map((g) => g.guest_id)).toEqual(SAMPLE_GUESTS.map((g) => g.guest_id));
    expect(roster.guests.filter((g) => g.vip).map((g) => g.guest_id)).toEqual(["G001", "G004"]);
    expect(roster.guests[0].row).toBe(2);
  });

  it("matches sheet names and headers case-insensitively, trimmed, spaces = underscores; ignores blank rows", async () => {
    const buf = await buildXlsx({
      sheets: [
        {
          name: " guests ",
          rows: [
            [" Guest ID ", "NAME", "Email", "VIP"],
            ["G1", "Asha", "asha@example.com", "y"],
            [null, null, null, null],
            ["", "  ", "", ""],
            ["G2", "Ravi", "RAVI@example.com", "TRUE"],
          ],
        },
        {
          name: "EVENT",
          rows: [
            ["Event ID", "event name", "Venue Capacity", "HOST_EMAIL", "reminder gap minutes", "RSVP_Window_Minutes"],
            [null, null, null, null, null, null],
            ["EV-9", "Test", 10, "host@example.com", 10, 30],
          ],
        },
      ],
    });
    const roster = expectOk(await parseRosterFile(buf, "x.xlsx"));
    expect(roster.guests).toHaveLength(2);
    expect(roster.guests[0].vip).toBe(true);
    expect(roster.guests[1].vip).toBe(true);
    expect(roster.guests[1].row).toBe(5);
    expect(roster.event.event_id).toBe("EV-9");
    expect(roster.event.rsvp_window_minutes).toBe(30);
  });

  it("extracts text from hyperlink, rich-text and formula cells and strips mailto:", async () => {
    const buf = await buildXlsx({
      sheets: [
        {
          name: "Guests",
          rows: [
            ["guest_id", "name", "email", "vip"],
            ["G1", { richText: [{ text: "As" }, { text: "ha" }] }, { text: "asha@example.com", hyperlink: "mailto:asha@example.com" }, "No"],
            ["G2", "Ravi", { text: "mailto:ravi@example.com", hyperlink: "mailto:ravi@example.com" }, { formula: "\"n\"", result: "n" }],
            [{ formula: "\"G\"&3", result: "G3" }, "Meera", "MAILTO:meera@example.com", null],
          ],
        },
        {
          name: "Event",
          rows: [
            ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"],
            ["EV-2", "Brunch", { formula: "2*5", result: 10 }, { text: "host@example.com", hyperlink: "mailto:host@example.com" }, "15", 45],
          ],
        },
      ],
    });
    const roster = expectOk(await parseRosterFile(buf, "x.xlsx"));
    expect(roster.guests.map((g) => [g.guest_id, g.name, g.email, g.vip])).toEqual([
      ["G1", "Asha", "asha@example.com", false],
      ["G2", "Ravi", "ravi@example.com", false],
      ["G3", "Meera", "meera@example.com", false],
    ]);
    expect(roster.event.venue_capacity).toBe(10);
    expect(roster.event.host_email).toBe("host@example.com");
    expect(roster.event.reminder_gap_minutes).toBe(15);
  });

  it.each([
    ["Yes", true], ["yes", true], ["Y", true], ["true", true], ["TRUE", true], ["1", true], [1, true], [true, true],
    ["No", false], ["n", false], ["False", false], ["0", false], [0, false], [false, false], ["", false], [null, false],
  ])("vip %s -> %s", (vip, expected) => {
    const r = expectOk(
      parseRosterJson({ guests: [{ guest_id: "G1", name: "A", email: "a@example.com", vip }], event: SAMPLE_EVENT }),
    );
    expect(r.guests[0].vip).toBe(expected);
  });

  it("accepts any positive RSVP window, including more than 120 minutes", async () => {
    const roster = expectOk(await parseRosterFile(await buildXlsx(longWindowSpec()), "long-window.xlsx"));
    expect(roster.event.rsvp_window_minutes).toBe(180);
    for (const w of [121, 1440, 10_080]) {
      const r = expectOk(parseRosterJson({ guests: SAMPLE_GUESTS, event: { ...SAMPLE_EVENT, rsvp_window_minutes: w } }));
      expect(r.event.rsvp_window_minutes).toBe(w);
    }
  });

  it("accepts the JSON form", () => {
    const r = expectOk(parseRosterJson({ guests: SAMPLE_GUESTS, event: SAMPLE_EVENT }));
    expect(r.guests).toHaveLength(9);
    expect(r.guests[2].row).toBe(4);
  });
});

describe("roster: errors", () => {
  it.each(INVALID_CASES.map((c) => [c.key, c] as const))("%s is rejected with the right error", async (_key, c) => {
    const input = await c.build();
    const r = expectErr(await parseRosterFile(input.buffer, input.filename));
    const text = r.errors.map((e) => e.message).join("\n");
    expect(text).toContain(c.expectError);
    expect(r.partial.host_email !== null).toBe(c.hostEmailValid);
  });

  it("collects ALL errors instead of stopping at the first", async () => {
    const buf = await buildXlsx({
      sheets: [
        {
          name: "Guests",
          rows: [
            ["guest_id", "name", "email", "vip"],
            ["G1", "A", "a@example.com", "yes"],
            ["G1", "B", "b@example.com", "no"],
            ["", "C", "c@example.com", "no"],
            ["G4", "D", "not-an-email", "no"],
            ["G5", "E", "A@example.com", "perhaps"],
            ["G6", "F", "", ""],
          ],
        },
        {
          name: "Event",
          rows: [
            ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"],
            ["", "Gala", "ten", "host@example.com", -5, 0],
          ],
        },
      ],
    });
    const r = expectErr(await parseRosterFile(buf, "bad.xlsx"));
    const text = r.errors.map((e) => `${e.message} (row ${e.row})`).join("\n");
    for (const needle of [
      'duplicate guest_id "G1" (row 3)',
      "missing guest_id (row 4)",
      'invalid email "not-an-email"',
      'duplicate email "a@example.com"',
      'invalid vip value "perhaps"',
      "missing email",
      "missing event_id",
      "venue_capacity must be a positive integer",
      "reminder_gap_minutes must be a positive integer",
      "rsvp_window_minutes must be a positive integer",
    ]) {
      expect(text).toContain(needle);
    }
    expect(r.errors.length).toBeGreaterThanOrEqual(10);
    expect(r.partial).toEqual({ event_id: "", event_name: "Gala", host_email: "host@example.com" });
  });

  it("rejects garbage, empty and non-xlsx input without throwing", async () => {
    const cases: [Uint8Array, string | undefined, string][] = [
      [new Uint8Array(), "a.xlsx", "File is empty"],
      [new TextEncoder().encode("hello,world"), "a.xlsx", "not an .xlsx"],
      [new TextEncoder().encode("guest_id,name"), "guests.csv", "not an .xlsx"],
      [new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8]), "a.xlsx", "could not be read"],
      [new Uint8Array(4096).map((_, i) => (i * 37) % 256), undefined, "not an .xlsx"],
    ];
    for (const [bytes, name, needle] of cases) {
      const r = expectErr(await parseRosterFile(bytes, name));
      expect(r.errors.map((e) => e.message).join("\n")).toContain(needle);
      expect(r.errors[0].row).toBe(0);
    }
  });

  it("rejects malformed JSON bodies without throwing", () => {
    for (const body of [null, 42, "x", {}, { guests: "no" }, { guests: [], event: null }]) {
      const r = expectErr(parseRosterJson(body));
      expect(r.errors.length).toBeGreaterThan(0);
    }
  });
});
