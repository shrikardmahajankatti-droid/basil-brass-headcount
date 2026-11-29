import { GoogleGenAI, Type } from "@google/genai";
import { z } from "zod";
import type { ParsedReply } from "@/lib/types";
import { MAX_PLUS_ONES, normaliseDietaryLabel, DIETARY_LABELS } from "@/lib/parse/rules";

export const GEMINI_TIMEOUT_MS = 5000;

/** Sends the reply text to the model and returns its raw JSON text. Injectable for tests. */
export type GenerateFn = (text: string, signal: AbortSignal) => Promise<string>;

const OutputSchema = z.object({
  intent: z.enum(["attending", "declined", "maybe", "unclear", "stop"]),
  plus_ones: z.number().int().min(0),
  dietary: z.array(z.string()),
});

const SYSTEM_PROMPT = `You read one guest's free-text reply to an event RSVP email and return JSON.
intent: "attending" (clearly coming), "declined" (clearly not coming), "maybe" (undecided),
"stop" (asks not to be emailed / unsubscribe; this wins over everything), "unclear" (anything else).
plus_ones: how many extra people the guest brings (0 if alone or not attending). "my wife" = 1, "+2" = 2,
"my husband and 2 kids" = 3.
dietary: labels for the whole party, only from: ${DIETARY_LABELS.join(", ")}. "non-veg" is NOT vegetarian.
Return [] when there are no requirements.`;

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    intent: { type: Type.STRING, enum: ["attending", "declined", "maybe", "unclear", "stop"] },
    plus_ones: { type: Type.INTEGER },
    dietary: { type: Type.ARRAY, items: { type: Type.STRING, enum: [...DIETARY_LABELS] } },
  },
  required: ["intent", "plus_ones", "dietary"],
};

/** Real Gemini client, or null when GEMINI_API_KEY is not set. */
export function defaultGenerate(): GenerateFn | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  const model = process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
  const ai = new GoogleGenAI({ apiKey });
  return async (text, signal) => {
    const res = await ai.models.generateContent({
      model,
      contents: text,
      config: {
        systemInstruction: SYSTEM_PROMPT,
        responseMimeType: "application/json",
        responseSchema: RESPONSE_SCHEMA,
        temperature: 0,
        abortSignal: signal,
      },
    });
    return res.text ?? "";
  };
}

/** Throws on timeout, transport error, invalid JSON or schema mismatch. */
export async function parseWithGemini(
  text: string,
  generate: GenerateFn,
  timeoutMs: number = GEMINI_TIMEOUT_MS,
): Promise<ParsedReply> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`Gemini timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    const raw = await Promise.race([generate(text, controller.signal), timeout]);
    const data = OutputSchema.parse(JSON.parse(raw));
    const dietary = [
      ...new Set(data.dietary.map(normaliseDietaryLabel).filter((l): l is NonNullable<typeof l> => l !== null)),
    ].sort();
    const attending = data.intent === "attending";
    return {
      intent: data.intent,
      plus_ones: attending ? Math.min(MAX_PLUS_ONES, data.plus_ones) : 0,
      dietary: attending ? dietary : [],
    };
  } finally {
    clearTimeout(timer);
  }
}
