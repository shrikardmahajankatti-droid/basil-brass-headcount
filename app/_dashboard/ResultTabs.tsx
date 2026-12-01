"use client";

/**
 * Final report | Outbox | Replies (live). All panels stay in the DOM with their text (inactive ones are hidden with
 * CSS), so data-testid="final-report" and "outbox" are always present. Default: Outbox while open, Final once closed.
 */
import { Copy, Download } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { EventState } from "@/app/_dashboard/checks";
import { StatusChip } from "@/app/_dashboard/live-ui";
import { buttonSecondary, KindIcon } from "@/app/_dashboard/ui";
import type { Email } from "@/lib/types";

export type ResultTab = "final" | "outbox" | "replies";

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function OutboxTimeline({ state }: { state: EventState }) {
  const live = state.live;
  const reduce = useReducedMotion();
  // Items present on first render don't animate; later arrivals fade in.
  const seen = useRef<Set<number> | null>(null);
  if (seen.current === null) seen.current = new Set(state.outbox.map((e) => e.id));
  useEffect(() => {
    for (const e of state.outbox) seen.current?.add(e.id);
  }, [state.outbox]);

  const groups = new Map<number, Email[]>();
  for (const e of state.outbox) groups.set(e.minute, [...(groups.get(e.minute) ?? []), e]);

  return (
    <ol data-testid="outbox" className="space-y-4">
      {state.outbox.length === 0 && <li className="text-sm text-slate-600">(no emails yet)</li>}
      {[...groups.entries()].map(([minute, emails]) => (
        <li key={minute}>
          <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-600">
            <span className="rounded-full bg-slate-100 px-2 py-0.5 tabular-nums">Minute {minute}</span>
            {live?.confirmedAt != null && <span className="font-normal normal-case tracking-normal">due {clock(live.confirmedAt + minute * 60_000)}</span>}
            <span className="h-px flex-1 bg-slate-200" aria-hidden />
          </div>
          <ol className="space-y-2 border-l-2 border-slate-200 pl-4">
            {emails.map((e) => {
              const d = live?.delivery[e.id];
              return (
                <motion.li
                  key={e.id}
                  data-testid="outbox-item"
                  initial={reduce || seen.current?.has(e.id) ? false : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.2 }}
                  className="relative rounded-xl bg-slate-50 px-3 py-2 text-sm ring-1 ring-slate-200"
                >
                  <span className="absolute -left-[25px] top-2.5 rounded-full bg-white p-0.5 ring-2 ring-slate-200" aria-hidden>
                    <KindIcon kind={e.kind} className="h-3.5 w-3.5 text-basil-700" />
                  </span>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
                    {d && <StatusChip status={d.status} />}
                    <span className="font-mono">#{e.id}</span>
                    <span className="font-medium text-slate-700">[{e.kind}]</span>
                    <span className="min-w-0 truncate">To: {d?.to ?? e.to}</span>
                    <span className="ml-auto shrink-0">{d?.statusAt ? clock(Date.parse(d.statusAt)) : d?.sentAt ? clock(d.sentAt) : `minute ${e.minute}`}</span>
                  </div>
                  <div className="mt-1 break-words font-mono text-[13px] font-medium text-slate-900">Subject: {d?.subject ?? e.subject}</div>
                  {d?.bounceReason && <div className="mt-1 text-rose-700">Bounce: {d.bounceReason}</div>}
                  {d?.resendId && <div className="mt-1 font-mono text-[11px] text-slate-600">Resend id {d.resendId}</div>}
                  <details className="mt-1">
                    <summary className="cursor-pointer text-xs text-slate-600">Body</summary>
                    <pre className="mt-1 whitespace-pre-wrap font-mono text-xs text-slate-800">{d?.body ?? e.body}</pre>
                  </details>
                </motion.li>
              );
            })}
          </ol>
        </li>
      ))}
    </ol>
  );
}

export function ResultTabs(props: { state: EventState; tab: ResultTab; onTab: (t: ResultTab) => void; replies?: ReactNode; unread?: number }) {
  const { state } = props;
  const live = state.live;
  const [copied, setCopied] = useState(false);
  const W = state.window ?? 0;
  const tabs: { id: ResultTab; label: string }[] = [
    { id: "final", label: "Final report" },
    { id: "outbox", label: `Outbox (${state.outbox.length})` },
    ...(live ? [{ id: "replies" as const, label: `Replies${props.unread ? ` (${props.unread} new)` : ""}` }] : []),
  ];

  async function copyFinal() {
    if (!state.finalReport) return;
    try {
      await navigator.clipboard.writeText(state.finalReport);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section aria-label="Results" className="rounded-2xl border border-slate-200 bg-white shadow-soft">
      <div role="tablist" aria-label="Results" className="flex gap-1 border-b border-slate-200 px-2 pt-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            data-testid={`tab-${t.id}`}
            aria-selected={props.tab === t.id}
            aria-controls={`panel-${t.id}`}
            onClick={() => props.onTab(t.id)}
            className={`rounded-t-xl px-3 py-2 text-sm font-medium ${
              props.tab === t.id ? "border-b-2 border-basil-600 text-basil-800" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" id="panel-final" aria-labelledby="tab-final" className={props.tab === "final" ? "p-4" : "hidden"}>
        <div className="mb-2 flex items-center gap-2">
          <p className="text-sm text-slate-600">{state.finalReport ? "Sent to the host as the Final headcount email." : "Appears here when the RSVP window closes."}</p>
          {state.finalReport && (
            <div className="ml-auto flex gap-2">
              <button type="button" data-testid="copy-final" onClick={() => void copyFinal()} className={buttonSecondary}>
                <Copy aria-hidden className="h-4 w-4" /> {copied ? "Copied" : "Copy"}
              </button>
              <a
                data-testid="download-final"
                href={`/api/events/${state.runId}/final.txt`}
                download={`final-headcount-${state.eventId || "event"}.txt`}
                className={buttonSecondary}
              >
                <Download aria-hidden className="h-4 w-4" /> Download .txt
              </a>
            </div>
          )}
        </div>
        <pre data-testid="final-report" className="whitespace-pre-wrap rounded-xl bg-slate-900 p-4 font-mono text-sm leading-relaxed text-slate-100">
          {state.finalReport ?? (state.status === "invalid" ? "Not available: the guest list was invalid." : `Sent to the host when the RSVP window closes (minute ${W}).`)}
        </pre>
      </div>

      <div role="tabpanel" id="panel-outbox" aria-labelledby="tab-outbox" className={props.tab === "outbox" ? "max-h-[70vh] overflow-auto p-4" : "hidden"}>
        <OutboxTimeline state={state} />
      </div>

      {live && (
        <div role="tabpanel" id="panel-replies" aria-labelledby="tab-replies" className={props.tab === "replies" ? "p-4" : "hidden"}>
          {props.replies}
        </div>
      )}
    </section>
  );
}
