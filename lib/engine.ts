import { OutboxWriter } from "@/lib/outbox";
import { buildFinalReport, type ReportRow } from "@/lib/report";
import {
  clarificationBody,
  escalationBody,
  inviteBody,
  reminderBody,
  subjects,
  waitlistBody,
} from "@/lib/strings";
import type {
  FinalStatus,
  Guest,
  GuestView,
  OpenStatus,
  ReplyLogEntry,
  Roster,
  SimResult,
  StoredReply,
} from "@/lib/types";

export class GuestNotFoundError extends Error {
  constructor(ref: string) {
    super(`Unknown guest: ${ref}`);
    this.name = "GuestNotFoundError";
  }
}

/** Find the guest a reply belongs to, by guest_id (case-insensitive) or sender email ("Name <a@b.c>" allowed). */
export function resolveGuest(roster: Roster, ref: { guest_id?: string | null; from?: string | null }): Guest {
  const id = ref.guest_id?.trim();
  if (id) {
    const g = roster.guests.find((x) => x.guest_id.toUpperCase() === id.toUpperCase());
    if (!g) throw new GuestNotFoundError(id);
    return g;
  }
  const from = ref.from?.trim();
  if (from) {
    const email = (/<([^>]+)>/.exec(from)?.[1] ?? from).trim().replace(/^mailto:/i, "").toLowerCase();
    const g = roster.guests.find((x) => x.email === email);
    if (!g) throw new GuestNotFoundError(from);
    return g;
  }
  throw new GuestNotFoundError("(no guest_id or from given)");
}

interface GuestState {
  guest: Guest;
  index: number;
  status: OpenStatus;
  replied: boolean;
  clarificationSent: boolean;
  plusOnes: number;
  dietary: string[];
  /** Minute of the first reply that made this guest attending (seat-allocation order). */
  replyMinute: number | null;
  emailsSent: number;
  final: FinalStatus | null;
  escalated: boolean;
}

/**
 * Judgment call: a guest still maybe/unclear after their one clarification (or with no answer by W)
 * "counts as not attending". Reported as DECLINED; change this one line to report them differently.
 */
export const STATUS_FOR_UNRESOLVED_MAYBE: FinalStatus = "DECLINED";

/** Judgment call: a guest who asked to stop being emailed. Reported as DECLINED; flip here. */
export const STATUS_FOR_STOP: FinalStatus = "DECLINED";

const isFinal = (s: OpenStatus) => s === "DECLINED" || s === "STOPPED" || s === "UNRESOLVED";

function finalStatusFor(s: OpenStatus): FinalStatus {
  switch (s) {
    case "INVITED":
      return "NO_REPLY";
    case "STOPPED":
      return STATUS_FOR_STOP;
    case "CLARIFYING":
    case "UNRESOLVED":
      return STATUS_FOR_UNRESOLVED_MAYBE;
    case "DECLINED":
    case "YES": // only reached if not allocated, which close() never leaves
      return "DECLINED";
  }
}

/**
 * Pure, deterministic replay of an event from the roster and the reply log up to `untilMinute`.
 * Same-minute order: invites/reminders, then replies (by at_minute, then seq), then close at W.
 */
export function simulate(roster: Roster, replies: StoredReply[], untilMinute: number): SimResult {
  const ev = roster.event;
  const W = ev.rsvp_window_minutes;
  const G = ev.reminder_gap_minutes;
  const now = Math.max(0, Math.floor(untilMinute));
  const closed = now >= W;

  const outbox = new OutboxWriter([ev.host_email, ...roster.guests.map((g) => g.email)]);
  const states = roster.guests.map(
    (guest, index): GuestState => ({
      guest,
      index,
      status: "INVITED",
      replied: false,
      clarificationSent: false,
      plusOnes: 0,
      dietary: [],
      replyMinute: null,
      emailsSent: 0,
      final: null,
      escalated: false,
    }),
  );
  const byId = new Map(states.map((s) => [s.guest.guest_id, s]));

  const mailGuest = (s: GuestState, minute: number, kind: "invite" | "reminder" | "clarification" | "waitlisted", subject: string, body: string) => {
    outbox.send({ minute, to: s.guest.email, subject, body, kind, guest_id: s.guest.guest_id });
    s.emailsSent += 1;
  };

  // Reply log, in processing order.
  const ordered = [...replies].sort((a, b) => a.at_minute - b.at_minute || a.seq - b.seq);
  const replyLog: ReplyLogEntry[] = ordered.map((r) => ({
    seq: r.seq,
    guest_id: r.guest_id,
    at_minute: r.at_minute,
    text: r.text,
    intent: r.parsed.intent,
    outcome: r.late || r.at_minute > W ? "late" : "pending",
  }));
  const logBySeq = new Map(replyLog.map((l) => [l.seq, l]));

  const applyReply = (r: StoredReply) => {
    const s = byId.get(r.guest_id);
    const log = logBySeq.get(r.seq);
    if (!s || !log || log.outcome === "late") return;
    if (isFinal(s.status)) {
      log.outcome = "ignored_final";
      return;
    }
    log.outcome = "applied";
    s.replied = true;
    const p = r.parsed;
    switch (p.intent) {
      case "stop":
        s.status = "STOPPED";
        break;
      case "declined":
        s.status = "DECLINED";
        break;
      case "maybe":
      case "unclear":
        if (s.clarificationSent) {
          s.status = "UNRESOLVED";
        } else {
          s.clarificationSent = true;
          s.status = "CLARIFYING";
          mailGuest(s, r.at_minute, "clarification", subjects.clarification(ev.event_id, ev.event_name), clarificationBody(s.guest.name, ev.event_name));
        }
        break;
      case "attending":
        s.status = "YES";
        s.plusOnes = p.plus_ones;
        s.dietary = [...p.dietary];
        if (s.replyMinute === null) s.replyMinute = r.at_minute;
        break;
    }
  };

  // Timeline of minutes at which something can happen.
  const reminderMinutes = [G, 2 * G].filter((m) => m < W);
  const points = new Set<number>([0, ...reminderMinutes, W]);
  for (const r of ordered) if (!r.late && r.at_minute <= W) points.add(r.at_minute);
  const timeline = [...points].filter((m) => m <= now).sort((a, b) => a - b);

  for (const m of timeline) {
    if (m === 0) {
      for (const s of states) {
        mailGuest(s, 0, "invite", subjects.invite(ev.event_id, ev.event_name), inviteBody(s.guest.name, ev.event_name, W));
      }
    }
    const n = reminderMinutes.indexOf(m);
    if (n >= 0) {
      const num = (n + 1) as 1 | 2;
      for (const s of states) {
        if (!s.replied && s.status === "INVITED") {
          mailGuest(s, m, "reminder", subjects.reminder(ev.event_id, ev.event_name, num), reminderBody(s.guest.name, ev.event_name, num, W - m));
        }
      }
    }
    for (const r of ordered) if (r.at_minute === m) applyReply(r);
    if (m === W) close(W);
  }

  function close(minute: number) {
    // 1. Seat allocation: VIPs first, then by replyMinute, then input order. Whole parties only.
    const candidates = states
      .filter((s) => s.status === "YES")
      .sort(
        (a, b) =>
          Number(b.guest.vip) - Number(a.guest.vip) ||
          (a.replyMinute ?? 0) - (b.replyMinute ?? 0) ||
          a.index - b.index,
      );
    let remaining = ev.venue_capacity;
    for (const s of candidates) {
      const party = 1 + s.plusOnes;
      if (party <= remaining) {
        s.final = "ATTENDING";
        remaining -= party;
      } else {
        s.final = "WAITLISTED";
      }
    }
    for (const s of states) {
      if (s.final) continue;
      s.final = finalStatusFor(s.status);
    }
    // 2. Waitlist emails (input order). ATTENDING guests get no email at close.
    for (const s of states) {
      if (s.final === "WAITLISTED") {
        mailGuest(s, minute, "waitlisted", subjects.waitlisted(ev.event_id, ev.event_name), waitlistBody(s.guest.name, ev.event_name));
      }
    }
    // 3. Escalate VIPs who never replied to the host.
    for (const s of states) {
      if (s.guest.vip && !s.replied) {
        s.escalated = true;
        outbox.send({
          minute,
          to: ev.host_email,
          subject: subjects.escalation(ev.event_id, s.guest.guest_id),
          body: escalationBody(s.guest.guest_id, s.guest.name, s.guest.email, ev.event_name),
          kind: "escalation",
          guest_id: s.guest.guest_id,
        });
      }
    }
    // 4. Exactly one final headcount.
    outbox.send({ minute, to: ev.host_email, subject: subjects.final(ev.event_id), body: reportFor(states), kind: "final", guest_id: null });
  }

  const guests: GuestView[] = states.map((s) => {
    const status = s.final ?? s.status;
    const party = status === "ATTENDING" || status === "YES" ? 1 + s.plusOnes : 0;
    return {
      id: s.guest.guest_id,
      name: s.guest.name,
      email: s.guest.email,
      vip: s.guest.vip,
      status,
      party,
      dietary: party > 0 ? s.dietary : [],
      emailsSent: s.emailsSent,
    };
  });

  return {
    guests,
    outbox: outbox.emails,
    closed,
    finalReport: closed ? reportFor(states) : null,
    replyLog,
  };
}

function reportFor(states: GuestState[]): string {
  const rows: ReportRow[] = states.map((s) => ({
    id: s.guest.guest_id,
    status: s.final ?? "NO_REPLY",
    party: 1 + s.plusOnes,
    dietary: s.dietary,
    escalated: s.escalated,
  }));
  return buildFinalReport(rows);
}
