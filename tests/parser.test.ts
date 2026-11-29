import { describe, expect, it } from "vitest";
import { parseRules } from "@/lib/parse/rules";
import type { Intent } from "@/lib/types";

type Row = [text: string, intent: Intent, plusOnes: number, dietary: string[]];

// Test 14: parser table (40+ phrases).
const TABLE: Row[] = [
  // stop (wins over everything)
  ["unsubscribe", "stop", 0, []],
  ["Please stop emailing me", "stop", 0, []],
  ["please stop emailing me", "stop", 0, []],
  ["Leave me alone.", "stop", 0, []],
  ["remove me from this list", "stop", 0, []],
  ["Don't contact me again", "stop", 0, []],
  ["Yes I'm coming but unsubscribe me from reminders", "stop", 0, []],
  ["STOP", "stop", 0, []],
  // declined
  ["no", "declined", 0, []],
  ["No.", "declined", 0, []],
  ["Sorry, can't make it", "declined", 0, []],
  ["I cannot attend, travelling that week", "declined", 0, []],
  ["We won't be able to come", "declined", 0, []],
  ["not coming, sorry", "declined", 0, []],
  ["Regret to inform I'll miss it", "declined", 0, []],
  ["Unable to attend", "declined", 0, []],
  ["Sorry, no", "declined", 0, []],
  // maybe
  ["maybe", "maybe", 0, []],
  ["maybe, let me check", "maybe", 0, []],
  ["hmm not sure", "maybe", 0, []],
  ["Let me check my calendar", "maybe", 0, []],
  ["Tentative yes, will confirm by Friday", "maybe", 0, []],
  ["I might come", "maybe", 0, []],
  // attending + plus-ones + dietary
  ["Yes", "attending", 0, []],
  ["yes coming, vegetarian", "attending", 0, ["vegetarian"]],
  ["Yes, will bring my wife, she's vegan", "attending", 1, ["vegan"]],
  ["count me in +1", "attending", 1, []],
  ["yes, jain food please", "attending", 0, ["jain"]],
  ["Yes, +2", "attending", 2, []],
  ["Coming with my husband and 2 kids", "attending", 3, []],
  ["yes with my wife and 2 kids", "attending", 3, []],
  ["Will attend with two guests", "attending", 2, []],
  ["See you there! Bringing my colleague and my friend", "attending", 2, []],
  ["Count me in, just me", "attending", 0, []],
  ["Yes, I'll come alone. No dietary requirements", "attending", 0, []],
  ["yes, I eat non-veg", "attending", 0, []],
  ["Coming! non vegetarian please", "attending", 0, []],
  ["Yes, my partner is gluten free and I have a nut allergy", "attending", 1, ["gluten-free", "nut allergy"]],
  ["Yes! Halal and dairy-free please", "attending", 0, ["dairy-free", "halal"]],
  ["Yes, three of us: me plus two friends, kosher", "attending", 2, ["kosher"]],
  ["Yes, eggetarian", "attending", 0, ["eggetarian"]],
  ["Will attend with my spouse, wife is vegan", "attending", 1, ["vegan"]],
  ["yes, bringing four guests", "attending", 4, []],
  ["Yes, no problem, see you", "attending", 0, []],
  ["Absolutely, I'll be there. Veg food for me", "attending", 0, ["vegetarian"]],
  // regression phrases from code review
  ["Definitely not", "declined", 0, []],
  ["Absolutely not, sorry", "declined", 0, []],
  ["Of course not", "declined", 0, []],
  ["Yes, I'm coming. I can't eat gluten.", "attending", 0, ["gluten-free"]],
  ["Yes, I can't have dairy", "attending", 0, ["dairy-free"]],
  ["I'll come but can't stay long", "attending", 0, []],
  ["Yes, I'll be there. Won't be bringing anyone.", "attending", 0, []],
  ["Yes, I won't need any special food", "attending", 0, []],
  ["Will attend. No guests.", "attending", 0, []],
  ["Yes, no plus ones", "attending", 0, []],
  ["Yes, I'll bring a friend", "attending", 1, []],
  ["Coming with my wife and kids", "attending", 3, []],
  ["I cannot come", "declined", 0, []],
  ["Please stop", "stop", 0, []],
  ["Take me off the list", "stop", 0, []],
  // unclear
  ["", "unclear", 0, []],
  ["   ", "unclear", 0, []],
  ["asdkjh qwe zzz", "unclear", 0, []],
  ["What time does it start?", "unclear", 0, []],
];

describe("rules parser table", () => {
  it("has at least 40 phrases", () => {
    expect(TABLE.length).toBeGreaterThanOrEqual(40);
  });

  it.each(TABLE)("%j", (text, intent, plusOnes, dietary) => {
    const r = parseRules(text);
    expect(r.parsed.intent).toBe(intent);
    expect(r.parsed.plus_ones).toBe(plusOnes);
    expect(r.parsed.dietary).toEqual(dietary);
  });

  it("non-veg never matches vegetarian", () => {
    for (const t of ["non-veg", "non veg", "nonveg", "non-vegetarian", "non vegetarian", "Non-Veg only"]) {
      expect(parseRules(`yes ${t}`).parsed.dietary).not.toContain("vegetarian");
    }
  });

  it("caps plus_ones at 20 and only counts them for attending replies", () => {
    expect(parseRules("yes +45").parsed.plus_ones).toBe(20);
    expect(parseRules("Sorry, can't make it, my wife and I are away").parsed.plus_ones).toBe(0);
  });

  it("marks clear single-signal replies as high confidence and mixed ones as low", () => {
    expect(parseRules("Yes").confident).toBe(true);
    expect(parseRules("").confident).toBe(true);
    expect(parseRules("asdkjh qwe zzz").confident).toBe(false);
    expect(parseRules("Yes but maybe late, not sure").confident).toBe(false);
  });
});
