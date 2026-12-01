/** Compact pass/fail chips for the live rule checks (same checks and test ids as the former scoreboard). */
import Link from "next/link";
import { Check, Clock3, X } from "lucide-react";
import type { CheckResult, RuleCheck } from "@/app/_dashboard/checks";

export const RULE_SHORT: Record<string, string> = {
  "one-invite": "1 invite each",
  "max-reminders": "≤ 2 reminders",
  "no-reminder-after-reply": "No reminder after reply",
  "decliners-quiet": "Decliners left alone",
  "one-clarification": "≤ 1 clarification",
  "only-guests-host": "Guests & host only",
  capacity: "Capacity",
  "waitlist-notice": "Waitlist notified",
  escalation: "VIP escalation",
  "one-final": "One final email",
  "total-matches": "Total matches",
  dietary: "Dietary counts",
  "no-guest-email": "No guest emails",
  "host-error": "Host told",
};

const STYLE: Record<CheckResult, { cls: string; icon: typeof Check; label: string }> = {
  pass: { cls: "bg-basil-50 text-basil-800 ring-basil-200", icon: Check, label: "pass" },
  fail: { cls: "bg-rose-50 text-rose-800 ring-rose-300", icon: X, label: "FAIL" },
  pending: { cls: "bg-slate-50 text-slate-600 ring-slate-200", icon: Clock3, label: "waiting" },
};

export function RulesStrip({ checks }: { checks: RuleCheck[] }) {
  const passed = checks.filter((c) => c.result === "pass").length;
  const failed = checks.filter((c) => c.result === "fail").length;
  const waiting = checks.filter((c) => c.result === "pending").length;
  return (
    <section data-testid="scoreboard" aria-labelledby="checks-h" className="rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-soft">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="checks-h" className="text-xs font-semibold uppercase tracking-wider text-slate-600">
          Rule checks
        </h2>
        <span className="flex items-baseline gap-3">
        <Link href="/rules" data-testid="rules-link-checks" className="text-xs font-medium text-basil-700 underline underline-offset-2 hover:text-basil-800">
          How each rule works
        </Link>
        <span data-testid="checks-summary" className="text-xs font-semibold tabular-nums">
          <span className="text-basil-700">{passed} passed</span>
          {failed > 0 && <span className="text-rose-700"> · {failed} failed</span>}
          {waiting > 0 && <span className="text-slate-600"> · {waiting} waiting</span>}
        </span>
        </span>
      </div>
      <ul className="flex flex-wrap gap-1.5">
        {checks.map((c) => {
          const s = STYLE[c.result];
          const Icon = s.icon;
          return (
            <li
              key={c.id}
              data-testid={`check-${c.id}`}
              data-result={c.result}
              title={`${c.rule}: ${c.detail}`}
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${s.cls}`}
            >
              <Icon aria-hidden className="h-3 w-3" />
              {RULE_SHORT[c.id] ?? c.rule}
              <span className="sr-only">
                {" "}
                {s.label}: {c.rule}. {c.detail}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
