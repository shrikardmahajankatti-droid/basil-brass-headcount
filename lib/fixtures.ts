import ExcelJS from "exceljs";
import type { EventInfo } from "@/lib/types";
import { SAMPLE_EVENT, SAMPLE_GUESTS, type SampleGuest } from "@/lib/sample-data";

export { SAMPLE_EVENT, SAMPLE_FINAL_REPORT, SAMPLE_GUESTS, SAMPLE_REPLIES } from "@/lib/sample-data";
export type { SampleGuest, ScriptedReply } from "@/lib/sample-data";

/** Builders for the sample, template and invalid workbooks (used by the API, scripts and tests). */

export interface SheetSpec {
  name: string;
  rows: ExcelJS.CellValue[][];
}
export interface WorkbookSpec {
  sheets: SheetSpec[];
}

export async function buildXlsx(spec: WorkbookSpec): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  for (const sheet of spec.sheets) {
    const ws = wb.addWorksheet(sheet.name);
    sheet.rows.forEach((row, i) => {
      row.forEach((value, j) => {
        if (value !== null && value !== undefined) ws.getCell(i + 1, j + 1).value = value;
      });
    });
  }
  const out = await wb.xlsx.writeBuffer();
  return new Uint8Array(out as ArrayBuffer);
}

export const GUEST_HEADERS = ["guest_id", "name", "email", "vip"];
export const EVENT_HEADERS = [
  "event_id",
  "event_name",
  "venue_capacity",
  "host_email",
  "reminder_gap_minutes",
  "rsvp_window_minutes",
];

function eventRow(e: Partial<Record<keyof EventInfo, ExcelJS.CellValue>>): ExcelJS.CellValue[] {
  return EVENT_HEADERS.map((h) => (e as Record<string, ExcelJS.CellValue>)[h] ?? null);
}

function guestRows(guests: SampleGuest[]): ExcelJS.CellValue[][] {
  return guests.map((g) => [g.guest_id, g.name, g.email, g.vip]);
}

export function sampleSpec(
  overrides: { guests?: ExcelJS.CellValue[][]; event?: Partial<Record<keyof EventInfo, ExcelJS.CellValue>> } = {},
): WorkbookSpec {
  return {
    sheets: [
      { name: "Guests", rows: [GUEST_HEADERS, ...(overrides.guests ?? guestRows(SAMPLE_GUESTS))] },
      { name: "Event", rows: [EVENT_HEADERS, eventRow({ ...SAMPLE_EVENT, ...overrides.event })] },
    ],
  };
}

/** A valid event whose RSVP window is longer than the owner's usual 2 hours (180 min). It must run, not 422. */
export function longWindowSpec(): WorkbookSpec {
  return sampleSpec({ event: { rsvp_window_minutes: 180 } });
}

export function templateSpec(): WorkbookSpec {
  return {
    sheets: [
      { name: "Guests", rows: [GUEST_HEADERS] },
      { name: "Event", rows: [EVENT_HEADERS] },
    ],
  };
}

export interface InvalidCase {
  key: string;
  /** Substring that must appear in the error list. */
  expectError: string;
  /** Whether a valid host_email survives, i.e. whether one Input error email is sent. */
  hostEmailValid: boolean;
  build: () => Promise<{ buffer: Uint8Array; filename: string }>;
}

const sampleGuestsWith = (fn: (rows: ExcelJS.CellValue[][]) => void): ExcelJS.CellValue[][] => {
  const rows = guestRows(SAMPLE_GUESTS);
  fn(rows);
  return rows;
};

const xlsx = (spec: WorkbookSpec, filename: string) => async () => ({ buffer: await buildXlsx(spec), filename });

/** One invalid fixture per error in section 4 of the brief. */
export const INVALID_CASES: InvalidCase[] = [
  {
    key: "empty-file",
    expectError: "File is empty",
    hostEmailValid: false,
    build: async () => ({ buffer: new Uint8Array(), filename: "empty.xlsx" }),
  },
  {
    key: "not-xlsx",
    expectError: "not an .xlsx",
    hostEmailValid: false,
    build: async () => ({ buffer: new TextEncoder().encode("guest_id,name,email\nG001,A,a@example.com\n"), filename: "guests.csv" }),
  },
  {
    key: "unreadable",
    expectError: "could not be read",
    hostEmailValid: false,
    build: async () => {
      const good = await buildXlsx(sampleSpec());
      return { buffer: good.slice(0, 300), filename: "truncated.xlsx" };
    },
  },
  {
    key: "missing-guests-sheet",
    expectError: "Missing Guests sheet",
    hostEmailValid: true,
    build: xlsx({ sheets: [{ name: "Event", rows: sampleSpec().sheets[1].rows }] }, "no-guests.xlsx"),
  },
  {
    key: "missing-event-sheet",
    expectError: "Missing Event sheet",
    hostEmailValid: false,
    build: xlsx({ sheets: [{ name: "Guests", rows: sampleSpec().sheets[0].rows }] }, "no-event.xlsx"),
  },
  {
    key: "missing-column",
    expectError: 'missing required column "email"',
    hostEmailValid: true,
    build: xlsx(
      {
        sheets: [
          { name: "Guests", rows: [["guest_id", "name", "vip"], ...guestRows(SAMPLE_GUESTS).map((r) => [r[0], r[1], r[3]])] },
          sampleSpec().sheets[1],
        ],
      },
      "no-email-column.xlsx",
    ),
  },
  {
    key: "empty-guest-list",
    expectError: "guest list is empty",
    hostEmailValid: true,
    build: xlsx(sampleSpec({ guests: [] }), "empty-guests.xlsx"),
  },
  {
    key: "missing-guest-id",
    expectError: "missing guest_id",
    hostEmailValid: true,
    build: xlsx(sampleSpec({ guests: sampleGuestsWith((r) => (r[2][0] = null)) }), "missing-id.xlsx"),
  },
  {
    key: "duplicate-guest-id",
    expectError: 'duplicate guest_id "G001"',
    hostEmailValid: true,
    build: xlsx(sampleSpec({ guests: sampleGuestsWith((r) => (r[1][0] = "G001")) }), "dup-id.xlsx"),
  },
  {
    key: "missing-email",
    expectError: "missing email",
    hostEmailValid: true,
    build: xlsx(sampleSpec({ guests: sampleGuestsWith((r) => (r[3][2] = null)) }), "missing-email.xlsx"),
  },
  {
    key: "invalid-email",
    expectError: 'invalid email "kabir.rao(at)example"',
    hostEmailValid: true,
    build: xlsx(sampleSpec({ guests: sampleGuestsWith((r) => (r[2][2] = "kabir.rao(at)example")) }), "bad-email.xlsx"),
  },
  {
    key: "duplicate-email",
    expectError: 'duplicate email "aarav.mehta@example.com"',
    hostEmailValid: true,
    build: xlsx(sampleSpec({ guests: sampleGuestsWith((r) => (r[4][2] = "Aarav.Mehta@example.com")) }), "dup-email.xlsx"),
  },
  {
    key: "event-no-data-row",
    expectError: "Event sheet has no data row",
    hostEmailValid: false,
    build: xlsx({ sheets: [sampleSpec().sheets[0], { name: "Event", rows: [EVENT_HEADERS] }] }, "event-empty.xlsx"),
  },
  {
    key: "missing-event-id",
    expectError: "missing event_id",
    hostEmailValid: true,
    build: xlsx(sampleSpec({ event: { event_id: null } }), "no-event-id.xlsx"),
  },
  {
    key: "missing-host-email",
    expectError: "missing host_email",
    hostEmailValid: false,
    build: xlsx(sampleSpec({ event: { host_email: null } }), "no-host.xlsx"),
  },
  {
    key: "invalid-host-email",
    expectError: 'invalid host_email "host-at-basilbrass"',
    hostEmailValid: false,
    build: xlsx(sampleSpec({ event: { host_email: "host-at-basilbrass" } }), "bad-host.xlsx"),
  },
  {
    key: "bad-capacity",
    expectError: "venue_capacity must be a positive integer",
    hostEmailValid: true,
    build: xlsx(sampleSpec({ event: { venue_capacity: 0 } }), "bad-capacity.xlsx"),
  },
  {
    key: "bad-reminder-gap",
    expectError: "reminder_gap_minutes must be a positive integer",
    hostEmailValid: true,
    build: xlsx(sampleSpec({ event: { reminder_gap_minutes: "soon" } }), "bad-gap.xlsx"),
  },
  {
    key: "bad-window",
    expectError: "rsvp_window_minutes must be a positive integer",
    hostEmailValid: true,
    build: xlsx(sampleSpec({ event: { rsvp_window_minutes: 7.5 } }), "bad-window.xlsx"),
  },
  {
    key: "invalid-vip",
    expectError: 'invalid vip value "sometimes"',
    hostEmailValid: true,
    build: xlsx(sampleSpec({ guests: sampleGuestsWith((r) => (r[5][3] = "sometimes")) }), "bad-vip.xlsx"),
  },
];
