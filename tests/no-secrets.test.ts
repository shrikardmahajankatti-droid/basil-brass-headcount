/** Guard: no tracked file may contain a real-looking API key or signing secret (keys belong in env vars only). */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const PATTERNS: [string, RegExp][] = [
  ["Resend API key", /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{8,}/],
  ["webhook signing secret", /\bwhsec_[A-Za-z0-9+/=]{16,}/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{30,}/],
  ["Stripe key", /\b[sr]k_(live|test)_[0-9A-Za-z]{16,}/],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{30,}/],
];

describe("repository hygiene", () => {
  it("no tracked text file contains a secret-shaped string", () => {
    const files = execFileSync("git", ["ls-files"], { encoding: "utf8" })
      .split("\n")
      .filter((f) => f && !/\.(png|xlsx|ico|jpg|woff2?)$/i.test(f) && f !== "package-lock.json");
    const hits: string[] = [];
    for (const f of files) {
      let text: string;
      try {
        text = readFileSync(f, "utf8");
      } catch {
        continue;
      }
      for (const [name, re] of PATTERNS) if (re.test(text)) hits.push(`${f}: ${name}`);
    }
    expect(hits).toEqual([]);
  });
});
