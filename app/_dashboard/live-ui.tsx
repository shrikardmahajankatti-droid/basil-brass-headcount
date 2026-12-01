"use client";

/** Live-mode-only UI: mode pill, quota meter, unread badge, replies feed, guest sidebar with approvals. */
import { useEffect, useRef, useState } from "react";
import type { EventState } from "@/app/_dashboard/checks";
import type { LiveStatus } from "@/lib/mail/live";
import type { Action, InboundReply } from "@/lib/mail/live-store";

export type Decision = { op: "reject" } | { op: "approve"; body?: string; status?: string; plus_ones?: number };

const card = "rounded-xl border border-stone-200 bg-white shadow-sm";
const sectionTitle = "text-sm font-semibold uppercase tracking-wide text-stone-500";

export function relativeTime(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

export function ModePill() {
  return (
    <span data-testid="mode-pill" className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-2.5 py-0.5 text-xs font-semibold text-white">
      <span className="h-1.5 w-1.5 rounded-full bg-white" aria-hidden />
      LIVE · real email
    </span>
  );
}

export function QuotaMeter({ quota }: { quota: LiveStatus["quota"] }) {
  const pct = Math.min(100, (quota.used / quota.limit) * 100);
  const tone = quota.paused ? "bg-rose-500" : pct >= 80 ? "bg-amber-500" : "bg-emerald-500";
  return (
    <div data-testid="quota-meter" className="flex items-center gap-2 text-xs text-stone-600" title="Resend free plan: sent and received emails both count; resets at midnight UTC">
      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-stone-200" aria-hidden>
        <div className={`h-full ${tone}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="tabular-nums">
        {quota.used}/{quota.limit} today
      </span>
    </div>
  );
}

export function UnreadBadge({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${count} unread ${count === 1 ? "reply" : "replies"}`}
      className="relative rounded-md border border-stone-300 px-3 py-1.5 text-sm text-stone-700 hover:bg-stone-50"
    >
      Replies
      <span
        data-testid="unread-badge"
        className={`ml-2 inline-flex min-w-5 justify-center rounded-full px-1.5 text-xs font-semibold tabular-nums ${count > 0 ? "bg-rose-600 text-white" : "bg-stone-200 text-stone-600"}`}
      >
        {count}
      </span>
    </button>
  );
}

export function RepliesFeed(props: {
  replies: InboundReply[];
  guestName: (id: string | null) => string;
  onOpen: (r: InboundReply) => void;
}) {
  const newest = [...props.replies].sort((a, b) => Date.parse(b.received_at) - Date.parse(a.received_at));
  return (
    <section id="replies-feed" data-testid="feed" className={`${card} p-4`} aria-labelledby="feed-h">
      <h2 id="feed-h" className={`${sectionTitle} mb-3`}>Replies</h2>
      {newest.length === 0 ? (
        <p className="text-sm text-stone-500">No replies yet. Guests&apos; email replies appear here for you to approve.</p>
      ) : (
        <ul className="divide-y divide-stone-100">
          {newest.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                data-testid="feed-item"
                data-unread={r.unread}
                onClick={() => props.onOpen(r)}
                className="flex w-full items-start gap-2 py-2 text-left hover:bg-stone-50"
              >
                <span
                  data-testid={r.unread ? "unread-dot" : undefined}
                  className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${r.unread ? "bg-rose-600" : "bg-transparent"}`}
                  aria-label={r.unread ? "unread" : undefined}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className={`truncate text-sm ${r.unread ? "font-semibold text-stone-900" : "text-stone-700"}`}>
                      {r.guestId ? props.guestName(r.guestId) : r.from}
                    </span>
                    {!r.guestId && (
                      <span data-testid="unmatched-tag" className="rounded bg-stone-200 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-stone-600">
                        unmatched
                      </span>
                    )}
                    <span className="ml-auto shrink-0 text-xs text-stone-400">{relativeTime(Date.parse(r.received_at))}</span>
                  </span>
                  <span className="block truncate text-xs text-stone-500">{r.text || "(empty reply)"}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

interface ThreadItem {
  key: string;
  at: number;
  direction: "sent" | "received";
  subject: string;
  body: string;
  note: string;
  debug?: Record<string, string>;
}

function threadFor(state: EventState, guestId: string): ThreadItem[] {
  const live = state.live;
  const t0 = live?.confirmedAt ?? 0;
  const sent: ThreadItem[] = state.outbox
    .filter((e) => e.guest_id === guestId && e.kind !== "escalation" && e.kind !== "final")
    .map((e) => {
      const d = live?.delivery[e.id];
      return {
        key: `s${e.id}`,
        at: d?.sentAt ?? t0 + e.minute * 60_000,
        direction: "sent" as const,
        subject: d?.subject ?? e.subject,
        body: d?.body ?? e.body,
        note: live ? (d ? d.status : "not sent yet") : `minute ${e.minute}`,
        ...(live && d
          ? {
              debug: {
                "Message-ID": d.providerMessageId ?? d.messageId,
                ...(d.providerMessageId ? { "Our Message-ID": d.messageId } : {}),
                "In-Reply-To": d.inReplyTo ?? "—",
                References: d.references?.join(" ") || "—",
                "Resend id": d.resendId ?? "—",
                Status: d.status + (d.bounceReason ? ` (${d.bounceReason})` : ""),
              },
            }
          : {}),
      };
    });
  const received: ThreadItem[] = (live?.inbound ?? [])
    .filter((r) => r.guestId === guestId)
    .map((r) => ({
      key: `r${r.id}`,
      at: Date.parse(r.received_at),
      direction: "received" as const,
      subject: r.subject,
      body: r.text,
      note: r.from,
      debug: {
        "Message-ID": r.message_id,
        "In-Reply-To": r.in_reply_to ?? "—",
        References: r.references.join(" ") || "—",
        "Resend id": r.email_id,
        "Mapped by": r.mappedBy ?? "—",
        Status: r.unread ? "unread" : "read",
      },
    }));
  return [...sent, ...received].sort((a, b) => a.at - b.at);
}

export function GuestSidebar(props: {
  state: EventState;
  guestId: string;
  onClose: () => void;
  onDecide: (actionId: string, d: Decision) => Promise<string | null>;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const { state, guestId, onClose } = props;
  const g = state.guests.find((x) => x.id === guestId);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (!g) return null;
  const actions = (state.live?.actions ?? []).filter((a) => a.guestId === guestId && a.state === "pending");
  const thread = threadFor(state, guestId);
  return (
    <aside
      data-testid="sidebar"
      role="dialog"
      aria-label={`${g.name} (${g.id})`}
      className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-stone-200 bg-white shadow-xl sm:w-[30rem]"
    >
      <div className="flex items-start gap-3 border-b border-stone-200 p-4">
        <div className="min-w-0">
          <div className="font-mono text-xs text-stone-500">{g.id}</div>
          <h2 className="truncate text-lg font-semibold">
            {g.name} {g.vip && <span className="text-xs font-semibold text-[#8a6831]">★ VIP</span>}
          </h2>
          <div className="text-xs text-stone-500">{g.email}</div>
          <div data-testid="sidebar-status" className="mt-1 text-sm">
            Status <b>{g.status}</b> · party {g.party}
            {g.dietary.length > 0 && <> · {g.dietary.join(", ")}</>}
          </div>
        </div>
        <button ref={closeRef} type="button" data-testid="sidebar-close" onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-stone-500 hover:bg-stone-100">
          ✕
        </button>
      </div>
      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {actions.length > 0 && (
          <section aria-label="Pending approvals" className="space-y-3">
            {actions.map((a) => (
              <ActionCard key={a.actionId} action={a} onDecide={props.onDecide} />
            ))}
          </section>
        )}
        <section aria-label="Thread">
          <h3 className={`${sectionTitle} mb-2`}>Thread</h3>
          <ol data-testid="thread" className="space-y-2">
            {thread.map((t) => (
              <li
                key={t.key}
                data-testid="thread-item"
                data-direction={t.direction}
                className={`rounded-lg p-3 text-sm ${t.direction === "received" ? "mr-6 bg-sky-50 ring-1 ring-sky-100" : "ml-6 bg-stone-50 ring-1 ring-stone-200"}`}
              >
                <div className="flex gap-2 text-xs text-stone-500">
                  <span className="font-semibold">{t.direction === "received" ? "Guest" : "Basil & Brass"}</span>
                  <span className="truncate">{t.note}</span>
                  <span className="ml-auto shrink-0">{state.live ? relativeTime(t.at) : ""}</span>
                </div>
                <div className="mt-1 font-medium text-stone-800">{t.subject}</div>
                <p className="mt-1 whitespace-pre-wrap text-stone-700">{t.body}</p>
                {t.debug && (
                  <details data-testid="debug" className="mt-2 text-[11px] text-stone-500">
                    <summary className="cursor-pointer">Debug</summary>
                    <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 font-mono">
                      {Object.entries(t.debug).map(([k, v]) => (
                        <div key={k} className="contents">
                          <dt className="text-stone-400">{k}</dt>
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
  );
}

const STATUSES = ["ATTENDING", "DECLINED", "STOPPED", "UNRESOLVED"];

function ActionCard({ action, onDecide }: { action: Action; onDecide: (id: string, d: Decision) => Promise<string | null> }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [body, setBody] = useState(action.draftEmail?.body ?? "");
  const [status, setStatus] = useState("");
  const [plus, setPlus] = useState(String(action.parsed.plus_ones));

  async function decide(d: Decision) {
    setBusy(true);
    setError(await onDecide(action.actionId, d));
    setBusy(false);
  }
  function approveEdited() {
    const d: Decision = { op: "approve" };
    if (action.draftEmail && body.trim() && body !== action.draftEmail.body) d.body = body;
    if (status) d.status = status;
    if (Number(plus) !== action.parsed.plus_ones) d.plus_ones = Math.max(0, Math.min(20, Math.trunc(Number(plus) || 0)));
    void decide(d);
  }

  return (
    <div data-testid={`action-${action.actionId}`} className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
      <div className="text-xs font-semibold uppercase tracking-wide text-amber-800">Needs approval{action.late && " · arrived after close"}</div>
      <p className="mt-1 text-stone-800">
        Read as <b>{action.parsed.intent}</b>, plus-ones <b>{action.parsed.plus_ones}</b>
        {action.parsed.dietary.length > 0 && <>, {action.parsed.dietary.join(", ")}</>} → <b>{action.proposedStatus}</b>
        <span className="text-xs text-stone-500"> ({action.parser})</span>
      </p>
      {action.draftEmail ? (
        <div className="mt-2 rounded-md bg-white p-2 ring-1 ring-amber-200">
          <div className="text-xs text-stone-500">Reply to send · subject locked</div>
          <div className="font-medium">{action.draftEmail.subject}</div>
          {editing ? (
            <textarea data-testid="edit-body" aria-label="Reply body" value={body} onChange={(e) => setBody(e.target.value)} rows={6} className="mt-1 w-full rounded-md border border-stone-300 p-2 text-sm" />
          ) : (
            <p className="mt-1 whitespace-pre-wrap text-stone-700">{action.draftEmail.body}</p>
          )}
        </div>
      ) : (
        <p className="mt-2 text-xs text-stone-600">No email will be sent for this reply.</p>
      )}
      {editing && (
        <div className="mt-2 flex flex-wrap gap-3">
          <label className="flex items-center gap-1 text-xs">
            Status
            <select data-testid="edit-status" value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-md border border-stone-300 px-1 py-1 text-sm">
              <option value="">as read ({action.parsed.intent})</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1 text-xs">
            Plus-ones
            <input data-testid="edit-plus-ones" type="number" min={0} max={20} value={plus} onChange={(e) => setPlus(e.target.value)} className="w-16 rounded-md border border-stone-300 px-1 py-1 text-sm" />
          </label>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-rose-700">{error}</p>}
      <div className="mt-3 flex gap-2">
        <button type="button" data-testid="approve" disabled={busy} onClick={() => (editing ? approveEdited() : void decide({ op: "approve" }))} className="rounded-md bg-[#3f6e4a] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#335a3c] disabled:opacity-50">
          {editing ? "Save & approve" : "Approve"}
        </button>
        <button type="button" data-testid="edit" disabled={busy} onClick={() => setEditing((v) => !v)} className="rounded-md border border-stone-300 px-3 py-1.5 text-sm hover:bg-white disabled:opacity-50">
          {editing ? "Cancel edit" : "Edit"}
        </button>
        <button type="button" data-testid="reject" disabled={busy} onClick={() => void decide({ op: "reject" })} className="ml-auto rounded-md px-3 py-1.5 text-sm text-rose-700 hover:bg-rose-50 disabled:opacity-50">
          Reject
        </button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- delivery status UI (live mode only) */

type Delivery = LiveStatus["delivery"][number];

const CHIP: Record<string, string> = {
  delivered: "bg-emerald-100 text-emerald-900",
  sent: "bg-sky-100 text-sky-900",
  queued: "bg-stone-100 text-stone-700",
  "paused (quota)": "bg-amber-100 text-amber-900",
  delayed: "bg-amber-100 text-amber-900",
  bounced: "bg-rose-600 text-white",
  failed: "bg-rose-600 text-white",
};

export function StatusChip({ status }: { status: string }) {
  return (
    <span data-testid="status-chip" className={`inline-flex shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold ${CHIP[status] ?? "bg-white text-stone-500 ring-1 ring-stone-300"}`}>
      {status}
    </span>
  );
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** Time to show next to an email: its delivery event, else when it was sent, else its scheduled live minute. */
function emailTime(d: Delivery | undefined, minute: number, t0: number | null): string {
  if (d?.statusAt) return clock(Date.parse(d.statusAt));
  if (d?.sentAt) return clock(d.sentAt);
  return t0 ? `due ${clock(t0 + minute * 60_000)}` : `minute ${minute}`;
}

export function QuotaBreakdown({ quota }: { quota: LiveStatus["quota"] }) {
  return (
    <span data-testid="quota-breakdown" className="text-xs text-stone-500">
      ({quota.sent} sent · {quota.received} received)
    </span>
  );
}

export function DeliveryCard({ counts }: { counts: LiveStatus["counts"] }) {
  return (
    <div data-testid="delivery-card" className={`${card} relative overflow-hidden p-4`}>
      <div className="absolute inset-x-0 top-0 h-1 bg-sky-500" aria-hidden />
      <div className="text-xs font-medium uppercase tracking-wide text-stone-500">Email delivery</div>
      <div className="mt-2 text-sm font-semibold tabular-nums text-stone-900">
        Sent {counts.sent} · Delivered {counts.delivered} · Bounced{" "}
        <span className={counts.bounced > 0 ? "text-rose-700" : ""}>{counts.bounced}</span>
      </div>
      <div className="mt-1 text-xs text-stone-500">from Resend delivery events</div>
    </div>
  );
}

/** The guest's most recent email and its status, for the guest table. */
export function LastEmail({ state, guestId }: { state: EventState; guestId: string }) {
  const last = [...state.outbox].reverse().find((e) => e.guest_id === guestId && e.kind !== "escalation" && e.kind !== "final");
  if (!last || !state.live) return <span className="text-stone-400">—</span>;
  const d = state.live.delivery[last.id];
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="text-xs text-stone-500">{last.kind}</span>
      <StatusChip status={d?.status ?? "queued"} />
    </span>
  );
}

export function LiveOutbox({ state }: { state: EventState }) {
  const live = state.live;
  if (!live) return null;
  return (
    <ol data-testid="outbox" className="max-h-[70vh] space-y-2 overflow-auto">
      {state.outbox.length === 0 && <li className="text-sm text-stone-500">(no emails yet)</li>}
      {state.outbox.map((e) => {
        const d = live.delivery[e.id];
        return (
          <li key={e.id} data-testid="outbox-item" className="rounded-lg bg-stone-50 p-3 text-xs ring-1 ring-stone-200">
            <div className="flex flex-wrap items-center gap-2">
              <StatusChip status={d?.status ?? "queued"} />
              <span className="font-mono text-stone-500">#{e.id}</span>
              <span className="text-stone-500">[{e.kind}]</span>
              <span className="ml-auto text-stone-500">{emailTime(d, e.minute, live.confirmedAt)}</span>
            </div>
            <div className="mt-1 text-stone-700">To: {d?.to ?? e.to}</div>
            <div className="font-medium text-stone-900">Subject: {d?.subject ?? e.subject}</div>
            {d?.bounceReason && <div className="mt-1 text-rose-700">Bounce: {d.bounceReason}</div>}
            {d?.resendId && <div className="mt-1 font-mono text-[11px] text-stone-500">Resend id {d.resendId}</div>}
            <details className="mt-1">
              <summary className="cursor-pointer text-stone-500">Body</summary>
              <pre className="mt-1 whitespace-pre-wrap font-mono text-stone-800">{d?.body ?? e.body}</pre>
            </details>
          </li>
        );
      })}
    </ol>
  );
}

export function ConfirmPanel(props: { state: EventState; busy: boolean; onConfirm: (acknowledgeQuota: boolean) => void }) {
  const live = props.state.live;
  const [ack, setAck] = useState(false);
  if (!live) return null;
  const n = live.sendableGuests;
  const over = n > live.quota.left;
  return (
    <section data-testid="confirm-panel" className="rounded-xl border border-amber-300 bg-amber-50 p-4 shadow-sm">
      <p className="font-medium text-stone-900">Send invitations to {n} guests at their listed addresses?</p>
      <p className="mt-1 text-sm text-stone-600">
        Uses {n} of {live.quota.left} emails left today. Nothing is emailed until you confirm; the RSVP clock starts then.
      </p>
      <ul data-testid="recipients" className="mt-2 max-h-40 overflow-auto rounded-md bg-white p-2 text-sm ring-1 ring-amber-200">
        {live.recipients.map((r) => (
          <li key={r.guest_id} className={r.test ? "text-stone-400" : "text-stone-800"}>
            <span className="font-mono text-xs text-stone-500">{r.guest_id}</span> {r.name} · {r.email}
            {r.test && " (test address, not sent)"}
          </li>
        ))}
      </ul>
      {over && (
        <div data-testid="quota-warning" className="mt-2 rounded-md border border-rose-300 bg-rose-50 p-2 text-sm text-rose-900">
          <p>Only {live.quota.left} can go out today; the rest queue until the quota resets, which may be after the RSVP window closes.</p>
          <label className="mt-1 flex items-center gap-2 font-medium">
            <input type="checkbox" data-testid="quota-ack" checked={ack} onChange={(e) => setAck(e.target.checked)} />
            I understand some invitations will be sent later
          </label>
        </div>
      )}
      <button
        type="button"
        data-testid="confirm-send"
        disabled={props.busy || (over && !ack)}
        onClick={() => props.onConfirm(over && ack)}
        className="mt-3 rounded-md bg-[#3f6e4a] px-4 py-1.5 text-sm font-medium text-white hover:bg-[#335a3c] disabled:opacity-50"
      >
        Send invitations
      </button>
    </section>
  );
}
