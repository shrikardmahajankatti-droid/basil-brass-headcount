/**
 * Uploads every test-pack file to a running deployment's /api/simulate and checks the outcome against the README.
 * Usage: npx tsx test-fixtures/verify.ts https://basil-brass-headcount-nine.vercel.app
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { BAD_FILES, SCENARIOS } from "./scenarios";

interface Email {
  to: string;
  subject: string;
  kind: string;
}

const BASE = (process.argv[2] ?? "").replace(/\/+$/, "");
if (!/^https?:\/\//.test(BASE)) {
  console.error("Usage: npx tsx test-fixtures/verify.ts <BASE_URL>");
  process.exit(2);
}
const HOST = "host@basilbrass.example.com";
let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? `\n      ${detail}` : ""}`);
  if (!cond) failures++;
}

async function post(file: string, replies?: unknown) {
  const fd = new FormData();
  fd.append("file", new Blob([readFileSync(path.join(__dirname, file))]), file);
  if (replies) fd.append("replies", JSON.stringify(replies));
  const res = await fetch(`${BASE}/api/simulate`, { method: "POST", body: fd });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

async function main() {
  console.log(`Verifying the test pack against ${BASE}\n`);
  for (const sc of SCENARIOS) {
    const r = await post(sc.file, sc.replies);
    check(`${sc.file}: 200 and final report matches`, r.status === 200 && r.json.finalReport === sc.expectedReport, `status ${r.status}\n${String(r.json.finalReport)}`);
  }
  for (const b of BAD_FILES) {
    const r = await post(b.file);
    const outbox = (r.json.outbox ?? []) as Email[];
    const errors = ((r.json.errors ?? []) as string[]).join("; ");
    const inputErrors = outbox.filter((e) => e.subject === `[${b.eventId}] Input error: guest list not processed` && e.to === HOST);
    check(
      `${b.file}: 422, "${b.expectError}", 0 guest emails, ${b.hostEmail ? 1 : 0} host error email`,
      r.status === 422 &&
        errors.includes(b.expectError) &&
        outbox.filter((e) => e.to !== HOST).length === 0 &&
        inputErrors.length === (b.hostEmail ? 1 : 0),
      `status ${r.status} errors: ${errors} outbox: ${outbox.map((e) => e.subject).join(" | ")}`,
    );
  }
  console.log(`\n${failures === 0 ? "ALL TEST-PACK FILES BEHAVE AS DOCUMENTED" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
