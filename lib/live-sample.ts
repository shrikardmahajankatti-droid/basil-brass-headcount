/**
 * The live-mode test event (basil-brass-live only): the owner's own plus-addresses, so a real end-to-end run
 * emails nobody else. In demo mode the EV-01 sample is unchanged.
 */
import { EVENT_HEADERS, GUEST_HEADERS, type WorkbookSpec } from "@/lib/fixtures";

const base = "shrikar_mahajankatti";
const domain = "pg27.mesaschool.co";
const addr = (tag: string) => `${base}+${tag}@${domain}`;

export const LIVE_SAMPLE_EVENT = {
  event_id: "EV-LIVE1",
  event_name: "Live Email Test",
  venue_capacity: 3,
  host_email: addr("host"),
  reminder_gap_minutes: 10,
  rsvp_window_minutes: 40,
};

export const LIVE_SAMPLE_GUESTS = [
  { guest_id: "G001", name: "Guest One", email: addr("g1"), vip: "Yes" },
  { guest_id: "G002", name: "Guest Two", email: addr("g2"), vip: "No" },
  { guest_id: "G003", name: "Guest Three", email: addr("g3"), vip: "No" },
  { guest_id: "G004", name: "Guest Four", email: addr("g4"), vip: "Yes" },
  { guest_id: "G005", name: "Guest Five", email: addr("g5"), vip: "No" },
];

/** The README runbook, in order (minutes are only for the engine check; in real life just reply in this order). */
export const LIVE_RUNBOOK = [
  { guest_id: "G001", text: "Yes, coming with my wife, she's vegan", at_minute: 2 },
  { guest_id: "G002", text: "maybe", at_minute: 3 },
  { guest_id: "G002", text: "yes, vegetarian", at_minute: 5 },
  { guest_id: "G003", text: "stop emailing me", at_minute: 6 },
  { guest_id: "G005", text: "yes", at_minute: 7 },
];

export const LIVE_EXPECTED_FINAL = [
  "G001 | ATTENDING | 2",
  "G002 | ATTENDING | 1",
  "G003 | DECLINED | 0",
  "G004 | NO_REPLY | 0",
  "G005 | WAITLISTED | 0",
  "",
  "Total headcount: 3",
  "Dietary requirements:",
  "vegan: 1",
  "vegetarian: 1",
  "Escalated VIPs (not counted): G004",
].join("\n");

export function liveSampleSpec(): WorkbookSpec {
  return {
    sheets: [
      { name: "Guests", rows: [GUEST_HEADERS, ...LIVE_SAMPLE_GUESTS.map((g) => [g.guest_id, g.name, g.email, g.vip])] },
      { name: "Event", rows: [EVENT_HEADERS, EVENT_HEADERS.map((h) => (LIVE_SAMPLE_EVENT as Record<string, string | number>)[h] ?? null)] },
    ],
  };
}
