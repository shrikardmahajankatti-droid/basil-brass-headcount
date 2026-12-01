/**
 * Presentation-only view model for the dashboard: summary numbers and a live rule scoreboard, computed from the
 * event state the page already fetches (GET /api/events/:id). Reads state, never changes it.
 */
import type { LiveStatus } from "@/lib/mail/live";
import type { Email, GuestView, ReplyLogEntry } from "@/lib/types";

export interface EventState {
  ok: boolean;
  runId: string;
  eventId: string;
  status: "open" | "closed" | "invalid";
  virtualNow: number;
  window?: number;
  speed?: number;
  event?: { event_name: string; venue_capacity: number; host_email: string; reminder_gap_minutes: number };
  guests: GuestView[];
  outbox: Email[];
  finalReport: string | null;
  replies?: ReplyLogEntry[];
  errors?: string[];
  /** Live email mode only (RESEND_API_KEY set). */
  live?: LiveStatus;
}

export type CheckResult = "pass" | "fail" | "pending";

export interface RuleCheck {
  id: string;
  rule: string;
  result: CheckResult;
  detail: string;
}

export interface Summary {
  invited: number;
  awaiting: number;
  attendingGuests: number;
  attendingPeople: number;
  declined: number;
  waitlisted: number;
  headcount: number;
  capacity: number;
  final: boolean;
}

const ATTENDING_LIKE = new Set(["ATTENDING", "YES"]);
const DECLINED_LIKE = new Set(["DECLINED", "STOPPED", "UNRESOLVED"]);

export function summarise(s: EventState): Summary {
  const final = s.status === "closed";
  const attending = s.guests.filter((g) => ATTENDING_LIKE.has(g.status));
  const people = attending.reduce((n, g) => n + g.party, 0);
  return {
    invited: s.guests.length,
    awaiting: s.guests.filter((g) => g.status === "INVITED" || g.status === "CLARIFYING").length,
    attendingGuests: attending.length,
    attendingPeople: people,
    declined: s.guests.filter((g) => DECLINED_LIKE.has(g.status)).length,
    waitlisted: s.guests.filter((g) => g.status === "WAITLISTED").length,
    headcount: final ? reportTotal(s.finalReport) ?? people : people,
    capacity: s.event?.venue_capacity ?? 0,
    final,
  };
}

function reportTotal(report: string | null): number | null {
  const m = /^Total headcount: (\d+)$/m.exec(report ?? "");
  return m ? Number(m[1]) : null;
}

function reportDietary(report: string | null): Map<string, number> | null {
  if (!report) return null;
  const lines = report.split("\n");
  const start = lines.indexOf("Dietary requirements:");
  if (start < 0) return null;
  const out = new Map<string, number>();
  for (const line of lines.slice(start + 1)) {
    const m = /^(.+): (\d+)$/.exec(line);
    if (!m || line.startsWith("Escalated VIPs")) break;
    out.set(m[1], Number(m[2]));
  }
  return out;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Each engine rule, checked against the live state. Close-time rules stay "pending" until the window closes. */
export function ruleChecks(s: EventState): RuleCheck[] {
  const host = s.event?.host_email ?? "";
  const byGuest = new Map<string, Email[]>();
  for (const e of s.outbox) {
    if (!e.guest_id || e.to === host) continue;
    byGuest.set(e.guest_id, [...(byGuest.get(e.guest_id) ?? []), e]);
  }
  const emailsOf = (id: string) => byGuest.get(id) ?? [];
  const applied = (s.replies ?? []).filter((r) => r.outcome === "applied");
  const firstReply = new Map<string, number>();
  for (const r of applied) if (!firstReply.has(r.guest_id)) firstReply.set(r.guest_id, r.at_minute);
  const closed = s.status === "closed";
  const pending = (rule: string, id: string): RuleCheck => ({ id, rule, result: "pending", detail: "Checked when the RSVP window closes" });
  const verdict = (id: string, rule: string, bad: string[], ok: string, failWord = "violation"): RuleCheck =>
    bad.length === 0
      ? { id, rule, result: "pass", detail: ok }
      : { id, rule, result: "fail", detail: `${plural(bad.length, failWord)}: ${bad.join(", ")}` };

  if (s.status === "invalid") {
    const guestEmails = s.outbox.filter((e) => e.kind !== "input_error");
    const hostErr = s.outbox.filter((e) => e.kind === "input_error");
    return [
      verdict("no-guest-email", "Bad input: zero guest emails", guestEmails.map((e) => e.to), "No guest was emailed"),
      {
        id: "host-error",
        rule: "Bad input: one error email to the host",
        result: hostErr.length <= 1 ? "pass" : "fail",
        detail: hostErr.length === 1 ? `Sent to ${hostErr[0].to}` : "No usable host address, so the errors are shown here only",
      },
    ];
  }

  const gap = s.event?.reminder_gap_minutes ?? 0;
  const W = s.window ?? 0;
  const checks: RuleCheck[] = [];

  checks.push(
    verdict(
      "one-invite",
      "Exactly one invite per guest, at minute 0",
      s.guests.filter((g) => {
        const inv = emailsOf(g.id).filter((e) => e.kind === "invite");
        return inv.length !== 1 || inv[0].minute !== 0;
      }).map((g) => g.id),
      `${plural(s.guests.length, "invite")} sent at minute 0`,
    ),
  );

  checks.push(
    verdict(
      "max-reminders",
      "At most 2 reminders, only at gap and 2 × gap, before close",
      s.guests.filter((g) => {
        const rem = emailsOf(g.id).filter((e) => e.kind === "reminder");
        return rem.length > 2 || rem.some((e) => (e.minute !== gap && e.minute !== 2 * gap) || e.minute >= W);
      }).map((g) => g.id),
      `${plural(s.outbox.filter((e) => e.kind === "reminder").length, "reminder")} sent, none over the limit`,
    ),
  );

  checks.push(
    verdict(
      "no-reminder-after-reply",
      "No reminder after a guest has replied",
      s.guests.filter((g) => {
        const m = firstReply.get(g.id);
        return m !== undefined && emailsOf(g.id).some((e) => e.kind === "reminder" && e.minute > m);
      }).map((g) => g.id),
      "Repliers were left alone",
    ),
  );

  const finalIntents = applied.filter((r) => r.intent === "declined" || r.intent === "stop");
  const quietAfter = new Map<string, number>();
  for (const r of finalIntents) if (!quietAfter.has(r.guest_id)) quietAfter.set(r.guest_id, r.at_minute);
  checks.push(
    verdict(
      "decliners-quiet",
      "Decliners and stop requests are never emailed again",
      [...quietAfter].filter(([id, m]) => emailsOf(id).some((e) => e.minute > m)).map(([id]) => id),
      quietAfter.size === 0 ? "No declines or stop requests yet" : `${plural(quietAfter.size, "guest")} received nothing further`,
    ),
  );

  checks.push(
    verdict(
      "one-clarification",
      "At most one clarification per guest",
      s.guests.filter((g) => emailsOf(g.id).filter((e) => e.kind === "clarification").length > 1).map((g) => g.id),
      `${plural(s.outbox.filter((e) => e.kind === "clarification").length, "clarification")} sent, never twice to one guest`,
    ),
  );

  checks.push(
    verdict(
      "only-guests-host",
      "Only guests and the host are emailed, every subject carries the event ID",
      s.outbox
        .filter((e) => !(e.to === host || s.guests.some((g) => g.email === e.to)) || !e.subject.startsWith(`[${s.eventId}] `))
        .map((e) => `#${e.id}`),
      `${plural(s.outbox.length, "email")} checked`,
    ),
  );

  if (!closed) {
    checks.push(
      pending("Capacity enforced: seated total ≤ venue capacity", "capacity"),
      pending("Waitlisted guests notified; seated guests get nothing at close", "waitlist-notice"),
      pending("ESCALATION to the host for every VIP who never replied", "escalation"),
      pending("Exactly one Final headcount email to the host", "one-final"),
      pending("Report total matches the seated parties", "total-matches"),
      pending("Dietary counts present and correct per attending party", "dietary"),
    );
    return checks;
  }

  const seated = s.guests.filter((g) => g.status === "ATTENDING");
  const seatedTotal = seated.reduce((n, g) => n + g.party, 0);
  const cap = s.event?.venue_capacity ?? 0;
  checks.push({
    id: "capacity",
    rule: "Capacity enforced: seated total ≤ venue capacity",
    result: seatedTotal <= cap ? "pass" : "fail",
    detail: `${seatedTotal} seated of ${cap}`,
  });

  checks.push(
    verdict(
      "waitlist-notice",
      "Waitlisted guests notified; seated guests get nothing at close",
      [
        ...s.guests
          .filter((g) => g.status === "WAITLISTED" && emailsOf(g.id).filter((e) => e.kind === "waitlisted").length !== 1)
          .map((g) => g.id),
        ...seated.filter((g) => emailsOf(g.id).some((e) => e.minute >= W)).map((g) => g.id),
      ],
      `${plural(s.guests.filter((g) => g.status === "WAITLISTED").length, "waitlist email")}, 0 emails to seated guests`,
    ),
  );

  const silentVips = s.guests.filter((g) => g.vip && g.status === "NO_REPLY").map((g) => g.id).sort();
  const escalated = s.outbox
    .filter((e) => e.kind === "escalation")
    .map((e) => /ESCALATION \[(.+)\]$/.exec(e.subject)?.[1] ?? "?")
    .sort();
  const finalIdx = s.outbox.findIndex((e) => e.kind === "final");
  const lateEsc = s.outbox.some((e, i) => e.kind === "escalation" && (finalIdx < 0 || i > finalIdx));
  checks.push({
    id: "escalation",
    rule: "ESCALATION to the host for every VIP who never replied",
    result: silentVips.join(",") === escalated.join(",") && !lateEsc ? "pass" : "fail",
    detail: silentVips.length === 0 ? "No silent VIPs, no escalations" : `Escalated ${escalated.join(", ") || "none"} (silent VIPs: ${silentVips.join(", ")})`,
  });

  const finals = s.outbox.filter((e) => e.kind === "final");
  checks.push({
    id: "one-final",
    rule: "Exactly one Final headcount email to the host",
    result: finals.length === 1 && finals[0].to === host ? "pass" : "fail",
    detail: `${plural(finals.length, "Final headcount email")} to ${host}`,
  });

  const total = reportTotal(s.finalReport);
  checks.push({
    id: "total-matches",
    rule: "Report total matches the seated parties",
    result: total === seatedTotal ? "pass" : "fail",
    detail: `Report says ${total ?? "?"}, guest table sums to ${seatedTotal}`,
  });

  const expected = new Map<string, number>();
  for (const g of seated) for (const d of new Set(g.dietary)) expected.set(d, (expected.get(d) ?? 0) + 1);
  const reported = reportDietary(s.finalReport);
  const same =
    reported !== null &&
    reported.size === expected.size &&
    [...expected].every(([k, v]) => reported.get(k) === v);
  checks.push({
    id: "dietary",
    rule: "Dietary counts present and correct per attending party",
    result: same ? "pass" : "fail",
    detail: expected.size === 0 ? "No dietary needs among attendees (report says none)" : [...expected].map(([k, v]) => `${k} ${v}`).join(", "),
  });

  return checks;
}
