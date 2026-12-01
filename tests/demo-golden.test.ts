/**
 * Demo mode is frozen: with RESEND_API_KEY unset, every response for the sample and every test-fixtures/ file must be
 * byte-for-byte what the app produced before live mode existed. The golden file was captured from that build
 * (UPDATE_GOLDEN=1 rewrites it; never do that to make a failing test pass).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { POST as createEvent } from "@/app/api/events/route";
import { GET as getEvent } from "@/app/api/events/[runId]/route";
import { POST as postReply } from "@/app/api/events/[runId]/replies/route";
import { POST as advance } from "@/app/api/events/[runId]/advance/route";
import { GET as finalTxt } from "@/app/api/events/[runId]/final.txt/route";
import { POST as simulateRoute } from "@/app/api/simulate/route";
import { SAMPLE_REPLIES } from "@/lib/sample-data";
import { BAD_FILES, SCENARIOS } from "../test-fixtures/scenarios";

const GOLDEN = path.resolve(__dirname, "golden", "demo-mode.json");
const FIX = path.resolve(__dirname, "..");
const BASE = "http://localhost";
const ctx = (runId: string) => ({ params: Promise.resolve({ runId }) });

interface Case {
  name: string;
  file: string;
  replies: { guest_id: string; text: string; at_minute: number }[];
}
const CASES: Case[] = [
  { name: "sample", file: "fixtures/sample.xlsx", replies: SAMPLE_REPLIES },
  ...SCENARIOS.map((s) => ({ name: s.file, file: `test-fixtures/${s.file}`, replies: s.replies })),
  ...BAD_FILES.map((b) => ({ name: b.file, file: `test-fixtures/${b.file}`, replies: [] })),
];

function upload(file: string, extra: Record<string, string> = {}): FormData {
  const fd = new FormData();
  fd.append("file", new Blob([readFileSync(path.join(FIX, file))]), path.basename(file));
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  return fd;
}
const postJson = (p: string, data: unknown) =>
  new Request(`${BASE}${p}`, { method: "POST", body: JSON.stringify(data), headers: { "content-type": "application/json" } });

/** runId is random per run; everything else must match exactly. */
function stripRunId<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (k, v) => (k === "runId" ? "<runId>" : v)));
}

async function capture(c: Case): Promise<Record<string, unknown>> {
  const sim = await simulateRoute(
    new Request(`${BASE}/api/simulate`, { method: "POST", body: upload(c.file, { replies: JSON.stringify(c.replies) }) }),
  );
  const out: Record<string, unknown> = { simulate: { status: sim.status, body: await sim.json() } };

  const created = await createEvent(new Request(`${BASE}/api/events?speed=0`, { method: "POST", body: upload(c.file) }));
  const createdBody = (await created.json()) as { runId?: string };
  out.create = { status: created.status, body: stripRunId(createdBody) };
  const runId = createdBody.runId;
  if (!runId || created.status !== 201) return out;

  const replies = [];
  for (const r of c.replies) {
    const res = await postReply(postJson(`/api/events/${runId}/replies`, r), ctx(runId));
    replies.push({ status: res.status, body: await res.json() });
  }
  out.replies = replies;
  const adv = await advance(postJson(`/api/events/${runId}/advance`, { to: "close" }), ctx(runId));
  out.advance = { status: adv.status, body: stripRunId(await adv.json()) };
  const state = await getEvent(new Request(`${BASE}/api/events/${runId}`), ctx(runId));
  out.state = { status: state.status, body: stripRunId(await state.json()) };
  const txt = await finalTxt(new Request(`${BASE}/api/events/${runId}/final.txt`), ctx(runId));
  out.finalTxt = { status: txt.status, type: txt.headers.get("content-type"), text: await txt.text() };
  return out;
}

describe("demo mode is byte-for-byte unchanged with RESEND_API_KEY unset", () => {
  const results: Record<string, unknown> = {};

  beforeAll(async () => {
    delete process.env.RESEND_API_KEY;
    for (const c of CASES) results[c.name] = await capture(c);
    if (process.env.UPDATE_GOLDEN === "1") {
      writeFileSync(GOLDEN, JSON.stringify(results, null, 2) + "\n");
    }
  });

  it.each(CASES.map((c) => [c.name]))("%s: every response equals the golden output", (name) => {
    expect(existsSync(GOLDEN), "tests/golden/demo-mode.json is missing").toBe(true);
    const golden = JSON.parse(readFileSync(GOLDEN, "utf8")) as Record<string, unknown>;
    expect(JSON.parse(JSON.stringify(results[name]))).toEqual(golden[name]);
  });
});
