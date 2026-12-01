"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { BookOpen, Clock3, Download, FastForward, FileSpreadsheet, ListChecks, MessageSquareText, PanelLeftClose, PanelLeftOpen, Play, Plus, ScrollText, SkipForward, Upload } from "lucide-react";
import { SAMPLE_REPLIES } from "@/lib/sample-data";
import type { Email, ParsedReply } from "@/lib/types";
import { ruleChecks, summarise, type EventState } from "@/app/_dashboard/checks";
import { Dropzone, type UploadedFile } from "@/app/_dashboard/Dropzone";
import { GuestDrawer } from "@/app/_dashboard/GuestDrawer";
import { GuestTable } from "@/app/_dashboard/GuestTable";
import { HowItWorks } from "@/app/_dashboard/HowItWorks";
import { KpiRow } from "@/app/_dashboard/KpiRow";
import { ResultTabs, type ResultTab } from "@/app/_dashboard/ResultTabs";
import { RulesStrip } from "@/app/_dashboard/RulesStrip";
import { buttonDark, buttonPrimary, buttonSecondary, Card, CardTitle } from "@/app/_dashboard/ui";
import {
  ConfirmPanel,
  DeliveryCard,
  ModePill,
  QuotaBreakdown,
  QuotaMeter,
  RepliesFeed,
  UnreadBadge,
  type Decision,
} from "@/app/_dashboard/live-ui";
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
  const [currentFile, setCurrentFile] = useState<UploadedFile | null>(null);
  const [tab, setTab] = useState<ResultTab>("outbox");
  const [selectedGuest, setSelectedGuest] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState(false);
  // Left sidebar open/closed; remembered per browser (a convenience only, so storage errors are ignored).
  const [railOpen, setRailOpen] = useState(true);
  useEffect(() => {
    try {
      if (window.localStorage.getItem("bb-rail") === "closed") setRailOpen(false);
    } catch {}
  }, []);
  const toggleRail = (open: boolean) => {
    setRailOpen(open);
    try {
      window.localStorage.setItem("bb-rail", open ? "open" : "closed");
    } catch {}
  };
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

  // Restore the run (and an open guest) from ?run=…&guest=… on load.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("run");
    if (id) {
      setRunId(id);
      void refresh(id);
      const guest = params.get("guest");
      if (guest) setSelectedGuest(guest);
    }
  }, [refresh]);

  // Default results tab: Outbox while open (or invalid), Final report once closed. Only on status changes.
  const status = state?.status;
  useEffect(() => {
    if (status) setTab(status === "closed" ? "final" : "outbox");
  }, [status]);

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
    setSelectedGuest(null);
    window.history.replaceState(null, "", `?run=${encodeURIComponent(id)}`);
  };

  /** Keeps ?guest= in the URL in step with the drawer (deep link). */
  function setGuestParam(guestId: string | null) {
    const params = new URLSearchParams(window.location.search);
    if (guestId) params.set("guest", guestId);
    else params.delete("guest");
    window.history.replaceState(null, "", `?${params.toString()}`);
  }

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
    const blob = await res.blob();
    const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "sample.xlsx";
    setCurrentFile({ name, size: blob.size });
    return upload(blob, "sample.xlsx");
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

  async function confirmSend(acknowledgeQuota: boolean) {
    if (!runId) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/events/${runId}/confirm`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(acknowledgeQuota ? { acknowledgeQuota: true } : {}),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (data.ok === false) setErrors([data.error ?? `Could not start sending (HTTP ${res.status})`]);
      await refresh(runId);
    } catch {
      setErrors(["Could not reach the server to confirm sending"]);
    } finally {
      setBusy(false);
    }
  }

  /** Live: per-event auto-approve switch. */
  async function setAutoApprove(on: boolean) {
    if (!runId) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/events/${runId}/settings`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ autoApprove: on }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (data.ok === false) setErrors([data.error ?? `Could not change auto-approve (HTTP ${res.status})`]);
      await refresh(runId);
    } catch {
      setErrors(["Could not reach the server to change auto-approve"]);
    } finally {
      setBusy(false);
    }
  }

  /** Live: release a held Final headcount (the server makes it exactly-once). */
  async function sendFinalNow() {
    if (!runId) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/events/${runId}/send-final`, { method: "POST" });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (data.ok === false) setErrors([data.error ?? `Could not send the final headcount (HTTP ${res.status})`]);
      await refresh(runId);
    } catch {
      setErrors(["Could not reach the server to send the final headcount"]);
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

  function closeGuest() {
    setSelectedGuest(null);
    setGuestParam(null);
  }

  function openGuest(guestId: string) {
    setSelectedGuest(guestId);
    setGuestParam(guestId);
    markRead((state?.live?.inbound ?? []).filter((r) => r.guestId === guestId && r.unread).map((r) => r.id));
  }

  function openReply(r: InboundReply) {
    markRead([r.id]);
    if (r.guestId) {
      setSelectedGuest(r.guestId);
      setGuestParam(r.guestId);
    }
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

  const W = state?.window ?? 0;
  const valid = state && state.status !== "invalid";
  const shownErrors = errors.length > 0 ? errors : state?.status === "invalid" ? state.errors ?? [] : [];
  const summary = valid ? summarise(state) : null;
  const checks = state ? ruleChecks(state) : [];
  const live = state?.live;
  const feed = live ? [...live.inbound, ...live.unmatched] : [];
  const unread = feed.filter((r) => r.unread).length;
  const guestName = (id: string | null) => {
    const g = state?.guests.find((x) => x.id === id);
    return g ? `${g.name} (${g.id})` : id ?? "";
  };
  const onFile = (f: File) => {
    if (busy) return;
    setCurrentFile({ name: f.name, size: f.size });
    void upload(f, f.name);
  };
  const focusDropzone = () => {
    if (!railOpen) toggleRail(true);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="dropzone"]')?.focus());
  };

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
          {/* Full reload to a fresh home page (clears ?run and client state); live runs live on in Redis (?run= reopens). */}
          <Link
            href="/"
            prefetch={false}
            aria-label="Basil & Brass Headcount: reload home"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // let new-tab clicks behave normally
              e.preventDefault();
              window.location.assign("/");
            }}
            className="-mx-1.5 flex cursor-pointer items-center gap-2 rounded-xl px-1.5 py-1 transition-colors hover:bg-slate-100"
          >
            <span aria-hidden className="inline-flex h-9 w-9 shrink-0 items-center justify-center whitespace-nowrap rounded-xl bg-basil-600 text-xs font-bold tracking-tight text-white">
              B<span className="text-brass-200">&amp;</span>B
            </span>
            <h1 className="text-base font-semibold tracking-tight text-slate-900 sm:text-lg">
              Basil <span className="text-brass-600">&amp;</span> Brass Headcount
            </h1>
          </Link>
          <button
            type="button"
            data-testid="sidebar-toggle"
            aria-controls="controls-rail"
            aria-expanded={railOpen}
            aria-label={railOpen ? "Hide sidebar" : "Show sidebar"}
            title={railOpen ? "Hide sidebar" : "Show sidebar"}
            onClick={() => toggleRail(!railOpen)}
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 text-slate-700 transition-colors hover:bg-slate-100"
          >
            {railOpen ? <PanelLeftClose aria-hidden className="h-4 w-4" /> : <PanelLeftOpen aria-hidden className="h-4 w-4" />}
          </button>
          <Link
            href="/rules"
            data-testid="rules-link"
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-100"
          >
            <BookOpen aria-hidden className="h-4 w-4" /> Rules
          </Link>
          {valid && (
            <span className="inline-flex max-w-full items-center gap-2 rounded-full border border-slate-200 bg-slate-50 py-1 pl-3 pr-1 text-sm">
              <span className="font-mono text-xs text-slate-600">{state.eventId}</span>
              <span className="truncate font-medium text-slate-800">{state.event?.event_name}</span>
              <span
                data-testid="event-status"
                className={`rounded-full px-2 py-0.5 text-xs font-semibold ${state.status === "closed" ? "bg-slate-800 text-white" : "bg-basil-100 text-basil-800"}`}
              >
                {state.status === "closed" ? "CLOSED" : "OPEN"}
              </span>
            </span>
          )}
          <nav aria-label="Status" className="ml-auto flex flex-wrap items-center gap-2 text-sm">
            {live ? (
              <>
                <ModePill />
                <QuotaMeter quota={live.quota} />
                <QuotaBreakdown quota={live.quota} />
                <UnreadBadge
                  count={unread}
                  onClick={() => {
                    setTab("replies");
                    document.getElementById("results")?.scrollIntoView({ behavior: "smooth" });
                  }}
                />
              </>
            ) : (
              <span data-testid="demo-pill" className="inline-flex items-center gap-1.5 rounded-full bg-brass-100 px-2.5 py-0.5 text-xs font-semibold text-brass-700">
                <span className="h-1.5 w-1.5 rounded-full bg-brass-500" aria-hidden />
                Demo · virtual clock, in-app outbox
              </span>
            )}
          </nav>
        </div>
      </header>

      {storageWarning && (
        <div role="alert" data-testid="storage-banner" className="bg-rose-600 px-4 py-2 text-center text-sm font-medium text-white">
          Storage not configured: runs may disappear.
        </div>
      )}

      <div className={`mx-auto grid max-w-[1440px] gap-6 px-4 py-6 sm:px-6 ${railOpen ? "lg:grid-cols-[320px_minmax(0,1fr)]" : ""}`}>
        {/* Left rail */}
        <aside id="controls-rail" aria-label="Controls" hidden={!railOpen} className="space-y-4 lg:sticky lg:top-[76px] lg:max-h-[calc(100vh-96px)] lg:self-start lg:overflow-y-auto lg:pb-2">
          <Card label="Upload guest list">
            <CardTitle id="upload-h">
              <span className="inline-flex items-center gap-1.5">
                <Upload aria-hidden className="h-3.5 w-3.5" /> Upload guest list
              </span>
            </CardTitle>
            <Dropzone fileRef={fileRef} busy={busy} current={currentFile} loaded={!!valid} onFile={onFile} />
            {shownErrors.length > 0 && (
              <div role="alert" className="mt-3 rounded-xl border border-rose-300 bg-rose-50 p-3">
                <p className="text-sm font-medium text-rose-900">Guest list not processed. No emails were sent to guests. Fix these and upload again:</p>
                <ul data-testid="errors" className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-rose-900">
                  {shownErrors.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ul>
              </div>
            )}
          </Card>

          <Card testId={valid ? "clock" : undefined} label="Clock">
            <CardTitle
              aside={
                valid ? (
                  <span className="text-xs text-slate-600">{live ? "Real time" : state.speed === 0 ? "Manual" : `${state.speed}× speed`}</span>
                ) : undefined
              }
            >
              <span className="inline-flex items-center gap-1.5">
                <Clock3 aria-hidden className="h-3.5 w-3.5" /> {live ? "Live clock" : "Virtual clock"}
              </span>
            </CardTitle>
            {valid ? (
              <>
                <div className="flex items-end justify-between gap-3">
                  <div>
                    <div className="text-xs font-medium uppercase tracking-wider text-slate-600">Minute</div>
                    <div className="text-5xl font-bold leading-none tabular-nums text-slate-900">
                      <span data-testid="virtual-now">{state.virtualNow}</span>
                      <span className="text-2xl font-semibold text-slate-500"> / {W}</span>
                    </div>
                  </div>
                  <div className="text-right">
                    {state.status === "closed" ? (
                      <div className="rounded-lg bg-slate-800 px-2 py-1 text-sm font-semibold text-white">Closed</div>
                    ) : (
                      <>
                        <div className="text-2xl font-semibold leading-none tabular-nums text-basil-700">{Math.max(0, W - state.virtualNow)}</div>
                        <div className="text-xs text-slate-600">min left</div>
                      </>
                    )}
                  </div>
                </div>
                <div
                  className="mt-3 h-3 overflow-hidden rounded-full bg-slate-100"
                  role="progressbar"
                  aria-label="RSVP window"
                  aria-valuemin={0}
                  aria-valuemax={W}
                  aria-valuenow={state.virtualNow}
                >
                  <div className="h-full rounded-full bg-basil-600 transition-all" style={{ width: `${W ? (state.virtualNow / W) * 100 : 0}%` }} />
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  reminders every {state.event?.reminder_gap_minutes} min · host {state.event?.host_email}
                </p>
              </>
            ) : (
              <p className="text-sm text-slate-600">No event loaded yet.</p>
            )}
            {!live && (
              <label className="mt-3 block text-xs font-medium text-slate-700">
                Clock speed
                <select
                  data-testid="speed"
                  value={speed}
                  onChange={(e) => setSpeed(Number(e.target.value))}
                  className="mt-1 block w-full rounded-xl border border-slate-300 bg-white px-2 py-2 text-sm font-normal"
                >
                  {SPEEDS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {valid && (
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button type="button" data-testid="advance-5" disabled={state.status !== "open" || !!state.live} onClick={() => void advance({ minutes: 5 })} className={buttonSecondary}>
                  <Plus aria-hidden className="h-4 w-4" /> 5 min
                </button>
                <button
                  type="button"
                  data-testid="jump-close"
                  disabled={state.status !== "open" || !!state.live}
                  onClick={() => {
                    demoCancel.current = true;
                    void advance({ to: "close" });
                  }}
                  className={buttonDark}
                >
                  <SkipForward aria-hidden className="h-4 w-4" /> Jump to close
                </button>
              </div>
            )}
          </Card>

          <HowItWorks state={state} busy={busy} onAutoApprove={(on) => void setAutoApprove(on)} />

          <Card label="Quick actions">
            <CardTitle>
              <span className="inline-flex items-center gap-1.5">
                <FastForward aria-hidden className="h-3.5 w-3.5" /> Quick actions
              </span>
            </CardTitle>
            <div className="grid gap-2">
              <button type="button" data-testid="load-sample" disabled={busy || demoRunning} onClick={() => void loadSample()} className={buttonSecondary}>
                <FileSpreadsheet aria-hidden className="h-4 w-4" /> Load sample event
              </button>
              {!live && (
                <button type="button" data-testid="run-demo" disabled={busy || demoRunning} onClick={() => void runDemo()} className={`${buttonPrimary} bg-brass-600 hover:bg-brass-700`}>
                  <Play aria-hidden className="h-4 w-4" /> {demoRunning ? "Demo running…" : "Run demo script"}
                </button>
              )}
              <a href="/api/template" className={buttonSecondary}>
                <Download aria-hidden className="h-4 w-4" /> Download template
              </a>
            </div>
          </Card>

          {valid && (
            <Card label="Record a reply">
              <CardTitle>
                <span className="inline-flex items-center gap-1.5">
                  <MessageSquareText aria-hidden className="h-3.5 w-3.5" /> {live ? "Record a reply (e.g. by phone)" : "Simulate a guest reply"}
                </span>
              </CardTitle>
              <form onSubmit={(e) => void onSend(e)} className="space-y-2" data-testid="reply-form">
                <label className="sr-only" htmlFor="reply-guest">
                  Guest
                </label>
                <select
                  id="reply-guest"
                  data-testid="reply-guest"
                  value={replyGuest}
                  onChange={(e) => setReplyGuest(e.target.value)}
                  className="block w-full rounded-xl border border-slate-300 bg-white px-2 py-2 text-sm"
                >
                  {state.guests.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.id} · {g.name}
                    </option>
                  ))}
                </select>
                <label className="sr-only" htmlFor="reply-text">
                  Reply text
                </label>
                <textarea
                  id="reply-text"
                  data-testid="reply-text"
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                  rows={2}
                  placeholder="e.g. Yes, coming with my wife, she's vegan"
                  className="block w-full resize-none rounded-xl border border-slate-300 px-2 py-2 text-sm"
                />
                <button type="submit" data-testid="reply-send" className={`${buttonPrimary} w-full`}>
                  Send reply
                </button>
              </form>
              <div aria-live="polite">
                {replyResult && (
                  <div data-testid="reply-result" className="mt-3 rounded-xl bg-slate-50 p-2.5 text-sm">
                    {replyResult.ok && replyResult.parsed ? (
                      <>
                        <b>{replyResult.guest_id}</b>: intent <b data-testid="parsed-intent">{replyResult.parsed.intent}</b>, plus-ones{" "}
                        <b data-testid="parsed-plus-ones">{replyResult.parsed.plus_ones}</b>
                        {replyResult.parsed.dietary.length > 0 && <>, dietary {replyResult.parsed.dietary.join(", ")}</>}
                        <span className="text-slate-600"> · parser: {replyResult.parser}</span>
                        {replyResult.ignored && <span className="text-amber-800"> · ignored ({replyResult.ignored})</span>}
                        {!!replyResult.outbox_delta?.length && (
                          <span className="text-slate-600"> · sent: {replyResult.outbox_delta.map((e) => e.subject).join("; ")}</span>
                        )}
                      </>
                    ) : (
                      <span className="text-rose-800">{replyResult.error ?? "Reply failed"}</span>
                    )}
                  </div>
                )}
              </div>
            </Card>
          )}

          {demoLog.length > 0 && (
            <Card label="Demo script log">
              <details open className="group">
                <summary className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-600">
                  <ScrollText aria-hidden className="h-3.5 w-3.5" /> Demo script log
                </summary>
                <ol
                  data-testid="demo-log"
                  ref={(el) => {
                    if (el) el.scrollTop = el.scrollHeight;
                  }}
                  className="mt-2 max-h-56 space-y-1 overflow-auto rounded-xl bg-slate-50 p-2 font-mono text-[11px] leading-relaxed text-slate-700"
                >
                  {demoLog.map((l, i) => (
                    <li key={i}>{l}</li>
                  ))}
                </ol>
              </details>
            </Card>
          )}
        </aside>

        {/* Main */}
        <main id="main" className="min-w-0 space-y-4">
          {!state && (
            <section aria-labelledby="start-h" className="rounded-2xl border border-slate-200 bg-white p-8 shadow-soft">
              <h2 id="start-h" className="text-xl font-semibold text-slate-900">
                Start an event
              </h2>
              <p className="mt-1 max-w-prose text-sm text-slate-600">
                Upload one event&apos;s guest list (an .xlsx with <b>Guests</b> and <b>Event</b> sheets). The app invites everyone,
                reads their replies, sends reminders and one clarification, enforces capacity with VIPs first, and emails the host one
                final headcount.
              </p>
              <ol className="mt-6 grid gap-3 md:grid-cols-3">
                <li className="rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-200">
                  <Upload aria-hidden className="h-5 w-5 text-basil-700" />
                  <h3 className="mt-2 font-semibold text-slate-900">1. Upload your list</h3>
                  <p className="mt-1 text-sm text-slate-600">Drag an .xlsx onto the upload card, or click it to browse.</p>
                  <button type="button" data-testid="empty-upload" onClick={focusDropzone} className={`${buttonSecondary} mt-3`}>
                    Go to upload
                  </button>
                </li>
                <li className="rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-200">
                  <FileSpreadsheet aria-hidden className="h-5 w-5 text-basil-700" />
                  <h3 className="mt-2 font-semibold text-slate-900">2. Try the sample</h3>
                  <p className="mt-1 text-sm text-slate-600">{live ? "Loads the EV-LIVE1 test event (your plus-addresses)." : "Loads EV-01: 9 guests, capacity 5, a 45-minute window."}</p>
                  <button type="button" data-testid="empty-sample" disabled={busy || demoRunning} onClick={() => void loadSample()} className={`${buttonSecondary} mt-3`}>
                    Load sample event
                  </button>
                </li>
                {!live && (
                  <li className="rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-200">
                    <ListChecks aria-hidden className="h-5 w-5 text-brass-600" />
                    <h3 className="mt-2 font-semibold text-slate-900">3. Watch the demo</h3>
                    <p className="mt-1 text-sm text-slate-600">Plays the scripted replies end to end and closes with the final report.</p>
                    <button type="button" data-testid="empty-demo" disabled={busy || demoRunning} onClick={() => void runDemo()} className={`${buttonPrimary} mt-3 bg-brass-600 hover:bg-brass-700`}>
                      Run demo script
                    </button>
                  </li>
                )}
              </ol>
            </section>
          )}

          {state && (
            <>
              {/* Live mode: confirm step and delivery banners (absent in demo mode) */}
              {valid && state.live && !state.live.confirmed && <ConfirmPanel state={state} busy={busy} onConfirm={(ack) => void confirmSend(ack)} />}
              {!!state.live?.holdingFinal && (
                <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-3">
                  <p role="status" data-testid="hold-banner" className="text-sm font-medium text-amber-900">
                    Final headcount held: {state.live.holdingFinal} {state.live.holdingFinal === 1 ? "reply" : "replies"} awaiting approval.
                    {state.live.holdUntil && ` Auto-sends at ${new Date(state.live.holdUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`}
                  </p>
                  <button type="button" data-testid="send-final-now" disabled={busy} onClick={() => void sendFinalNow()} className={`${buttonDark} ml-auto`}>
                    Send final headcount now
                  </button>
                </div>
              )}
              {state.live?.quota.paused && (
                <div role="alert" data-testid="quota-banner" className="rounded-2xl bg-rose-700 p-3 text-sm font-medium text-white">
                  Daily email quota reached, {state.live.queued} emails queued, resumes tomorrow
                </div>
              )}
              {state.live && state.live.failed.length > 0 && (
                <div role="alert" data-testid="failed-banner" className="rounded-2xl border border-rose-300 bg-rose-50 p-3 text-sm text-rose-900">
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

              {summary && <KpiRow summary={summary} />}
              {live && <DeliveryCard counts={live.counts} />}
              <RulesStrip checks={checks} />
              {valid && <GuestTable state={state} selected={selectedGuest} onOpen={openGuest} />}
              <div id="results">
                <ResultTabs
                  state={state}
                  tab={tab}
                  onTab={setTab}
                  unread={unread}
                  replies={live ? <RepliesFeed replies={feed} guestName={guestName} onOpen={openReply} /> : undefined}
                />
              </div>
            </>
          )}
        </main>
      </div>

      {state && selectedGuest && state.guests.some((g) => g.id === selectedGuest) && (
        <GuestDrawer state={state} guestId={selectedGuest} onClose={closeGuest} onNavigate={openGuest} onDecide={decide} />
      )}
    </div>
  );
}
