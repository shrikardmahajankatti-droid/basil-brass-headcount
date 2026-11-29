import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { simulate, resolveGuest, GuestNotFoundError, STATUS_FOR_UNRESOLVED_MAYBE, STATUS_FOR_STOP } from "@/lib/engine";
import { OutboxWriter, RecipientNotAllowedError } from "@/lib/outbox";
import { parseRules } from "@/lib/parse/rules";
import { REPORT_LINE_RE } from "@/lib/report";
import { SAMPLE_EVENT, SAMPLE_FINAL_REPORT, SAMPLE_GUESTS, SAMPLE_REPLIES } from "@/lib/fixtures";
import type { Email, EventInfo, Guest, Roster, StoredReply } from "@/lib/types";

const HOST = "host@example.com";

function makeRoster(
  guests: { id: string; vip?: boolean }[],
  event: Partial<EventInfo> = {},
): Roster {
  return {
    event: {
      event_id: "EV-01",
      event_name: "Gala",
      venue_capacity: 100,
      host_email: HOST,
      reminder_gap_minutes: 15,
      rsvp_window_minutes: 45,
      ...event,
    },
    guests: guests.map(
      (g, i): Guest => ({ guest_id: g.id, name: `Guest ${g.id}`, email: `${g.id.toLowerCase()}@example.com`, vip: !!g.vip, row: i + 2 }),
    ),
  };
}

let seq = 0;
function r(guest_id: string, text: string, at_minute: number): StoredReply {
  return { seq: ++seq, guest_id, text, at_minute, parsed: parseRules(text).parsed };
}

const to = (outbox: Email[], id: string) => outbox.filter((e) => e.guest_id === id && e.kind !== "escalation");
const kinds = (outbox: Email[], id: string) => to(outbox, id).map((e) => e.kind);
const sampleRoster = (): Roster => ({
  event: SAMPLE_EVENT,
  guests: SAMPLE_GUESTS.map((g, i) => ({ guest_id: g.guest_id, name: g.name, email: g.email, vip: g.vip === "Yes", row: i + 2 })),
});
const sampleReplies = () => SAMPLE_REPLIES.map((x) => r(x.guest_id, x.text, x.at_minute));

describe("sample event (golden)", () => {
  it("produces the exact final headcount", () => {
    const res = simulate(sampleRoster(), sampleReplies(), 45);
    expect(res.closed).toBe(true);
    expect(res.finalReport).toBe(SAMPLE_FINAL_REPORT);
    for (const line of SAMPLE_FINAL_REPORT.split("\n").slice(0, 9)) expect(line).toMatch(REPORT_LINE_RE);
  });

  it("is deterministic and time-ordered", () => {
    const replies = sampleReplies();
    const a = simulate(sampleRoster(), replies, 45);
    const b = simulate(sampleRoster(), [...replies].reverse(), 45);
    expect(a).toEqual(b);
    const minutes = a.outbox.map((e) => e.minute);
    expect(minutes).toEqual([...minutes].sort((x, y) => x - y));
    expect(a.outbox.map((e) => e.id)).toEqual(a.outbox.map((_, i) => i + 1));
  });

  it("only shows what has happened up to the current minute", () => {
    const res = simulate(sampleRoster(), sampleReplies(), 10);
    expect(res.closed).toBe(false);
    expect(res.finalReport).toBeNull();
    expect(res.outbox.every((e) => e.minute <= 10)).toBe(true);
    expect(res.outbox.filter((e) => e.kind === "reminder")).toHaveLength(0);
    expect(res.guests.find((g) => g.id === "G001")?.status).toBe("YES");
  });

  it("the outbox is append-only as the clock advances", () => {
    const replies = sampleReplies();
    let prev: Email[] = [];
    for (let t = 0; t <= 45; t++) {
      const cur = simulate(sampleRoster(), replies, t).outbox;
      expect(cur.slice(0, prev.length)).toEqual(prev);
      prev = cur;
    }
  });
});

describe("rule 1: invites", () => {
  it("every guest gets exactly one invite at t=0", () => {
    const res = simulate(sampleRoster(), sampleReplies(), 45);
    for (const g of SAMPLE_GUESTS) {
      const invites = to(res.outbox, g.guest_id).filter((e) => e.kind === "invite");
      expect(invites).toHaveLength(1);
      expect(invites[0].minute).toBe(0);
      expect(invites[0].to).toBe(g.email);
    }
  });
});

describe("rule 2: reminders", () => {
  it("a non-replier gets exactly 2 reminders at G and 2G, never 3", () => {
    const res = simulate(makeRoster([{ id: "G001" }], { reminder_gap_minutes: 10, rsvp_window_minutes: 100 }), [], 100);
    const rem = to(res.outbox, "G001").filter((e) => e.kind === "reminder");
    expect(rem.map((e) => [e.minute, e.subject])).toEqual([
      [10, "[EV-01] Reminder 1: RSVP for Gala"],
      [20, "[EV-01] Reminder 2: RSVP for Gala"],
    ]);
  });

  it.each([
    [15, 30, 1],
    [15, 20, 1],
    [15, 15, 0],
    [20, 10, 0],
    [15, 31, 2],
  ])("gap %i, window %i -> %i reminders", (gap, window, expected) => {
    const res = simulate(makeRoster([{ id: "G001" }], { reminder_gap_minutes: gap, rsvp_window_minutes: window }), [], window);
    expect(to(res.outbox, "G001").filter((e) => e.kind === "reminder")).toHaveLength(expected);
  });

  it("no reminders after any reply (even an unclear one)", () => {
    const res = simulate(makeRoster([{ id: "G001" }, { id: "G002" }]), [r("G001", "maybe", 1), r("G002", "yes", 14)], 45);
    expect(kinds(res.outbox, "G001")).toEqual(["invite", "clarification"]);
    expect(kinds(res.outbox, "G002")).toEqual(["invite"]);
  });

  it("a reply in the same minute as a reminder arrives after it (outbox stays append-only)", () => {
    const res = simulate(makeRoster([{ id: "G001" }]), [r("G001", "yes", 15)], 45);
    expect(kinds(res.outbox, "G001")).toEqual(["invite", "reminder"]);
    expect(res.finalReport).toContain("G001 | ATTENDING | 1");
  });
});

describe("rule 3: decliners", () => {
  it("get no email after declining and nothing at close", () => {
    const res = simulate(makeRoster([{ id: "G001" }]), [r("G001", "Sorry, can't make it", 3), r("G001", "Actually yes!", 10)], 45);
    expect(kinds(res.outbox, "G001")).toEqual(["invite"]);
    expect(res.outbox.filter((e) => e.minute === 45 && e.guest_id === "G001")).toHaveLength(0);
    expect(res.guests[0].status).toBe("DECLINED");
    expect(res.finalReport).toContain("G001 | DECLINED | 0");
  });
});

describe("rule 4: stop", () => {
  it("gets no email afterwards and counts as DECLINED", () => {
    const res = simulate(makeRoster([{ id: "G001" }]), [r("G001", "please stop emailing me", 1), r("G001", "yes", 2)], 45);
    expect(kinds(res.outbox, "G001")).toEqual(["invite"]);
    expect(res.finalReport).toContain("G001 | DECLINED | 0");
    const open = simulate(makeRoster([{ id: "G001" }]), [r("G001", "unsubscribe", 1)], 30);
    expect(open.guests[0].status).toBe("STOPPED");
  });
});

describe("rule 5: maybe / clarification", () => {
  it("one clarification for the first maybe, sent immediately", () => {
    const res = simulate(makeRoster([{ id: "G001" }]), [r("G001", "maybe", 7)], 45);
    const clar = to(res.outbox, "G001").filter((e) => e.kind === "clarification");
    expect(clar).toHaveLength(1);
    expect(clar[0].minute).toBe(7);
    expect(clar[0].subject).toBe("[EV-01] Quick clarification: Gala");
    expect(res.finalReport).toContain("G001 | DECLINED | 0"); // no answer by W
  });

  it("a second maybe gets no second clarification and ends DECLINED (final)", () => {
    const res = simulate(
      makeRoster([{ id: "G001" }]),
      [r("G001", "maybe", 1), r("G001", "hmm not sure", 5), r("G001", "yes", 6)],
      45,
    );
    expect(kinds(res.outbox, "G001")).toEqual(["invite", "clarification"]);
    expect(res.finalReport).toContain("G001 | DECLINED | 0");
  });

  it("unclear replies are treated like maybe", () => {
    const res = simulate(makeRoster([{ id: "G001" }]), [r("G001", "", 1), r("G001", "asdf qwer", 2)], 45);
    expect(kinds(res.outbox, "G001")).toEqual(["invite", "clarification"]);
    expect(res.finalReport).toContain("G001 | DECLINED | 0");
  });

  it("a clear yes after the clarification gives ATTENDING", () => {
    const res = simulate(makeRoster([{ id: "G001" }]), [r("G001", "maybe", 1), r("G001", "yes, with my wife", 5)], 45);
    expect(kinds(res.outbox, "G001")).toEqual(["invite", "clarification"]);
    expect(res.finalReport).toContain("G001 | ATTENDING | 2");
  });
});

describe("judgment-call statuses (one constant each)", () => {
  it("still-unclear guests and stop requests are reported via their named constants (currently DECLINED)", () => {
    expect(STATUS_FOR_UNRESOLVED_MAYBE).toBe("DECLINED");
    expect(STATUS_FOR_STOP).toBe("DECLINED");
    const res = simulate(
      makeRoster([{ id: "G001" }, { id: "G002" }, { id: "G003", vip: true }]),
      [r("G001", "maybe", 1), r("G001", "not sure", 2), r("G002", "unsubscribe", 1), r("G003", "maybe", 3)],
      45,
    );
    expect(res.finalReport).toContain(`G001 | ${STATUS_FOR_UNRESOLVED_MAYBE} | 0`);
    expect(res.finalReport).toContain(`G002 | ${STATUS_FOR_STOP} | 0`);
    expect(res.finalReport).toContain(`G003 | ${STATUS_FOR_UNRESOLVED_MAYBE} | 0`);
    // A VIP who replied (even unclearly) is never escalated, whatever the constant says.
    expect(res.outbox.filter((e) => e.kind === "escalation")).toHaveLength(0);
  });
});

describe("attending updates", () => {
  it("a later reply updates plus_ones and dietary", () => {
    const res = simulate(makeRoster([{ id: "G001" }]), [r("G001", "yes, +2", 1), r("G001", "yes, just me, vegan", 9)], 45);
    expect(res.finalReport).toContain("G001 | ATTENDING | 1");
    expect(res.finalReport).toContain("vegan: 1");
  });
});

describe("rule 6: capacity counts plus-ones", () => {
  it("never exceeds capacity (property, 200 runs)", () => {
    const phrases = ["yes", "yes +1", "yes +3", "with my wife and 2 kids", "count me in", "no", "maybe", "unsubscribe", "yes, just me"];
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 15 }),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 12 }),
        fc.array(fc.tuple(fc.nat({ max: 11 }), fc.nat({ max: phrases.length - 1 }), fc.nat({ max: 60 })), { maxLength: 30 }),
        (capacity, vips, rawReplies) => {
          const roster = makeRoster(vips.map((vip, i) => ({ id: `G${String(i + 1).padStart(3, "0")}`, vip })), {
            venue_capacity: capacity,
          });
          const replies = rawReplies
            .filter(([g]) => g < vips.length)
            .map(([g, p, at]) => r(roster.guests[g].guest_id, phrases[p], at));
          const res = simulate(roster, replies, 45);
          const total = Number(/Total headcount: (\d+)/.exec(res.finalReport ?? "")?.[1]);
          const seated = res.guests.filter((g) => g.status === "ATTENDING").reduce((s, g) => s + g.party, 0);
          return total === seated && total <= capacity;
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("rule 7: seat allocation", () => {
  it("VIPs are seated before earlier-replying non-VIPs", () => {
    const roster = makeRoster([{ id: "G001" }, { id: "G002", vip: true }], { venue_capacity: 2 });
    const res = simulate(roster, [r("G001", "yes +1", 1), r("G002", "yes +1", 40)], 45);
    expect(res.finalReport).toContain("G001 | WAITLISTED | 0");
    expect(res.finalReport).toContain("G002 | ATTENDING | 2");
  });

  it("non-VIPs are seated in reply order, ties by input order", () => {
    const roster = makeRoster([{ id: "G001" }, { id: "G002" }, { id: "G003" }], { venue_capacity: 2 });
    const res = simulate(roster, [r("G003", "yes", 5), r("G002", "yes", 2), r("G001", "yes", 5)], 45);
    expect(res.finalReport?.split("\n").slice(0, 3)).toEqual([
      "G001 | ATTENDING | 1",
      "G002 | ATTENDING | 1",
      "G003 | WAITLISTED | 0",
    ]);
  });

  it("a party that doesn't fit is waitlisted and a smaller later party can still fit", () => {
    const roster = makeRoster([{ id: "G001" }, { id: "G002" }, { id: "G003" }], { venue_capacity: 4 });
    const res = simulate(roster, [r("G001", "yes +1", 1), r("G002", "yes +3", 2), r("G003", "yes, my wife too", 3)], 45);
    expect(res.finalReport).toContain("G001 | ATTENDING | 2");
    expect(res.finalReport).toContain("G002 | WAITLISTED | 0");
    expect(res.finalReport).toContain("G003 | ATTENDING | 2");
    expect(res.finalReport).toContain("Total headcount: 4");
  });

  it("no seat emails go out before close", () => {
    const res = simulate(sampleRoster(), sampleReplies(), 44);
    expect(res.outbox.filter((e) => e.kind === "waitlisted")).toHaveLength(0);
  });

  it("at close, ATTENDING guests get no email; only waitlist, escalation and final go out", () => {
    const res = simulate(sampleRoster(), sampleReplies(), 45);
    const attending = res.guests.filter((g) => g.status === "ATTENDING").map((g) => g.id);
    expect(attending).toEqual(["G001", "G006", "G007"]);
    const atClose = res.outbox.filter((e) => e.minute === 45);
    for (const id of attending) expect(atClose.filter((e) => e.guest_id === id && e.kind !== "escalation")).toHaveLength(0);
    expect(atClose.map((e) => e.subject)).toEqual([
      "[EV-01] Waitlisted: Basil & Brass Diwali Dinner",
      "[EV-01] ESCALATION [G004]",
      "[EV-01] Final headcount",
    ]);
    expect(res.outbox.some((e) => e.subject.includes("Confirmed"))).toBe(false);
  });
});

describe("rule 8: waitlist email", () => {
  it("every waitlisted guest gets a Waitlisted email with the waitlist sentence", () => {
    const res = simulate(sampleRoster(), sampleReplies(), 45);
    const waitlisted = res.guests.filter((g) => g.status === "WAITLISTED");
    expect(waitlisted.map((g) => g.id)).toEqual(["G003"]);
    for (const g of waitlisted) {
      const mails = to(res.outbox, g.id).filter((e) => e.kind === "waitlisted");
      expect(mails).toHaveLength(1);
      expect(mails[0].subject).toBe("[EV-01] Waitlisted: Basil & Brass Diwali Dinner");
      expect(mails[0].body).toContain("You are on the waitlist");
    }
  });
});

describe("rule 9: VIP escalation", () => {
  it("silent VIP -> NO_REPLY | 0, excluded, one escalation to the host before the final report", () => {
    const res = simulate(sampleRoster(), sampleReplies(), 45);
    const esc = res.outbox.filter((e) => e.kind === "escalation");
    expect(esc.map((e) => [e.to, e.subject])).toEqual([[SAMPLE_EVENT.host_email, "[EV-01] ESCALATION [G004]"]]);
    const finalIdx = res.outbox.findIndex((e) => e.kind === "final");
    expect(res.outbox.indexOf(esc[0])).toBeLessThan(finalIdx);
    expect(res.finalReport).toContain("G004 | NO_REPLY | 0");
    expect(res.finalReport).toContain("Escalated VIPs (not counted): G004");
  });

  it("a silent non-VIP gets NO_REPLY and no escalation", () => {
    const res = simulate(sampleRoster(), sampleReplies(), 45);
    expect(res.finalReport).toContain("G009 | NO_REPLY | 0");
    expect(res.outbox.some((e) => e.subject.includes("ESCALATION [G009]"))).toBe(false);
  });

  it("a VIP who replied (even unclearly) is not escalated", () => {
    const res = simulate(makeRoster([{ id: "G001", vip: true }]), [r("G001", "maybe", 2)], 45);
    expect(res.outbox.filter((e) => e.kind === "escalation")).toHaveLength(0);
  });
});

describe("rule 10: exactly one final report", () => {
  it("even when closed and recomputed many times", () => {
    for (const until of [45, 46, 100, 10_000]) {
      const res = simulate(sampleRoster(), sampleReplies(), until);
      const finals = res.outbox.filter((e) => e.kind === "final");
      expect(finals).toHaveLength(1);
      expect(finals[0].subject).toBe("[EV-01] Final headcount");
      expect(finals[0].to).toBe(SAMPLE_EVENT.host_email);
      expect(finals[0].body).toBe(SAMPLE_FINAL_REPORT);
      expect(finals[0].minute).toBe(45);
      expect(res.outbox[res.outbox.length - 1]).toEqual(finals[0]);
    }
  });
});

describe("rule 11: subjects and recipients", () => {
  it("every subject starts with the event prefix and every recipient is a guest or the host", () => {
    const res = simulate(sampleRoster(), sampleReplies(), 45);
    const allowed = new Set([SAMPLE_EVENT.host_email, ...SAMPLE_GUESTS.map((g) => g.email)]);
    // 9 invites + 4 reminders (G004, G009 x2) + 2 clarifications + 1 waitlisted + 1 escalation + 1 final
    expect(res.outbox).toHaveLength(18);
    for (const e of res.outbox) {
      expect(e.subject.startsWith("[EV-01] ")).toBe(true);
      expect(allowed.has(e.to)).toBe(true);
    }
  });

  it("the outbox writer refuses any other address", () => {
    const w = new OutboxWriter(["a@example.com"]);
    w.send({ minute: 0, to: "a@example.com", subject: "s", body: "b", kind: "invite", guest_id: "G1" });
    expect(() => w.send({ minute: 0, to: "caterer@example.com", subject: "s", body: "b", kind: "invite", guest_id: null })).toThrow(
      RecipientNotAllowedError,
    );
    expect(w.emails).toHaveLength(1);
  });
});

describe("rule 13: late and unknown replies", () => {
  it("a reply after W is logged as late and ignored", () => {
    const res = simulate(makeRoster([{ id: "G001" }]), [r("G001", "yes", 46)], 1000);
    expect(res.finalReport).toContain("G001 | NO_REPLY | 0");
    expect(res.replyLog.map((x) => x.outcome)).toEqual(["late"]);
    expect(kinds(res.outbox, "G001")).toEqual(["invite", "reminder", "reminder"]);
  });

  it("a reply at exactly W is processed before close", () => {
    const res = simulate(makeRoster([{ id: "G001" }]), [r("G001", "yes", 45)], 45);
    expect(res.finalReport).toContain("G001 | ATTENDING | 1");
  });

  it("future replies are pending until the clock reaches them", () => {
    const res = simulate(makeRoster([{ id: "G001" }]), [r("G001", "yes", 30)], 20);
    expect(res.replyLog[0].outcome).toBe("pending");
    expect(res.guests[0].status).toBe("INVITED");
  });

  it("unknown guests are rejected by id and by email", () => {
    const roster = makeRoster([{ id: "G001" }]);
    expect(resolveGuest(roster, { guest_id: "g001" }).guest_id).toBe("G001");
    expect(resolveGuest(roster, { from: "G001@Example.com" }).guest_id).toBe("G001");
    expect(resolveGuest(roster, { from: "Guest <g001@example.com>" }).guest_id).toBe("G001");
    expect(() => resolveGuest(roster, { guest_id: "G999" })).toThrow(GuestNotFoundError);
    expect(() => resolveGuest(roster, { from: "stranger@example.com" })).toThrow(GuestNotFoundError);
    expect(() => resolveGuest(roster, {})).toThrow(GuestNotFoundError);
  });
});

describe("guest view", () => {
  it("reports party, dietary and emails sent", () => {
    const res = simulate(sampleRoster(), sampleReplies(), 45);
    const g1 = res.guests.find((g) => g.id === "G001");
    expect(g1).toMatchObject({ status: "ATTENDING", party: 2, dietary: ["vegan"], vip: true, emailsSent: 1 });
    const g4 = res.guests.find((g) => g.id === "G004");
    expect(g4).toMatchObject({ status: "NO_REPLY", party: 0, emailsSent: 3 });
  });
});
