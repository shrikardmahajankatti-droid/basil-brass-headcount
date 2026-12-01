"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SAMPLE_REPLIES } from "@/lib/sample-data";
import type { Email, ParsedReply } from "@/lib/types";
import { ruleChecks, summarise, type CheckResult, type EventState } from "@/app/_dashboard/checks";
import { GuestSidebar, ModePill, QuotaMeter, RepliesFeed, UnreadBadge, type Decision } from "@/app/_dashboard/live-ui";
import type { InboundReply } from "@/lib/mail/live-store";

interface ReplyResult {
  ok: boolean;
  guest_id?: string;
  parsed?: ParsedReply;
  parser?: string;
  outcome?: string;
  ignored?: string | null;
  outbox_delta?: Email[];
  error?: string;
}

const SPEEDS = [
  { value: 60, label: "1 virtual min / second" },
  { value: 120, label: "2 virtual min / second" },
  { value: 300, label: "5 virtual min / second" },
  { value: 0, label: "Manual (buttons only)" },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const DELIVERY_LABEL: Record<string, string> = {
  queued: "queued",
  sent: "sent",
  test_address: "not sent (test address)",
  skipped_replied: "not sent (guest already replied)",
  superseded: "not sent (a later reply was already approved)",
  failed: "FAILED",
};

/** In live mode each email's header also shows its delivery state; demo output is unchanged. */
function formatOutbox(outbox: Email[], delivery?: NonNullable<EventState["live"]>["delivery"]): string {
  if (outbox.length === 0) return "(no emails yet)";
  const status = (e: Email) => {
    if (!delivery) return "";
    const d = delivery[e.id];
    return `  · ${d ? DELIVERY_LABEL[d.state] : "not sent yet"}`;
  };
  return outbox
    .map((e) => [`#${e.id}  minute ${e.minute}  [${e.kind}]${status(e)}`, `To: ${e.to}`, `Subject: ${e.subject}`, "", e.body].join("\n"))
    .join("\n\n" + "─".repeat(60) + "\n\n");
}

const STATUS_STYLE: Record<string, string> = {
  ATTENDING: "bg-emerald-100 text-emerald-900",
  YES: "bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200",
  WAITLISTED: "bg-amber-100 text-amber-900",
  CLARIFYING: "bg-sky-100 text-sky-900",
  UNRESOLVED: "bg-stone-200 text-stone-700",
  DECLINED: "bg-stone-200 text-stone-700",
  STOPPED: "bg-stone-200 text-stone-700",
  NO_REPLY: "bg-rose-100 text-rose-900",
  INVITED: "bg-white text-stone-600 ring-1 ring-stone-300",
};

const RESULT_STYLE: Record<CheckResult, { badge: string; label: string; icon: string }> = {
  pass: { badge: "bg-emerald-600 text-white", label: "PASS", icon: "✓" },
  fail: { badge: "bg-rose-600 text-white", label: "FAIL", icon: "✕" },
  pending: { badge: "bg-stone-200 text-stone-600", label: "WAITING", icon: "…" },
};

const card = "rounded-xl border border-stone-200 bg-white shadow-sm";
const sectionTitle = "text-sm font-semibold uppercase tracking-wide text-stone-500";

function StatCard(props: { label: string; value: React.ReactNode; sub: React.ReactNode; tone: string; testId: string }) {
  return (
    <div data-testid={props.testId} className={`${card} relative overflow-hidden p-4`}>
      <div className={`absolute inset-x-0 top-0 h-1 ${props.tone}`} aria-hidden />
      <div className="text-xs font-medium uppercase tracking-wide text-stone-500">{props.label}</div>
      <div className="mt-1 text-3xl font-semibold tabular-nums text-stone-900">{props.value}</div>
      <div className="mt-1 text-xs text-stone-500">{props.sub}</div>
    </div>
  );
}

export default function Home() {
  const [runId, setRunId] = useState<string | null>(null);
  const [state, setState] = useState<EventState | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [speed, setSpeed] = useState(60);
  const [replyGuest, setReplyGuest] = useState("");
  const [replyText, setReplyText] = useState("");
  const [replyResult, setReplyResult] = useState<ReplyResult | null>(null);
  const [demoLog, setDemoLog] = useState<string[]>([]);
  const [demoRunning, setDemoRunning] = useState(false);
  const [copied, setCopied] = useState(false);
  const [selectedGuest, setSelectedGuest] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState(false);
  const demoCancel = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async (id: string): Promise<EventState | null> => {
    try {
      const res = await fetch(`/api/events/${encodeURIComponent(id)}`, { cache: "no-store" });
      const data = (await res.json()) as EventState;
      if (res.ok || data.status === "invalid") {
        setState(data);
        return data;
      }
    } catch {
      // network blip: keep the last state, the next poll retries
    }
    return null;
  }, []);

  // Production on the in-memory store loses runs between serverless instances: warn (requests still work).
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_VERCEL_ENV !== "production") return;
    fetch("/api/health", { cache: "no-store" })
      .then((r) => r.json() as Promise<{ storage?: string }>)
      .then((h) => setStorageWarning(h.storage === "memory"))
      .catch(() => undefined);
  }, []);

  // Restore the run from ?run= on load.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("run");
    if (id) {
      setRunId(id);
      void refresh(id);
    }
  }, [refresh]);

  // Poll every second while the event is open (demo). Live runs poll every 5 s, open or closed, for new replies.
  const isLive = !!state?.live;
  useEffect(() => {
    if (!runId || (!isLive && state?.status !== "open")) return;
    const t = setInterval(() => void refresh(runId), isLive ? 5000 : 1000);
    return () => clearInterval(t);
  }, [runId, state?.status, isLive, refresh]);

  // Live mode: the open page ticks its run every 30 s (sends whatever the engine says is due) until nothing is queued.
  const liveTicking = !!state?.live?.confirmed && (state.status === "open" || state.live.queued > 0);
  useEffect(() => {
    if (!runId || !liveTicking) return;
    const go = () =>
      void fetch(`/api/events/${runId}/tick`, { method: "POST" })
        .then(() => refresh(runId))
        .catch(() => undefined);
    go();
    const t = setInterval(go, 30_000);
    return () => clearInterval(t);
  }, [runId, liveTicking, refresh]);

  useEffect(() => {
    if (state?.guests.length && !state.guests.some((g) => g.id === replyGuest)) setReplyGuest(state.guests[0].id);
  }, [state?.guests, replyGuest]);

  const adopt = (id: string) => {
    setRunId(id);
    window.history.replaceState(null, "", `?run=${encodeURIComponent(id)}`);
  };

  async function upload(file: Blob, filename: string): Promise<string | null> {
    setBusy(true);
    setErrors([]);
    setReplyResult(null);
    try {
      const fd = new FormData();
      fd.append("file", file, filename);
      const res = await fetch(`/api/events?speed=${speed}`, { method: "POST", body: fd });
      const data = (await res.json()) as { ok: boolean; runId?: string; errors?: string[]; error?: string };
      if (!data.ok) setErrors(data.errors ?? [data.error ?? `Upload failed (HTTP ${res.status})`]);
      if (data.runId) {
        adopt(data.runId);
        await refresh(data.runId);
        return data.ok ? data.runId : null;
      }
      setState(null);
      return null;
    } catch {
      setErrors(["Upload failed: could not reach the server"]);
      return null;
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function loadSample(): Promise<string | null> {
    const res = await fetch("/api/sample");
    return upload(await res.blob(), "sample.xlsx");
  }

  async function advance(payload: { minutes: number } | { to: "close" }) {
    if (!runId) return;
    await fetch(`/api/events/${runId}/advance`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    await refresh(runId);
  }

  async function confirmSend() {
    if (!runId) return;
    setBusy(true);
    try {
      await fetch(`/api/events/${runId}/confirm`, { method: "POST" });
      await refresh(runId);
    } catch {
      setErrors(["Could not reach the server to confirm sending"]);
    } finally {
      setBusy(false);
    }
  }

  async function sendReply(id: string, guestId: string, text: string): Promise<ReplyResult> {
    const res = await fetch(`/api/events/${id}/replies`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ guest_id: guestId, text }),
    });
    const data = (await res.json()) as ReplyResult;
    await refresh(id);
    return data;
  }

  async function onSend(e: React.FormEvent) {
    e.preventDefault();
    if (!runId || !replyGuest) return;
    setReplyResult(await sendReply(runId, replyGuest, replyText));
    setReplyText("");
  }

  async function runDemo() {
    demoCancel.current = false;
    setDemoRunning(true);
    setDemoLog(["Loading the sample event (EV-01, 9 guests, capacity 5, window 45 min)…"]);
    const id = await loadSample();
    if (!id) {
      setDemoRunning(false);
      return;
    }
    for (const r of SAMPLE_REPLIES) {
      let s = await refresh(id);
      while (s && s.status === "open" && s.virtualNow < r.at_minute && !demoCancel.current) {
        if (s.speed === 0) {
          await fetch(`/api/events/${id}/advance`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ minutes: r.at_minute - s.virtualNow }),
          });
        } else {
          await sleep(300);
        }
        s = await refresh(id);
      }
      if (demoCancel.current) break;
      const out = await sendReply(id, r.guest_id, r.text);
      setReplyResult(out);
      setDemoLog((log) => [
        ...log,
        `min ${s?.virtualNow ?? "?"} · ${r.guest_id}: “${r.text}” → ${out.parsed?.intent ?? out.error}` +
          (out.parsed && out.parsed.plus_ones > 0 ? ` (+${out.parsed.plus_ones})` : "") +
          (out.outbox_delta?.length ? ` · sent: ${out.outbox_delta.map((e) => e.kind).join(", ")}` : ""),
      ]);
    }
    setDemoLog((log) => [...log, "All scripted replies sent. G004 (VIP) and G009 stay silent. Wait for close or press “Jump to close”."]);
    setDemoRunning(false);
  }

  /** Live mode: mark replies read locally at once, then on the server. */
  function markRead(ids: string[]) {
    if (!runId || ids.length === 0) return;
    const ids_ = new Set(ids);
    setState((s) =>
      s?.live
        ? {
            ...s,
            live: {
              ...s.live,
              inbound: s.live.inbound.map((r) => (ids_.has(r.id) ? { ...r, unread: false } : r)),
              unmatched: s.live.unmatched.map((r) => (ids_.has(r.id) ? { ...r, unread: false } : r)),
            },
          }
        : s,
    );
    for (const id of ids) void fetch(`/api/events/${runId}/inbound/${encodeURIComponent(id)}/read`, { method: "POST" }).catch(() => undefined);
  }

  function openGuest(guestId: string) {
    setSelectedGuest(guestId);
    markRead((state?.live?.inbound ?? []).filter((r) => r.guestId === guestId && r.unread).map((r) => r.id));
  }

  function openReply(r: InboundReply) {
    markRead([r.id]);
    if (r.guestId) setSelectedGuest(r.guestId);
  }

  async function decide(actionId: string, d: Decision): Promise<string | null> {
    if (!runId) return "No event loaded";
    try {
      const res = await fetch(`/api/events/${runId}/actions/${encodeURIComponent(actionId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(d),
      });
      const data = (await res.json()) as { ok: boolean; error?: string };
      await refresh(runId);
      return data.ok ? null : data.error ?? `Failed (HTTP ${res.status})`;
    } catch {
      return "Could not reach the server";
    }
  }

  async function copyFinal() {
    if (!state?.finalReport) return;
    try {
      await navigator.clipboard.writeText(state.finalReport);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  const W = state?.window ?? 0;
  const valid = state && state.status !== "invalid";
  const shownErrors = errors.length > 0 ? errors : state?.status === "invalid" ? state.errors ?? [] : [];
  const summary = valid ? summarise(state) : null;
  const checks = state ? ruleChecks(state) : [];
  const passed = checks.filter((c) => c.result === "pass").length;
  const failed = checks.filter((c) => c.result === "fail").length;
  const waiting = checks.filter((c) => c.result === "pending").length;
  const overCap = summary ? summary.headcount > summary.capacity : false;
  const live = state?.live;
  const feed = live ? [...live.inbound, ...live.unmatched] : [];
  const unread = feed.filter((r) => r.unread).length;
  const guestName = (id: string | null) => {
    const g = state?.guests.find((x) => x.id === id);
    return g ? `${g.name} (${g.id})` : id ?? "";
  };

  return (
    <div className="min-h-screen">
      <header className={`border-b border-stone-200 bg-white${live ? " sticky top-0 z-30" : ""}`}>
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">
              Basil <span className="text-[#a07a3c]">&amp;</span> Brass Headcount
            </h1>
            <p className="text-xs text-stone-500">
              {live
                ? "RSVP dashboard · live mode: real email via Resend, real-time clock, replies need your approval"
                : "RSVP dashboard · demo mode: virtual clock, in-app outbox, real RSVP logic"}
            </p>
          </div>
          <nav className="flex flex-wrap items-center gap-2 text-sm">
            {live && (
              <>
                <ModePill />
                <QuotaMeter quota={live.quota} />
                <UnreadBadge count={unread} onClick={() => document.getElementById("replies-feed")?.scrollIntoView({ behavior: "smooth" })} />
              </>
            )}
            <a className="rounded-md border border-stone-300 px-3 py-1.5 text-stone-700 hover:bg-stone-50" href="/api/template">Template .xlsx</a>
            <a className="rounded-md border border-stone-300 px-3 py-1.5 text-stone-700 hover:bg-stone-50" href="/api/sample">Sample .xlsx</a>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {storageWarning && (
          <div role="alert" data-testid="storage-banner" className="rounded-lg bg-rose-600 px-3 py-2 text-sm font-medium text-white">
            Storage not configured: runs may disappear.
          </div>
        )}
        {/* Controls */}
        <section className={`${card} p-4`} aria-labelledby="upload-h">
          <h2 id="upload-h" className={`${sectionTitle} mb-3`}>Upload guest list</h2>
          <div className="flex flex-wrap items-center gap-3">
            <label className="sr-only" htmlFor="file">Excel file</label>
            <input
              ref={fileRef}
              id="file"
              name="file"
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              data-testid="upload"
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void upload(f, f.name);
              }}
              className="text-sm text-stone-600 file:mr-3 file:rounded-md file:border-0 file:bg-[#3f6e4a] file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-white hover:file:bg-[#335a3c]"
            />
            {!live && (
              <label className="flex items-center gap-2 text-sm text-stone-600">
                Clock
                <select
                  data-testid="speed"
                  value={speed}
                  onChange={(e) => setSpeed(Number(e.target.value))}
                  className="rounded-md border border-stone-300 bg-white px-2 py-1.5 text-sm"
                >
                  {SPEEDS.map((s) => (
                    <option key={s.value} value={s.value}>{s.label}</option>
                  ))}
                </select>
              </label>
            )}
            <div className="ml-auto flex gap-2">
              <button
                type="button"
                data-testid="load-sample"
                disabled={busy || demoRunning}
                onClick={() => void loadSample()}
                className="rounded-md border border-[#3f6e4a] px-3 py-1.5 text-sm font-medium text-[#3f6e4a] hover:bg-emerald-50 disabled:opacity-50"
              >
                Load sample event
              </button>
              <button
                type="button"
                data-testid="run-demo"
                disabled={busy || demoRunning}
                onClick={() => void runDemo()}
                className="rounded-md bg-[#a07a3c] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#8a6831] disabled:opacity-50"
              >
                {demoRunning ? "Demo running…" : "Run demo script"}
              </button>
            </div>
            {busy && <span className="text-sm text-stone-500">Uploading…</span>}
          </div>

          {shownErrors.length > 0 && (
            <div role="alert" className="mt-4 rounded-lg border border-rose-300 bg-rose-50 p-3">
              <p className="font-medium text-rose-900">
                Guest list not processed. No emails were sent to guests. Fix these and upload again:
              </p>
              <ul data-testid="errors" className="mt-2 list-disc pl-5 text-sm text-rose-900">
                {shownErrors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          )}

          {demoLog.length > 0 && (
            <ol data-testid="demo-log" className="mt-4 space-y-0.5 rounded-lg bg-stone-50 p-3 font-mono text-xs text-stone-700">
              {demoLog.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ol>
          )}
        </section>

        {!state && (
          <section className={`${card} p-10 text-center`}>
            <p className="text-lg font-medium text-stone-800">No event loaded</p>
            <p className="mt-1 text-sm text-stone-500">
              Upload an .xlsx with <b>Guests</b> and <b>Event</b> sheets, load the sample event, or run the demo script.
            </p>
          </section>
        )}

        {state && (
          <>
            {/* Event bar + clock */}
            {valid && (
              <section data-testid="clock" className={`${card} p-4`}>
                <div className="flex flex-wrap items-center gap-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-stone-100 px-2 py-0.5 font-mono text-xs text-stone-600">{state.eventId}</span>
                      <span
                        data-testid="event-status"
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${state.status === "closed" ? "bg-stone-800 text-white" : "bg-emerald-100 text-emerald-900"}`}
                      >
                        {state.status === "closed" ? "CLOSED" : "OPEN"}
                      </span>
                    </div>
                    <div className="mt-1 truncate text-lg font-semibold text-stone-900">{state.event?.event_name}</div>
                    <div className="text-xs text-stone-500">
                      {state.live ? "Real time" : <>Speed {state.speed === 0 ? "manual" : `${state.speed} virtual min per real min`}</>} · reminders every{" "}
                      {state.event?.reminder_gap_minutes} min · host {state.event?.host_email}
                    </div>
                  </div>
                  <div className="ml-auto text-right">
                    <div className="text-xs uppercase tracking-wide text-stone-500">Virtual clock</div>
                    <div className="text-2xl font-semibold tabular-nums">
                      Minute <span data-testid="virtual-now">{state.virtualNow}</span>
                      <span className="text-stone-400"> / {W}</span>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      data-testid="advance-5"
                      disabled={state.status !== "open" || !!state.live}
                      onClick={() => void advance({ minutes: 5 })}
                      className="rounded-md border border-stone-300 px-3 py-1.5 text-sm hover:bg-stone-50 disabled:opacity-40"
                    >
                      +5 min
                    </button>
                    <button
                      type="button"
                      data-testid="jump-close"
                      disabled={state.status !== "open" || !!state.live}
                      onClick={() => {
                        demoCancel.current = true;
                        void advance({ to: "close" });
                      }}
                      className="rounded-md bg-stone-800 px-3 py-1.5 text-sm text-white hover:bg-stone-700 disabled:opacity-40"
                    >
                      Jump to close
                    </button>
                  </div>
                </div>
                <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-stone-100" aria-hidden>
                  <div className="h-full rounded-full bg-[#3f6e4a] transition-all" style={{ width: `${W ? (state.virtualNow / W) * 100 : 0}%` }} />
                </div>
              </section>
            )}

            {/* Live mode: confirm step and delivery banners (absent in demo mode) */}
            {valid && state.live && !state.live.confirmed && (
              <section data-testid="confirm-panel" className="rounded-xl border border-amber-300 bg-amber-50 p-4 shadow-sm">
                <p className="font-medium text-stone-900">Send invitations to {state.guests.length} guests?</p>
                <p className="mt-1 text-sm text-stone-600">
                  Uses {state.live.sendableGuests} of {state.live.quota.left} emails left today
                  {state.guests.length > state.live.sendableGuests &&
                    ` (${state.guests.length - state.live.sendableGuests} reserved test addresses are not sent)`}
                  . Nothing is emailed until you confirm; the RSVP clock starts then.
                </p>
                <button
                  type="button"
                  data-testid="confirm-send"
                  disabled={busy}
                  onClick={() => void confirmSend()}
                  className="mt-3 rounded-md bg-[#3f6e4a] px-4 py-1.5 text-sm font-medium text-white hover:bg-[#335a3c] disabled:opacity-50"
                >
                  Send invitations
                </button>
              </section>
            )}
            {!!state.live?.holdingFinal && (
              <div role="status" data-testid="hold-banner" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-900">
                {state.live.holdingFinal} {state.live.holdingFinal === 1 ? "reply needs" : "replies need"} approval before the final
                headcount is sent
              </div>
            )}
            {state.live?.quota.paused && (
              <div role="alert" data-testid="quota-banner" className="rounded-lg border border-rose-300 bg-rose-600 p-3 text-sm font-medium text-white">
                Daily email quota reached, {state.live.queued} emails queued, resumes tomorrow
              </div>
            )}
            {state.live && state.live.failed.length > 0 && (
              <div role="alert" data-testid="failed-banner" className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-900">
                <p className="font-medium">{state.live.failed.length} email(s) failed after 3 attempts:</p>
                <ul className="mt-1 list-disc pl-5">
                  {state.live.failed.map((f) => (
                    <li key={f.key}>
                      {f.subject} to {f.to}: {f.error}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Summary cards */}
            {summary && (
              <section aria-label="Summary" className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                <StatCard testId="stat-invited" label="Invited" value={summary.invited} sub={`${summary.awaiting} awaiting a clear answer`} tone="bg-stone-400" />
                <StatCard
                  testId="stat-attending"
                  label="Attending"
                  value={summary.attendingGuests}
                  sub={`${summary.attendingPeople} people incl. plus-ones${summary.final ? "" : " (provisional)"}`}
                  tone="bg-emerald-500"
                />
                <StatCard testId="stat-declined" label="Declined" value={summary.declined} sub="incl. stop requests and unresolved" tone="bg-stone-500" />
                <StatCard
                  testId="stat-waitlisted"
                  label="Waitlisted"
                  value={summary.waitlisted}
                  sub={summary.final ? "notified at close" : "decided at close"}
                  tone="bg-amber-500"
                />
                <div data-testid="stat-headcount" className={`${card} relative col-span-2 overflow-hidden p-4 sm:col-span-1`}>
                  <div className={`absolute inset-x-0 top-0 h-1 ${overCap ? "bg-rose-500" : "bg-[#a07a3c]"}`} aria-hidden />
                  <div className="text-xs font-medium uppercase tracking-wide text-stone-500">
                    {summary.final ? "Final headcount" : "Requested seats"}
                  </div>
                  <div className="mt-1 text-3xl font-semibold tabular-nums text-stone-900">
                    {summary.headcount}
                    <span className="text-lg text-stone-400"> / {summary.capacity}</span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-stone-100" aria-hidden>
                    <div
                      className={`h-full rounded-full ${overCap ? "bg-rose-500" : "bg-[#a07a3c]"}`}
                      style={{ width: `${summary.capacity ? Math.min(100, (summary.headcount / summary.capacity) * 100) : 0}%` }}
                    />
                  </div>
                  <div className="mt-1 text-xs text-stone-500">
                    {summary.final ? "seated vs venue capacity" : overCap ? "over capacity: waitlist applies at close" : "of venue capacity"}
                  </div>
                </div>
              </section>
            )}

            <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <div className="space-y-6">
                {valid && (
                  <>
                    {/* Guests */}
                    <section className={`${card} p-4`}>
                      <div className="mb-3 flex items-baseline justify-between">
                        <h2 className={sectionTitle}>Guests</h2>
                        <span className="text-xs text-stone-400">{state.guests.length} on the list</span>
                      </div>
                      <div className="overflow-x-auto">
                        <table data-testid="guests" className="w-full text-left text-sm">
                          <thead className="border-b border-stone-200 text-xs uppercase text-stone-500">
                            <tr>
                              <th className="py-2 pr-3 font-medium">ID</th>
                              <th className="py-2 pr-3 font-medium">Name</th>
                              <th className="py-2 pr-3 font-medium">Status</th>
                              <th className="py-2 pr-3 text-right font-medium">Party</th>
                              <th className="py-2 pr-3 font-medium">Dietary</th>
                              <th className="py-2 text-right font-medium">Emails</th>
                            </tr>
                          </thead>
                          <tbody>
                            {state.guests.map((g) => (
                              <tr
                                key={g.id}
                                data-testid={`guest-${g.id}`}
                                onClick={() => openGuest(g.id)}
                                className={`cursor-pointer border-t border-stone-100 hover:bg-stone-50${selectedGuest === g.id ? " bg-stone-50" : ""}`}
                              >
                                <td className="py-2 pr-3 font-mono text-xs text-stone-500">{g.id}</td>
                                <td className="py-2 pr-3">
                                  <button type="button" className="text-left hover:underline" aria-label={`Open ${g.name}'s thread`}>
                                    {g.name}
                                  </button>
                                  {g.vip && (
                                    <span className="ml-2 rounded bg-[#a07a3c]/10 px-1.5 py-0.5 text-[10px] font-semibold text-[#8a6831]">★ VIP</span>
                                  )}
                                </td>
                                <td className="py-2 pr-3">
                                  <span className={`rounded px-2 py-0.5 text-xs font-semibold ${STATUS_STYLE[g.status] ?? ""}`}>{g.status}</span>
                                </td>
                                <td className="py-2 pr-3 text-right tabular-nums">{g.party}</td>
                                <td className="py-2 pr-3 text-stone-600">{g.dietary.join(", ")}</td>
                                <td className="py-2 text-right tabular-nums text-stone-600">{g.emailsSent}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>

                    {/* Reply form */}
                    <section className={`${card} p-4`}>
                      <h2 className={`${sectionTitle} mb-3`}>{live ? "Record a reply yourself (e.g. by phone)" : "Simulate a guest reply"}</h2>
                      <form onSubmit={(e) => void onSend(e)} className="space-y-2" data-testid="reply-form">
                        <div className="flex flex-wrap gap-2">
                          <label className="sr-only" htmlFor="reply-guest">Guest</label>
                          <select
                            id="reply-guest"
                            data-testid="reply-guest"
                            value={replyGuest}
                            onChange={(e) => setReplyGuest(e.target.value)}
                            className="rounded-md border border-stone-300 bg-white px-2 py-1.5 text-sm"
                          >
                            {state.guests.map((g) => (
                              <option key={g.id} value={g.id}>{g.id} · {g.name}</option>
                            ))}
                          </select>
                          <label className="sr-only" htmlFor="reply-text">Reply text</label>
                          <input
                            id="reply-text"
                            data-testid="reply-text"
                            value={replyText}
                            onChange={(e) => setReplyText(e.target.value)}
                            placeholder="e.g. Yes, coming with my wife, she's vegan"
                            className="min-w-0 flex-1 rounded-md border border-stone-300 px-2 py-1.5 text-sm"
                          />
                          <button
                            type="submit"
                            data-testid="reply-send"
                            className="rounded-md bg-[#3f6e4a] px-4 py-1.5 text-sm font-medium text-white hover:bg-[#335a3c]"
                          >
                            Send
                          </button>
                        </div>
                      </form>
                      {replyResult && (
                        <div data-testid="reply-result" className="mt-3 rounded-lg bg-stone-50 p-2.5 text-sm">
                          {replyResult.ok && replyResult.parsed ? (
                            <>
                              <b>{replyResult.guest_id}</b>: intent <b data-testid="parsed-intent">{replyResult.parsed.intent}</b>, plus-ones{" "}
                              <b data-testid="parsed-plus-ones">{replyResult.parsed.plus_ones}</b>
                              {replyResult.parsed.dietary.length > 0 && <>, dietary {replyResult.parsed.dietary.join(", ")}</>}
                              <span className="text-stone-500"> · parser: {replyResult.parser}</span>
                              {replyResult.ignored && <span className="text-amber-700"> · ignored ({replyResult.ignored})</span>}
                              {!!replyResult.outbox_delta?.length && (
                                <span className="text-stone-500"> · sent: {replyResult.outbox_delta.map((e) => e.subject).join("; ")}</span>
                              )}
                            </>
                          ) : (
                            <span className="text-rose-800">{replyResult.error ?? "Reply failed"}</span>
                          )}
                        </div>
                      )}
                    </section>
                  </>
                )}

                {/* Outbox */}
                <section className={`${card} p-4`}>
                  <div className="mb-2 flex items-baseline justify-between">
                    <h2 className={sectionTitle}>Outbox</h2>
                    <span className="text-xs text-stone-400">{state.outbox.length} emails, oldest first</span>
                  </div>
                  <pre
                    data-testid="outbox"
                    className="max-h-[70vh] overflow-auto whitespace-pre-wrap rounded-lg bg-stone-50 p-3 font-mono text-xs leading-relaxed text-stone-800"
                  >
                    {formatOutbox(state.outbox, state.live?.delivery)}
                  </pre>
                </section>
              </div>

              <div className="space-y-6">
                {live && <RepliesFeed replies={feed} guestName={guestName} onOpen={openReply} />}

                {/* Scoreboard */}
                <section data-testid="scoreboard" className={`${card} p-4`} aria-labelledby="checks-h">
                  <div className="mb-3 flex items-baseline justify-between gap-2">
                    <h2 id="checks-h" className={sectionTitle}>Rule checks</h2>
                    <span data-testid="checks-summary" className="text-sm font-semibold tabular-nums">
                      <span className="text-emerald-700">{passed} passed</span>
                      {failed > 0 && <span className="text-rose-700"> · {failed} failed</span>}
                      {waiting > 0 && <span className="text-stone-500"> · {waiting} waiting</span>}
                    </span>
                  </div>
                  <ul className="divide-y divide-stone-100">
                    {checks.map((c) => (
                      <li key={c.id} data-testid={`check-${c.id}`} data-result={c.result} className="flex items-start gap-3 py-2">
                        <span
                          className={`mt-0.5 inline-flex w-[4.5rem] shrink-0 items-center justify-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold ${RESULT_STYLE[c.result].badge}`}
                        >
                          <span aria-hidden>{RESULT_STYLE[c.result].icon}</span>
                          {RESULT_STYLE[c.result].label}
                        </span>
                        <div className="min-w-0">
                          <div className="text-sm text-stone-800">{c.rule}</div>
                          <div className="text-xs text-stone-500">{c.detail}</div>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 text-[11px] text-stone-400">Computed live in the browser from the event state; it does not change it.</p>
                </section>

                {/* Final report */}
                <section className={`${card} p-4`}>
                  <div className="mb-2 flex items-center gap-2">
                    <h2 className={sectionTitle}>Final headcount email</h2>
                    {state.finalReport && (
                      <div className="ml-auto flex gap-2">
                        <button
                          type="button"
                          data-testid="copy-final"
                          onClick={() => void copyFinal()}
                          className="rounded-md border border-stone-300 px-2 py-1 text-xs hover:bg-stone-50"
                        >
                          {copied ? "Copied" : "Copy"}
                        </button>
                        <a
                          data-testid="download-final"
                          href={`/api/events/${state.runId}/final.txt`}
                          download={`final-headcount-${state.eventId || "event"}.txt`}
                          className="rounded-md border border-stone-300 px-2 py-1 text-xs hover:bg-stone-50"
                        >
                          Download .txt
                        </a>
                      </div>
                    )}
                  </div>
                  <pre data-testid="final-report" className="whitespace-pre-wrap rounded-lg bg-stone-900 p-3 font-mono text-sm text-stone-100">
                    {state.finalReport ?? (state.status === "invalid" ? "Not available: the guest list was invalid." : `Sent to the host when the RSVP window closes (minute ${W}).`)}
                  </pre>
                </section>
              </div>
            </div>
          </>
        )}
      </main>
      {state && selectedGuest && (
        <GuestSidebar state={state} guestId={selectedGuest} onClose={() => setSelectedGuest(null)} onDecide={decide} />
      )}
    </div>
  );
}
