import type { EventInfo } from "@/lib/types";

/** Plain sample data (no exceljs), safe to import from client components. */

export interface SampleGuest {
  guest_id: string;
  name: string;
  email: string;
  vip: string;
}

export const SAMPLE_EVENT: EventInfo = {
  event_id: "EV-01",
  event_name: "Basil & Brass Diwali Dinner",
  venue_capacity: 5,
  host_email: "host@basilbrass.example.com",
  reminder_gap_minutes: 15,
  rsvp_window_minutes: 45,
};

export const SAMPLE_GUESTS: SampleGuest[] = [
  { guest_id: "G001", name: "Aarav Mehta", email: "aarav.mehta@example.com", vip: "Yes" },
  { guest_id: "G002", name: "Diya Sharma", email: "diya.sharma@example.com", vip: "No" },
  { guest_id: "G003", name: "Kabir Rao", email: "kabir.rao@example.com", vip: "No" },
  { guest_id: "G004", name: "Ananya Iyer", email: "ananya.iyer@example.com", vip: "Yes" },
  { guest_id: "G005", name: "Rohan Kulkarni", email: "rohan.kulkarni@example.com", vip: "No" },
  { guest_id: "G006", name: "Ishita Desai", email: "ishita.desai@example.com", vip: "No" },
  { guest_id: "G007", name: "Vihaan Joshi", email: "vihaan.joshi@example.com", vip: "No" },
  { guest_id: "G008", name: "Meera Nair", email: "meera.nair@example.com", vip: "No" },
  { guest_id: "G009", name: "Arjun Patil", email: "arjun.patil@example.com", vip: "No" },
];

export interface ScriptedReply {
  guest_id: string;
  text: string;
  at_minute: number;
}

/** The demo script: one reply per rule in the brief (G004 and G009 stay silent). */
export const SAMPLE_REPLIES: ScriptedReply[] = [
  { guest_id: "G001", text: "Yes, will bring my wife, she's vegan", at_minute: 2 },
  { guest_id: "G002", text: "Sorry, can't make it", at_minute: 3 },
  { guest_id: "G003", text: "maybe, let me check", at_minute: 4 },
  { guest_id: "G005", text: "please stop emailing me", at_minute: 5 },
  { guest_id: "G006", text: "count me in +1", at_minute: 6 },
  { guest_id: "G007", text: "yes, jain food please", at_minute: 8 },
  { guest_id: "G008", text: "maybe", at_minute: 9 },
  { guest_id: "G008", text: "hmm not sure", at_minute: 12 },
  { guest_id: "G003", text: "yes coming, vegetarian", at_minute: 20 },
];

export const SAMPLE_FINAL_REPORT = [
  "G001 | ATTENDING | 2",
  "G002 | DECLINED | 0",
  "G003 | WAITLISTED | 0",
  "G004 | NO_REPLY | 0",
  "G005 | DECLINED | 0",
  "G006 | ATTENDING | 2",
  "G007 | ATTENDING | 1",
  "G008 | DECLINED | 0",
  "G009 | NO_REPLY | 0",
  "",
  "Total headcount: 5",
  "Dietary requirements:",
  "jain: 1",
  "vegan: 1",
  "Escalated VIPs (not counted): G004",
].join("\n");
