# Basil & Brass Headcount

RSVP headcount automation for **Basil & Brass**, an events agency in Pune.

An event host uploads one Excel file (sheets **Guests** and **Event**). The system:

1. emails every guest asking **are you coming, are you bringing anyone, any dietary requirements**;
2. reads their free-text replies (rules first, Gemini for ambiguous ones);
3. sends reminders and one clarification when a reply is unclear;
4. enforces venue capacity **including plus-ones**, seating VIPs first, with a waitlist;
5. escalates silent VIPs to the host;
6. sends the host exactly one **Final headcount** email with a dietary summary when the RSVP window closes.

It only ever emails guests and the host (never the caterer). A bad file gets one error email to the host and
nothing goes to guests.

**Live:** https://basil-brass-headcount-nine.vercel.app  (no login; every page and endpoint is public)
**Repo:** https://github.com/shrikardmahajankatti-droid/basil-brass-headcount

---

## Demo mode (the default)

The logic is real; exactly two things are swapped so the whole lifecycle fits in a demo:

| Real world | Demo mode |
|---|---|
| Wall-clock hours/days | **Virtual clock** in minutes since upload. `virtualNow = min(W, max(manualOffset, floor((now − createdAt)/1000 × speed/60)))`. Default speed `DEMO_SPEED=60` → 1 virtual minute per real second. "+5 min" and "Jump to close" move it forward. |
| SMTP / mail provider | **Outbox**: every "sent" email is stored with to, subject, body and virtual minute, shown in the UI and returned by the API. Guest replies come in through `POST /api/events/{runId}/replies` or the UI form. |

State is never mutated in place: each request replays `simulate(roster, replies, virtualNow)`, a pure
deterministic function. Only `{ runId, roster, replies, createdAt, speed, manualOffset }` is stored, so closing is
idempotent and the final email can only ever be produced once.

---

## Live email mode (optional, off unless `RESEND_API_KEY` is set)

Live mode runs on a **separate Vercel project, https://basil-brass-live.vercel.app**, built from the same `main` branch.
The graded URL (https://basil-brass-headcount-nine.vercel.app) never gets these env vars, so it always stays in demo mode.

With `RESEND_API_KEY` unset the app is exactly the demo above (pinned by `tests/demo-golden.test.ts`). With it set,
every upload becomes a **live run**: the same engine decides every email, and [Resend](https://resend.com) delivers
it to real inboxes. Guests reply by email and the host approves each reply before anything changes.

**Environment** (Vercel → project `basil-brass-live` → Settings → Environment Variables; see [`.env.example`](.env.example)).
Resend must also be set up to **receive** mail for the `RESEND_FROM` domain (receiving enabled plus its MX record), or
guest replies never reach the webhook. The API key needs full access, because sending-only keys cannot read received
emails:

| Variable | Purpose |
|---|---|
| `RESEND_API_KEY` | Turns live mode on. |
| `RESEND_FROM` | Verified sender, also `reply_to`, e.g. `events@stackin4u.shop`. Message-IDs use its domain. |
| `RESEND_WEBHOOK_SECRET` | Signing secret (`whsec_...`) of the `email.received` webhook. |
| `CRON_SECRET` | Bearer token for `POST /api/cron/tick`. |
| `KV_REST_API_URL` / `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_*`) | **Required in live mode** (Upstash Redis). Without them an upload fails with a clear 503 and nothing is sent. |
| `PENDING_AT_CLOSE` | `hold` (default) or `ignore`: what happens to replies still awaiting approval at close. |
| `STORE_PREFIX` | `live:` on basil-brass-live, so it can share the graded project's Redis database without touching its keys. Unset (the default) keeps the original key names. |

**Flow**
1. **Upload, then confirm.** Nothing is sent until the host clicks *Send invitations* ("Send invitations to N guests?
   Uses M of X emails left today"). That click is t=0 of a real-minute clock.
2. **Sending.** Each tick replays the engine, adds new emails to the ledger (`sent:{runId}`) and queue
   (`queue:{runId}`), and sends them from `RESEND_FROM` (with `reply_to` set to the same address), each with our own
   `Message-ID` and the Resend `Idempotency-Key` `runId:type:guestId:n`, so no email is ever sent twice. Reserved test
   domains (`example.com/.org/.net`, `*.test`, `*.invalid`, `*.example`) are never sent; they show as
   "not sent (test address)".
3. **Quota.** The free plan allows 100 emails/day, and received emails count too. The header meter shows usage. At
   100, or on Resend's `429 daily_quota_exceeded`, sending pauses with a red banner and resumes after midnight UTC.
   Other errors retry twice (30 s, 60 s), then show as failed.
4. **Replies.** Resend posts `email.received` to `/api/webhooks/resend`. The app verifies the Svix signature, fetches
   the email, strips quoted history, and matches it to a guest by `In-Reply-To`/`References`, then by `[EV-xx]` +
   sender; anything else appears as *unmatched*. Each reply stops that guest's reminders.
5. **Approval.** Each reply becomes a pending action showing how it was read, the proposed status and, for a first
   maybe/unclear, the drafted clarification. *Approve* commits it at the time it arrived and sends the follow-up in
   the guest's thread (`Re:` subject, `In-Reply-To`, full `References`). *Edit* changes the body (the subject is
   locked), status or plus-ones. *Reject* discards it. Approving twice never sends twice.
6. **Close.** Waitlisted, ESCALATION and Final headcount emails are automatic. In `hold` mode they wait until no reply
   is pending ("N replies need approval before the final headcount is sent").

**Delivery status.** Subscribe the same webhook to `email.sent`, `email.delivered`, `email.bounced` and
`email.delivery_delayed` as well as `email.received`. Each email in the outbox then shows a status chip (queued → sent
with its Resend id → delivered / bounced / delayed, or "not sent (test address)" / "paused (quota)") and a time; the
guest table shows each guest's last email, a summary card shows *Sent · Delivered · Bounced*, and a bounced invite
puts a red flag on that guest so you can fix the address.

### Live test runbook (EV-LIVE1, your own plus-addresses)

In live mode **Load sample event** (and `GET /api/sample`, also [`fixtures/live-test.xlsx`](fixtures/live-test.xlsx))
gives *Live Email Test*: G001 (VIP) `shrikar_mahajankatti+g1@pg27.mesaschool.co`, G002 `+g2`, G003 `+g3`, G004 (VIP)
`+g4`, G005 `+g5`, host `+host`; capacity 3, reminders every 10 min, window 40 min. All five invites arrive in your own
inbox, one per plus-address. Confirm, then reply from each invite, **in this order**, approving each reply on the page:

1. G001: "Yes, coming with my wife, she's vegan"
2. G002: "maybe", approve it (the clarification goes out in the same thread), then reply to the clarification "yes, vegetarian"
3. G003: "stop emailing me"
4. G005: "yes"
5. G004: stay silent

Expected at minute 40 (the Final headcount email to `+host`, and on the page):
```
G001 | ATTENDING | 2
G002 | ATTENDING | 1
G003 | DECLINED | 0
G004 | NO_REPLY | 0
G005 | WAITLISTED | 0

Total headcount: 3
Dietary requirements:
vegan: 1
vegetarian: 1
Escalated VIPs (not counted): G004
```
plus a separate `[EV-LIVE1] ESCALATION [G004]` to the host. G005 is waitlisted because the seats go G001 (VIP, party 2)
then G002 (replied before G005). That is about 17 emails including your replies, well inside the 100/day quota.

**Ticking.** The open page ticks its run every 30 s (`POST /api/events/{runId}/tick`). For runs nobody is watching,
call `POST /api/cron/tick` every minute. Vercel Hobby cron only runs once a day, so use a free external scheduler:

1. Create an account at [cron-job.org](https://cron-job.org) → *Create cronjob*.
2. URL `https://basil-brass-live.vercel.app/api/cron/tick`, schedule *every 1 minute*.
3. *Advanced* → Request method **POST**, add header `Authorization` = `Bearer <your CRON_SECRET>`.
4. Save, then use *Test run* to check it answers `200 {"ok":true,...}` (401 means the header is wrong).

---

## How graders can test

Set `URL=https://basil-brass-headcount-nine.vercel.app` (the live URL). Fixtures are in [`fixtures/`](fixtures) (`sample.xlsx`, `invalid/*`).

**Health**
```bash
curl -s $URL/api/health
```

**One-shot simulation (stateless): upload + replies → straight to close**
```bash
curl -s -X POST $URL/api/simulate \
  -F file=@fixtures/sample.xlsx \
  -F 'replies=[{"guest_id":"G001","text":"Yes, will bring my wife, she'\''s vegan","at_minute":2},{"guest_id":"G002","text":"Sorry, can'\''t make it","at_minute":3},{"guest_id":"G003","text":"maybe, let me check","at_minute":4},{"guest_id":"G005","text":"please stop emailing me","at_minute":5},{"guest_id":"G006","text":"count me in +1","at_minute":6},{"guest_id":"G007","text":"yes, jain food please","at_minute":7},{"guest_id":"G008","text":"maybe","at_minute":9},{"guest_id":"G008","text":"hmm not sure","at_minute":12},{"guest_id":"G003","text":"yes coming, vegetarian","at_minute":20}]'
```
Returns `{ ok, eventId, status:"closed", guests, outbox, finalReport, replies }`. JSON works too:
`curl -s -X POST $URL/api/simulate -H 'content-type: application/json' -d '{"guests":[...],"event":{...},"replies":[...]}'`
(`replies` may use `"from":"guest@email"` instead of `guest_id`; `at_minute` defaults to 0.)

**Invalid file → 422, zero guest emails, one Input error email to the host**
```bash
curl -s -X POST $URL/api/simulate -F file=@fixtures/invalid/duplicate-email.xlsx
curl -s -X POST $URL/api/events  -F file=@fixtures/invalid/not-xlsx.csv
```

**Stateful flow**
```bash
RUN=$(curl -s -X POST "$URL/api/events?speed=0" -F file=@fixtures/sample.xlsx | sed -E 's/.*"runId":"([^"]+)".*/\1/')
curl -s -X POST $URL/api/events/$RUN/replies -H 'content-type: application/json' \
  -d '{"guest_id":"G001","text":"Yes, will bring my wife, she is vegan"}'
curl -s -X POST $URL/api/events/$RUN/replies -H 'content-type: application/json' \
  -d '{"from":"diya.sharma@example.com","text":"Sorry, cannot make it"}'
curl -s -X POST $URL/api/events/$RUN/advance -H 'content-type: application/json' -d '{"minutes":15}'
curl -s -X POST $URL/api/events/$RUN/advance -H 'content-type: application/json' -d '{"to":"close"}'
curl -s $URL/api/events/$RUN            # state: guests, outbox, finalReport
curl -s $URL/api/events/$RUN/final.txt  # final headcount as text/plain
curl -s $URL/api/events/EV-01           # eventId alias → latest run
```
`?speed=0` freezes real time so only `/advance` moves the clock; omit it for the default live clock.

### API reference

| Method & path | Body | Response |
|---|---|---|
| `POST /api/events[?speed=]` | multipart `file` (.xlsx) **or** JSON `{guests:[...], event:{...}}` | `201 {ok, runId, eventId, virtualNow, outbox}` / `422 {ok:false, errors[], outbox[]}` |
| `POST /api/events/{runId}/replies` | `{guest_id? , from?, text, at_minute?}` | `{ok, parsed, outbox_delta, outcome, ignored}`; 404 unknown guest; 400 `at_minute` in the past |
| `POST /api/events/{runId}/advance` | `{minutes}` or `{to:"close"}` | state + `outbox_delta` |
| `GET /api/events/{runId or eventId}` | | `{status, virtualNow, guests:[{id,status,party,dietary,emailsSent}], outbox, finalReport}` |
| `GET /api/events/{runId}/final.txt` | | `text/plain` final headcount; 404 JSON before close |
| `POST /api/simulate` | multipart `file` + optional `replies` (JSON string), or JSON | `{ok, outbox, finalReport, guests}` / 422 |
| `GET /api/health` · `/api/template` · `/api/sample` | | `{ok:true}` · template .xlsx · demo .xlsx |

Every error is JSON `{ ok:false, error | errors }` with a 4xx status. No endpoint returns a 500.

---

## Input format

One `.xlsx` per event. Sheet names and headers are matched case-insensitively, trimmed, with spaces = underscores.
Blank rows are ignored. Hyperlink, rich-text and formula cells are read as text; `mailto:` is stripped.

**Guests**: `guest_id`, `name`, `email`, `vip` (Yes/No/Y/N/True/False/1/0, any case; blank = No)
**Event** (first data row): `event_id`, `event_name`, `venue_capacity`, `host_email`, `reminder_gap_minutes`, `rsvp_window_minutes` (any positive integer; longer than 2 hours is fine)

All problems are collected (not just the first): missing/unreadable/non-xlsx file, missing sheet, missing column,
empty guest list, missing/duplicate `guest_id`, missing/invalid/duplicate email, no Event data row, missing
`event_id`, missing/invalid `host_email`, non-positive-integer capacity/gap/window, invalid `vip`.
The host gets one email listing each as `- <problem> (row N)`.

## Exact string contract

All in [`lib/strings.ts`](lib/strings.ts), tested by exact match. Prefix `[<event_id>] ` (or `[NO-EVENT-ID] `).

| Email | Subject |
|---|---|
| Invite | `[EV-01] RSVP: <event_name>` |
| Reminder | `[EV-01] Reminder <n>: RSVP for <event_name>` (n = 1, 2) |
| Clarification | `[EV-01] Quick clarification: <event_name>` |
| Waitlist | `[EV-01] Waitlisted: <event_name>` (body contains `You are on the waitlist`) |
| VIP escalation | `[EV-01] ESCALATION [G004]` (to host, one per VIP) |
| Final report | `[EV-01] Final headcount` (exactly one, to host) |
| Input error | `[EV-01] Input error: guest list not processed` (to host) |

Final headcount body for the sample (golden, tested byte-for-byte):
```
G001 | ATTENDING | 2
G002 | DECLINED | 0
G003 | WAITLISTED | 0
G004 | NO_REPLY | 0
G005 | DECLINED | 0
G006 | ATTENDING | 2
G007 | ATTENDING | 1
G008 | DECLINED | 0
G009 | NO_REPLY | 0

Total headcount: 5
Dietary requirements:
jain: 1
vegan: 1
Escalated VIPs (not counted): G004
```
Each guest line matches `/^G\d+ \| (ATTENDING|DECLINED|WAITLISTED|NO_REPLY) \| \d+$/`.

## Rules

- **t = 0**: one invite per guest.
- **Reminders** at G and 2G, only while t < W, only for guests who have never replied. Max 2.
- **declined**: final, never emailed again (no acknowledgement, no seat email).
- **stop** ("unsubscribe", "stop emailing", "leave me alone", "remove me", "don't contact"): final, never emailed again, reported as DECLINED (`STATUS_FOR_STOP`). Stop wins over everything.
- **maybe / unclear**: first time → exactly one clarification, straight away. A second maybe/unclear, or no answer by W → DECLINED (`STATUS_FOR_UNRESOLVED_MAYBE`).
- **attending**: records plus-ones, dietary and the reply minute. A later reply updates plus-ones and dietary.
- **Close at W**: seat VIPs first, then everyone else, each in reply order (ties by input order). A party is seated only if the whole party fits; otherwise it is WAITLISTED and the next party is tried. Then a Waitlisted email to each WAITLISTED guest (ATTENDING guests get **no** email at close), then one ESCALATION to the host per VIP who never replied, then the single Final headcount. No seat emails go out before close, so a late VIP can never bump someone who was already told anything.
- **Replies after W** are logged as late and ignored. Unknown guests → 404.
- The outbox writer throws if a recipient is not a guest or the host.

**Reply understanding**: [`lib/parse/rules.ts`](lib/parse/rules.ts) handles intent, plus-ones ("my wife" = 1, "+2",
"two guests", "with my husband and 2 kids" = 3, "just me" = 0) and dietary labels (vegetarian, vegan, jain,
gluten-free, halal, nut allergy, dairy-free, eggetarian, kosher; "non-veg" is not vegetarian). When the rules find
mixed or no signals, Gemini (`GEMINI_MODEL`, JSON schema output, 5 s timeout, zod-validated) is asked. Any Gemini
error, timeout, bad JSON or missing key falls back to the rules' best guess. `PARSER=rules` forces rules only.

## Assumptions (decisions where the brief was ambiguous)

1. **Sample capacity is 5, not 6.** With the brief's sample replies the attending parties total exactly 6
   (G001 2 + G003 1 + G006 2 + G007 1), so capacity 6 cannot "force a waitlist". Capacity 5 does, and reproduces the
   brief's own example line `G003 | WAITLISTED | 0` (G003's "yes" arrives last).
2. Same-minute order: invites/reminders first, then replies, then close. A reply at minute 15 still sees the
   minute-15 reminder already sent, so the outbox is append-only as the clock moves.
3. A reply posted after close (or with `at_minute` > W) is stored as **late** and ignored (200, `"ignored":"late"`);
   `at_minute` earlier than the current virtual minute is rejected with 400.
4. A second maybe/unclear is final; later replies from that guest are ignored.
5. A maybe/unclear from a guest who had said yes (and has not had a clarification) triggers the one clarification
   and removes the provisional yes until they confirm again.
6. Dietary counts are per ATTENDING party: a label mentioned in a party's reply counts once.
7. Errors not tied to a sheet row (missing sheet, unreadable file) are reported as `(row 0)`; header problems as
   `(row 1)`; data rows use their Excel row number. JSON input uses index + 2, as if it were a sheet.
8. Required Guests columns are `guest_id`, `name`, `email`; `vip` is optional (missing column = No).
9. `/api/simulate` replies default to `at_minute: 0` and are processed in the order given.
10. `?speed=` accepts 0–6000 virtual minutes per real minute; 0 freezes the live clock (buttons/`advance` only).
11. Unexpected failures are returned as JSON 400 rather than 500.
12. Production sets `GEMINI_MODEL=gemini-3.5-flash-lite`. The brief's default `gemini-2.5-flash` is still the code
    default, but Google no longer serves it to new API keys, and the lite model answers well inside the 5 s timeout.
13. **Still unclear → DECLINED.** A guest who is still maybe/unclear after the one clarification, or never answers
    it by W, "counts as not attending". It is reported as `DECLINED` via the single constant
    `STATUS_FOR_UNRESOLVED_MAYBE` in [`lib/engine.ts`](lib/engine.ts).
14. **Stop → DECLINED.** A guest who asks not to be emailed is never emailed again and is reported as `DECLINED`
    via the single constant `STATUS_FOR_STOP` in [`lib/engine.ts`](lib/engine.ts).
15. **Escalated VIPs line.** The final report ends with `Escalated VIPs (not counted): ...` when any VIP never
    replied, even though the ESCALATION emails already tell the host. It is isolated in
    [`lib/report.ts`](lib/report.ts): set `INCLUDE_ESCALATED_VIPS_LINE = false` to drop it (and update the golden string).
16. **No upper limit on the RSVP window.** The owner expects closure within 2 hours, but that is not an input rule:
    a longer window (e.g. [`fixtures/long-window.xlsx`](fixtures/long-window.xlsx), 180 min) runs normally.
17. **No seat-confirmed emails.** The brief never asks for them, so ATTENDING guests get nothing at close.

### Live email mode (opt-in, RESEND_API_KEY set)

18. **Live mode is opt-in and demo mode is frozen.** With `RESEND_API_KEY` unset nothing changes:
    `tests/demo-golden.test.ts` compares every API response for the sample and all `test-fixtures/` files with
    `tests/golden/demo-mode.json`, captured before live mode existed.
19. **Live mode needs Upstash Redis and `RESEND_FROM`.** Without them an upload returns a 503 JSON error that the page
    shows, and nothing is stored or sent.
20. **The engine still decides every email.** A tick replays the engine at the live clock, adds any email it has not
    seen to the ledger (`sent:{runId}`, keyed `runId:type:guestId:n`), queues it (`queue:{runId}`) and sends it with
    that key as Resend's `Idempotency-Key`. The ledger key, not the engine's email id, is what makes a send happen once.
21. **Live clock.** Real minutes (speed 1) counted from the host's confirmation, not the upload. The demo `+5 min` and
    `Jump to close` controls are disabled for live runs (`advance` returns 409).
22. **Confirm step.** "Uses N of X" counts only real addresses: reserved test domains (`example.com/.org/.net`,
    `*.test`, `*.invalid`, `*.example`) are never sent, never counted against the quota, and are shown in the outbox as
    "not sent (test address)".
23. **Quota.** The app counts its own sends per UTC day in `quota:{YYYY-MM-DD}` and stops at 100 (Resend's free-plan
    daily limit, which resets at midnight UTC). A `429 daily_quota_exceeded` / `monthly_quota_exceeded` also pauses
    the queue for the rest of the UTC day; items stay queued and resume the next day. Other apps sending from the same
    Resend account also use that quota, so Resend's 429 is the final word.
24. **Rate limits.** Sends are spaced 150 ms apart (Resend allows 10 requests/s per team) and capped at 40 per tick.
    A `429 rate_limit_exceeded` or `409 concurrent_idempotent_requests` simply waits for the next tick and is not
    counted as a failed attempt. Any other error is retried after 30 s and 60 s; the third failure marks the email
    failed and lists it in a red banner.
25. **Two ticks.** `POST /api/cron/tick` (Bearer `CRON_SECRET`, all live runs; `GET` also works for Vercel Cron) and
    `POST /api/events/{runId}/tick` (one run, no secret, called by the open page every 30 s). The per-run tick only
    sends what the engine says is due, is idempotent, and takes a 55 s Redis lock, so it is safe to expose.
26. **Input-error emails are not sent live.** An invalid upload never reaches the confirm step, so its error email to
    the host stays in the in-app outbox and the errors are shown on the page.
27. **Custom `Message-ID`, and what Resend actually sends.** Each email is queued with our own `<uuid@sending-domain>`
    in Resend's `headers`, but in production Resend (Amazon SES) replaces it with its own
    `<…@<region>.amazonses.com>`. So every delivery event's `data.message_id` (the real id) is indexed for that guest,
    even on a replayed event, and approved follow-ups put the real ids in `References`. Replies therefore still map by
    `In-Reply-To`, which matters because Gmail replies to a `+tag` address from the base address, so the
    `[EV-xx]` + sender fallback cannot tell plus-address guests apart.
28. **Inbound webhook.** `POST /api/webhooks/resend` verifies the Svix signature by hand (HMAC-SHA256 over
    `svix-id.svix-timestamp.raw-body`, key = base64 part of `whsec_...`, constant-time compare) and rejects timestamps
    more than 5 minutes off (Resend's docs don't state a tolerance; 5 min is the Svix libraries' default). A bad
    signature is 401 and nothing is fetched or stored. Bodies over 256 KB are refused.
29. **The webhook only carries metadata**, so the reply's text and threading headers are fetched from
    `GET /emails/receiving/{email_id}`. If that call fails the webhook answers 503 and stores nothing, so Resend
    retries; every other outcome is a quick 200. Reply text is cut at "On ... wrote:" and `>` lines are dropped.
30. **Matching a reply.** First by `In-Reply-To`, then `References` (newest first), against the Message-IDs of
    emails we sent to guests (a reply from a different address still maps to that guest). Otherwise by the subject's
    `[EV-xx]` tag plus the sender address, choosing the most recently confirmed live run that has that guest.
    Anything else is stored as `unmatched`.
31. **Dedupe and quota.** A reply is stored once per `message_id`; a redelivered `svix-id` is acknowledged without
    fetching again. Each stored reply adds 1 to today's quota count because Resend counts received email too.
    Non-`email.received` events are acknowledged and ignored.
32. **Drafts come from the engine.** Each matched reply is parsed (rules, then Gemini, then the rules fallback) and
    replayed through the engine as a what-if: approved replies plus earlier still-pending ones plus this reply, at the
    live minute it arrived. The guest's what-if status is `proposedStatus`, and any email the engine would send that
    guest becomes the draft, which in practice is only the one clarification for a first maybe/unclear. Because earlier
    pending replies are included, a second maybe drafts no second clarification. Nothing is sent and the engine's reply
    log is untouched until the host approves (P4).
33. **Drafting is retried.** The webhook drafts right after storing a reply; if that fails, the next tick drafts any
    stored reply without an action. A Redis marker keeps it to one action per reply.
34. **Reminder rule.** Any stored inbound reply, approved or not, stops later reminders to that guest: the engine
    still lists them, and the ledger marks them "not sent (guest already replied)".
35. **Host-entered replies skip approval.** A reply typed into the page's reply form (or `POST .../replies`) in live
    mode, e.g. an RSVP by phone, is the host's own decision and commits directly, as in demo mode. Only emailed
    replies wait for approval. Replies arriving after the window are drafted as late, with no email and no change.
36. **Approval** (`POST /api/events/{runId}/actions/{actionId}`, `{op:"approve", body?, status?, plus_ones?}` or
    `{op:"reject"}`). Approving commits the reply into the engine's reply log at the live minute it **arrived**, so
    seat order follows reply time. If that makes the engine send a follow-up (the clarification), it is queued under
    the engine's own ledger key, so the tick never sends it a second time, and sent in the guest's thread:
    `Re: <latest reply's subject>` (any `Re:`/`Fwd:` prefixes collapsed, `[EV-xx]` tag kept or added),
    `In-Reply-To` = the guest's latest reply, `References` = every Message-ID in `thread:{runId}:{guestId}` oldest
    first, and a new Message-ID appended to that thread.
37. **Edit, then approve.** The host can replace the draft body and set the status (ATTENDING/YES, DECLINED,
    STOPPED, CLARIFYING/UNRESOLVED) or plus-ones; the subject is locked (a `subject` field is a 400). The follow-up is
    re-derived from the edited reply, so editing a maybe to ATTENDING sends nothing.
38. **Reject** discards the action. Nothing is sent or committed, and the stored reply still counts as "replied"
    for reminders.
39. **Idempotent.** Approve/reject run under the same Redis lock as the tick and check the action's state inside it;
    a repeat approve returns 200 and sends nothing.
40. **Close with pending replies** (`PENDING_AT_CLOSE`, default `hold`). `hold`: while on-time replies await
    approval at close, all close emails (waitlisted, ESCALATION, Final headcount) are held, because approvals can change
    seating and who counts as silent, and the page shows "N replies need approval before the final headcount is
    sent". The next tick after the last approval/reject sends them. `ignore`: close emails go out on time and a reply
    approved after the Final headcount was sent is recorded as late (it does not change the report). The Final
    headcount and escalations are never approved by hand, and nothing is ever sent to the caterer.
41. **Live UI, same page.** Live runs add a sticky header with a `LIVE` pill, the quota meter ("37/100 today") and
    an unread-replies badge; a Replies feed (newest first, unread dot, `unmatched` tag, relative time); and a guest
    sidebar (click a guest row) with the whole thread oldest first, the parsed status, and Approve / Edit / Reject.
    Viewing a reply in the feed or opening its guest marks it read. The page polls every 5 s and ticks every 30 s.
    The pill only appears for live runs: in demo mode the page renders pixel-for-pixel as before (checked by
    screenshot diff), and the sidebar shows the in-app emails.
42. **The live UI is tested against a mocked live state** (`e2e/live-ui.spec.ts` routes `GET /api/events/{runId}`
    and the read endpoint), because a real live run needs a Resend account and Redis. The server side of the same
    flows is covered by the vitest suites.
43. **Live runs are reachable only by their runId.** Every guest sees the `[EV-xx]` tag, so in live mode the event-id
    alias (`/api/events/EV-xx`) does not resolve a live run (404). The page URL (`?run=<uuid>`) is the host's private
    link: anyone holding it can act as the host, as the brief has no login. Do not share it.
44. **Hardening from code review.** The run lock has an owner token and is released by compare-and-delete; new ledger
    entries are created with `HSETNX`; drafting is capped at 5 replies per tick and leaves no marker on failure, so the
    next tick retries; an inbound reply is stored (idempotently, id derived from its Message-ID) before it is marked
    seen, so a storage error is retried by Resend; each queued email keeps the body it was queued with, so a retry
    sends the identical payload; approving an older maybe after a newer reply was approved records the clarification as
    "not sent (a later reply was already approved)"; the webhook answers 503 while live mode is off.
    Not changed: `live:runs` is not pruned (each cron tick replays every live run, cheap at this scale, and keeps late
    replies to closed events mapped instead of "unmatched").
45. **Production needs Upstash Redis.** Without `KV_REST_API_URL`/`KV_REST_API_TOKEN` the store falls back to an
    in-memory map, and on Vercel each serverless instance has its own memory, so a run created on one instance is a
    404 on the next (`/api/simulate` is stateless and unaffected). `GET /api/health` now returns
    `{ ok: true, storage: "redis" | "memory" }`; on Vercel production with `memory` the server logs one loud error per
    instance and the page shows "Storage not configured: runs may disappear." Requests are never blocked and no other
    response body changes. The smoke script asserts `storage:"redis"` and creates 8 runs in parallel, reads each 4
    times, replies, closes and reads `final.txt`.
46. **Redis failures.** Each Redis call has a 4 s timeout and is retried once (the Upstash client's own retries are
    off), then the request answers JSON 503 `{ ok:false, error:"Storage temporarily unavailable" }`, never a 500.
    One exception: the `RPUSH` that stores a reply is not retried, because a timed-out push may have landed and a
    retry would store the reply twice. Run keys keep their 14-day TTL.
47. **Addresses are sent as written.** Matching uses the trimmed, lowercased address; the email goes to the address
    exactly as typed in the sheet (stored as `email_as_written` only when the spelling differs, and only on live runs,
    so demo responses are byte-identical). Plus-addresses are distinct guests; `+tag` is never stripped. `localhost`
    joins the reserved test domains; addresses like `dev@localhost` are already rejected by the existing email
    validation (no TLD), which is unchanged.
48. **Quota acknowledgement.** If the invites to real addresses exceed today's remaining quota, `confirm` answers 409
    `needsAcknowledgement` until it is called with `{ acknowledgeQuota: true }`; the page shows the warning and a
    checkbox. The quota meter counts sent and received separately (`quota:{date}:sent` / `:received`).
49. **Delivery events.** On each send the Resend email id is indexed (`resendid:{id}`); `email.sent`, `email.delivered`,
    `email.bounced` and `email.delivery_delayed` on the verified webhook update that email. Arrival order is not
    guaranteed by Resend, so a status never moves down: `delayed` < `delivered` = `bounced`, first final wins.
    Resend's docs call `data.email_id` the email's id but do not say in so many words that it equals the id from
    `POST /emails` (unverified, standard). Unknown ids are acknowledged and ignored.
50. **Debug block.** Every message in the guest sidebar has a collapsed block with its Message-ID, In-Reply-To,
    References, Resend id, how a reply was mapped (`in-reply-to` / `references` / `subject+sender` / `unmatched`) and
    its status.
51. **Shared Redis, separate data.** `STORE_PREFIX` prefixes every key in both stores; the graded project leaves it
    unset, so its keys are unchanged (tested). basil-brass-live uses `STORE_PREFIX=live:` on the same database.
52. **Live sample.** Only in live mode, "Load sample event" and `/api/sample` serve EV-LIVE1 with the owner's
    plus-addresses; "Run demo script" is hidden there (it drives the demo clock). Demo mode keeps the EV-01 sample.

## Architecture

```
                 ┌──────────────────────── app/page.tsx (UI, polls GET every 1s) ─────────────────────┐
                 │ upload · Load sample · Run demo script · +5 min · Jump to close · reply form       │
                 └───────────────┬──────────────────────────────────────────────────────────────────┘
                                 │ fetch (JSON / multipart)
  app/api/*/route.ts  ──handle()──►  lib/service.ts  ──► lib/store.ts (Upstash Redis | in-memory Map)
  (Node runtime, force-dynamic,         │   stores only {runId, roster, replies, createdAt, speed, manualOffset}
   every error → JSON 4xx)              │
                                        ├─► lib/roster.ts   xlsx/JSON → validated Roster | all errors
                                        ├─► lib/parse/      rules.ts → (low confidence) gemini.ts → fallback
                                        ├─► lib/clock.ts    virtualNow()
                                        └─► lib/engine.ts   simulate(roster, replies, t)  ← pure, deterministic
                                                 ├─► lib/outbox.ts   append-only, recipient guard
                                                 ├─► lib/strings.ts  exact subjects & bodies
                                                 └─► lib/report.ts   final headcount text

  Live mode only (RESEND_API_KEY set):
  lib/service.ts ──► lib/mail/live.ts      tick: engine outbox − ledger → queue → drain (quota, throttle, retries)
                 ├─► lib/mail/transport.ts ResendTransport (POST /emails, Idempotency-Key, Message-ID) | DemoTransport
                 ├─► lib/mail/inbound.ts   webhook: Svix verify → Receiving API → map → store
                 ├─► lib/mail/actions.ts   engine what-if → proposed status + drafted clarification
                 └─► lib/mail/live-store.ts Redis keys: sent:, queue:, quota:, replies:, actions:, thread:, msgid:
```

## Run locally

```bash
npm install
cp .env.example .env.local      # optional: GEMINI_API_KEY, KV_* (blank = in-memory store, rules parser)
npm run dev                      # http://localhost:3000
npm test                         # 213 vitest tests, no network, PARSER=rules
npm run build && npm start       # production build
BASE_URL=http://localhost:3000 npm run test:e2e   # Playwright UI checks (needs a running server)
npm run smoke -- http://localhost:3000            # end-to-end smoke (also run against production)
npm run fixtures                 # regenerate fixtures/*.xlsx
```

Tests cover: every subject and the golden report (exact match); rules 1–13 from the brief; a 40+ phrase parser table;
Gemini failure modes (throw, timeout, bad JSON, wrong shape, unconfigured); a fast-check property test (200 runs)
that total headcount never exceeds capacity; every invalid fixture through the real route handlers; and the full
stateful flow.

Environment variables: see [`.env.example`](.env.example) (`GEMINI_API_KEY`, `GEMINI_MODEL`, `DEMO_SPEED`, `PARSER`,
`KV_REST_API_URL`/`KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN`).

---

## 2-minute demo video script (record in your own voice)

| Time | On screen | Say (roughly) |
|---|---|---|
| 0:00–0:15 | Open the live URL in an incognito window. | "This is Basil & Brass Headcount, live on Vercel with no login. A host uploads one Excel file and the system runs the whole RSVP process. In demo mode the clock is compressed and emails go to this on-screen outbox, but the logic is the real logic." |
| 0:15–0:30 | Set speed to "1 virtual min / second", click **Run demo script**. Point at the outbox. | "I'm loading the sample event: nine guests, capacity five, a 45-minute RSVP window. At minute zero every guest gets exactly one invite asking: coming, bringing anyone, dietary needs." |
| 0:30–1:00 | Watch the demo log and guest table update. | "Replies are arriving as free text. Aarav, a VIP, says yes with his wife who's vegan: party of two. Diya declines, so she's never emailed again. Kabir says 'maybe', and gets exactly one clarification email. Rohan says 'stop emailing me': final, counted as declined. Ishita is '+1', Vihaan wants Jain food, Meera says maybe twice, so she's out. Kabir comes back with a clear yes." |
| 1:00–1:10 | Point at the reminders at minute 15 and 30. | "Ananya, a VIP, and Arjun never reply, so they get reminders at 15 and 30 minutes. Never a third." |
| 1:10–1:35 | Click **Jump to close**. Scroll the outbox to the end; show the final report panel. | "At close, seats are allocated: VIPs first, then reply order, whole parties only. That's five seats. Kabir replied last, so he's waitlisted and gets 'You are on the waitlist'. Ananya is a silent VIP, so the host gets an escalation email, and then exactly one Final headcount: total five, Jain one, vegan one, G004 escalated." |
| 1:35–1:55 | Upload `fixtures/invalid/duplicate-email.xlsx` (or `missing-event-id.xlsx`). | "Bad input: this file has a duplicate email. Nothing goes to guests. The host gets one Input error email listing every problem with its row number, and the API returns a 422." |
| 1:55–2:00 | Show the README "How graders can test". | "Everything is also scriptable through the public JSON API. Thanks!" |

---

## How this was built

Spec-first (see [`SPEC.md`](SPEC.md)), in five test-gated phases (P1 strings/roster/parser, P2 engine, P3 API,
P4 UI, P5 review and deploy), each test written before its code. The spec-driven-development skill was loaded; the
practices of test-driven-development, incremental-implementation, api-and-interface-design, frontend-ui-engineering,
security-and-hardening, code-review-and-quality (an independent reviewer pass) and shipping-and-launch were followed.
No TTS or auto-narration is used for the demo video.
