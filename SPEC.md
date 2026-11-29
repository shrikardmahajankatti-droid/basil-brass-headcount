# Spec: Basil & Brass Headcount

## Objective
An events agency in Pune ("Basil & Brass") runs RSVPs for one event per upload. The host uploads one
`.xlsx` (sheets **Guests** and **Event**). The system emails every guest, reads their free-text replies,
sends reminders and clarifications, enforces venue capacity (plus-ones included) with VIP priority and a
waitlist, escalates silent VIPs to the host, and sends the host exactly one **Final headcount** email when the
RSVP window closes. It talks only to guests and the host. Bad input → one error email to the host, nothing to guests.

**Demo mode is the only mode.** All logic is real; only two things are swapped:
1. The clock is a compressed virtual clock (minutes since upload).
2. Mail transport is an in-app **outbox** (to, subject, body, virtual minute), visible in the UI and the API.
   Guest replies arrive through an API endpoint / UI form.

No auth anywhere. Every page and endpoint is public.

## Tech Stack
Next.js 15 (App Router, TypeScript strict), Tailwind 3, exceljs, zod, @google/genai (Gemini, `GEMINI_MODEL`,
default `gemini-2.5-flash`), @upstash/redis (falls back to in-memory Map), vitest + fast-check, Playwright.
No Anthropic/Claude API in the app. All route handlers: Node runtime, `dynamic = "force-dynamic"`.

## Commands
```
npm install
npm run dev                         # http://localhost:3000
npm test                            # vitest run (PARSER=rules, no network)
npm run typecheck && npm run lint
npm run build
npm run fixtures                    # regenerate fixtures/*.xlsx
npm run smoke -- <BASE_URL>         # end-to-end smoke against a deployment
```

## Project Structure
```
app/page.tsx                         UI (upload, clock, guests, reply form, outbox, final report)
app/api/events/route.ts              POST create run
app/api/events/[runId]/route.ts      GET state
app/api/events/[runId]/replies       POST reply
app/api/events/[runId]/advance       POST advance clock
app/api/events/[runId]/final.txt     GET final report text
app/api/simulate|health|template|sample
lib/strings.ts    exact subjects and bodies       lib/roster.ts   xlsx/JSON → validated roster
lib/engine.ts     pure simulate()                 lib/report.ts   final headcount text
lib/clock.ts      virtualNow()                    lib/store.ts    Upstash / in-memory
lib/outbox.ts     outbox writer + recipient guard lib/types.ts    shared types
lib/parse/{rules,gemini,index}.ts                 reply understanding
lib/fixtures.ts   workbook builders (sample, template, invalid set)
lib/http.ts       JSON helpers, error wrapper     lib/service.ts  route logic shared by handlers
fixtures/         generated .xlsx                 scripts/        make-fixtures.ts, smoke.ts
tests/            vitest suites
```

## Exact string contract (lib/strings.ts)
Prefix `[<event_id>] ` (or `[NO-EVENT-ID] `). Subjects:
| Kind | Subject |
|---|---|
| invite | `[EV-01] RSVP: <event_name>` |
| reminder | `[EV-01] Reminder <n>: RSVP for <event_name>` (n = 1, 2) |
| clarification | `[EV-01] Quick clarification: <event_name>` |
| waitlisted | `[EV-01] Waitlisted: <event_name>` (body contains `You are on the waitlist`) |
| escalation | `[EV-01] ESCALATION [G004]` (to host, one per silent VIP) |
| final | `[EV-01] Final headcount` (exactly one, to host) |
| input error | `[EV-01] Input error: guest list not processed` (to host) |

Final headcount body: one `${id} | ${STATUS} | ${n}` line per guest in input order, blank line,
`Total headcount: N`, `Dietary requirements:`, one `label: count` line per label A→Z (ATTENDING parties only) or
`none`, then `Escalated VIPs (not counted): G004, ...` only if any (judgment call, see Decisions 15). `\n` line
endings, no trailing newline.

## Input validation (lib/roster.ts)
`venue_capacity`, `reminder_gap_minutes` and `rsvp_window_minutes` must each be a positive integer. There is no
upper bound on the window: the owner's "closure within 2 hours" is an expectation, not an input rule, so a
180- or 1440-minute window runs normally.

## Engine rules (lib/engine.ts) — acceptance criteria
`simulate(roster, replies, untilMinute)` is pure and deterministic. W = window, G = gap.
- t=0: exactly one invite per guest.
- Reminders at G and 2G only when t < W, guest never replied, not declined/stopped. Max 2.
- Reply intents: declined → final, no more email. stop → final, no more email, reported as `STATUS_FOR_STOP`
  (DECLINED). maybe/unclear → first time: one clarification immediately; second time → final, reported as
  `STATUS_FOR_UNRESOLVED_MAYBE` (DECLINED), as is no answer by W. attending →
  record plus_ones, dietary, replyMinute (first attending minute); later valid replies update plus_ones/dietary.
- Replies after W are logged as late and ignored. Unknown guest → 404 JSON.
- Close at W: seat VIPs first then non-VIPs, each by replyMinute then input order; a party is seated only if
  it fits whole, otherwise WAITLISTED and allocation continues. Then a Waitlisted email to each WAITLISTED guest
  (ATTENDING guests get **no** email at close), then one ESCALATION to the host per VIP who never replied, then
  exactly one Final headcount. No seat emails before close.
- Outbox writer throws if a recipient is not a guest or the host.

## Testing Strategy
vitest, `tests/*.test.ts`, no network, `PARSER=rules`. Exact-string tests, rule tests 1–16 from the brief,
fast-check property test (200 runs) for capacity, route-handler tests with generated xlsx buffers,
Playwright screenshot check of the UI, `scripts/smoke.ts` against production.

## Boundaries
- Always: validate every input, return JSON errors, run `npm test` after each step, keep secrets out of git.
- Ask first: adding dependencies beyond the brief, changing the string contract.
- Never: return a 500, email anyone other than guests/host, use the Anthropic API, add auth, skip/weaken tests,
  `@ts-ignore`, `eslint-disable`.

## Decisions (ambiguities resolved; mirrored in README "Assumptions")
1. **Sample capacity is 5, not 6.** With the brief's replies the attending parties total exactly 6
   (G001 2 + G003 1 + G006 2 + G007 1), so capacity 6 cannot "force a waitlist". Capacity 5 does, and reproduces the
   brief's own example line `G003 | WAITLISTED | 0` (G003's yes arrives last).
2. Same-minute ordering: scheduled sends (invites, reminders) → replies → close. This keeps the outbox append-only
   as the live clock advances.
3. A stateful reply posted after the event has closed (or with `at_minute` > W) is stored as **late** and ignored
   (200, `ignored: "late"`). `at_minute` < virtualNow → 400.
4. A second maybe/unclear is final; later replies from that guest are ignored (reported per Decision 13).
5. A maybe/unclear from a guest who previously said yes (no clarification sent yet) triggers the one clarification
   and removes the provisional yes until they confirm again.
6. Dietary counts are per ATTENDING party (a label mentioned by a party counts once for that party).
7. Errors not tied to a spreadsheet row (missing sheet, unreadable file) are listed as `(row 0)`; header problems
   are `(row 1)`; data rows use their Excel row number (JSON input uses index + 2, as if it were a sheet).
8. Required Guests columns: guest_id, name, email. `vip` is optional (blank or missing = No).
9. Dietary/party counts come from the reply text only; "my <relation>" = 1 each, numbered plurals count their number,
   an explicit `+N` wins when larger; "just me"/"alone" = 0; capped at 20.
10. Unexpected exceptions are caught and returned as JSON 400 (never 500).
11. `/api/simulate` replies default `at_minute` to 0 (processed in the order given).
12. Speed `?speed=` accepts 0–6000 (0 freezes the real-time clock so only `/advance` moves it).
13. Judgment call: a guest still maybe/unclear after their one clarification (or with no answer by W) "counts as
    not attending" and is reported DECLINED, via `STATUS_FOR_UNRESOLVED_MAYBE` in `lib/engine.ts` (one line to flip).
14. Judgment call: a guest who asks to be left alone is reported DECLINED, via `STATUS_FOR_STOP` in `lib/engine.ts`.
15. Judgment call: the final report keeps an `Escalated VIPs (not counted): ...` line. It is isolated in
    `lib/report.ts` (`INCLUDE_ESCALATED_VIPS_LINE`, `escalatedVipsLine`) and covered by the golden test.

## Corrections applied after the first build (2026-11-29)
- No upper limit on `rsvp_window_minutes` (was "≤ 120"); the former `window-over-120` invalid fixture is now the
  valid `fixtures/long-window.xlsx` (W = 180).
- No seat-confirmed email: the `Confirmed` subject is removed; ATTENDING guests get nothing at close.
