import { randomUUID } from "node:crypto";
import { z } from "zod";
import { defaultSpeed, MAX_SPEED, virtualNow } from "@/lib/clock";
import { resolveGuest, simulate } from "@/lib/engine";
import { HttpError, readJson } from "@/lib/http";
import { asStoredReply, propose, replySubject } from "@/lib/mail/actions";
import { handleInboundWebhook, type MappingRun } from "@/lib/mail/inbound";
import type { Action, InboundReply, LedgerEntry } from "@/lib/mail/live-store";
import {
  blockingActions,
  closeAt,
  drainQueue,
  holdMaxMinutes,
  isLiveMode,
  ledgerKeys,
  liveDeps,
  liveMinute,
  liveStatus,
  pendingAtClose,
  syncLedger,
} from "@/lib/mail/live";
import { newMessageId } from "@/lib/mail/transport";
import { OutboxWriter } from "@/lib/outbox";
import { parseReply } from "@/lib/parse";
import { parseRules } from "@/lib/parse/rules";
import { parseRosterFile, parseRosterJson } from "@/lib/roster";
import { getStore, type InvalidRun, type RunRecord, type ValidRun } from "@/lib/store";
import { formatRosterError, inputErrorBody, subjects } from "@/lib/strings";
import type { Email, PartialEvent, RosterError, RosterResult, Roster, SimResult, StoredReply } from "@/lib/types";

/* ---------------------------------------------------------------- input */

interface ParsedInput {
  result: RosterResult;
  /** Raw replies field for /api/simulate (multipart "replies" string or JSON "replies"). */
  replies: unknown;
}

/** Reads a multipart upload (field "file") or a JSON body ({ guests, event, replies? }). Never throws on bad input. */
async function readRosterInput(req: Request): Promise<ParsedInput> {
  const type = (req.headers.get("content-type") ?? "").toLowerCase();
  if (type.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return { result: noFile("Upload could not be read (malformed multipart body)"), replies: undefined };
    }
    const named = form.get("file");
    const file = named instanceof File ? named : [...form.values()].find((v): v is File => v instanceof File);
    const replies = form.get("replies") ?? undefined;
    if (!file) return { result: noFile('No file uploaded (multipart field "file")'), replies };
    const bytes = new Uint8Array(await file.arrayBuffer());
    return { result: await parseRosterFile(bytes, file.name || undefined), replies };
  }
  if (type.includes("application/json")) {
    let body: unknown;
    try {
      body = JSON.parse(await req.text());
    } catch {
      return { result: noFile("Request body is not valid JSON"), replies: undefined };
    }
    const replies = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).replies : undefined;
    return { result: parseRosterJson(body), replies };
  }
  const raw = new Uint8Array(await req.arrayBuffer());
  if (raw.length === 0) return { result: noFile('No file uploaded (send multipart field "file" or JSON)'), replies: undefined };
  // A JSON body sent without a JSON content-type (e.g. text/plain).
  const firstChar = String.fromCharCode(raw.find((b) => b > 0x20) ?? 0);
  if (firstChar === "{") {
    try {
      const body: unknown = JSON.parse(new TextDecoder().decode(raw));
      const replies = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).replies : undefined;
      return { result: parseRosterJson(body), replies };
    } catch {
      return { result: noFile("Request body is not valid JSON or an .xlsx file"), replies: undefined };
    }
  }
  return { result: await parseRosterFile(raw), replies: undefined };
}

function noFile(message: string): RosterResult {
  return { ok: false, errors: [{ sheet: "file", row: 0, message }], partial: { event_id: "", event_name: "", host_email: null } };
}

function inputErrorOutbox(partial: PartialEvent, errors: RosterError[]): Email[] {
  if (!partial.host_email) return [];
  const w = new OutboxWriter([partial.host_email]);
  w.send({
    minute: 0,
    to: partial.host_email,
    subject: subjects.inputError(partial.event_id),
    body: inputErrorBody(partial.event_id, errors),
    kind: "input_error",
    guest_id: null,
  });
  return w.emails;
}

function invalidPayload(runId: string | null, errors: RosterError[], outbox: Email[]) {
  return {
    ok: false as const,
    ...(runId ? { runId, status: "invalid" as const } : {}),
    errors: errors.map(formatRosterError),
    outbox,
  };
}

/* ---------------------------------------------------------------- events */

function parseSpeed(url: URL): number {
  const raw = url.searchParams.get("speed");
  if (raw === null || raw === "") return defaultSpeed();
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > MAX_SPEED) {
    throw new HttpError(400, `speed must be a number between 0 and ${MAX_SPEED} (virtual minutes per real minute)`);
  }
  return n;
}

export async function createEvent(req: Request): Promise<{ status: number; body: unknown }> {
  const live = isLiveMode();
  if (live) liveDeps(); // fail fast with a clear 503 before anything is stored or sent
  const speed = live ? 1 : parseSpeed(new URL(req.url));
  const { result } = await readRosterInput(req);
  const store = getStore();
  const runId = randomUUID();
  const createdAt = Date.now();

  if (!result.ok) {
    const outbox = inputErrorOutbox(result.partial, result.errors);
    const run: InvalidRun = { kind: "invalid", runId, eventId: result.partial.event_id, createdAt, errors: result.errors, outbox };
    await store.saveRun(run);
    return { status: 422, body: invalidPayload(runId, result.errors, outbox) };
  }

  if (!live) stripAsWritten(result.roster);
  const run: ValidRun = { kind: "valid", runId, roster: result.roster, createdAt, speed, manualOffset: 0 };
  if (live) run.live = { confirmedAt: null };
  await store.saveRun(run);
  const now = clockOf(run);
  const sim = simulate(run.roster, [], now);
  return {
    status: 201,
    body: {
      ok: true,
      runId,
      eventId: run.roster.event.event_id,
      virtualNow: now,
      speed,
      outbox: sim.outbox,
      ...(run.live ? { live: await liveStatus(runId, run.roster, null, liveDeps()) } : {}),
    },
  };
}

/** Demo runs keep exactly the pre-live roster shape (the as-written spellings only matter for real sending). */
function stripAsWritten(roster: Roster) {
  delete roster.event.host_email_as_written;
  for (const g of roster.guests) delete g.email_as_written;
}

function clockOf(run: ValidRun, nowMs: number = Date.now()): number {
  if (run.live) return liveMinute(run.live.confirmedAt, run.roster.event.rsvp_window_minutes, liveDeps().now());
  return virtualNow({
    createdAt: run.createdAt,
    speed: run.speed,
    manualOffset: run.manualOffset,
    windowMinutes: run.roster.event.rsvp_window_minutes,
  }, nowMs);
}

/** Looks up a run by runId, or by eventId (latest run for that event). */
export async function loadRun(idOrEventId: string): Promise<RunRecord> {
  const store = getStore();
  const id = idOrEventId.trim(); // Next.js has already decoded the route param
  const byId = await store.getRun(id);
  if (byId) return byId;
  const run = await store.latestRunForEvent(id).then((rid) => (rid ? store.getRun(rid) : null));
  // Live runs are reachable only by their private runId: every guest sees the [EV-xx] tag in their emails.
  if (!run || (run.kind === "valid" && run.live)) throw new HttpError(404, `No event run found for "${id}"`);
  return run;
}

async function loadValidRun(runId: string): Promise<ValidRun> {
  const run = await loadRun(runId);
  if (run.kind !== "valid") {
    throw new HttpError(409, "This event's guest list was invalid, so it cannot take replies or advance", {
      errors: run.errors.map(formatRosterError),
    });
  }
  return run;
}

function emailKey(e: Email) {
  return `${e.minute}|${e.kind}|${e.to}|${e.subject}|${e.body}`;
}

function delta(before: Email[], after: Email[]): Email[] {
  const seen = new Map<string, number>();
  for (const e of before) seen.set(emailKey(e), (seen.get(emailKey(e)) ?? 0) + 1);
  return after.filter((e) => {
    const n = seen.get(emailKey(e)) ?? 0;
    if (n > 0) {
      seen.set(emailKey(e), n - 1);
      return false;
    }
    return true;
  });
}

function stateBody(run: ValidRun, sim: SimResult, now: number) {
  const ev = run.roster.event;
  return {
    ok: true,
    runId: run.runId,
    eventId: ev.event_id,
    status: sim.closed ? "closed" : "open",
    virtualNow: now,
    window: ev.rsvp_window_minutes,
    speed: run.speed,
    event: ev,
    guests: sim.guests,
    outbox: sim.outbox,
    finalReport: sim.finalReport,
    replies: sim.replyLog,
  };
}

export async function getEventState(idOrEventId: string) {
  const run = await loadRun(idOrEventId);
  if (run.kind === "invalid") {
    return {
      ok: false,
      runId: run.runId,
      eventId: run.eventId,
      status: "invalid",
      virtualNow: 0,
      guests: [],
      outbox: run.outbox,
      finalReport: null,
      errors: run.errors.map(formatRosterError),
    };
  }
  const now = clockOf(run);
  const sim = simulate(run.roster, await getStore().getReplies(run.runId), now);
  if (!run.live) return stateBody(run, sim, now);
  return {
    ...stateBody(run, sim, now),
    live: { ...(await liveStatus(run.runId, run.roster, run.live.confirmedAt, liveDeps(), sim.closed)), autoApprove: autoApproveOn(run as LiveRun) },
  };
}

export async function getFinalText(idOrEventId: string): Promise<string> {
  const run = await loadValidRun(idOrEventId);
  const now = clockOf(run);
  const sim = simulate(run.roster, await getStore().getReplies(run.runId), now);
  if (!sim.finalReport) {
    throw new HttpError(404, "The RSVP window is still open; the final headcount is not ready yet", {
      virtualNow: now,
      window: run.roster.event.rsvp_window_minutes,
    });
  }
  return sim.finalReport;
}

const ReplyBody = z
  .object({
    guest_id: z.string().optional().nullable(),
    from: z.string().optional().nullable(),
    text: z.string().max(5000),
    at_minute: z.number().int().min(0).optional().nullable(),
  })
  .refine((b) => !!(b.guest_id?.trim() || b.from?.trim()), { message: "guest_id or from is required" });

export async function postReply(runId: string, req: Request) {
  const body = ReplyBody.parse(await readJson(req));
  const run = await loadValidRun(runId);
  const store = getStore();
  const W = run.roster.event.rsvp_window_minutes;
  const guest = resolveGuest(run.roster, body);
  const now = clockOf(run);
  const closed = now >= W;

  if (!closed && body.at_minute != null && body.at_minute < now) {
    throw new HttpError(400, `at_minute ${body.at_minute} is in the past (virtual now is ${now})`, { virtualNow: now });
  }
  const at = body.at_minute ?? now;
  const late = closed || at > W;

  const { parsed, source } = await parseReply(body.text);
  const before = simulate(run.roster, await store.getReplies(run.runId), now);
  const stored = await store.appendReply(run.runId, {
    guest_id: guest.guest_id,
    text: body.text,
    at_minute: late ? Math.max(at, now) : at,
    parsed,
    ...(late ? { late: true } : {}),
  });
  const after = simulate(run.roster, await store.getReplies(run.runId), now);
  const outcome = after.replyLog.find((l) => l.seq === stored.seq)?.outcome ?? "pending";

  return {
    ok: true,
    guest_id: guest.guest_id,
    at_minute: stored.at_minute,
    virtualNow: now,
    parsed,
    parser: source,
    outcome,
    ignored: outcome === "late" ? "late" : outcome === "ignored_final" ? "final" : null,
    outbox_delta: delta(before.outbox, after.outbox),
  };
}

const AdvanceBody = z.union([
  z.object({ minutes: z.number().int().min(1).max(10_000) }).strict(),
  z.object({ to: z.literal("close") }).strict(),
]);

export async function advanceEvent(runId: string, req: Request) {
  const body = AdvanceBody.parse(await readJson(req));
  const run = await loadValidRun(runId);
  if (run.live) throw new HttpError(409, "Live runs follow the real clock; the demo clock controls are disabled");
  const store = getStore();
  const W = run.roster.event.rsvp_window_minutes;
  const replies = await store.getReplies(run.runId);
  const nowBefore = clockOf(run);
  const before = simulate(run.roster, replies, nowBefore);

  const target = "to" in body ? W : Math.min(W, nowBefore + body.minutes);
  run.manualOffset = Math.max(run.manualOffset, await store.raiseOffset(run.runId, target));

  const now = clockOf(run);
  const after = simulate(run.roster, replies, now);
  return { ...stateBody(run, after, now), outbox_delta: delta(before.outbox, after.outbox) };
}

/* ---------------------------------------------------------------- live mode */

type LiveRun = ValidRun & { live: { confirmedAt: number | null } };

async function loadLiveRun(runId: string): Promise<LiveRun> {
  const run = await loadValidRun(runId);
  if (!run.live) throw new HttpError(409, "This run is in demo mode; nothing is sent by email");
  return run as LiveRun;
}

/** Live minute at which an inbound reply arrived (uncapped, so after-close replies read as late). */
function arrivalMinute(run: LiveRun, receivedAt: string): number {
  const t = Date.parse(receivedAt);
  if (run.live.confirmedAt === null || !Number.isFinite(t)) return 0;
  return Math.max(0, Math.floor((t - run.live.confirmedAt) / 60_000));
}

/**
 * Parses an inbound reply and stores a pending action with the engine's proposal. Callers hold the run lock; the
 * replyId check makes it once per reply, and a failure leaves no marker, so the next tick retries.
 */
async function draftAction(run: LiveRun, reply: InboundReply): Promise<void> {
  const deps = liveDeps();
  if (!reply.guestId) return;
  if ((await deps.store.listActions(run.runId)).some((a) => a.replyId === reply.id)) return;
  const W = run.roster.event.rsvp_window_minutes;
  const at = arrivalMinute(run, reply.received_at);
  const late = at > W;
  const { parsed, source } = await parseReply(reply.text);
  const confident = parseRules(reply.text).confident;
  const committed = await getStore().getReplies(run.runId);
  const earlier = (await deps.store.listActions(run.runId)).filter((a) => a.state === "pending" && !a.late);
  const accepted = [...committed, ...earlier.map((a, i) => asStoredReply(100_000 + i, a.guestId, "", a.atMinute, a.parsed))];
  const proposal = late
    ? {
        proposedStatus: simulate(run.roster, accepted, clockOf(run)).guests.find((g) => g.id === reply.guestId)?.status ?? "INVITED",
        draftEmail: null,
      }
    : propose(run.roster, accepted, asStoredReply(200_000, reply.guestId, reply.text, at, parsed), reply.subject);
  const action: Action = {
    actionId: randomUUID(),
    replyId: reply.id,
    runId: run.runId,
    guestId: reply.guestId,
    parsed,
    parser: source,
    confident,
    ...proposal,
    state: "pending",
    receivedAt: reply.received_at,
    atMinute: at,
    late,
    createdAt: deps.now(),
  };
  await deps.store.saveAction(run.runId, action);
}

const MAX_DRAFTS_PER_TICK = 5;

/** Auto-approve for a run: its own setting, else AUTO_APPROVE ("confident" by default, "off" for manual). */
export function autoApproveOn(run: LiveRun): boolean {
  return run.live.autoApprove ?? process.env.AUTO_APPROVE?.trim().toLowerCase() !== "off";
}

/**
 * Approves every pending, on-time reply the rules read with certainty (a clear yes / no / stop / maybe), so follow-ups
 * go out at once. Unclear replies (the ones that needed Gemini) still wait for the host. Caller holds the run lock.
 */
async function autoApprovePending(run: LiveRun): Promise<number> {
  if (!autoApproveOn(run)) return 0;
  const deps = liveDeps();
  let n = 0;
  for (const a of await deps.store.listActions(run.runId)) {
    if (a.state !== "pending" || a.late || !a.confident) continue;
    await approveUnderLock(run, a, {}, true);
    n++;
  }
  return n;
}

/** Drafts actions for stored replies that have none yet; returns each guest's first reply minute. */
async function ensureActions(run: LiveRun): Promise<Map<string, number>> {
  const deps = liveDeps();
  const inbound = await deps.store.listInbound(run.runId);
  const drafted = new Set((await deps.store.listActions(run.runId)).map((a) => a.replyId));
  const repliedAt = new Map<string, number>();
  let drafts = 0;
  for (const r of inbound) {
    if (!r.guestId) continue;
    const m = arrivalMinute(run, r.received_at);
    repliedAt.set(r.guestId, Math.min(repliedAt.get(r.guestId) ?? Infinity, m));
    // Capped per tick so Gemini parsing cannot hold the lock for long; the rest are drafted next tick.
    if (!drafted.has(r.id) && drafts < MAX_DRAFTS_PER_TICK) {
      drafts++;
      await draftAction(run, r);
    }
  }
  return repliedAt;
}

const ConfirmBody = z.object({ acknowledgeQuota: z.boolean().optional() }).strict();

/**
 * Host confirmation: t=0 of the live clock. Idempotent; sends the invites straight away. If the invites exceed
 * today's remaining quota the host must acknowledge that the rest will queue (body { acknowledgeQuota: true }).
 */
export async function confirmEvent(runId: string, req?: Request) {
  const body = ConfirmBody.parse(req ? await readJson(req) : {});
  const run = await loadLiveRun(runId);
  if (run.live.confirmedAt === null) {
    const status = await liveStatus(run.runId, run.roster, null, liveDeps());
    if (status.sendableGuests > status.quota.left && !body.acknowledgeQuota) {
      throw new HttpError(
        409,
        `Only ${status.quota.left} can go out today; the rest queue until the quota resets, which may be after the RSVP window closes.`,
        { needsAcknowledgement: true },
      );
    }
    run.live.confirmedAt = liveDeps().now();
    await getStore().saveRun(run);
    await liveDeps().store.addLiveRun(run.runId);
  }
  await tickRun(run);
  return getEventState(run.runId);
}

/** Lets the engine compute what is due at the live clock, queues anything new, and drains the queue. */
async function tickRun(run: LiveRun) {
  if (run.live.confirmedAt === null) return { runId: run.runId, skipped: "not confirmed" };
  const deps = liveDeps();
  const token = await deps.store.lock(run.runId, 55);
  if (!token) return { runId: run.runId, skipped: "busy" };
  try {
    const repliedAt = await ensureActions(run);
    await autoApprovePending(run);
    const sim = simulate(run.roster, await getStore().getReplies(run.runId), clockOf(run));
    const blocking = blockingActions(await deps.store.listActions(run.runId));
    // Hold the final while replies await approval, but never past HOLD_MAX_MINUTES or a "Send now".
    const holdOn =
      sim.closed &&
      pendingAtClose() === "hold" &&
      blocking.length > 0 &&
      !run.live.finalReleasedAt &&
      deps.now() < closeAt(run.live.confirmedAt, run.roster) + holdMaxMinutes() * 60_000;
    const holdClose = holdOn ? { pendingGuests: new Set(blocking.map((a) => a.guestId)) } : null;
    const queued = await syncLedger(run.runId, run.roster, sim.outbox, deps, { repliedAt, holdClose });
    const drained = await drainQueue(run.runId, sim.outbox, deps);
    return { runId: run.runId, queued, ...drained };
  } finally {
    await deps.store.unlock(run.runId, token);
  }
}

/**
 * "Send final headcount now": releases a held final (approved statuses only). Idempotent: the final's ledger key
 * means it is sent once however often this is called.
 */
export async function sendFinalNow(runId: string) {
  const run = await loadLiveRun(runId);
  if (clockOf(run) < run.roster.event.rsvp_window_minutes) {
    throw new HttpError(409, "The RSVP window is still open; the final headcount is sent when it closes");
  }
  if (!run.live.finalReleasedAt) {
    run.live.finalReleasedAt = liveDeps().now();
    await getStore().saveRun(run);
  }
  const result = await tickRun(run);
  return { ok: true, released: true, ...result };
}

/** Page tick: advances one live run. */
export async function tickEvent(runId: string) {
  const run = await loadLiveRun(runId);
  return { ok: true, ...(await tickRun(run)) };
}

/** Cron tick: advances every confirmed live run. */
export async function tickAllLive() {
  if (!isLiveMode()) return { ok: true, live: false, runs: [] };
  const results = [];
  for (const id of await liveDeps().store.liveRuns()) {
    const run = await getStore().getRun(id);
    if (run?.kind !== "valid" || !run.live) continue;
    try {
      results.push(await tickRun(run as LiveRun));
    } catch (err) {
      results.push({ runId: id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { ok: true, live: true, runs: results };
}

/* ---------------------------------------------------------------- host approval */

const EDITABLE_STATUS = { ATTENDING: "attending", YES: "attending", DECLINED: "declined", STOPPED: "stop", CLARIFYING: "maybe", UNRESOLVED: "maybe" } as const;

const DecideBody = z.union([
  z
    .object({
      op: z.literal("approve"),
      /** Edited draft body; the subject is locked (threaded "Re: ..."). */
      body: z.string().trim().min(1).max(5000).optional(),
      status: z.enum(Object.keys(EDITABLE_STATUS) as [keyof typeof EDITABLE_STATUS, ...(keyof typeof EDITABLE_STATUS)[]]).optional(),
      plus_ones: z.number().int().min(0).max(20).optional(),
    })
    .strict(),
  z.object({ op: z.literal("reject") }).strict(),
]);

const waitTick = () => new Promise((r) => setTimeout(r, 100));

/** Runs fn under the run's lock (shared with the tick), waiting up to ~8 s for it. */
async function withRunLock<T>(runId: string, fn: () => Promise<T>): Promise<T> {
  const { store } = liveDeps();
  for (let i = 0; i < 80; i++) {
    const token = await store.lock(runId, 55);
    if (token) {
      try {
        return await fn();
      } finally {
        await store.unlock(runId, token);
      }
    }
    await waitTick();
  }
  throw new HttpError(409, "The event is busy sending; please try again in a moment");
}

/**
 * Approve (optionally edited) or reject a pending action. Approval commits the reply at the minute it ARRIVED and
 * sends the engine's follow-up (if any) in the guest's thread. Idempotent: a repeat approve sends nothing.
 */
export async function decideAction(runId: string, actionId: string, req: Request) {
  const body = DecideBody.parse(await readJson(req));
  const run = await loadLiveRun(runId);
  const deps = liveDeps();
  return withRunLock(run.runId, async () => {
    const action = (await deps.store.listActions(run.runId)).find((a) => a.actionId === actionId);
    if (!action) throw new HttpError(404, `No action ${actionId} for this event`);
    if (action.state !== "pending") {
      const same = (body.op === "approve" && action.state === "approved") || (body.op === "reject" && action.state === "rejected");
      if (same) return { ok: true, action, sent: 0, repeated: true };
      throw new HttpError(409, `This reply was already ${action.state}`);
    }
    if (body.op === "reject") {
      const rejected: Action = { ...action, state: "rejected" };
      await deps.store.saveAction(run.runId, rejected);
      return { ok: true, action: rejected, sent: 0 };
    }

    return approveUnderLock(run, action, body);
  });
}

type ApproveEdits = { body?: string; status?: keyof typeof EDITABLE_STATUS; plus_ones?: number };

/**
 * Approves a pending action (the caller holds the run lock): commits the reply at the minute it arrived and sends the
 * engine's follow-up, if any, in the guest's thread. Shared by the host's Approve button and auto-approve.
 */
async function approveUnderLock(run: LiveRun, action: Action, body: ApproveEdits, auto = false) {
  const deps = liveDeps();
  const parsed = {
    ...action.parsed,
    ...(body.status ? { intent: EDITABLE_STATUS[body.status] } : {}),
    ...(body.plus_ones !== undefined ? { plus_ones: body.plus_ones } : {}),
  };
  if (parsed.intent !== "attending") parsed.plus_ones = 0;
  const ledger = await deps.store.getLedger(run.runId);
  // Too late to count once the final headcount has gone (ignore mode, or a reply drafted after close).
  const late = action.late || Object.values(ledger).some((e: LedgerEntry) => e.kind === "final");
  const now = clockOf(run);
  const committed = await getStore().getReplies(run.runId);
  const candidate = asStoredReply(1_000_000, action.guestId, "", action.atMinute, parsed);
  const before = simulate(run.roster, committed, now);
  const after = simulate(run.roster, [...committed, ...(late ? [] : [candidate])], now);

  let followUps = 0;
  if (!late) {
    // The engine's new follow-up for this guest, if approving the reply makes it send one (a clarification).
    const keysAfter = ledgerKeys(run.runId, after.outbox);
    const mine = (outbox: typeof after.outbox) =>
      outbox.map((e, i) => ({ e, i })).filter(({ e }) => e.guest_id === action.guestId && e.kind === "clarification");
    const fresh = mine(after.outbox)[mine(before.outbox).length];
    if (fresh && !ledger[keysAfter[fresh.i]]) {
      const { e, i: idx } = fresh;
      const replies = (await deps.store.listInbound(run.runId)).filter((r) => r.guestId === action.guestId);
      const latest = replies[replies.length - 1];
      const subject = replySubject(latest?.subject ?? e.subject, run.roster.event.event_id);
      // A later reply from this guest is already approved: the clarification would be stale. Record, don't send.
      const stale = committed.some((r) => r.guest_id === action.guestId && !r.late && r.at_minute > action.atMinute);
      const entry: LedgerEntry = {
        key: keysAfter[idx],
        engineId: e.id,
        minute: e.minute,
        kind: e.kind,
        guestId: action.guestId,
        to: e.to,
        subject,
        messageId: newMessageId(deps.from),
        state: stale ? "superseded" : "queued",
        resendId: null,
        attempts: 0,
        nextAttemptAt: 0,
        lastError: stale ? "not sent (a later reply was already approved)" : null,
        queuedAt: deps.now(),
        sentAt: null,
        subjectOverride: subject,
        bodyOverride: body.body ?? action.draftEmail?.body ?? e.body,
        ...(latest ? { inReplyTo: latest.message_id } : {}),
        // The thread holds our Message-IDs; recipients saw Resend's (SES) ids, so use those where known.
        references: (await deps.store.getThread(run.runId, action.guestId)).map(
          (id) => Object.values(ledger).find((x: LedgerEntry) => x.messageId === id)?.providerMessageId ?? id,
        ),
      };
      if ((await deps.store.addLedgerIfAbsent(run.runId, entry)) && !stale) {
        await deps.store.indexMessage(entry.messageId, run.runId, action.guestId);
        await deps.store.enqueue(run.runId, [entry.key]);
        followUps = 1;
      }
    }
  }

  await getStore().appendReply(run.runId, {
    guest_id: action.guestId,
    text: (await deps.store.listInbound(run.runId)).find((r) => r.id === action.replyId)?.text ?? "",
    at_minute: action.atMinute,
    parsed,
    ...(late ? { late: true } : {}),
  });
  const approved: Action = { ...action, parsed, state: "approved", ...(auto ? { autoApproved: true } : {}) };
  await deps.store.saveAction(run.runId, approved);
  const drained = followUps ? await drainQueue(run.runId, after.outbox, deps) : null;
  return { ok: true, action: approved, sent: drained?.sent ?? 0, late };
}

const SettingsBody = z.object({ autoApprove: z.boolean() }).strict();

/** Per-event live settings. Turning auto-approve on also approves confident replies already waiting. */
export async function updateLiveSettings(runId: string, req: Request) {
  const body = SettingsBody.parse(await readJson(req));
  const run = await loadLiveRun(runId);
  return withRunLock(run.runId, async () => {
    run.live.autoApprove = body.autoApprove;
    await getStore().saveRun(run);
    const approved = await autoApprovePending(run);
    return { ok: true, autoApprove: body.autoApprove, approved };
  });
}

/** Marks a reply read (the run's own replies, else the unmatched ones). */
export async function markReplyRead(runId: string, replyId: string) {
  const run = await loadLiveRun(runId);
  const { store } = liveDeps();
  const found = (await store.markRead(run.runId, replyId)) || (await store.markRead("unmatched", replyId));
  if (!found) throw new HttpError(404, `No reply ${replyId}`);
  return { ok: true, replyId, unread: false };
}

/** POST /api/webhooks/resend: verify, fetch, map, store. */
export async function receiveWebhook(req: Request) {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > 256 * 1024) throw new HttpError(413, "Payload too large");
  if (!isLiveMode()) throw new HttpError(503, "Live email mode is off (RESEND_API_KEY is not set)");
  const raw = await req.text(); // the raw body is what Svix signed
  const deps = liveDeps();
  const runs = async (): Promise<MappingRun[]> => {
    const out: MappingRun[] = [];
    for (const id of await deps.store.liveRuns()) {
      const run = await getStore().getRun(id);
      if (run?.kind !== "valid" || !run.live) continue;
      out.push({
        runId: run.runId,
        eventId: run.roster.event.event_id,
        startedAt: run.live.confirmedAt ?? run.createdAt,
        guests: run.roster.guests.map((g) => ({ guest_id: g.guest_id, email: g.email })),
      });
    }
    return out;
  };
  const onStored = async (reply: InboundReply) => {
    const run = reply.runId ? await getStore().getRun(reply.runId) : null;
    if (run?.kind !== "valid" || !run.live) return;
    const token = await deps.store.lock(run.runId, 55);
    if (!token) return; // the tick holds the lock and will draft this reply itself
    try {
      await draftAction(run as LiveRun, reply);
      await autoApprovePending(run as LiveRun);
    } finally {
      await deps.store.unlock(run.runId, token);
    }
  };
  return handleInboundWebhook(raw, req.headers, deps, runs, onStored);
}

/* ---------------------------------------------------------------- one-shot */

const SimReply = z
  .object({
    guest_id: z.string().optional().nullable(),
    from: z.string().optional().nullable(),
    text: z.string().max(5000),
    at_minute: z.number().int().min(0).optional().nullable(),
  })
  .refine((b) => !!(b.guest_id?.trim() || b.from?.trim()), { message: "guest_id or from is required" });

function parseRepliesField(raw: unknown): z.infer<typeof SimReply>[] {
  if (raw === undefined || raw === null || raw === "") return [];
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      throw new HttpError(400, '"replies" must be a JSON array of {guest_id|from, text, at_minute}');
    }
  }
  const parsed = z.array(SimReply).max(1000).safeParse(value);
  if (!parsed.success) {
    throw new HttpError(400, '"replies" must be a JSON array of {guest_id|from, text, at_minute}', {
      issues: parsed.error.issues.map((i) => `replies.${i.path.join(".")}: ${i.message}`),
    });
  }
  return parsed.data;
}

export async function simulateOneShot(req: Request): Promise<{ status: number; body: unknown }> {
  const { result, replies: rawReplies } = await readRosterInput(req);
  if (!result.ok) {
    return { status: 422, body: invalidPayload(null, result.errors, inputErrorOutbox(result.partial, result.errors)) };
  }
  const roster: Roster = result.roster;
  const W = roster.event.rsvp_window_minutes;
  const input = parseRepliesField(rawReplies);
  const resolved = input.map((r) => ({ r, guest: resolveGuest(roster, r) }));
  const parsed = await Promise.all(resolved.map(({ r }) => parseReply(r.text)));
  const replies: StoredReply[] = resolved.map(({ r, guest }, i) => ({
    seq: i + 1,
    guest_id: guest.guest_id,
    text: r.text,
    at_minute: r.at_minute ?? 0,
    parsed: parsed[i].parsed,
  }));
  const sim = simulate(roster, replies, W);
  return {
    status: 200,
    body: {
      ok: true,
      eventId: roster.event.event_id,
      status: "closed",
      virtualNow: W,
      guests: sim.guests,
      outbox: sim.outbox,
      finalReport: sim.finalReport,
      replies: sim.replyLog.map((l) => ({ ...l, parsed: replies.find((x) => x.seq === l.seq)?.parsed })),
    },
  };
}
