/**
 * Live-mode UI against a mocked live event (network routes), so no Resend account or Redis is needed.
 * The JSON matches GET /api/events/{runId} for a confirmed live run.
 */
import { expect, test, type Page } from "@playwright/test";
import { clarificationBody } from "../lib/strings";

const RUN = "11111111-2222-4333-8444-555555555555";
const EVENT_NAME = "Basil & Brass Diwali Dinner";
const T0 = Date.now() - 10 * 60_000;

function liveState() {
  const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
  return {
    ok: true,
    runId: RUN,
    eventId: "EV-01",
    status: "open",
    virtualNow: 10,
    window: 45,
    speed: 1,
    event: { event_id: "EV-01", event_name: EVENT_NAME, venue_capacity: 5, host_email: "host@stackin4u.shop", reminder_gap_minutes: 15, rsvp_window_minutes: 45 },
    guests: [
      { id: "G001", name: "Aarav Mehta", email: "aarav@gmail.com", vip: true, status: "INVITED", party: 0, dietary: [], emailsSent: 1 },
      { id: "G002", name: "Diya Sharma", email: "diya@gmail.com", vip: false, status: "INVITED", party: 0, dietary: [], emailsSent: 1 },
    ],
    outbox: [
      { id: 1, minute: 0, to: "aarav@gmail.com", subject: `[EV-01] RSVP: ${EVENT_NAME}`, body: "Hi Aarav Mehta,\n\nYou're invited", kind: "invite", guest_id: "G001" },
      { id: 2, minute: 0, to: "diya@gmail.com", subject: `[EV-01] RSVP: ${EVENT_NAME}`, body: "Hi Diya Sharma,\n\nYou're invited", kind: "invite", guest_id: "G002" },
    ],
    finalReport: null,
    replies: [],
    live: {
      mode: "live",
      confirmed: true,
      confirmedAt: T0,
      sendableGuests: 2,
      recipients: [
        { guest_id: "G001", name: "Aarav Mehta", email: "aarav@gmail.com", test: false },
        { guest_id: "G002", name: "Diya Sharma", email: "diya@gmail.com", test: false },
      ],
      quota: { date: "2026-12-01", used: 37, sent: 30, received: 7, limit: 100, left: 63, paused: false },
      counts: { sent: 2, delivered: 1, bounced: 1 },
      bounced: ["G001"],
      queued: 0,
      failed: [],
      delivery: {
        1: { state: "sent", status: "bounced", note: null, to: "aarav@gmail.com", sentAt: T0, statusAt: new Date(T0 + 60_000).toISOString(), resendId: "re_aaa", messageId: "<inv1@stackin4u.shop>", bounceReason: "Permanent: Mailbox does not exist" },
        2: { state: "sent", status: "delivered", note: null, to: "diya@gmail.com", sentAt: T0, statusAt: new Date(T0 + 60_000).toISOString(), resendId: "re_bbb", messageId: "<inv2@stackin4u.shop>" },
      },
      pendingAtClose: "hold",
      holdingFinal: 0,
      holdUntil: null,
      holdMaxMinutes: 10,
      autoApprove: true,
      actions: [
        {
          actionId: "act-1",
          replyId: "rep-1",
          runId: RUN,
          guestId: "G002",
          parsed: { intent: "maybe", plus_ones: 0, dietary: [] },
          parser: "rules",
          proposedStatus: "CLARIFYING",
          draftEmail: { kind: "clarification", subject: `Re: [EV-01] RSVP: ${EVENT_NAME}`, body: clarificationBody("Diya Sharma", EVENT_NAME) },
          state: "pending",
          receivedAt: iso(5 * 60_000),
          atMinute: 5,
          late: false,
          createdAt: Date.now(),
        },
      ],
      inbound: [
        {
          id: "rep-1",
          runId: RUN,
          guestId: "G002",
          from: "diya@gmail.com",
          subject: `Re: [EV-01] RSVP: ${EVENT_NAME}`,
          text: "maybe, let me check my calendar",
          received_at: iso(5 * 60_000),
          message_id: "<r1@mail.gmail.com>",
          in_reply_to: null,
          references: [],
          unread: true,
          email_id: "e1",
          mappedBy: "in-reply-to",
        },
      ],
      unmatched: [
        {
          id: "rep-2",
          runId: null,
          guestId: null,
          from: "stranger@gmail.com",
          subject: "hello",
          text: "who is this?",
          received_at: iso(2 * 60_000),
          message_id: "<r2@mail.gmail.com>",
          in_reply_to: null,
          references: [],
          unread: true,
          email_id: "e2",
        },
      ],
    },
  };
}

async function mockLiveRun(page: Page) {
  const state = liveState();
  const reads: string[] = [];
  await page.route(`**/api/events/${RUN}/inbound/*/read`, async (route) => {
    const id = decodeURIComponent(route.request().url().split("/inbound/")[1].split("/")[0]);
    reads.push(id);
    for (const r of [...state.live.inbound, ...state.live.unmatched]) if (r.id === id) r.unread = false;
    await route.fulfill({ json: { ok: true, replyId: id, unread: false } });
  });
  await page.route(`**/api/events/${RUN}/tick`, (route) => route.fulfill({ json: { ok: true, runId: RUN } }));
  await page.route(`**/api/events/${RUN}`, (route) => route.fulfill({ json: state }));
  await page.goto(`/?run=${RUN}`);
  return { state, reads };
}

test("live mode: header shows the mode pill, quota meter and unread badge", async ({ page }) => {
  await mockLiveRun(page);
  await expect(page.getByTestId("mode-pill")).toBeVisible();
  await expect(page.getByTestId("quota-meter")).toHaveText("37/100 today");
  await expect(page.getByTestId("unread-badge")).toHaveText("2");
  await expect(page.getByTestId("feed-item")).toHaveCount(2);
  await expect(page.getByTestId("feed-item").first()).toContainText("stranger@gmail.com"); // newest first
  await expect(page.getByTestId("unmatched-tag")).toHaveCount(1);
});

test("clicking a guest row opens the sidebar with the thread and the pending approval", async ({ page }) => {
  await mockLiveRun(page);
  await page.getByTestId("guest-G002").click();
  const sidebar = page.getByTestId("sidebar");
  await expect(sidebar).toBeVisible();
  await expect(sidebar).toContainText("Diya Sharma");
  await expect(sidebar.getByTestId("thread-item")).toHaveCount(2);
  await expect(sidebar.getByTestId("thread-item").nth(0)).toHaveAttribute("data-direction", "sent");
  await expect(sidebar.getByTestId("thread-item").nth(1)).toContainText("maybe, let me check my calendar");
  await expect(sidebar.getByTestId("action-act-1")).toContainText(`Re: [EV-01] RSVP: ${EVENT_NAME}`);
  await expect(sidebar.getByTestId("approve")).toBeVisible();
  await sidebar.getByTestId("edit").click();
  await expect(sidebar.getByTestId("edit-body")).toHaveValue(clarificationBody("Diya Sharma", EVENT_NAME));
  await page.screenshot({ path: "screenshots/05-live-sidebar.png", fullPage: false });
  await page.keyboard.press("Escape");
  await expect(sidebar).toHaveCount(0);
});

test("clicking a feed item marks it read and clears it from the unread badge", async ({ page }) => {
  const { reads } = await mockLiveRun(page);
  await expect(page.getByTestId("unread-badge")).toHaveText("2");
  // The replies feed now lives in the results panel's "Replies" tab.
  await page.getByTestId("tab-replies").click();
  await page.getByTestId("feed-item").filter({ hasText: "Diya Sharma" }).click();
  await expect(page.getByTestId("unread-badge")).toHaveText("1");
  await expect(page.getByTestId("sidebar")).toContainText("Diya Sharma");
  expect(reads).toEqual(["rep-1"]);
  await page.getByTestId("sidebar-close").click();
  await page.getByTestId("feed-item").filter({ hasText: "stranger@gmail.com" }).click();
  await expect(page.getByTestId("unread-badge")).toHaveText("0");
  await expect(page.getByTestId("unread-dot")).toHaveCount(0);
});

test("demo mode shows none of the live controls", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("speed").selectOption("0");
  await page.getByTestId("load-sample").click();
  await expect(page.getByTestId("guests")).toBeVisible();
  for (const id of ["mode-pill", "quota-meter", "unread-badge", "feed", "confirm-panel"]) {
    await expect(page.getByTestId(id)).toHaveCount(0);
  }
  await page.getByTestId("guest-G001").click();
  await expect(page.getByTestId("sidebar")).toContainText("Aarav Mehta");
});

test("banners: quota paused, replies holding the final, failed sends", async ({ page }) => {
  const state = liveState();
  Object.assign(state, { status: "closed", virtualNow: 45 });
  Object.assign(state.live, {
    quota: { date: "2026-12-01", used: 100, limit: 100, left: 0, paused: true },
    queued: 4,
    holdingFinal: 1,
    holdUntil: Date.now() + 8 * 60_000,
    failed: [{ key: `${RUN}:invite:G001:1`, to: "aarav@gmail.com", subject: `[EV-01] RSVP: ${EVENT_NAME}`, error: "service_unavailable: down" }],
  });
  await page.route(`**/api/events/${RUN}/tick`, (route) => route.fulfill({ json: { ok: true, runId: RUN } }));
  await page.route(`**/api/events/${RUN}`, (route) => route.fulfill({ json: state }));
  await page.goto(`/?run=${RUN}`);
  await expect(page.getByTestId("quota-banner")).toHaveText("Daily email quota reached, 4 emails queued, resumes tomorrow");
  await expect(page.getByTestId("hold-banner")).toHaveText(/^Final headcount held: 1 reply awaiting approval\. Auto-sends at \d{1,2}:\d{2}( ?[AP]M)?\.$/);
  await expect(page.getByTestId("send-final-now")).toBeVisible();
  await expect(page.getByTestId("failed-banner")).toContainText("aarav@gmail.com: service_unavailable: down");
  await expect(page.getByTestId("quota-meter")).toHaveText("100/100 today");
});

test("live mode: an unconfirmed run shows the confirm step and sends nothing until confirmed", async ({ page }) => {
  const state = liveState();
  Object.assign(state, { virtualNow: 0, outbox: state.outbox });
  Object.assign(state.live, { confirmed: false, confirmedAt: null, delivery: {}, actions: [], inbound: [], unmatched: [] });
  let confirmed = 0;
  await page.route(`**/api/events/${RUN}/confirm`, async (route) => {
    confirmed++;
    Object.assign(state.live, { confirmed: true, confirmedAt: Date.now() });
    await route.fulfill({ json: state });
  });
  await page.route(`**/api/events/${RUN}/tick`, (route) => route.fulfill({ json: { ok: true, runId: RUN } }));
  await page.route(`**/api/events/${RUN}`, (route) => route.fulfill({ json: state }));
  await page.goto(`/?run=${RUN}`);
  await expect(page.getByTestId("confirm-panel")).toContainText("Send invitations to 2 guests at their listed addresses?");
  await expect(page.getByTestId("recipients")).toContainText("aarav@gmail.com");
  await expect(page.getByTestId("quota-warning")).toHaveCount(0);
  await expect(page.getByTestId("confirm-panel")).toContainText("Uses 2 of 63 emails left today");
  expect(confirmed).toBe(0);
  await page.getByTestId("confirm-send").click();
  await expect(page.getByTestId("confirm-panel")).toHaveCount(0);
  expect(confirmed).toBe(1);
});

test("live outbox: status chip, time and Resend id on every email; guest Last email column and bounce flag", async ({ page }) => {
  await mockLiveRun(page);
  await expect(page.getByTestId("outbox-item")).toHaveCount(2);
  await expect(page.getByTestId("outbox").getByTestId("status-chip")).toHaveText(["bounced", "delivered"]);
  await expect(page.getByTestId("outbox-item").first()).toContainText("Resend id re_aaa");
  await expect(page.getByTestId("outbox-item").first()).toContainText("Bounce: Permanent: Mailbox does not exist");
  await expect(page.getByTestId("delivery-card")).toContainText("Sent 2 · Delivered 1 · Bounced 1");
  await expect(page.getByTestId("quota-breakdown")).toHaveText("(30 sent · 7 received)");
  await expect(page.getByTestId("guest-G001").getByTestId("bounce-flag")).toBeVisible();
  await expect(page.getByTestId("guest-G002").getByTestId("bounce-flag")).toHaveCount(0);
  await expect(page.getByTestId("guest-G002").getByTestId("status-chip")).toHaveText("delivered");
});

test("sidebar: every message has a collapsed debug block with headers, Resend id, mapping and status", async ({ page }) => {
  await mockLiveRun(page);
  await page.getByTestId("guest-G002").click();
  const debug = page.getByTestId("sidebar").getByTestId("debug");
  await expect(debug).toHaveCount(2);
  await debug.nth(0).locator("summary").click();
  await expect(debug.nth(0)).toContainText("<inv2@stackin4u.shop>");
  await expect(debug.nth(0)).toContainText("re_bbb");
  await expect(debug.nth(0)).toContainText("delivered");
  await debug.nth(1).locator("summary").click();
  await expect(debug.nth(1)).toContainText("<r1@mail.gmail.com>");
  await expect(debug.nth(1)).toContainText("in-reply-to");
});

test("confirm panel: over quota needs the acknowledgement before Send is enabled", async ({ page }) => {
  const state = liveState();
  Object.assign(state, { virtualNow: 0 });
  Object.assign(state.live, {
    confirmed: false,
    confirmedAt: null,
    delivery: {},
    actions: [],
    inbound: [],
    unmatched: [],
    quota: { date: "2026-12-01", used: 99, sent: 99, received: 0, limit: 100, left: 1, paused: false },
  });
  const bodies: string[] = [];
  await page.route(`**/api/events/${RUN}/confirm`, async (route) => {
    bodies.push(route.request().postData() ?? "");
    Object.assign(state.live, { confirmed: true, confirmedAt: Date.now() });
    await route.fulfill({ json: state });
  });
  await page.route(`**/api/events/${RUN}/tick`, (route) => route.fulfill({ json: { ok: true, runId: RUN } }));
  await page.route(`**/api/events/${RUN}`, (route) => route.fulfill({ json: state }));
  await page.goto(`/?run=${RUN}`);
  await expect(page.getByTestId("quota-warning")).toContainText(
    "Only 1 can go out today; the rest queue until the quota resets, which may be after the RSVP window closes.",
  );
  await expect(page.getByTestId("confirm-send")).toBeDisabled();
  await page.getByTestId("quota-ack").check();
  await page.getByTestId("confirm-send").click();
  await expect(page.getByTestId("confirm-panel")).toHaveCount(0);
  expect(bodies).toEqual(['{"acknowledgeQuota":true}']);
});

test("held final: 'Send final headcount now' posts once and the banner clears", async ({ page }) => {
  const state = liveState();
  Object.assign(state, { status: "closed", virtualNow: 45 });
  Object.assign(state.live, { holdingFinal: 1, holdUntil: Date.now() + 5 * 60_000 });
  let posts = 0;
  await page.route(`**/api/events/${RUN}/send-final`, async (route) => {
    posts++;
    Object.assign(state.live, { holdingFinal: 0, holdUntil: null });
    await route.fulfill({ json: { ok: true, released: true } });
  });
  await page.route(`**/api/events/${RUN}/tick`, (route) => route.fulfill({ json: { ok: true, runId: RUN } }));
  await page.route(`**/api/events/${RUN}`, (route) => route.fulfill({ json: state }));
  await page.goto(`/?run=${RUN}`);
  await page.getByTestId("send-final-now").click();
  await expect(page.getByTestId("hold-banner")).toHaveCount(0);
  expect(posts).toBe(1);
});

test("how it works: the approval step is current while a reply waits, and the auto-approve switch posts the setting", async ({ page }) => {
  const { state } = await mockLiveRun(page);
  const bodies: string[] = [];
  await page.route(`**/api/events/${RUN}/settings`, async (route) => {
    bodies.push(route.request().postData() ?? "");
    state.live.autoApprove = false;
    await route.fulfill({ json: { ok: true, autoApprove: false, approved: 0 } });
  });
  const card = page.getByTestId("how-it-works");
  await expect(card.getByTestId("flow-step")).toHaveCount(8);
  await expect(card.locator('[data-testid="flow-step"][data-state="current"]')).toContainText("Approval");
  await expect(card.locator('[data-testid="flow-step"][data-state="done"]')).toHaveCount(4);
  const toggle = page.getByTestId("auto-approve-toggle");
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(bodies).toEqual(['{"autoApprove":false}']);
  await expect(card).toContainText("You approve each reply in the guest drawer");
});
