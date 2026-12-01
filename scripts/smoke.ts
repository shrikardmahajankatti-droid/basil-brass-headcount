/**
 * End-to-end smoke test against a running deployment.
 * Usage: npx tsx scripts/smoke.ts https://your-app.vercel.app
 * Exits 1 if any check fails.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { SAMPLE_EVENT, SAMPLE_FINAL_REPORT, SAMPLE_GUESTS, SAMPLE_REPLIES } from "../lib/sample-data";

interface Email {
  id: number;
  minute: number;
  to: string;
  subject: string;
  body: string;
  kind: string;
}

const BASE = (process.argv[2] ?? process.env.BASE_URL ?? "").replace(/\/+$/, "");
if (!/^https?:\/\//.test(BASE)) {
  console.error("Usage: npx tsx scripts/smoke.ts <BASE_URL>");
  process.exit(2);
}
const FIX = path.resolve(__dirname, "..", "fixtures");
const LINE_RE = /^G\d+ \| (ATTENDING|DECLINED|WAITLISTED|NO_REPLY) \| \d+$/;
const allowed = new Set([SAMPLE_EVENT.host_email, ...SAMPLE_GUESTS.map((g) => g.email)]);
const guestEmails = new Set(SAMPLE_GUESTS.map((g) => g.email));

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? `\n      ${detail}` : ""}`);
  if (!cond) failures++;
}

async function req(p: string, init?: RequestInit) {
  const res = await fetch(`${BASE}${p}`, { ...init, redirect: "manual" });
  const type = res.headers.get("content-type") ?? "";
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  if (type.includes("application/json")) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
  }
  return { status: res.status, type, text, json };
}

function form(file: string, filename: string, extra: Record<string, string> = {}) {
  const fd = new FormData();
  fd.append("file", new Blob([readFileSync(path.join(FIX, file))]), filename);
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  return fd;
}

const jsonInit = (data: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(data),
});

function checkOutbox(name: string, outbox: Email[]) {
  check(`${name}: every subject starts with "[EV-01] "`, outbox.every((e) => e.subject.startsWith("[EV-01] ")));
  check(`${name}: every recipient is a guest or the host`, outbox.every((e) => allowed.has(e.to)));
  check(`${name}: exactly one Final headcount`, outbox.filter((e) => e.subject === "[EV-01] Final headcount").length === 1);
  check(`${name}: no seat-confirmed emails`, !outbox.some((e) => e.subject.includes("Confirmed")));
}

async function main() {
  console.log(`Smoke testing ${BASE}\n`);

  // Health, page, downloads
  const health = await req("/api/health");
  check("GET /api/health -> {ok:true}", health.status === 200 && health.json?.ok === true, health.text.slice(0, 200));
  check('GET /api/health reports storage:"redis" (shared across serverless instances)', health.json?.storage === "redis", health.text.slice(0, 200));
  const home = await req("/");
  check("GET / opens with no login wall", home.status === 200 && home.text.includes("Basil") && home.text.includes('data-testid="upload"'), `status ${home.status}`);
  for (const p of ["/api/template", "/api/sample"]) {
    const r = await fetch(`${BASE}${p}`);
    check(`GET ${p} downloads an xlsx`, r.status === 200 && (r.headers.get("content-type") ?? "").includes("spreadsheetml"));
  }

  // One-shot simulate
  const sim = await req("/api/simulate", { method: "POST", body: form("sample.xlsx", "sample.xlsx", { replies: JSON.stringify(SAMPLE_REPLIES) }) });
  check("POST /api/simulate (sample) -> 200", sim.status === 200, sim.text.slice(0, 300));
  check("simulate: final report matches the golden string exactly", sim.json?.finalReport === SAMPLE_FINAL_REPORT, String(sim.json?.finalReport));
  const report = String(sim.json?.finalReport ?? "");
  check("simulate: guest lines match the line regex", report.split("\n").slice(0, 9).every((l) => LINE_RE.test(l)));
  const simOutbox = (sim.json?.outbox ?? []) as Email[];
  checkOutbox("simulate", simOutbox);
  check("simulate: 9 invites", simOutbox.filter((e) => e.kind === "invite").length === 9);
  check("simulate: G003 waitlisted email contains the sentence", simOutbox.some((e) => e.subject === "[EV-01] Waitlisted: Basil & Brass Diwali Dinner" && e.body.includes("You are on the waitlist")));
  const escIdx = simOutbox.findIndex((e) => e.subject === "[EV-01] ESCALATION [G004]");
  const finIdx = simOutbox.findIndex((e) => e.subject === "[EV-01] Final headcount");
  check("simulate: ESCALATION [G004] before the final report", escIdx >= 0 && escIdx < finIdx);

  const simJson = await req("/api/simulate", jsonInit({ guests: SAMPLE_GUESTS, event: SAMPLE_EVENT, replies: SAMPLE_REPLIES }));
  check("POST /api/simulate (JSON) -> golden report", simJson.status === 200 && simJson.json?.finalReport === SAMPLE_FINAL_REPORT);

  const long = await req("/api/simulate", { method: "POST", body: form("long-window.xlsx", "long-window.xlsx", { replies: JSON.stringify(SAMPLE_REPLIES) }) });
  check("RSVP window of 180 min runs (200, not 422) with the golden report", long.status === 200 && long.json?.virtualNow === 180 && long.json?.finalReport === SAMPLE_FINAL_REPORT, `status ${long.status} ${long.text.slice(0, 200)}`);

  // Invalid fixtures
  const index = JSON.parse(readFileSync(path.join(FIX, "invalid", "index.json"), "utf8")) as Record<
    string,
    { file: string; expectError: string; inputErrorEmails: number }
  >;
  for (const [key, c] of Object.entries(index)) {
    const r = await req("/api/simulate", { method: "POST", body: form(c.file, path.basename(c.file)) });
    const outbox = (r.json?.outbox ?? []) as Email[];
    const errors = (r.json?.errors ?? []) as string[];
    check(
      `invalid ${key}: 422, error listed, 0 guest emails, ${c.inputErrorEmails} input-error email(s)`,
      r.status === 422 &&
        errors.join("\n").includes(c.expectError) &&
        outbox.filter((e) => guestEmails.has(e.to)).length === 0 &&
        outbox.filter((e) => e.subject.endsWith("Input error: guest list not processed")).length === c.inputErrorEmails,
      `status ${r.status} ${r.text.slice(0, 300)}`,
    );
  }
  const garbage = await req("/api/events", { method: "POST", body: new Uint8Array(512).fill(42), headers: { "content-type": "application/octet-stream" } });
  check("garbage upload -> 422 JSON", garbage.status === 422 && garbage.json?.ok === false);
  const empty = await req("/api/events", { method: "POST" });
  check("empty POST -> 422 JSON", empty.status === 422 && empty.json?.ok === false);

  // Stateful flow
  const created = await req("/api/events?speed=0", { method: "POST", body: form("sample.xlsx", "sample.xlsx") });
  check("POST /api/events -> 201", created.status === 201 && typeof created.json?.runId === "string", created.text.slice(0, 300));
  const runId = String(created.json?.runId);
  check("events: 9 invites at minute 0", ((created.json?.outbox ?? []) as Email[]).filter((e) => e.kind === "invite" && e.minute === 0).length === 9);

  for (const r of SAMPLE_REPLIES) {
    const res = await req(`/api/events/${runId}/replies`, jsonInit(r));
    check(`reply ${r.guest_id} "${r.text}" -> 200`, res.status === 200 && res.json?.ok === true, res.text.slice(0, 200));
  }
  const unknown = await req(`/api/events/${runId}/replies`, jsonInit({ guest_id: "G999", text: "yes" }));
  check("reply from unknown guest -> 404 JSON", unknown.status === 404 && unknown.json?.ok === false);
  const early = await req(`/api/events/${runId}/final.txt`);
  check("final.txt before close -> 404 JSON", early.status === 404 && early.json?.ok === false);

  const step = await req(`/api/events/${runId}/advance`, jsonInit({ minutes: 15 }));
  check("advance 15 -> virtualNow 15", step.status === 200 && step.json?.virtualNow === 15, step.text.slice(0, 200));
  for (let i = 0; i < 3; i++) await req(`/api/events/${runId}/advance`, jsonInit({ to: "close" }));
  const state = await req(`/api/events/${runId}`);
  check("GET state: closed at minute 45", state.json?.status === "closed" && state.json?.virtualNow === 45);
  check("GET state: final report golden", state.json?.finalReport === SAMPLE_FINAL_REPORT);
  checkOutbox("stateful", (state.json?.outbox ?? []) as Email[]);
  const txt = await req(`/api/events/${runId}/final.txt`);
  check("final.txt -> text/plain golden", txt.status === 200 && txt.type.includes("text/plain") && txt.text === SAMPLE_FINAL_REPORT);
  const late = await req(`/api/events/${runId}/replies`, jsonInit({ guest_id: "G009", text: "yes coming" }));
  check("late reply after close is ignored", late.status === 200 && late.json?.ignored === "late");
  const after = await req(`/api/events/${runId}`);
  check("final report unchanged after late reply", after.json?.finalReport === SAMPLE_FINAL_REPORT);
  const alias = await req(`/api/events/EV-01`);
  check("GET /api/events/EV-01 alias resolves", alias.status === 200 && alias.json?.eventId === "EV-01");

  await concurrencyChecks();

  console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

/**
 * Runs must survive across serverless instances: 8 runs created in parallel, each read 4x in parallel, replied to,
 * closed, and its final.txt read. With the in-memory store most of these hit a different instance and 404.
 */
async function concurrencyChecks() {
  const N = 8;
  const READS = 4;
  const fmt = (rs: { status: number }[]) => {
    const bad = rs.filter((r) => r.status !== 200 && r.status !== 201).map((r) => r.status);
    return bad.length ? `non-2xx statuses: ${bad.join(", ")}` : "";
  };

  const created = await Promise.all(
    Array.from({ length: N }, () => req("/api/events?speed=0", jsonInit({ guests: SAMPLE_GUESTS, event: SAMPLE_EVENT }))),
  );
  const ids = created.map((r) => (typeof r.json?.runId === "string" ? r.json.runId : ""));
  check(`concurrency: ${N} parallel POST /api/events -> ${created.filter((r) => r.status === 201).length}/${N} returned 201`, created.every((r) => r.status === 201) && ids.every(Boolean), fmt(created));

  const reads = await Promise.all(ids.flatMap((id) => Array.from({ length: READS }, () => req(`/api/events/${id}`))));
  const okReads = reads.filter((r) => r.status === 200 && r.json?.ok === true).length;
  check(`concurrency: ${N * READS} parallel GET /api/events/{runId} -> ${okReads}/${N * READS} returned 200`, okReads === N * READS, fmt(reads));

  const replies = await Promise.all(ids.map((id) => req(`/api/events/${id}/replies`, jsonInit({ guest_id: "G001", text: "Yes, I'll be there" }))));
  const okReplies = replies.filter((r) => r.status === 200 && r.json?.ok === true).length;
  check(`concurrency: ${N} parallel replies -> ${okReplies}/${N} returned 200`, okReplies === N, fmt(replies));

  const closes = await Promise.all(ids.map((id) => req(`/api/events/${id}/advance`, jsonInit({ to: "close" }))));
  const okCloses = closes.filter((r) => r.status === 200 && r.json?.status === "closed").length;
  check(`concurrency: ${N} parallel advance-to-close -> ${okCloses}/${N} closed`, okCloses === N, fmt(closes));

  const finals = await Promise.all(ids.map((id) => req(`/api/events/${id}/final.txt`)));
  const okFinals = finals.filter((r) => r.status === 200 && r.text.split("\n").includes("G001 | ATTENDING | 1")).length;
  check(`concurrency: ${N} final.txt -> ${okFinals}/${N} returned 200 with the exact line "G001 | ATTENDING | 1"`, okFinals === N, fmt(finals) || finals.map((r) => r.text.split("\n")[0]).join(" / "));
}

main().catch((err) => {
  console.error("Smoke test crashed:", err);
  process.exit(1);
});
