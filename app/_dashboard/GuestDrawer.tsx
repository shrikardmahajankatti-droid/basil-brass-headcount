"use client";

/**
 * Right-hand guest drawer. Esc, the close button and the overlay close it; focus is trapped inside while it is open
 * and returns to whatever opened it (the guest row) on close. Prev/next step through the guest list.
 */
import { ChevronLeft, ChevronRight, MessageSquareReply, Star, X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { EventState } from "@/app/_dashboard/checks";
import { ActionCard, relativeTime, StatusChip, threadFor, type Decision } from "@/app/_dashboard/live-ui";
import { Chip, KindIcon, StatusBadge } from "@/app/_dashboard/ui";

const FOCUSABLE = 'a[href],button:not([disabled]),textarea,input,select,summary,[tabindex]:not([tabindex="-1"])';

export function GuestDrawer(props: {
  state: EventState;
  guestId: string;
  onClose: () => void;
  onNavigate: (guestId: string) => void;
  onDecide: (actionId: string, d: Decision) => Promise<string | null>;
}) {
  const { state, guestId, onClose, onNavigate } = props;
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const index = state.guests.findIndex((x) => x.id === guestId);
  const g = state.guests[index];
  const prev = state.guests[index - 1];
  const next = state.guests[index + 1];

  // Remember what had focus (the row), move focus in, and give it back on close.
  useEffect(() => {
    returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => returnTo.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;
      const items = [...panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!g) return null;
  const live = state.live;
  const actions = (live?.actions ?? []).filter((a) => a.guestId === guestId && a.state === "pending");
  const thread = threadFor(state, guestId);
  const latestAction = [...(live?.actions ?? [])].reverse().find((a) => a.guestId === guestId);
  const latestReply = [...(state.replies ?? [])].reverse().find((r) => r.guest_id === guestId);
  const parsed = latestAction
    ? { intent: latestAction.parsed.intent, plusOnes: latestAction.parsed.plus_ones, dietary: latestAction.parsed.dietary }
    : latestReply
      ? { intent: latestReply.intent, plusOnes: Math.max(0, g.party - 1), dietary: g.dietary }
      : null;

  return (
    <div className="fixed inset-0 z-40">
      <button
        type="button"
        data-testid="drawer-overlay"
        aria-label="Close guest details"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 h-full w-full animate-fade-in bg-slate-900/30"
      />
      <aside
        ref={panelRef}
        data-testid="sidebar"
        role="dialog"
        aria-modal="true"
        aria-label={`${g.name} (${g.id})`}
        className="absolute inset-y-0 right-0 flex w-full animate-drawer-in flex-col bg-white shadow-lift sm:w-[420px]"
      >
        <header className="border-b border-slate-200 p-4">
          <div className="flex items-center gap-1">
            <span className="font-mono text-xs text-slate-500">{g.id}</span>
            <span className="ml-auto flex items-center gap-1">
              <button
                type="button"
                data-testid="guest-prev"
                disabled={!prev}
                onClick={() => prev && onNavigate(prev.id)}
                aria-label={prev ? `Previous guest: ${prev.name}` : "No previous guest"}
                className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
              >
                <ChevronLeft aria-hidden className="h-4 w-4" />
              </button>
              <button
                type="button"
                data-testid="guest-next"
                disabled={!next}
                onClick={() => next && onNavigate(next.id)}
                aria-label={next ? `Next guest: ${next.name}` : "No next guest"}
                className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
              >
                <ChevronRight aria-hidden className="h-4 w-4" />
              </button>
              <button ref={closeRef} type="button" data-testid="sidebar-close" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100">
                <X aria-hidden className="h-4 w-4" />
              </button>
            </span>
          </div>
          <h2 className="mt-1 flex items-center gap-2 text-lg font-semibold text-slate-900">
            <span className="truncate">{g.name}</span>
            {g.vip && (
              <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-brass-700">
                <Star aria-hidden className="h-3.5 w-3.5 fill-brass-400 text-brass-500" /> VIP
              </span>
            )}
          </h2>
          <p className="text-xs text-slate-600">{g.email}</p>
          <div data-testid="sidebar-status" className="mt-2 flex flex-wrap items-center gap-1.5 text-sm">
            <span className="sr-only">Status</span>
            <StatusBadge status={g.status} />
            <Chip>party {g.party}</Chip>
            {g.dietary.map((d) => (
              <Chip key={d} tone="basil">
                {d}
              </Chip>
            ))}
          </div>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto p-4">
          {actions.length > 0 && (
            <section aria-label="Pending approvals" className="space-y-3">
              {actions.map((a) => (
                <ActionCard key={a.actionId} action={a} onDecide={props.onDecide} />
              ))}
            </section>
          )}

          <section aria-labelledby="parsed-h">
            <h3 id="parsed-h" className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-600">
              Parsed reply
            </h3>
            {parsed ? (
              <dl className="grid grid-cols-3 gap-2 text-sm">
                <div className="rounded-xl bg-slate-50 p-2">
                  <dt className="text-xs text-slate-600">Intent</dt>
                  <dd className="font-medium text-slate-900">{parsed.intent}</dd>
                </div>
                <div className="rounded-xl bg-slate-50 p-2">
                  <dt className="text-xs text-slate-600">Plus-ones</dt>
                  <dd className="font-medium tabular-nums text-slate-900">{parsed.plusOnes}</dd>
                </div>
                <div className="rounded-xl bg-slate-50 p-2">
                  <dt className="text-xs text-slate-600">Dietary</dt>
                  <dd className="truncate font-medium text-slate-900">{parsed.dietary.join(", ") || "none"}</dd>
                </div>
              </dl>
            ) : (
              <p className="text-sm text-slate-600">No reply yet.</p>
            )}
          </section>

          <section aria-labelledby="timeline-h">
            <h3 id="timeline-h" className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-600">
              Timeline
            </h3>
            <ol data-testid="thread" className="space-y-2">
              {thread.length === 0 && <li className="text-sm text-slate-600">Nothing yet.</li>}
              {thread.map((t) => (
                <li
                  key={t.key}
                  data-testid="thread-item"
                  data-direction={t.direction}
                  className={`rounded-xl p-3 text-sm ring-1 ${t.direction === "received" ? "bg-sky-50 ring-sky-100" : "bg-slate-50 ring-slate-200"}`}
                >
                  <div className="flex items-center gap-2 text-xs text-slate-600">
                    {t.direction === "received" ? <MessageSquareReply aria-hidden className="h-4 w-4 text-sky-700" /> : <KindIcon kind={t.kind} className="h-4 w-4 text-basil-700" />}
                    <span className="font-semibold">{t.direction === "received" ? "Guest" : "Basil & Brass"}</span>
                    {t.status ? <StatusChip status={t.status} /> : <span className="truncate">{t.note}</span>}
                    <span className="ml-auto shrink-0">{live ? relativeTime(t.at) : ""}</span>
                  </div>
                  <details className="mt-1" open={t.direction === "received"}>
                    <summary className="cursor-pointer font-mono text-[13px] font-medium text-slate-900">{t.subject}</summary>
                    <p className="mt-1 whitespace-pre-wrap text-slate-700">{t.body}</p>
                  </details>
                  {t.debug && (
                    <details data-testid="debug" className="mt-2 text-[11px] text-slate-600">
                      <summary className="cursor-pointer">Debug</summary>
                      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 font-mono">
                        {Object.entries(t.debug).map(([k, v]) => (
                          <div key={k} className="contents">
                            <dt className="text-slate-500">{k}</dt>
                            <dd className="break-all">{v}</dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                  )}
                </li>
              ))}
            </ol>
          </section>
        </div>
      </aside>
    </div>
  );
}
