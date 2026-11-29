import { describe, expect, it, vi } from "vitest";
import { parseReply } from "@/lib/parse";
import type { GenerateFn } from "@/lib/parse/gemini";

// Test 15: Gemini failures fall back to the rules without crashing.
const LOW_CONFIDENCE = "Yes but maybe late, not sure"; // rules: mixed signals -> best guess "maybe"

describe("Gemini fallback", () => {
  it("does not call Gemini for high-confidence replies", async () => {
    const generate = vi.fn<GenerateFn>();
    const r = await parseReply("Sorry, can't make it", { mode: "auto", generate });
    expect(generate).not.toHaveBeenCalled();
    expect(r).toEqual({ parsed: { intent: "declined", plus_ones: 0, dietary: [] }, source: "rules" });
  });

  it("never calls Gemini when PARSER=rules (the test env)", async () => {
    const generate = vi.fn<GenerateFn>();
    const r = await parseReply(LOW_CONFIDENCE, { generate });
    expect(generate).not.toHaveBeenCalled();
    expect(r.source).toBe("rules");
  });

  it("uses Gemini's validated answer for low-confidence replies", async () => {
    const generate: GenerateFn = async () =>
      JSON.stringify({ intent: "attending", plus_ones: 25, dietary: ["Vegan", "pescatarian"] });
    const r = await parseReply(LOW_CONFIDENCE, { mode: "auto", generate });
    expect(r).toEqual({ parsed: { intent: "attending", plus_ones: 20, dietary: ["vegan"] }, source: "gemini" });
  });

  const failures: [string, GenerateFn][] = [
    ["throws", async () => { throw new Error("503 from Gemini"); }],
    ["times out", (_t, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))))],
    ["never settles", () => new Promise(() => undefined)],
    ["returns invalid JSON", async () => "{not json"],
    ["returns the wrong shape", async () => JSON.stringify({ intent: "yes please", plus_ones: -1 })],
    ["returns empty text", async () => ""],
  ];

  it.each(failures)("falls back to rules when Gemini %s", async (_name, generate) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const r = await parseReply(LOW_CONFIDENCE, { mode: "auto", generate, timeoutMs: 50 });
    expect(r).toEqual({ parsed: { intent: "maybe", plus_ones: 0, dietary: [] }, source: "rules-fallback" });
    warn.mockRestore();
  });

  it("falls back to rules when Gemini is not configured", async () => {
    const r = await parseReply("asdkjh qwe zzz", { mode: "auto", generate: null });
    expect(r).toEqual({ parsed: { intent: "unclear", plus_ones: 0, dietary: [] }, source: "rules-fallback" });
  });
});
