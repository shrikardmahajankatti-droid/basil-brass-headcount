/**
 * Writes fixtures/sample.xlsx, fixtures/template.xlsx, fixtures/sample-replies.json,
 * fixtures/sample-final.txt, fixtures/long-window.xlsx (valid, W=180) and one fixtures/invalid/<case>.* per input error.
 * Usage: npm run fixtures
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  buildXlsx,
  INVALID_CASES,
  longWindowSpec,
  SAMPLE_FINAL_REPORT,
  SAMPLE_REPLIES,
  sampleSpec,
  templateSpec,
} from "../lib/fixtures";
import { liveSampleSpec } from "../lib/live-sample";

async function main() {
  const root = path.resolve(__dirname, "..", "fixtures");
  const invalidDir = path.join(root, "invalid");
  mkdirSync(invalidDir, { recursive: true });

  writeFileSync(path.join(root, "sample.xlsx"), await buildXlsx(sampleSpec()));
  writeFileSync(path.join(root, "template.xlsx"), await buildXlsx(templateSpec()));
  writeFileSync(path.join(root, "long-window.xlsx"), await buildXlsx(longWindowSpec()));
  writeFileSync(path.join(root, "live-test.xlsx"), await buildXlsx(liveSampleSpec()));
  writeFileSync(path.join(root, "sample-replies.json"), JSON.stringify(SAMPLE_REPLIES, null, 2) + "\n");
  writeFileSync(path.join(root, "sample-final.txt"), SAMPLE_FINAL_REPORT);

  const index: Record<string, { file: string; expectError: string; inputErrorEmails: number }> = {};
  for (const c of INVALID_CASES) {
    const { buffer, filename } = await c.build();
    const ext = path.extname(filename) || ".xlsx";
    const file = `${c.key}${ext}`;
    writeFileSync(path.join(invalidDir, file), buffer);
    index[c.key] = { file: `invalid/${file}`, expectError: c.expectError, inputErrorEmails: c.hostEmailValid ? 1 : 0 };
  }
  writeFileSync(path.join(invalidDir, "index.json"), JSON.stringify(index, null, 2) + "\n");
  console.log(`Wrote sample, template and ${INVALID_CASES.length} invalid fixtures to ${root}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
