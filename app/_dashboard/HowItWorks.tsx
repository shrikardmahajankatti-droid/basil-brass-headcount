"use client";

/**
 * "How it works": the event's steps from upload to Final headcount, with the current step highlighted from the real
 * state. Live mode also carries the auto-approve switch inside the approval step. Presentation only.
 */
import { Check, CircleHelp } from "lucide-react";
import type { EventState } from "@/app/_dashboard/checks";

interface Step {
  title: string;
  text: string;
}

function liveSteps(s: EventState | null): Step[] {
  const gap = s?.event?.reminder_gap_minutes;
  const W = s?.window;
  return [
    { title: "Upload the guest list", text: "Drop your .xlsx. Every row is checked; problems are listed and nobody is emailed." },
    { title: "Review and confirm", text: "Check the recipients, then press Send invitations. The RSVP clock starts at that moment." },
    { title: "Invitations go out", text: "Each guest gets an invite at the address in your sheet (test addresses are skipped)." },
    { title: "Replies arrive", text: "Guests answer by email. Each reply is read automatically and listed under Replies." },
    {
      title: "Approval",
      text: s?.live?.autoApprove === false
        ? "You approve each reply in the guest drawer (Approve / Edit / Reject). Nothing is sent before you do."
        : "Clear replies (yes, no, stop, maybe) approve themselves and any follow-up goes out at once. Unclear ones wait for you in the guest drawer.",
    },
    {
      title: "Follow-ups",
      text: `Guests who haven't replied get reminders${gap ? ` at ${gap} and ${gap * 2} min` : ""}; a "maybe" gets one clarification.`,
    },
    {
      title: "Close",
      text: `At ${W ? `${W} min` : "the end of the window"}: VIPs are seated first, then by reply time. Overflow is waitlisted and told; silent VIPs are escalated to you.`,
    },
    {
      title: "Final headcount",
      text: `You get exactly one Final headcount email (held up to ${s?.live?.holdMaxMinutes ?? 10} min if replies still need approval).`,
    },
  ];
}

const DEMO_STEPS: Step[] = [
  { title: "Upload or load the sample", text: "Drop an .xlsx or press Load sample event. Every row is checked." },
  { title: "Invitations", text: "Each guest's invite appears in the Outbox (demo mode never sends real email)." },
  { title: "Replies", text: "Type a reply in Simulate a guest reply, or press Run demo script. Each is read automatically." },
  { title: "Follow-ups", text: "Silent guests get two reminders; a \"maybe\" gets one clarification. +5 min moves the clock." },
  { title: "Close", text: "At the end of the window (or Jump to close): VIPs first, overflow waitlisted, silent VIPs escalated." },
  { title: "Final headcount", text: "The host's Final headcount email appears under Final report: copy it or download .txt." },
];

/** Index of the current step; steps.length means everything is done. */
function currentStep(s: EventState | null): number {
  const valid = s && s.status !== "invalid";
  if (!valid) return 0;
  const live = s.live;
  if (!live) return s.status === "closed" ? DEMO_STEPS.length : 2;
  if (!live.confirmed) return 1;
  if (s.status === "closed") return live.holdingFinal ? 7 : 8;
  const waiting = live.actions.some((a) => a.state === "pending");
  return waiting ? 4 : 3;
}

export function HowItWorks(props: { state: EventState | null; busy: boolean; onAutoApprove: (on: boolean) => void }) {
  const { state } = props;
  const live = state?.live;
  const steps = live ? liveSteps(state) : DEMO_STEPS;
  const current = currentStep(state);
  const autoOn = live?.autoApprove !== false;

  return (
    <section data-testid="how-it-works" aria-labelledby="how-h" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-soft">
      <h2 id="how-h" className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-600">
        <CircleHelp aria-hidden className="h-3.5 w-3.5" /> How it works
      </h2>
      <ol className="space-y-0">
        {steps.map((step, i) => {
          const status = i < current ? "done" : i === current ? "current" : "upcoming";
          const last = i === steps.length - 1;
          return (
            <li key={step.title} data-testid="flow-step" data-state={status} aria-current={status === "current" ? "step" : undefined} className="relative flex gap-3 pb-2">
              {!last && <span aria-hidden className={`absolute left-[11px] top-6 h-[calc(100%-20px)] w-0.5 ${i < current ? "bg-basil-400" : "bg-slate-200"}`} />}
              <span
                aria-hidden
                className={`relative z-10 mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                  status === "done"
                    ? "bg-basil-600 text-white"
                    : status === "current"
                      ? "bg-brass-500 text-white ring-4 ring-brass-100"
                      : "bg-slate-100 text-slate-600"
                }`}
              >
                {status === "done" ? <Check className="h-3.5 w-3.5" /> : i + 1}
              </span>
              <div className="min-w-0">
                <p className={`text-sm font-semibold ${status === "upcoming" ? "text-slate-600" : "text-slate-900"}`}>
                  {step.title}
                  {status === "current" && <span className="ml-1.5 rounded bg-brass-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-brass-700">now</span>}
                  <span className="sr-only"> ({status})</span>
                </p>
                {status === "current" ? (
                  <p className="text-xs leading-relaxed text-slate-600">{step.text}</p>
                ) : (
                  <p className="sr-only">{step.text}</p>
                )}
                {live && step.title === "Approval" && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoOn}
                    data-testid="auto-approve-toggle"
                    disabled={props.busy || !state || state.status === "invalid"}
                    onClick={() => props.onAutoApprove(!autoOn)}
                    className="mt-1.5 inline-flex items-center gap-2 text-xs font-medium text-slate-800 disabled:opacity-50"
                  >
                    <span aria-hidden className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${autoOn ? "bg-basil-600" : "bg-slate-300"}`}>
                      <span className={`inline-block h-3 w-3 rounded-full bg-white shadow transition-transform ${autoOn ? "translate-x-3.5" : "translate-x-0.5"}`} />
                    </span>
                    Auto-approve clear replies
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {current >= steps.length && (
        <p data-testid="flow-done" className="mt-1 rounded-xl bg-basil-50 p-2 text-xs font-medium text-basil-800">
          Done: the Final headcount has been sent to the host.
        </p>
      )}
    </section>
  );
}
