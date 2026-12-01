"use client";

import { Ban, Hourglass, UserCheck, Users, UtensilsCrossed, type LucideIcon } from "lucide-react";
import CountUp from "@/app/_reactbits/CountUp";
import type { Summary } from "@/app/_dashboard/checks";
import { cardClass } from "@/app/_dashboard/ui";

function Kpi(props: { testId: string; label: string; value: number; caption: string; icon: LucideIcon; tone: string; suffix?: string; bar?: number; barTone?: string }) {
  const Icon = props.icon;
  return (
    <div data-testid={props.testId} className={`${cardClass} flex flex-col gap-1 p-4`}>
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium uppercase tracking-wider text-slate-600">{props.label}</span>
        <span className={`rounded-lg p-1.5 ${props.tone}`}>
          <Icon aria-hidden className="h-4 w-4" />
        </span>
      </div>
      <div className="text-3xl font-semibold tabular-nums text-slate-900">
        {/* The live value for screen readers; CountUp only animates the visible digits. */}
        <span className="sr-only">{props.value}</span>
        <span aria-hidden>
          <CountUp to={props.value} duration={0.6} trigger="load" />
        </span>
        {props.suffix && <span className="text-lg font-medium text-slate-500">{props.suffix}</span>}
      </div>
      {props.bar !== undefined && (
        <div className="h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden>
          <div className={`h-full rounded-full ${props.barTone}`} style={{ width: `${Math.min(100, props.bar)}%` }} />
        </div>
      )}
      <p className="text-xs text-slate-600">{props.caption}</p>
    </div>
  );
}

export function KpiRow({ summary }: { summary: Summary }) {
  const over = summary.headcount > summary.capacity;
  return (
    <section aria-label="Summary" className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
      <Kpi testId="stat-invited" label="Invited" value={summary.invited} caption={`${summary.awaiting} awaiting a clear answer`} icon={Users} tone="bg-slate-100 text-slate-700" />
      <Kpi
        testId="stat-attending"
        label="Attending"
        value={summary.attendingPeople}
        caption={`${summary.attendingGuests} ${summary.attendingGuests === 1 ? "party" : "parties"} incl. plus-ones${summary.final ? "" : " (provisional)"}`}
        icon={UserCheck}
        tone="bg-basil-100 text-basil-800"
      />
      <Kpi testId="stat-declined" label="Declined" value={summary.declined} caption="incl. stop requests and unresolved" icon={Ban} tone="bg-slate-100 text-slate-700" />
      <Kpi
        testId="stat-waitlisted"
        label="Waitlisted"
        value={summary.waitlisted}
        caption={summary.final ? "notified at close" : "decided at close"}
        icon={Hourglass}
        tone="bg-amber-100 text-amber-900"
      />
      <Kpi
        testId="stat-headcount"
        label={summary.final ? "Final headcount" : "Requested seats"}
        value={summary.headcount}
        suffix={` / ${summary.capacity}`}
        bar={summary.capacity ? (summary.headcount / summary.capacity) * 100 : 0}
        barTone={over ? "bg-rose-500" : "bg-brass-500"}
        caption={summary.final ? "seated vs venue capacity" : over ? "over capacity: waitlist applies at close" : "of venue capacity"}
        icon={UtensilsCrossed}
        tone="bg-brass-100 text-brass-700"
      />
    </section>
  );
}
