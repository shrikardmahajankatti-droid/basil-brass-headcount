# Demo test pack

Eleven roster workbooks in the app's upload format: the same `Guests` sheet (`guest_id, name, email, vip`) and
`Event` sheet (`event_id, event_name, venue_capacity, host_email, reminder_gap_minutes, rsvp_window_minutes`) as the
template from `GET /api/template`. There is one file per scenario and each uses its own event ID.

Every valid scenario uses host `host@basilbrass.example.com`, a reminder gap of 15 minutes and a 45-minute RSVP
window, so reminders go out at minutes 15 and 30 and the event closes at minute 45.

Each valid scenario also has two companion files:

- `NN-name.replies.json`: the guest replies to send, each with a guest, a minute and the text.
- `NN-name.expected.txt`: the exact body of the `Final headcount` email.

All scripted replies are ones the rule-based parser is confident about. Production only asks Gemini about
low-confidence replies, so it gives the same result every time.

## Running a scenario in the UI (for the video)

1. Open https://basil-brass-headcount-nine.vercel.app and upload the `.xlsx`. The invites appear in the outbox at minute 0.
2. For each reply in the table, advance the clock to its minute (**+5 min** or the API), pick the guest in the
   reply form, paste the text and send it.
3. Click **Jump to close**. Compare the final report with the box below and check the outbox.

To run a scenario in one shot instead:

```bash
cd test-fixtures && curl -s -F file=@02-capacity-overflow.xlsx -F "replies=$(cat 02-capacity-overflow.replies.json)" https://basil-brass-headcount-nine.vercel.app/api/simulate
```

To check the whole pack against a deployment (all 11 checks passed against production on 2026-11-30):

```bash
npx tsx test-fixtures/verify.ts https://basil-brass-headcount-nine.vercel.app
```

To regenerate the files and re-check every outcome locally through the real parser and engine:

```bash
npx tsx test-fixtures/build.ts
```

---

## 1. `01-happy-path.xlsx`: EV-T1, Sharma Anniversary Dinner, capacity 20

| Guest | VIP | Minute | Reply |
|---|---|---|---|
| G001 Priya Sharma | Yes | 2 | Yes, I'll be there with my husband |
| G002 Rohan Iyer | | 3 | Yes, coming alone |
| G003 Ananya Reddy | | 4 | Sorry, can't make it, I'm travelling |
| G004 Vikram Nair | | 5 | Count me in, vegetarian please |
| G005 Meera Joshi | | 6 | Yes! Bringing my mother |
| G006 Arjun Kapoor | | 7 | No, sorry, I won't be able to come |

**Expected:** everyone replies, so there are no reminders, clarifications, waitlist emails or escalations. The outbox
has 7 emails: 6 invites and 1 `[EV-T1] Final headcount`.

```
G001 | ATTENDING | 2
G002 | ATTENDING | 1
G003 | DECLINED | 0
G004 | ATTENDING | 1
G005 | ATTENDING | 2
G006 | DECLINED | 0

Total headcount: 6
Dietary requirements:
vegetarian: 1
```

## 2. `02-capacity-overflow.xlsx`: EV-T2, Malhotra Engagement Lunch, capacity 9

Parties asking for seats add up to 14 against a capacity of 9.

| Guest | VIP | Minute | Reply | Party |
|---|---|---|---|---|
| G002 Aditya Rao | | 2 | Yes, coming +2 | 3 |
| G003 Sneha Pillai | | 3 | Yes, coming with my sister | 2 |
| G004 Karan Malhotra | | 5 | Yes, I'll come | 1 |
| G005 Ishita Banerjee | | 6 | Yes, coming with my parents | 3 |
| G006 Rahul Desai | Yes | 10 | Yes, just me | 1 |
| G001 Kavya Menon | Yes | 25 | Yes, coming with my husband and 2 kids | 4 |

**Expected seating at close:**

1. VIPs go first, in reply order: G006 (1), then G001 (4). That makes 5 seats. G001 replied last of all but is
   still seated.
2. Non-VIPs go next, in reply order:
   - G002 (3) is seated, bringing the total to 8.
   - G003 (2) would make 10, so G003 is **WAITLISTED**.
   - G004 (1) fits whole, bringing the total to 9.
   - G005 (3) is **WAITLISTED**.

The total is 9 and never exceeds capacity. Parties are seated whole or not at all.

At close, G003 and G005 each get one `[EV-T2] Waitlisted: Malhotra Engagement Lunch` email containing "You are on the
waitlist". Seated guests get nothing at close. G001 gets an invite and one reminder at minute 15, because they had not
replied yet.

```
G001 | ATTENDING | 4
G002 | ATTENDING | 3
G003 | WAITLISTED | 0
G004 | ATTENDING | 1
G005 | WAITLISTED | 0
G006 | ATTENDING | 1

Total headcount: 9
Dietary requirements:
none
```

## 3. `03-declines-and-stops.xlsx`: EV-T3, Gupta Housewarming, capacity 15

| Guest | Minute | Reply |
|---|---|---|
| G001 Neha Gupta | 1 | Unfortunately I can't attend, sorry |
| G002 Siddharth Verma | 1 | Please stop emailing me |
| G003 Pooja Kulkarni | 2 | Yes, coming |
| G004 Manish Tiwari | 3 | Yes, with my wife |
| G005 Divya Saxena | | (never replies) |

**Expected:**

- G001 (declined) and G002 (stop) each receive only their invite: no reminders and nothing at close.
- For contrast, G005 (silent) gets reminders at minutes 15 and 30.
- A stop request is reported as DECLINED. This is a judgment call, set by `STATUS_FOR_STOP`.

```
G001 | DECLINED | 0
G002 | DECLINED | 0
G003 | ATTENDING | 1
G004 | ATTENDING | 2
G005 | NO_REPLY | 0

Total headcount: 3
Dietary requirements:
none
```

## 4. `04-maybe-unresolved.xlsx`: EV-T4, Chatterjee Durga Puja Brunch, capacity 12

| Guest | Minute | Reply |
|---|---|---|
| G003 Tanvi Bhatt | 1 | Yes, I'll be there |
| G001 Riya Chatterjee | 3 | maybe, let me check my schedule |
| G002 Harsh Agarwal | 4 | maybe |
| G001 Riya Chatterjee | 10 | not sure yet, depends on work |
| G002 Harsh Agarwal | 12 | Yes, coming with my brother |

**Expected:**

- G001 gets exactly one `[EV-T4] Quick clarification: Chatterjee Durga Puja Brunch`, immediately at minute 3.
- G001 is still unclear after that, so they are counted as not attending and reported DECLINED. This is a judgment
  call, set by `STATUS_FOR_UNRESOLVED_MAYBE`. G001 gets nothing more: no second clarification and no reminders.
- G002 shows the contrast: a clarification, then a clear yes, so G002 is counted with their brother.

```
G001 | DECLINED | 0
G002 | ATTENDING | 2
G003 | ATTENDING | 1

Total headcount: 3
Dietary requirements:
none
```

## 5. `05-plus-ones-dietary.xlsx`: EV-T5, Khanna Family Diwali Feast, capacity 30

| Guest | VIP | Minute | Reply | Party | Dietary |
|---|---|---|---|---|---|
| G001 Arnav Khanna | Yes | 2 | Yes! Coming with my wife and 3 kids. She is vegan, they are vegetarian | 5 | vegan, vegetarian |
| G002 Lakshmi Subramanian | | 3 | Yes +4, all of us eat jain food | 5 | jain |
| G003 Farhan Qureshi | | 4 | Count me in with 2 friends, halal please | 3 | halal |
| G004 Nisha Rajput | | 5 | Yes, gluten free for me | 1 | gluten-free |
| G005 Dev Patel | | 6 | Yes, coming with my parents, dairy free please | 3 | dairy-free |
| G006 Simran Kaur | | 7 | Yes, just me | 1 | |

**Expected:**

- The total of 18 includes every plus-one.
- Dietary needs are counted once per attending party and listed A→Z.

```
G001 | ATTENDING | 5
G002 | ATTENDING | 5
G003 | ATTENDING | 3
G004 | ATTENDING | 1
G005 | ATTENDING | 3
G006 | ATTENDING | 1

Total headcount: 18
Dietary requirements:
dairy-free: 1
gluten-free: 1
halal: 1
jain: 1
vegan: 1
vegetarian: 1
```

## 6. `06-second-reminder-edge.xlsx`: EV-T6, Iyer Retirement Evening, capacity 20

| Guest | Minute | Reply |
|---|---|---|
| G001 Lalitha Iyer | 20 | Yes, coming |
| G005 Pallavi Shetty | 35 | Yes, sorry for the delay, I'll be there |
| G002 Abhishek Jain, G003 Shreya Ghosh, G004 Nikhil Bose | | (never reply) |

**Expected:**

- G002, G003 and G004 each get exactly 2 reminders, `[EV-T6] Reminder 1: RSVP for Iyer Retirement Evening` at
  minute 15 and `Reminder 2` at minute 30.
- There is no third reminder at minute 45, even though 45 is 3 × the gap. All three end as NO_REPLY.
- G001 replied between the reminders, so they get Reminder 1 only.
- G005 replied after Reminder 2 and is counted.
- There are no VIPs, so there is no escalation.

```
G001 | ATTENDING | 1
G002 | NO_REPLY | 0
G003 | NO_REPLY | 0
G004 | NO_REPLY | 0
G005 | ATTENDING | 1

Total headcount: 2
Dietary requirements:
none
```

## 7. `07-vip-no-reply.xlsx`: EV-T7, Menon Charity Gala, capacity 20

| Guest | VIP | Minute | Reply |
|---|---|---|---|
| G001 Suresh Menon | Yes | | (never replies) |
| G002 Anjali Deshpande | Yes | 3 | Yes, coming with my husband |
| G003 Gaurav Sinha | | | (never replies) |
| G004 Ritu Mishra | | 5 | Yes, I'll be there |

**Expected:**

- At close the host gets exactly one separate `[EV-T7] ESCALATION [G001]` email, which names Suresh Menon and says
  they are not counted. It arrives before the `[EV-T7] Final headcount` email.
- G001 is NO_REPLY and adds 0 to the total.
- G002 is a VIP who replied, so there is no escalation for them.
- G003 is silent but not a VIP, so there is no escalation for them either.

```
G001 | NO_REPLY | 0
G002 | ATTENDING | 2
G003 | NO_REPLY | 0
G004 | ATTENDING | 1

Total headcount: 3
Dietary requirements:
none
Escalated VIPs (not counted): G001
```

## 8. Malformed rosters (upload each one on its own)

For each of these files the app returns 422 with the error listed on screen (`data-testid="errors"`), sends **zero
guest emails** and does not start an event.

| File | Event ID | Problem | Error shown | Host email |
|---|---|---|---|---|
| `08a-missing-guests-sheet.xlsx` | EV-T8 | Workbook has only the Event sheet | `Missing Guests sheet (row 0)` | One `[EV-T8] Input error: guest list not processed` |
| `08b-empty-guest-list.xlsx` | EV-T9 | Guests sheet has headers but no rows | `Guests: guest list is empty (row 2)` | One `[EV-T9] Input error: guest list not processed` |
| `08c-guest-missing-email.xlsx` | EV-T10 | G002 Kunal Shah has a blank email | `Guests: missing email for G002 (row 3)` | One `[EV-T10] Input error: guest list not processed` |
| `08d-event-missing-host-email.xlsx` | EV-T11 | Event row has a blank host_email | `Event: missing host_email (row 2)` | **None.** There is no host address to send to, so the error appears only on screen and in the API response. |

The brief asked for event IDs EV-T1 to EV-T9, but there are 11 files, so the last two bad files use EV-T10 and
EV-T11 to keep every ID distinct.
