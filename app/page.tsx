"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SAMPLE_REPLIES } from "@/lib/sample-data";
import type { Email, GuestView, ParsedReply, ReplyLogEntry } from "@/lib/types";

interface EventState {
  ok: boolean;
  runId: string;
  eventId: string;
  status: "open" | "closed" | "invalid";
  virtualNow: number;
  window?: number;
  speed?: number;
  event?: { event_name: string; venue_capacity: number; host_email: string; reminder_gap_minutes: number };
  guests: GuestView[];
  outbox: Email[];
  finalReport: string | null;
  replies?: ReplyLogEntry[];
  errors?: string[];
}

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

function formatOutbox(outbox: Email[]): string {
  if (outbox.length === 0) return "(no emails yet)";
  return outbox
    .map((e) => [`#${e.id}  minute ${e.minute}  [${e.kind}]`, `To: ${e.to}`, `Subject: ${e.subject}`, "", e.body].join("\n"))
    .join("\n\n" + "─".repeat(60) + "\n\n");
}

const STATUS_STYLE: Record<string, string> = {
  ATTENDING: "bg-emerald-100 text-emerald-900",
  YES: "bg-emerald-50 text-emerald-800",
  WAITLISTED: "bg-amber-100 text-amber-900",
  CLARIFYING: "bg-sky-100 text-sky-900",
  UNRESOLVED: "bg-stone-200 text-stone-700",
  DECLINED: "bg-stone-200 text-stone-700",
  STOPPED: "bg-stone-200 text-stone-700",
  NO_REPLY: "bg-rose-100 text-rose-900",
  INVITED: "bg-white text-stone-600 ring-1 ring-stone-300",
};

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

  // Restore the run from ?run= on load.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("run");
    if (id) {
      setRunId(id);
      void refresh(id);
    }
  }, [refresh]);

  // Poll every second while the event is open.
  useEffect(() => {
    if (!runId || state?.status !== "open") return;
    const t = setInterval(() => void refresh(runId), 1000);
    return () => clearInterval(t);
  }, [runId, state?.status, refresh]);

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

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3 border-b border-stone-300 pb-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Basil <span className="text-[#a07a3c]">&amp;</span> Brass Headcount
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-stone-600">
            Upload one event&apos;s guest list (.xlsx with <b>Guests</b> and <b>Event</b> sheets). Demo mode: the RSVP
            logic is real, but time runs on a compressed virtual clock and every email lands in the outbox below
            instead of a mail server.
          </p>
        </div>
        <nav className="flex gap-3 text-sm">
          <a className="text-[#3f6e4a] underline" href="/api/template">Download template</a>
          <a className="text-[#3f6e4a] underline" href="/api/sample">Download sample</a>
        </nav>
      </header>

      {/* Upload */}
      <section className="mb-6 rounded-lg border border-stone-300 bg-white p-4" aria-labelledby="upload-h">
        <h2 id="upload-h" className="mb-3 font-medium">1. Upload guest list</h2>
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-sm" htmlFor="file">Excel file</label>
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
            className="text-sm file:mr-3 file:rounded file:border-0 file:bg-[#3f6e4a] file:px-3 file:py-1.5 file:text-white"
          />
          <label className="flex items-center gap-2 text-sm">
            Clock speed
            <select
              data-testid="speed"
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
              className="rounded border border-stone-300 px-2 py-1"
            >
              {SPEEDS.map((s) => (
                <option key={s.value} value={s.value}>{s.label}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            data-testid="load-sample"
            disabled={busy || demoRunning}
            onClick={() => void loadSample()}
            className="rounded border border-[#3f6e4a] px-3 py-1.5 text-sm text-[#3f6e4a] hover:bg-emerald-50 disabled:opacity-50"
          >
            Load sample event
          </button>
          <button
            type="button"
            data-testid="run-demo"
            disabled={busy || demoRunning}
            onClick={() => void runDemo()}
            className="rounded bg-[#a07a3c] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#8a6831] disabled:opacity-50"
          >
            {demoRunning ? "Demo running…" : "Run demo script"}
          </button>
          {busy && <span className="text-sm text-stone-500">Uploading…</span>}
        </div>

        {shownErrors.length > 0 && (
          <div role="alert" className="mt-4 rounded border border-rose-300 bg-rose-50 p-3">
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
          <ol data-testid="demo-log" className="mt-4 space-y-0.5 rounded bg-stone-50 p-3 font-mono text-xs text-stone-700">
            {demoLog.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ol>
        )}
      </section>

      {state && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="space-y-6">
            {valid && (
              <>
                {/* Clock */}
                <section data-testid="clock" className="rounded-lg border border-stone-300 bg-white p-4">
                  <div className="flex flex-wrap items-center gap-4">
                    <div>
                      <div className="text-xs uppercase tracking-wide text-stone-500">
                        {state.eventId} · {state.event?.event_name}
                      </div>
                      <div className="text-xl font-semibold tabular-nums">
                        Minute <span data-testid="virtual-now">{state.virtualNow}</span> / {W}
                      </div>
                      <div className="text-xs text-stone-500">
                        Speed {state.speed === 0 ? "manual" : `${state.speed} virtual min per real min`} · capacity{" "}
                        {state.event?.venue_capacity} · reminders every {state.event?.reminder_gap_minutes} min
                      </div>
                    </div>
                    <span
                      data-testid="event-status"
                      className={`rounded-full px-3 py-1 text-xs font-semibold ${state.status === "closed" ? "bg-stone-800 text-white" : "bg-emerald-100 text-emerald-900"}`}
                    >
                      {state.status === "closed" ? "CLOSED" : "OPEN"}
                    </span>
                    <div className="ml-auto flex gap-2">
                      <button
                        type="button"
                        data-testid="advance-5"
                        disabled={state.status !== "open"}
                        onClick={() => void advance({ minutes: 5 })}
                        className="rounded border border-stone-400 px-3 py-1.5 text-sm hover:bg-stone-100 disabled:opacity-40"
                      >
                        +5 min
                      </button>
                      <button
                        type="button"
                        data-testid="jump-close"
                        disabled={state.status !== "open"}
                        onClick={() => {
                          demoCancel.current = true;
                          void advance({ to: "close" });
                        }}
                        className="rounded bg-stone-800 px-3 py-1.5 text-sm text-white hover:bg-stone-700 disabled:opacity-40"
                      >
                        Jump to close
                      </button>
                    </div>
                  </div>
                  <div className="mt-3 h-2 overflow-hidden rounded bg-stone-200" aria-hidden>
                    <div className="h-full bg-[#3f6e4a] transition-all" style={{ width: `${W ? (state.virtualNow / W) * 100 : 0}%` }} />
                  </div>
                </section>

                {/* Guests */}
                <section className="rounded-lg border border-stone-300 bg-white p-4">
                  <h2 className="mb-3 font-medium">Guests</h2>
                  <div className="overflow-x-auto">
                    <table data-testid="guests" className="w-full text-left text-sm">
                      <thead className="text-xs uppercase text-stone-500">
                        <tr>
                          <th className="py-1 pr-3">ID</th>
                          <th className="py-1 pr-3">Name</th>
                          <th className="py-1 pr-3">VIP</th>
                          <th className="py-1 pr-3">Status</th>
                          <th className="py-1 pr-3">Party</th>
                          <th className="py-1 pr-3">Dietary</th>
                          <th className="py-1">Emails</th>
                        </tr>
                      </thead>
                      <tbody>
                        {state.guests.map((g) => (
                          <tr key={g.id} data-testid={`guest-${g.id}`} className="border-t border-stone-100">
                            <td className="py-1.5 pr-3 font-mono">{g.id}</td>
                            <td className="py-1.5 pr-3">{g.name}</td>
                            <td className="py-1.5 pr-3">{g.vip ? "★ VIP" : ""}</td>
                            <td className="py-1.5 pr-3">
                              <span className={`rounded px-2 py-0.5 text-xs font-semibold ${STATUS_STYLE[g.status] ?? ""}`}>{g.status}</span>
                            </td>
                            <td className="py-1.5 pr-3 tabular-nums">{g.party}</td>
                            <td className="py-1.5 pr-3">{g.dietary.join(", ")}</td>
                            <td className="py-1.5 tabular-nums">{g.emailsSent}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                {/* Reply form */}
                <section className="rounded-lg border border-stone-300 bg-white p-4">
                  <h2 className="mb-3 font-medium">Simulate a guest reply</h2>
                  <form onSubmit={(e) => void onSend(e)} className="space-y-2" data-testid="reply-form">
                    <div className="flex flex-wrap gap-2">
                      <label className="sr-only" htmlFor="reply-guest">Guest</label>
                      <select
                        id="reply-guest"
                        data-testid="reply-guest"
                        value={replyGuest}
                        onChange={(e) => setReplyGuest(e.target.value)}
                        className="rounded border border-stone-300 px-2 py-1.5 text-sm"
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
                        className="min-w-0 flex-1 rounded border border-stone-300 px-2 py-1.5 text-sm"
                      />
                      <button
                        type="submit"
                        data-testid="reply-send"
                        className="rounded bg-[#3f6e4a] px-4 py-1.5 text-sm text-white hover:bg-[#335a3c]"
                      >
                        Send
                      </button>
                    </div>
                  </form>
                  {replyResult && (
                    <div data-testid="reply-result" className="mt-3 rounded bg-stone-50 p-2 text-sm">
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

            {/* Final report */}
            <section className="rounded-lg border border-stone-300 bg-white p-4">
              <div className="mb-2 flex items-center gap-2">
                <h2 className="font-medium">Final headcount</h2>
                {state.finalReport && (
                  <div className="ml-auto flex gap-2">
                    <button
                      type="button"
                      data-testid="copy-final"
                      onClick={() => void copyFinal()}
                      className="rounded border border-stone-400 px-2 py-1 text-xs hover:bg-stone-100"
                    >
                      {copied ? "Copied" : "Copy"}
                    </button>
                    <a
                      data-testid="download-final"
                      href={`/api/events/${state.runId}/final.txt`}
                      download={`final-headcount-${state.eventId || "event"}.txt`}
                      className="rounded border border-stone-400 px-2 py-1 text-xs hover:bg-stone-100"
                    >
                      Download .txt
                    </a>
                  </div>
                )}
              </div>
              <pre data-testid="final-report" className="whitespace-pre-wrap rounded bg-stone-900 p-3 font-mono text-sm text-stone-100">
                {state.finalReport ?? (state.status === "invalid" ? "Not available: the guest list was invalid." : `Sent to the host when the RSVP window closes (minute ${W}).`)}
              </pre>
            </section>
          </div>

          {/* Outbox */}
          <section className="rounded-lg border border-stone-300 bg-white p-4">
            <h2 className="mb-2 font-medium">
              Outbox <span className="text-sm font-normal text-stone-500">({state.outbox.length} emails, oldest first)</span>
            </h2>
            <pre
              data-testid="outbox"
              className="max-h-[80vh] overflow-auto whitespace-pre-wrap rounded bg-stone-50 p-3 font-mono text-xs leading-relaxed text-stone-800"
            >
              {formatOutbox(state.outbox)}
            </pre>
          </section>
        </div>
      )}
    </main>
  );
}
