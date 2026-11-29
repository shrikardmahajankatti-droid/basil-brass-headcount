/**
 * Builds the demo test pack: one roster workbook per scenario (same format as /api/template: a Guests sheet and an
 * Event sheet), a scripted replies file and the expected final report for each, then replays every scenario through
 * the real parser and engine and checks the outcome the README promises. Uses app code read-only.
 * Usage: npx tsx test-fixtures/build.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type ExcelJS from "exceljs";
import { buildXlsx, EVENT_HEADERS, GUEST_HEADERS, type WorkbookSpec } from "../lib/fixtures";
import { parseRules } from "../lib/parse/rules";
import { parseRosterFile } from "../lib/roster";
import { simulate } from "../lib/engine";
import type { Email, SimResult, StoredReply } from "../lib/types";
import { BAD_FILES, SCENARIOS, type Scenario } from "./scenarios";

const OUT = __dirname;
const HOST = "host@basilbrass.example.com";

function spec(s: { event: Record<string, ExcelJS.CellValue>; guests: ExcelJS.CellValue[][] }): WorkbookSpec {
  return {
    sheets: [
      { name: "Guests", rows: [GUEST_HEADERS, ...s.guests] },
      { name: "Event", rows: [EVENT_HEADERS, EVENT_HEADERS.map((h) => s.event[h] ?? null)] },
    ],
  };
}

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? `\n      ${detail}` : ""}`);
  if (!cond) failures++;
}

const to = (outbox: Email[], email: string) => outbox.filter((e) => e.to === email);

async function runScenario(sc: Scenario): Promise<void> {
  const bytes = await buildXlsx(spec(sc));
  writeFileSync(path.join(OUT, sc.file), bytes);
  writeFileSync(path.join(OUT, sc.file.replace(/\.xlsx$/, ".replies.json")), JSON.stringify(sc.replies, null, 2) + "\n");

  const parsed = await parseRosterFile(bytes, sc.file);
  if (!parsed.ok) {
    check(`${sc.file}: roster is valid`, false, JSON.stringify(parsed.errors));
    return;
  }
  // Every scripted reply must be one the rules parser is confident about, so production (which only asks Gemini
  // about low-confidence replies) gives exactly the same outcome.
  for (const r of sc.replies) {
    check(`${sc.file}: rules are confident about ${r.guest_id} "${r.text}"`, parseRules(r.text).confident);
  }
  const replies: StoredReply[] = sc.replies.map((r, i) => ({
    seq: i + 1,
    guest_id: r.guest_id,
    text: r.text,
    at_minute: r.at_minute,
    parsed: parseRules(r.text).parsed,
  }));
  const sim: SimResult = simulate(parsed.roster, replies, parsed.roster.event.rsvp_window_minutes);
  const report = sim.finalReport ?? "";
  writeFileSync(path.join(OUT, sc.file.replace(/\.xlsx$/, ".expected.txt")), report);

  check(`${sc.file}: final report matches the expected text`, report === sc.expectedReport, `\n${report}`);
  const prefix = `[${sc.event.event_id}] `;
  check(`${sc.file}: every subject starts with "${prefix}"`, sim.outbox.every((e) => e.subject.startsWith(prefix)));
  check(`${sc.file}: exactly one Final headcount, to the host`, sim.outbox.filter((e) => e.kind === "final" && e.to === HOST).length === 1);
  for (const [name, fn] of sc.checks) check(`${sc.file}: ${name}`, fn(sim, (email) => to(sim.outbox, email)));
}

async function runBadFile(b: (typeof BAD_FILES)[number]): Promise<void> {
  const bytes = await buildXlsx(b.spec);
  writeFileSync(path.join(OUT, b.file), bytes);
  const parsed = await parseRosterFile(bytes, b.file);
  check(`${b.file}: rejected`, !parsed.ok);
  if (parsed.ok) return;
  const messages = parsed.errors.map((e) => `${e.message} (row ${e.row})`);
  check(`${b.file}: error says "${b.expectError}"`, messages.some((m) => m.includes(b.expectError)), messages.join("; "));
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  for (const sc of SCENARIOS) await runScenario(sc);
  for (const b of BAD_FILES) await runBadFile(b);
  console.log(`\n${failures === 0 ? "ALL SCENARIOS MATCH" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
