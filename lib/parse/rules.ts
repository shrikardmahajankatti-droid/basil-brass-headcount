import type { Intent, ParsedReply } from "@/lib/types";

export const MAX_PLUS_ONES = 20;

export const DIETARY_LABELS = [
  "dairy-free",
  "eggetarian",
  "gluten-free",
  "halal",
  "jain",
  "kosher",
  "nut allergy",
  "vegan",
  "vegetarian",
] as const;
export type DietaryLabel = (typeof DIETARY_LABELS)[number];

export interface RulesResult {
  parsed: ParsedReply;
  /** true when exactly one intent signal was found (or the reply is empty / a stop request). */
  confident: boolean;
}

const NUM_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const NUM = String.raw`(\d+|one|two|three|four|five|six|seven|eight|nine|ten)`;

function toNum(s: string): number {
  const n = /^\d+$/.test(s) ? Number(s) : NUM_WORDS[s] ?? 0;
  return Number.isFinite(n) ? n : 0;
}

function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’ʼ`]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

const STOP: RegExp[] = [
  /\bunsubscribe\b/,
  /\bstop (emailing|e-mailing|mailing|sending|messaging|contacting|texting)\b/,
  /\bleave me alone\b/,
  /\bremove me\b/,
  /\b(don't|dont|do not) (contact|email|e-mail|message|mail|text)\b/,
  /^stop[.!]*$/,
];

// Phrases that contain decline/attend words but don't mean them; removed before intent matching.
const NEUTRALISE: RegExp[] = [
  /\bno (dietary|diet|food|special|particular|problems?|worries|issues?|restrictions?|requirements?|allerg\w*|preferences?|(pea)?nuts?|gluten|dairy|onions?|garlic|meat|eggs?|pork|beef)\b/g,
  /\b(can't|cannot|can not) wait\b/g,
  /\bwon't miss\b/g,
  /\bnot sure\b/g, // handled as maybe below; stops "sure" counting as yes
  /\bnot (coming|attending)\b/g, // handled as declined below; stops "coming" counting as yes
];

const DECLINED: RegExp[] = [
  /\bno\b/,
  /\bnope\b/,
  /\b(can't|cant|cannot|can not) make it\b/,
  /\b(can't|cant|cannot|can not)\b/,
  /\b(won't|wont|will not)\b/,
  /\bnot (coming|attending|able|going to make it)\b/,
  /\bregrets?\b/,
  /\bunable\b/,
  /\bdecline\b/,
];

const MAYBE: RegExp[] = [
  /\bmaybe\b/,
  /\bnot sure\b/,
  /\bunsure\b/,
  /\blet me check\b/,
  /\btentative(ly)?\b/,
  /\bwill confirm\b/,
  /\bmight\b/,
  /\bperhaps\b/,
  /\bpossibly\b/,
];

const ATTENDING: RegExp[] = [
  /\byes\b/,
  /\byeah\b/,
  /\byep\b/,
  /\byup\b/,
  /\bsure\b/,
  /\bcoming\b/,
  /\bcount (me|us) in\b/,
  /\bwill attend\b/,
  /\battending\b/,
  /\bsee you\b/,
  /\b(i'll|i will|we'll|we will|will) be there\b/,
  /\b(i'll|i will|we'll|we will|will) come\b/,
  /\b(i'm|we're) in\b/,
  /\babsolutely\b/,
  /\bdefinitely\b/,
  /\bof course\b/,
  /\baccept(ed)?\b/,
  /\blooking forward\b/,
  /\bhappy to (come|join|attend)\b/,
  /\b(will bring|bringing)\b/,
  /\+\s?\d+/,
];

const DIETARY_PATTERNS: [DietaryLabel, RegExp][] = [
  ["vegetarian", /(?<!non[\s-]?)\b(vegetarian|veggie|veg)\b/],
  ["vegan", /\bvegan\b/],
  ["jain", /\bjain\b/],
  ["gluten-free", /\bgluten[\s-]?free\b|\bno gluten\b|\bc(o)?eliac\b|\bgluten intoleran/],
  ["halal", /\bhalal\b/],
  ["nut allergy", /\b(pea)?nut[\s-]?allerg|\ballergic to (pea)?nuts?\b|\bno (pea)?nuts?\b|\bnut[\s-]?free\b/],
  ["dairy-free", /\bdairy[\s-]?free\b|\blactose\b|\bno dairy\b/],
  ["eggetarian", /\beggetarian\b/],
  ["kosher", /\bkosher\b/],
];

export function extractDietary(text: string): DietaryLabel[] {
  const t = normalise(text);
  return DIETARY_PATTERNS.filter(([, re]) => re.test(t))
    .map(([label]) => label)
    .sort();
}

/** Map a free-form label (e.g. from Gemini) onto one of the known labels, or null. */
export function normaliseDietaryLabel(label: string): DietaryLabel | null {
  const found = extractDietary(label);
  return found.length === 1 ? found[0] : null;
}

const SINGULAR_REL =
  /\bmy (wife|husband|partner|spouse|friend|colleague|girlfriend|boyfriend|fianc[eé]e?|mother|father|mom|mum|dad|son|daughter|brother|sister|kid|child|cousin|plus[- ]one|date)\b/g;
const NUMBERED_PEOPLE = new RegExp(
  String.raw`\b${NUM} (?:more )?(guests?|people|persons?|others|adults?|plus[- ]ones?|kids?|children|child|friends?|colleagues?|sons?|daughters?|cousins?|relatives?)\b`,
  "g",
);
const UNNUMBERED_PLURAL = /\bmy (kids|children|friends|colleagues|sons|daughters|parents|cousins)\b/g;

export function extractPlusOnes(text: string): number {
  const t = normalise(text);
  let explicit = 0;
  for (const m of t.matchAll(/\+\s?(\d+)/g)) explicit = Math.max(explicit, toNum(m[1]));
  for (const m of t.matchAll(new RegExp(String.raw`\bplus ${NUM}\b`, "g"))) explicit = Math.max(explicit, toNum(m[1]));
  for (const m of t.matchAll(new RegExp(String.raw`\b(?:party of|we are|we're|we'll be|we will be) ${NUM}\b`, "g")))
    explicit = Math.max(explicit, toNum(m[1]) - 1);
  for (const m of t.matchAll(new RegExp(String.raw`\b${NUM} of us\b`, "g"))) explicit = Math.max(explicit, toNum(m[1]) - 1);

  const relations = new Set<string>();
  for (const m of t.matchAll(SINGULAR_REL)) relations.add(m[1]);
  let counted = relations.size;
  for (const m of t.matchAll(NUMBERED_PEOPLE)) counted += toNum(m[1]);
  counted += 2 * [...t.matchAll(UNNUMBERED_PLURAL)].length;

  return Math.min(MAX_PLUS_ONES, Math.max(0, explicit, counted));
}

function matchesAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some((re) => re.test(text));
}

export function parseRules(text: string): RulesResult {
  const t = normalise(typeof text === "string" ? text : "");
  const dietary = extractDietary(t);
  if (t === "") return { parsed: { intent: "unclear", plus_ones: 0, dietary: [] }, confident: true };
  if (matchesAny(t, STOP)) return { parsed: { intent: "stop", plus_ones: 0, dietary: [] }, confident: true };

  let cleaned = t;
  for (const re of NEUTRALISE) cleaned = cleaned.replace(re, " ");

  const declined = matchesAny(t.includes("not coming") || t.includes("not attending") ? t : cleaned, DECLINED);
  const maybe = matchesAny(t, MAYBE);
  const attending = matchesAny(cleaned, ATTENDING);
  const signals = [declined, maybe, attending].filter(Boolean).length;

  const intent: Intent = declined ? "declined" : maybe ? "maybe" : attending ? "attending" : "unclear";
  const plus_ones = intent === "attending" ? extractPlusOnes(t) : 0;
  return {
    parsed: { intent, plus_ones, dietary: intent === "attending" ? dietary : [] },
    confident: signals === 1,
  };
}
