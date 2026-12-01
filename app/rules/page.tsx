/**
 * Rules: every rule the app follows and every check the dashboard scores, in one place. Static, presentation only;
 * subjects and dietary labels come from the same modules the engine uses, so they cannot drift.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Check, Clock3, X } from "lucide-react";
import { DIETARY_LABELS } from "@/lib/parse/rules";
import { subjects, WAITLIST_SENTENCE } from "@/lib/strings";
import { RULE_SHORT } from "@/app/_dashboard/RulesStrip";

export const metadata: Metadata = { title: "Rules · Basil & Brass Headcount" };

const E = "EV-01";
const N = "<event name>";

const TIMELINE: { when: string; what: string }[] = [
  { when: "Minute 0", what: "One invite to every guest on the list." },
  { when: "Minute G", what: "Reminder 1 to guests who have never replied (G = reminder_gap_minutes)." },
  { when: "Minute 2G", what: "Reminder 2 to guests who still have never replied. No reminder at or after W." },
  { when: "Any time before W", what: "Replies are read and applied in the order they arrive (see Replies)." },
  { when: "Minute W", what: "The RSVP window closes (W = rsvp_window_minutes): seating, waitlist, escalations, then the Final headcount." },
];

const REPLIES: { intent: string; rule: string }[] = [
  { intent: "Attending", rule: "Records the party size (guest + plus-ones), dietary needs and the reply minute. A later reply updates them." },
  { intent: "Declined", rule: "Final. The guest is never emailed again (no acknowledgement, no seat email)." },
  {
    intent: "Stop",
    rule: "\"unsubscribe\", \"stop emailing\", \"leave me alone\", \"remove me\", \"don't contact\": final, never emailed again, reported as DECLINED. Stop wins over everything.",
  },
  {
    intent: "Maybe / unclear",
    rule: "First time: exactly one clarification, straight away. A second maybe/unclear, or no answer by W: DECLINED.",
  },
  { intent: "Late (after W)", rule: "Logged as late and ignored. Replies from unknown guests are rejected." },
];

const CLOSE: string[] = [
  "Seat VIPs first, then everyone else, each group in reply order (ties keep the spreadsheet order).",
  "A party is seated only if the whole party fits in venue_capacity; otherwise it is WAITLISTED and the next party is tried.",
  `Each WAITLISTED guest gets one Waitlisted email ("${WAITLIST_SENTENCE}"). Seated guests get no email at close.`,
  "The host gets one ESCALATION email per VIP who never replied (not counted in the headcount).",
  "Last, the host gets exactly one Final headcount email.",
  "No seat emails go out before close, so a late VIP can never bump someone who was already told anything.",
];

const EMAILS: { email: string; to: string; subject: string }[] = [
  { email: "Invite", to: "Guest", subject: subjects.invite(E, N) },
  { email: "Reminder", to: "Guest", subject: `${subjects.reminder(E, N, 1)} / Reminder 2` },
  { email: "Clarification", to: "Guest", subject: subjects.clarification(E, N) },
  { email: "Waitlist", to: "Guest", subject: subjects.waitlisted(E, N) },
  { email: "VIP escalation", to: "Host", subject: subjects.escalation(E, "G004") },
  { email: "Final report", to: "Host", subject: subjects.final(E) },
  { email: "Input error", to: "Host", subject: subjects.inputError(E) },
];

const CHECKS: { id: string; rule: string; when: string }[] = [
  { id: "one-invite", rule: "Exactly one invite per guest, at minute 0", when: "Every step" },
  { id: "max-reminders", rule: "At most 2 reminders, only at gap and 2 × gap, before close", when: "Every step" },
  { id: "no-reminder-after-reply", rule: "No reminder after a guest has replied", when: "Every step" },
  { id: "decliners-quiet", rule: "Decliners and stop requests are never emailed again", when: "Every step" },
  { id: "one-clarification", rule: "At most one clarification per guest", when: "Every step" },
  { id: "only-guests-host", rule: "Only guests and the host are emailed, every subject carries the event ID", when: "Every step" },
  { id: "capacity", rule: "Capacity enforced: seated total ≤ venue capacity", when: "At close" },
  { id: "waitlist-notice", rule: "Waitlisted guests notified; seated guests get nothing at close", when: "At close" },
  { id: "escalation", rule: "ESCALATION to the host for every VIP who never replied", when: "At close" },
  { id: "one-final", rule: "Exactly one Final headcount email to the host", when: "At close" },
  { id: "total-matches", rule: "Report total matches the seated parties", when: "At close" },
  { id: "dietary", rule: "Dietary counts present and correct per attending party", when: "At close" },
  { id: "no-guest-email", rule: "Bad input: zero guest emails", when: "Bad file" },
  { id: "host-error", rule: "Bad input: one error email to the host", when: "Bad file" },
];

const LIVE: string[] = [
  "Real email is opt-in and only on the live deployment; the graded site is demo mode (virtual clock, in-app outbox, nothing is sent).",
  "Replies the rules read with certainty (yes, no, stop, maybe) are approved automatically; unclear ones wait for the host in the guest drawer. The switch in How it works turns this off per event.",
  "If replies still need approval at close, the Final headcount is held for at most 10 minutes (HOLD_MAX_MINUTES), then sent with the approved answers. Send final now releases it early.",
  "Each email has one ledger entry and one idempotency key, so a retry or a second tick can never send it twice.",
];

function Section(props: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={props.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-soft">
      <h2 id={props.id} className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-600">
        {props.title}
      </h2>
      {props.children}
    </section>
  );
}

export default function RulesPage() {
  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-4 py-3 sm:px-6">
          <Link href="/" data-testid="rules-back" className="inline-flex items-center gap-1.5 rounded-xl px-2 py-1 text-sm font-medium text-basil-700 hover:bg-slate-100">
            <ArrowLeft aria-hidden className="h-4 w-4" /> Back to dashboard
          </Link>
        </div>
      </header>
      <main data-testid="rules-page" className="mx-auto max-w-4xl space-y-4 px-4 py-6 sm:px-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Rules</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">
            Everything the headcount follows, from the first invite to the Final headcount, and the checks the dashboard
            scores every event against. Subjects use EV-01 as the example event.
          </p>
        </div>

        <Section id="r-timeline" title="1 · Timeline">
          <ol className="space-y-2">
            {TIMELINE.map((t) => (
              <li key={t.when} className="grid gap-1 sm:grid-cols-[150px_1fr]">
                <span className="font-mono text-xs font-semibold text-brass-700">{t.when}</span>
                <span className="text-sm text-slate-800">{t.what}</span>
              </li>
            ))}
          </ol>
        </Section>

        <Section id="r-replies" title="2 · Replies">
          <dl className="space-y-2">
            {REPLIES.map((r) => (
              <div key={r.intent} className="grid gap-1 sm:grid-cols-[150px_1fr]">
                <dt className="text-sm font-semibold text-slate-900">{r.intent}</dt>
                <dd className="text-sm text-slate-700">{r.rule}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-xs leading-relaxed text-slate-600">
            Replies are read by rules first: intent, plus-ones (&quot;my wife&quot; = 1, &quot;+2&quot;, &quot;with my husband and 2 kids&quot; = 3,
            &quot;just me&quot; = 0) and dietary labels ({DIETARY_LABELS.join(", ")}). Only when the rules find mixed or no
            signals is Gemini asked; any error falls back to the rules&apos; best guess.
          </p>
        </Section>

        <Section id="r-close" title="3 · Closing the window">
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-800">
            {CLOSE.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ol>
        </Section>

        <Section id="r-emails" title="4 · Emails and exact subjects">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-wider text-slate-600">
                <tr>
                  <th className="py-1.5 pr-3 font-semibold">Email</th>
                  <th className="py-1.5 pr-3 font-semibold">To</th>
                  <th className="py-1.5 font-semibold">Subject</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {EMAILS.map((e) => (
                  <tr key={e.email}>
                    <td className="py-1.5 pr-3 font-medium text-slate-900">{e.email}</td>
                    <td className="py-1.5 pr-3 text-slate-700">{e.to}</td>
                    <td className="py-1.5 font-mono text-xs text-slate-800">{e.subject}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-slate-600">
            Only guests on the list and the host can ever be emailed. The Final headcount lists one line per guest
            (<span className="font-mono">G001 | ATTENDING | 2</span>, statuses ATTENDING, DECLINED, WAITLISTED, NO_REPLY), then the
            total, dietary counts and escalated VIPs.
          </p>
        </Section>

        <Section id="r-input" title="5 · Bad guest lists">
          <p className="text-sm text-slate-800">
            Every problem in the file is collected (missing sheet or column, empty list, duplicate or missing IDs, invalid
            emails, non-positive capacity, gap or window, invalid VIP value). No guest is emailed; the host gets one Input
            error email listing each problem with its row.
          </p>
        </Section>

        <Section id="r-checks" title="6 · How the rule checks are scored">
          <p className="mb-3 text-sm text-slate-700">
            The Rule checks strip on the dashboard re-checks the outbox against these after every step.
          </p>
          <ul className="mb-3 flex flex-wrap gap-3 text-xs text-slate-700">
            <li className="inline-flex items-center gap-1"><Check aria-hidden className="h-3 w-3 text-basil-700" /> pass: held so far</li>
            <li className="inline-flex items-center gap-1"><X aria-hidden className="h-3 w-3 text-rose-700" /> FAIL: names the guests or emails that broke it</li>
            <li className="inline-flex items-center gap-1"><Clock3 aria-hidden className="h-3 w-3 text-slate-600" /> waiting: checked when the window closes</li>
          </ul>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-wider text-slate-600">
                <tr>
                  <th className="py-1.5 pr-3 font-semibold">Chip</th>
                  <th className="py-1.5 pr-3 font-semibold">Rule</th>
                  <th className="py-1.5 font-semibold">Checked</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {CHECKS.map((c) => (
                  <tr key={c.id} data-testid="rule-row">
                    <td className="whitespace-nowrap py-1.5 pr-3 font-medium text-slate-900">{RULE_SHORT[c.id] ?? c.id}</td>
                    <td className="py-1.5 pr-3 text-slate-700">{c.rule}</td>
                    <td className="whitespace-nowrap py-1.5 text-slate-600">{c.when}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>

        <Section id="r-live" title="7 · Live email mode">
          <ul className="list-disc space-y-1.5 pl-5 text-sm text-slate-800">
            {LIVE.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </Section>
      </main>
    </div>
  );
}
