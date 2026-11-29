/** Scenario data for the demo test pack. Each scenario: roster, scripted replies, expected final report, checks. */
import type ExcelJS from "exceljs";
import { EVENT_HEADERS, GUEST_HEADERS, type WorkbookSpec } from "../lib/fixtures";
import type { Email, SimResult } from "../lib/types";

export interface ScriptedReply {
  guest_id: string;
  text: string;
  at_minute: number;
}

type Check = [string, (sim: SimResult, to: (email: string) => Email[]) => boolean];

export interface Scenario {
  file: string;
  event: Record<string, ExcelJS.CellValue>;
  guests: ExcelJS.CellValue[][];
  replies: ScriptedReply[];
  expectedReport: string;
  checks: Check[];
}

const HOST = "host@basilbrass.example.com";
const event = (id: string, name: string, capacity: number, gap = 15, window = 45) => ({
  event_id: id,
  event_name: name,
  venue_capacity: capacity,
  host_email: HOST,
  reminder_gap_minutes: gap,
  rsvp_window_minutes: window,
});
const g = (id: string, name: string, vip = false): ExcelJS.CellValue[] => [
  id,
  name,
  `${name.toLowerCase().replace(/ /g, ".")}@example.com`,
  vip ? "Yes" : "No",
];
const email = (name: string) => `${name.toLowerCase().replace(/ /g, ".")}@example.com`;
const report = (...lines: string[]) => lines.join("\n");
const kinds = (emails: Email[]) => emails.map((e) => e.kind).join(",");
const status = (sim: SimResult, id: string) => sim.guests.find((x) => x.id === id)?.status;
const reportTotal = (sim: SimResult) => Number(/Total headcount: (\d+)/.exec(sim.finalReport ?? "")?.[1] ?? NaN);

export const SCENARIOS: Scenario[] = [
  {
    file: "01-happy-path.xlsx",
    event: event("EV-T1", "Sharma Anniversary Dinner", 20),
    guests: [
      g("G001", "Priya Sharma", true),
      g("G002", "Rohan Iyer"),
      g("G003", "Ananya Reddy"),
      g("G004", "Vikram Nair"),
      g("G005", "Meera Joshi"),
      g("G006", "Arjun Kapoor"),
    ],
    replies: [
      { guest_id: "G001", text: "Yes, I'll be there with my husband", at_minute: 2 },
      { guest_id: "G002", text: "Yes, coming alone", at_minute: 3 },
      { guest_id: "G003", text: "Sorry, can't make it, I'm travelling", at_minute: 4 },
      { guest_id: "G004", text: "Count me in, vegetarian please", at_minute: 5 },
      { guest_id: "G005", text: "Yes! Bringing my mother", at_minute: 6 },
      { guest_id: "G006", text: "No, sorry, I won't be able to come", at_minute: 7 },
    ],
    expectedReport: report(
      "G001 | ATTENDING | 2",
      "G002 | ATTENDING | 1",
      "G003 | DECLINED | 0",
      "G004 | ATTENDING | 1",
      "G005 | ATTENDING | 2",
      "G006 | DECLINED | 0",
      "",
      "Total headcount: 6",
      "Dietary requirements:",
      "vegetarian: 1",
    ),
    checks: [
      ["no reminders, clarifications, waitlist or escalation emails", (sim) => sim.outbox.every((e) => ["invite", "final"].includes(e.kind))],
      ["7 emails in all: 6 invites + 1 final", (sim) => sim.outbox.length === 7],
    ],
  },
  {
    file: "02-capacity-overflow.xlsx",
    event: event("EV-T2", "Malhotra Engagement Lunch", 9),
    guests: [
      g("G001", "Kavya Menon", true),
      g("G002", "Aditya Rao"),
      g("G003", "Sneha Pillai"),
      g("G004", "Karan Malhotra"),
      g("G005", "Ishita Banerjee"),
      g("G006", "Rahul Desai", true),
    ],
    replies: [
      { guest_id: "G002", text: "Yes, coming +2", at_minute: 2 },
      { guest_id: "G003", text: "Yes, coming with my sister", at_minute: 3 },
      { guest_id: "G004", text: "Yes, I'll come", at_minute: 5 },
      { guest_id: "G005", text: "Yes, coming with my parents", at_minute: 6 },
      { guest_id: "G006", text: "Yes, just me", at_minute: 10 },
      { guest_id: "G001", text: "Yes, coming with my husband and 2 kids", at_minute: 25 },
    ],
    expectedReport: report(
      "G001 | ATTENDING | 4",
      "G002 | ATTENDING | 3",
      "G003 | WAITLISTED | 0",
      "G004 | ATTENDING | 1",
      "G005 | WAITLISTED | 0",
      "G006 | ATTENDING | 1",
      "",
      "Total headcount: 9",
      "Dietary requirements:",
      "none",
    ),
    checks: [
      ["total never exceeds capacity (9)", (sim) => reportTotal(sim) <= 9],
      ["late-replying VIP G001 (party 4) is still seated", (sim) => status(sim, "G001") === "ATTENDING"],
      ["G003 and G005 each get one Waitlisted email", (_s, to) =>
        to(email("Sneha Pillai")).filter((e) => e.kind === "waitlisted").length === 1 &&
        to(email("Ishita Banerjee")).filter((e) => e.kind === "waitlisted").length === 1],
      ["seated guests get no email at close (minute 45)", (_s, to) =>
        ["Kavya Menon", "Aditya Rao", "Karan Malhotra", "Rahul Desai"].every((n) => to(email(n)).every((e) => e.minute < 45))],
    ],
  },
  {
    file: "03-declines-and-stops.xlsx",
    event: event("EV-T3", "Gupta Housewarming", 15),
    guests: [
      g("G001", "Neha Gupta"),
      g("G002", "Siddharth Verma"),
      g("G003", "Pooja Kulkarni"),
      g("G004", "Manish Tiwari"),
      g("G005", "Divya Saxena"),
    ],
    replies: [
      { guest_id: "G001", text: "Unfortunately I can't attend, sorry", at_minute: 1 },
      { guest_id: "G002", text: "Please stop emailing me", at_minute: 1 },
      { guest_id: "G003", text: "Yes, coming", at_minute: 2 },
      { guest_id: "G004", text: "Yes, with my wife", at_minute: 3 },
    ],
    expectedReport: report(
      "G001 | DECLINED | 0",
      "G002 | DECLINED | 0",
      "G003 | ATTENDING | 1",
      "G004 | ATTENDING | 2",
      "G005 | NO_REPLY | 0",
      "",
      "Total headcount: 3",
      "Dietary requirements:",
      "none",
    ),
    checks: [
      ["G001 (declined) gets the invite only", (_s, to) => kinds(to(email("Neha Gupta"))) === "invite"],
      ["G002 (stop) gets the invite only", (_s, to) => kinds(to(email("Siddharth Verma"))) === "invite"],
      ["G005 (silent) still gets 2 reminders, for contrast", (_s, to) => kinds(to(email("Divya Saxena"))) === "invite,reminder,reminder"],
    ],
  },
  {
    file: "04-maybe-unresolved.xlsx",
    event: event("EV-T4", "Chatterjee Durga Puja Brunch", 12),
    guests: [g("G001", "Riya Chatterjee"), g("G002", "Harsh Agarwal"), g("G003", "Tanvi Bhatt")],
    replies: [
      { guest_id: "G003", text: "Yes, I'll be there", at_minute: 1 },
      { guest_id: "G001", text: "maybe, let me check my schedule", at_minute: 3 },
      { guest_id: "G002", text: "maybe", at_minute: 4 },
      { guest_id: "G001", text: "not sure yet, depends on work", at_minute: 10 },
      { guest_id: "G002", text: "Yes, coming with my brother", at_minute: 12 },
    ],
    expectedReport: report(
      "G001 | DECLINED | 0",
      "G002 | ATTENDING | 2",
      "G003 | ATTENDING | 1",
      "",
      "Total headcount: 3",
      "Dietary requirements:",
      "none",
    ),
    checks: [
      ["G001 gets exactly one clarification and nothing else after it", (_s, to) => kinds(to(email("Riya Chatterjee"))) === "invite,clarification"],
      ["G002 resolves after the clarification and is counted", (_s, to) => kinds(to(email("Harsh Agarwal"))) === "invite,clarification"],
    ],
  },
  {
    file: "05-plus-ones-dietary.xlsx",
    event: event("EV-T5", "Khanna Family Diwali Feast", 30),
    guests: [
      g("G001", "Arnav Khanna", true),
      g("G002", "Lakshmi Subramanian"),
      g("G003", "Farhan Qureshi"),
      g("G004", "Nisha Rajput"),
      g("G005", "Dev Patel"),
      g("G006", "Simran Kaur"),
    ],
    replies: [
      { guest_id: "G001", text: "Yes! Coming with my wife and 3 kids. She is vegan, they are vegetarian", at_minute: 2 },
      { guest_id: "G002", text: "Yes +4, all of us eat jain food", at_minute: 3 },
      { guest_id: "G003", text: "Count me in with 2 friends, halal please", at_minute: 4 },
      { guest_id: "G004", text: "Yes, gluten free for me", at_minute: 5 },
      { guest_id: "G005", text: "Yes, coming with my parents, dairy free please", at_minute: 6 },
      { guest_id: "G006", text: "Yes, just me", at_minute: 7 },
    ],
    expectedReport: report(
      "G001 | ATTENDING | 5",
      "G002 | ATTENDING | 5",
      "G003 | ATTENDING | 3",
      "G004 | ATTENDING | 1",
      "G005 | ATTENDING | 3",
      "G006 | ATTENDING | 1",
      "",
      "Total headcount: 18",
      "Dietary requirements:",
      "dairy-free: 1",
      "gluten-free: 1",
      "halal: 1",
      "jain: 1",
      "vegan: 1",
      "vegetarian: 1",
    ),
    checks: [["total = sum of every party including plus-ones (18)", (sim) => reportTotal(sim) === 18]],
  },
  {
    file: "06-second-reminder-edge.xlsx",
    event: event("EV-T6", "Iyer Retirement Evening", 20),
    guests: [
      g("G001", "Lalitha Iyer"),
      g("G002", "Abhishek Jain"),
      g("G003", "Shreya Ghosh"),
      g("G004", "Nikhil Bose"),
      g("G005", "Pallavi Shetty"),
    ],
    replies: [
      { guest_id: "G001", text: "Yes, coming", at_minute: 20 },
      { guest_id: "G005", text: "Yes, sorry for the delay, I'll be there", at_minute: 35 },
    ],
    expectedReport: report(
      "G001 | ATTENDING | 1",
      "G002 | NO_REPLY | 0",
      "G003 | NO_REPLY | 0",
      "G004 | NO_REPLY | 0",
      "G005 | ATTENDING | 1",
      "",
      "Total headcount: 2",
      "Dietary requirements:",
      "none",
    ),
    checks: [
      ["G002-G004 each get exactly 2 reminders, at minutes 15 and 30", (_s, to) =>
        ["Abhishek Jain", "Shreya Ghosh", "Nikhil Bose"].every((n) =>
          to(email(n)).filter((e) => e.kind === "reminder").map((e) => e.minute).join(",") === "15,30")],
      ["no third reminder at minute 45 (= 3 x gap)", (sim) => !sim.outbox.some((e) => e.kind === "reminder" && e.minute >= 45)],
      ["G001 replied after reminder 1, so gets no reminder 2", (_s, to) => kinds(to(email("Lalitha Iyer"))) === "invite,reminder"],
      ["G005 replied after reminder 2 and is counted", (sim) => status(sim, "G005") === "ATTENDING"],
      ["no ESCALATION (no VIPs)", (sim) => !sim.outbox.some((e) => e.kind === "escalation")],
    ],
  },
  {
    file: "07-vip-no-reply.xlsx",
    event: event("EV-T7", "Menon Charity Gala", 20),
    guests: [
      g("G001", "Suresh Menon", true),
      g("G002", "Anjali Deshpande", true),
      g("G003", "Gaurav Sinha"),
      g("G004", "Ritu Mishra"),
    ],
    replies: [
      { guest_id: "G002", text: "Yes, coming with my husband", at_minute: 3 },
      { guest_id: "G004", text: "Yes, I'll be there", at_minute: 5 },
    ],
    expectedReport: report(
      "G001 | NO_REPLY | 0",
      "G002 | ATTENDING | 2",
      "G003 | NO_REPLY | 0",
      "G004 | ATTENDING | 1",
      "",
      "Total headcount: 3",
      "Dietary requirements:",
      "none",
      "Escalated VIPs (not counted): G001",
    ),
    checks: [
      ["exactly one ESCALATION, [G001], to the host", (sim) => {
        const esc = sim.outbox.filter((e) => e.kind === "escalation");
        return esc.length === 1 && esc[0].subject === "[EV-T7] ESCALATION [G001]" && esc[0].to === HOST;
      }],
      ["ESCALATION is sent before the Final headcount", (sim) =>
        sim.outbox.findIndex((e) => e.kind === "escalation") < sim.outbox.findIndex((e) => e.kind === "final")],
      ["silent non-VIP G003 is not escalated", (sim) => !sim.outbox.some((e) => e.subject.includes("[G003]"))],
    ],
  },
];

const goodEvent = (id: string) => EVENT_HEADERS.map((h) => (event(id, "Rao Sangeet Night", 20) as Record<string, ExcelJS.CellValue>)[h] ?? null);
const badGuests = [g("G001", "Aarti Rao", true), g("G002", "Kunal Shah"), g("G003", "Zoya Khan")];

export interface BadFile {
  file: string;
  eventId: string;
  expectError: string;
  /** Whether the host address is usable, so one Input error email is sent. */
  hostEmail: boolean;
  spec: WorkbookSpec;
}

export const BAD_FILES: BadFile[] = [
  {
    file: "08a-missing-guests-sheet.xlsx",
    eventId: "EV-T8",
    expectError: "Missing Guests sheet",
    hostEmail: true,
    spec: { sheets: [{ name: "Event", rows: [EVENT_HEADERS, goodEvent("EV-T8")] }] },
  },
  {
    file: "08b-empty-guest-list.xlsx",
    eventId: "EV-T9",
    expectError: "guest list is empty",
    hostEmail: true,
    spec: {
      sheets: [
        { name: "Guests", rows: [GUEST_HEADERS] },
        { name: "Event", rows: [EVENT_HEADERS, goodEvent("EV-T9")] },
      ],
    },
  },
  {
    file: "08c-guest-missing-email.xlsx",
    eventId: "EV-T10",
    expectError: "missing email for G002 (row 3)",
    hostEmail: true,
    spec: {
      sheets: [
        { name: "Guests", rows: [GUEST_HEADERS, badGuests[0], ["G002", "Kunal Shah", null, "No"], badGuests[2]] },
        { name: "Event", rows: [EVENT_HEADERS, goodEvent("EV-T10")] },
      ],
    },
  },
  {
    file: "08d-event-missing-host-email.xlsx",
    eventId: "EV-T11",
    expectError: "missing host_email",
    hostEmail: false,
    spec: {
      sheets: [
        { name: "Guests", rows: [GUEST_HEADERS, ...badGuests] },
        { name: "Event", rows: [EVENT_HEADERS, goodEvent("EV-T11").map((v, i) => (EVENT_HEADERS[i] === "host_email" ? null : v))] },
      ],
    },
  },
];
