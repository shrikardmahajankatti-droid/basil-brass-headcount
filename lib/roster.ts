import ExcelJS from "exceljs";
import type { EventInfo, Guest, PartialEvent, RosterError, RosterResult } from "@/lib/types";

export const MAX_WINDOW_MINUTES = 120;
const GUEST_REQUIRED = ["guest_id", "name", "email"] as const;
const GUEST_OPTIONAL = ["vip"] as const;
const EVENT_REQUIRED = [
  "event_id",
  "event_name",
  "venue_capacity",
  "host_email",
  "reminder_gap_minutes",
  "rsvp_window_minutes",
] as const;

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:".]{2,}$/;

export function isValidEmail(s: string): boolean {
  return EMAIL_RE.test(s);
}

/** Sheet names and headers: trimmed, case-insensitive, spaces treated as underscores. */
export function normaliseKey(s: string): string {
  return s.trim().toLowerCase().replace(/[\s_]+/g, "_");
}

/** Text of any exceljs cell value (plain, hyperlink, rich text, formula), trimmed, "mailto:" removed. */
export function cellText(value: unknown): string {
  return rawText(value).trim().replace(/^mailto:/i, "").trim();
}

function rawText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (Array.isArray(v.richText)) {
      return v.richText.map((part) => rawText((part as Record<string, unknown>)?.text)).join("");
    }
    if ("text" in v) return rawText(v.text);
    if ("result" in v) return rawText(v.result);
    if ("formula" in v || "sharedFormula" in v || "error" in v) return "";
  }
  return "";
}

interface Table {
  /** normalised header -> column key */
  headers: Set<string>;
  rows: { row: number; cells: Record<string, string> }[];
}

function isBlankRow(cells: Record<string, string>): boolean {
  return Object.values(cells).every((v) => v === "");
}

function tableFromWorksheet(ws: ExcelJS.Worksheet): Table {
  const headerRow = ws.getRow(1);
  const colKeys: (string | null)[] = [];
  const width = Math.max(ws.columnCount, headerRow.cellCount);
  for (let c = 1; c <= width; c++) {
    const h = normaliseKey(cellText(headerRow.getCell(c).value));
    colKeys[c] = h === "" ? null : h;
  }
  const headers = new Set(colKeys.filter((k): k is string => k !== null));
  const rows: Table["rows"] = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const cells: Record<string, string> = {};
    for (let c = 1; c <= width; c++) {
      const key = colKeys[c];
      if (key && !(key in cells)) cells[key] = cellText(row.getCell(c).value);
    }
    if (!isBlankRow(cells)) rows.push({ row: r, cells });
  }
  return { headers, rows };
}

function tableFromObjects(items: unknown[]): Table {
  const headers = new Set<string>();
  const rows: Table["rows"] = [];
  items.forEach((item, i) => {
    const cells: Record<string, string> = {};
    if (item && typeof item === "object" && !Array.isArray(item)) {
      for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
        const key = normaliseKey(k);
        if (key === "") continue;
        headers.add(key);
        cells[key] = cellText(v);
      }
    }
    if (!isBlankRow(cells)) rows.push({ row: i + 2, cells });
  });
  return { headers, rows };
}

function parseVip(s: string): boolean | null {
  const v = s.trim().toLowerCase();
  if (["yes", "y", "true", "1"].includes(v)) return true;
  if (["no", "n", "false", "0", ""].includes(v)) return false;
  return null;
}

function parsePositiveInt(s: string): number | null {
  if (!/^\s*\d+(\.0+)?\s*$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function validate(guestTable: Table | null, eventTable: Table | null, errors: RosterError[]): RosterResult {
  const partial: PartialEvent = { event_id: "", event_name: "", host_email: null };

  // ---- Event sheet
  let event: EventInfo | null = null;
  if (eventTable) {
    const missing = EVENT_REQUIRED.filter((h) => !eventTable.headers.has(h));
    for (const h of missing) errors.push({ sheet: "Event", row: 1, message: `Event: missing required column "${h}"` });
    const first = eventTable.rows[0];
    if (!first) {
      errors.push({ sheet: "Event", row: 2, message: "Event sheet has no data row" });
    } else {
      const c = first.cells;
      const row = first.row;
      const get = (k: string) => c[k] ?? "";
      const has = (k: string) => eventTable.headers.has(k);
      partial.event_id = get("event_id");
      partial.event_name = get("event_name");
      let ok = missing.length === 0;

      if (has("event_id") && get("event_id") === "") {
        errors.push({ sheet: "Event", row, message: "Event: missing event_id" });
        ok = false;
      }
      if (has("host_email")) {
        const host = get("host_email").toLowerCase();
        if (host === "") {
          errors.push({ sheet: "Event", row, message: "Event: missing host_email" });
          ok = false;
        } else if (!isValidEmail(host)) {
          errors.push({ sheet: "Event", row, message: `Event: invalid host_email "${get("host_email")}"` });
          ok = false;
        } else {
          partial.host_email = host;
        }
      }
      const ints: Record<string, number> = {};
      for (const k of ["venue_capacity", "reminder_gap_minutes", "rsvp_window_minutes"] as const) {
        if (!has(k)) continue;
        const n = parsePositiveInt(get(k));
        if (n === null) {
          errors.push({ sheet: "Event", row, message: `Event: ${k} must be a positive integer (got "${get(k)}")` });
          ok = false;
        } else {
          ints[k] = n;
        }
      }
      if (ints.rsvp_window_minutes !== undefined && ints.rsvp_window_minutes > MAX_WINDOW_MINUTES) {
        errors.push({
          sheet: "Event",
          row,
          message: `Event: rsvp_window_minutes must be ${MAX_WINDOW_MINUTES} or less (got ${ints.rsvp_window_minutes})`,
        });
        ok = false;
      }
      if (ok) {
        event = {
          event_id: get("event_id"),
          event_name: get("event_name") || get("event_id"),
          venue_capacity: ints.venue_capacity,
          host_email: partial.host_email as string,
          reminder_gap_minutes: ints.reminder_gap_minutes,
          rsvp_window_minutes: ints.rsvp_window_minutes,
        };
      }
    }
  }

  // ---- Guests sheet
  const guests: Guest[] = [];
  if (guestTable) {
    const missing = GUEST_REQUIRED.filter((h) => !guestTable.headers.has(h));
    for (const h of missing) errors.push({ sheet: "Guests", row: 1, message: `Guests: missing required column "${h}"` });
    if (guestTable.rows.length === 0) {
      errors.push({ sheet: "Guests", row: 2, message: "Guests: guest list is empty" });
    }
    const seenIds = new Set<string>();
    const seenEmails = new Set<string>();
    for (const { row, cells } of guestTable.rows) {
      const id = cells.guest_id ?? "";
      const email = (cells.email ?? "").toLowerCase();
      const label = id === "" ? "" : ` for ${id}`;
      let ok = true;
      if (guestTable.headers.has("guest_id")) {
        if (id === "") {
          errors.push({ sheet: "Guests", row, message: "Guests: missing guest_id" });
          ok = false;
        } else if (seenIds.has(id.toUpperCase())) {
          errors.push({ sheet: "Guests", row, message: `Guests: duplicate guest_id "${id}"` });
          ok = false;
        } else {
          seenIds.add(id.toUpperCase());
        }
      }
      if (guestTable.headers.has("email")) {
        if (email === "") {
          errors.push({ sheet: "Guests", row, message: `Guests: missing email${label}` });
          ok = false;
        } else if (!isValidEmail(email)) {
          errors.push({ sheet: "Guests", row, message: `Guests: invalid email "${cells.email}"${label}` });
          ok = false;
        } else if (seenEmails.has(email)) {
          errors.push({ sheet: "Guests", row, message: `Guests: duplicate email "${email}"${label}` });
          ok = false;
        } else {
          seenEmails.add(email);
        }
      }
      const vip = parseVip(cells.vip ?? "");
      if (vip === null) {
        errors.push({ sheet: "Guests", row, message: `Guests: invalid vip value "${cells.vip}"${label} (use Yes/No)` });
        ok = false;
      }
      if (ok && missing.length === 0) {
        guests.push({ guest_id: id, name: cells.name || id, email, vip: vip === true, row });
      }
    }
  }

  if (errors.length > 0 || !event) return { ok: false, errors, partial };
  return { ok: true, roster: { event, guests } };
}

function findSheet(wb: ExcelJS.Workbook, name: string): ExcelJS.Worksheet | null {
  return wb.worksheets.find((ws) => normaliseKey(ws.name) === name) ?? null;
}

const fileError = (message: string): RosterResult => ({
  ok: false,
  errors: [{ sheet: "file", row: 0, message }],
  partial: { event_id: "", event_name: "", host_email: null },
});

export async function parseRosterFile(
  input: Uint8Array | ArrayBuffer | null | undefined,
  filename?: string,
): Promise<RosterResult> {
  if (!input) return fileError("No file uploaded");
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length === 0) return fileError("File is empty");
  if (filename && !/\.xlsx$/i.test(filename.trim())) {
    return fileError(`File is not an .xlsx workbook (got "${filename.trim()}")`);
  }
  const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (!isZip) return fileError("File is not an .xlsx workbook");

  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer);
  } catch {
    return fileError("File could not be read as an .xlsx workbook");
  }

  const errors: RosterError[] = [];
  let guestTable: Table | null = null;
  let eventTable: Table | null = null;
  try {
    const gs = findSheet(wb, "guests");
    const es = findSheet(wb, "event");
    if (!gs) errors.push({ sheet: "file", row: 0, message: "Missing Guests sheet" });
    else guestTable = tableFromWorksheet(gs);
    if (!es) errors.push({ sheet: "file", row: 0, message: "Missing Event sheet" });
    else eventTable = tableFromWorksheet(es);
  } catch {
    return fileError("File could not be read as an .xlsx workbook");
  }
  return validate(guestTable, eventTable, errors);
}

export function parseRosterJson(body: unknown): RosterResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return fileError('Request body must be JSON { "guests": [...], "event": {...} }');
  }
  const b = body as Record<string, unknown>;
  const errors: RosterError[] = [];
  let guestTable: Table | null = null;
  let eventTable: Table | null = null;
  if (!Array.isArray(b.guests)) errors.push({ sheet: "file", row: 0, message: 'Missing Guests sheet ("guests" array)' });
  else guestTable = tableFromObjects(b.guests);
  if (!b.event || typeof b.event !== "object" || Array.isArray(b.event)) {
    errors.push({ sheet: "file", row: 0, message: 'Missing Event sheet ("event" object)' });
  } else {
    eventTable = tableFromObjects([b.event]);
  }
  return validate(guestTable, eventTable, errors);
}

export const GUEST_COLUMNS = [...GUEST_REQUIRED, ...GUEST_OPTIONAL];
