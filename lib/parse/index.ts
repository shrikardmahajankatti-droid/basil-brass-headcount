import type { ParsedReply } from "@/lib/types";
import { parseRules } from "@/lib/parse/rules";
import { defaultGenerate, parseWithGemini, type GenerateFn } from "@/lib/parse/gemini";

export type ParseSource = "rules" | "gemini" | "rules-fallback";

export interface ParseOutcome {
  parsed: ParsedReply;
  source: ParseSource;
}

export interface ParseDeps {
  /** Overrides env PARSER. "rules" never calls Gemini. */
  mode?: "rules" | "auto";
  /** Overrides the real Gemini client (null = unconfigured). */
  generate?: GenerateFn | null;
  timeoutMs?: number;
}

/** Rules first; Gemini only for low-confidence replies; any Gemini failure falls back to the rules' guess. */
export async function parseReply(text: string, deps: ParseDeps = {}): Promise<ParseOutcome> {
  const rules = parseRules(text);
  const mode = deps.mode ?? (process.env.PARSER?.trim().toLowerCase() === "rules" ? "rules" : "auto");
  if (mode === "rules" || rules.confident) return { parsed: rules.parsed, source: "rules" };

  const generate = deps.generate === undefined ? defaultGenerate() : deps.generate;
  if (!generate) return { parsed: rules.parsed, source: "rules-fallback" };
  try {
    return { parsed: await parseWithGemini(text, generate, deps.timeoutMs), source: "gemini" };
  } catch (err) {
    console.warn("[parse] Gemini failed, using rules:", err instanceof Error ? err.message : String(err));
    return { parsed: rules.parsed, source: "rules-fallback" };
  }
}
