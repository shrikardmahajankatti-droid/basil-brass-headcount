/**
 * Draft actions: what the engine WOULD do with an inbound reply, computed as a what-if replay, so the drafting rules
 * are the engine's own (one clarification for a first maybe/unclear, nothing for attending/declined/stop).
 */
import { simulate } from "@/lib/engine";
import type { DraftEmail } from "@/lib/mail/live-store";
import type { ParsedReply, Roster, StoredReply } from "@/lib/types";

export interface Proposal {
  proposedStatus: string;
  draftEmail: DraftEmail | null;
}

/**
 * @param accepted  replies already in the engine plus earlier still-pending ones (in reply order)
 * @param candidate this reply, at the live minute it arrived
 */
export function propose(roster: Roster, accepted: StoredReply[], candidate: StoredReply, threadSubject: string): Proposal {
  const m = candidate.at_minute;
  const base = simulate(roster, accepted, m);
  const hypo = simulate(roster, [...accepted, candidate], m);
  const status = hypo.guests.find((g) => g.id === candidate.guest_id)?.status ?? "INVITED";
  const clarifications = (r: typeof base) => r.outbox.filter((e) => e.guest_id === candidate.guest_id && e.kind === "clarification");
  const extra = clarifications(hypo).slice(clarifications(base).length);
  const draft = extra.length > 0 ? { kind: "clarification" as const, subject: replySubject(threadSubject, roster.event.event_id), body: extra[0].body } : null;
  return { proposedStatus: status, draftEmail: draft };
}

/** "Re: <subject>" with any existing Re:/Fwd: prefixes removed (never "Re: Re:"), keeping the [EV-xx] tag. */
export function replySubject(subject: string, eventId: string): string {
  let s = subject.trim();
  while (/^(re|fwd?|aw|sv)\s*:\s*/i.test(s)) s = s.replace(/^(re|fwd?|aw|sv)\s*:\s*/i, "");
  if (!s.toUpperCase().includes(`[${eventId.toUpperCase()}]`)) s = `[${eventId}] ${s}`.trim();
  return `Re: ${s}`;
}

export function asStoredReply(seq: number, guestId: string, text: string, atMinute: number, parsed: ParsedReply): StoredReply {
  return { seq, guest_id: guestId, text, at_minute: atMinute, parsed };
}
