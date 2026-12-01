export type Intent = "attending" | "declined" | "maybe" | "unclear" | "stop";

export interface ParsedReply {
  intent: Intent;
  plus_ones: number;
  dietary: string[];
}

export interface Guest {
  guest_id: string;
  name: string;
  email: string;
  vip: boolean;
  /** Spreadsheet row number (JSON input: index + 2). */
  row: number;
  /** The address exactly as written (trimmed), when it differs from the lowercased `email`. Live runs send to it. */
  email_as_written?: string;
}

export interface EventInfo {
  event_id: string;
  event_name: string;
  venue_capacity: number;
  host_email: string;
  reminder_gap_minutes: number;
  rsvp_window_minutes: number;
  /** host_email exactly as written (trimmed), when it differs from the lowercased one. Live runs only. */
  host_email_as_written?: string;
}

export interface Roster {
  event: EventInfo;
  guests: Guest[];
}

export interface RosterError {
  sheet: "file" | "Guests" | "Event";
  row: number;
  message: string;
}

/** Partial event info recovered from an invalid file, used to address the input-error email. */
export interface PartialEvent {
  event_id: string;
  event_name: string;
  host_email: string | null;
}

export type RosterResult =
  | { ok: true; roster: Roster }
  | { ok: false; errors: RosterError[]; partial: PartialEvent };

export interface StoredReply {
  seq: number;
  guest_id: string;
  text: string;
  at_minute: number;
  parsed: ParsedReply;
  /** Arrived after the RSVP window closed: logged, never applied. */
  late?: boolean;
}

export type EmailKind =
  | "invite"
  | "reminder"
  | "clarification"
  | "waitlisted"
  | "escalation"
  | "final"
  | "input_error";

export interface Email {
  id: number;
  minute: number;
  to: string;
  subject: string;
  body: string;
  kind: EmailKind;
  guest_id: string | null;
}

export type FinalStatus = "ATTENDING" | "DECLINED" | "WAITLISTED" | "NO_REPLY";
/** UNRESOLVED = still maybe/unclear after the one clarification (final, reported via STATUS_FOR_UNRESOLVED_MAYBE). */
export type OpenStatus = "INVITED" | "YES" | "CLARIFYING" | "UNRESOLVED" | "DECLINED" | "STOPPED";

export interface GuestView {
  id: string;
  name: string;
  email: string;
  vip: boolean;
  status: OpenStatus | FinalStatus;
  party: number;
  dietary: string[];
  emailsSent: number;
}

export type ReplyOutcome = "applied" | "late" | "ignored_final" | "pending";

export interface ReplyLogEntry {
  seq: number;
  guest_id: string;
  at_minute: number;
  text: string;
  intent: Intent;
  outcome: ReplyOutcome;
}

export interface SimResult {
  guests: GuestView[];
  outbox: Email[];
  closed: boolean;
  finalReport: string | null;
  replyLog: ReplyLogEntry[];
}
