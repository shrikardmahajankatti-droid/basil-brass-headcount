/** The redesigned single page: dropzone upload, results tabs, guest table filters, guest drawer. */
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SAMPLE_FINAL_REPORT } from "../lib/sample-data";

const fixtures = path.resolve(__dirname, "..", "fixtures");
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Fires a real drop (DataTransfer with File objects) on the dropzone. */
async function drop(page: Page, files: { file: string; name: string; type?: string }[], event: "drop" | "dragenter" = "drop") {
  const payload = files.map((f) => ({ b64: readFileSync(f.file).toString("base64"), name: f.name, type: f.type ?? XLSX }));
  const dt = await page.evaluateHandle((items) => {
    const transfer = new DataTransfer();
    for (const it of items) {
      const bytes = Uint8Array.from(atob(it.b64), (c) => c.charCodeAt(0));
      transfer.items.add(new File([bytes], it.name, { type: it.type }));
    }
    return transfer;
  }, payload);
  await page.dispatchEvent('[data-testid="dropzone"]', event, { dataTransfer: dt });
}

async function loadSampleManual(page: Page) {
  await page.goto("/");
  await page.getByTestId("speed").selectOption("0");
  await page.setInputFiles("#file", path.join(fixtures, "sample.xlsx"));
  await expect(page.locator('[data-testid="guests"] tbody tr')).toHaveCount(9);
}

test.describe("dropzone upload", () => {
  test("input#file still works with setInputFiles and shows the file and success", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#file")).toBeEnabled();
    await page.setInputFiles("#file", path.join(fixtures, "sample.xlsx"));
    await expect(page.getByTestId("upload-file")).toContainText("sample.xlsx");
    await expect(page.getByTestId("upload-success")).toHaveText("Event loaded");
    await expect(page.getByTestId("replace-file")).toBeVisible();
  });

  test("a dropped .xlsx uploads through the same path", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("speed").selectOption("0");
    await drop(page, [{ file: path.join(fixtures, "sample.xlsx"), name: "dropped-sample.xlsx" }]);
    await expect(page.locator('[data-testid="guests"] tbody tr')).toHaveCount(9);
    await expect(page.getByTestId("upload-file")).toContainText("dropped-sample.xlsx");
    await expect(page.getByTestId("outbox")).toContainText("Subject: [EV-01] RSVP: Basil & Brass Diwali Dinner");
  });

  test("a dropped non-xlsx is rejected in the browser without calling the API", async ({ page }) => {
    let apiCalls = 0;
    page.on("request", (r) => {
      if (r.url().includes("/api/events") && r.method() === "POST") apiCalls++;
    });
    await page.goto("/");
    await drop(page, [{ file: path.join(fixtures, "invalid", "not-xlsx.csv"), name: "guests.csv", type: "text/csv" }]);
    await expect(page.getByTestId("drop-error")).toHaveText(".xlsx files only");
    expect(apiCalls).toBe(0);
  });

  test("dropping several files uses the first and says so", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("speed").selectOption("0");
    await drop(page, [
      { file: path.join(fixtures, "sample.xlsx"), name: "first.xlsx" },
      { file: path.join(fixtures, "template.xlsx"), name: "second.xlsx" },
    ]);
    await expect(page.getByTestId("drop-note")).toContainText("only the first (first.xlsx) was used");
    await expect(page.locator('[data-testid="guests"] tbody tr')).toHaveCount(9);
  });

  test("an invalid workbook shows the validation errors in the upload card", async ({ page }) => {
    await page.goto("/");
    await drop(page, [{ file: path.join(fixtures, "invalid", "invalid-email.xlsx"), name: "invalid-email.xlsx" }]);
    await expect(page.getByTestId("errors")).toContainText('invalid email "kabir.rao(at)example"');
    await expect(page.getByTestId("outbox")).toContainText("Subject: [EV-01] Input error: guest list not processed");
  });

  test("drag-over highlights the dropzone; it opens the picker from the keyboard", async ({ page }) => {
    await page.goto("/");
    await drop(page, [{ file: path.join(fixtures, "sample.xlsx"), name: "x.xlsx" }], "dragenter");
    await expect(page.getByTestId("dropzone")).toHaveAttribute("data-drag-over", "true");
    await expect(page.getByTestId("dropzone")).toContainText("Drop to upload");
    const chooser = page.waitForEvent("filechooser");
    await page.getByTestId("dropzone").focus();
    await page.keyboard.press("Enter");
    await chooser;
  });
});

test.describe("results tabs and guest table", () => {
  test("Outbox is the default while open; the final report is shown once closed", async ({ page }) => {
    await loadSampleManual(page);
    await expect(page.getByTestId("tab-outbox")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("outbox")).toBeVisible();
    await expect(page.getByTestId("final-report")).toBeAttached(); // always in the DOM
    await page.getByTestId("jump-close").click();
    await expect(page.getByTestId("event-status")).toHaveText("CLOSED");
    await expect(page.getByTestId("tab-final")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("final-report")).toBeVisible();
    await expect(page.getByTestId("outbox")).toContainText("Subject: [EV-01] Final headcount");
  });

  test("the outbox is a timeline grouped by minute with expandable bodies", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("speed").selectOption("300");
    await page.getByTestId("run-demo").click();
    await expect(page.getByTestId("event-status")).toHaveText("CLOSED", { timeout: 60_000 });
    await expect(page.getByTestId("final-report")).toHaveText(SAMPLE_FINAL_REPORT);
    await page.getByTestId("tab-outbox").click();
    await expect(page.getByTestId("outbox").getByText("Minute 0", { exact: true })).toBeVisible();
    await expect(page.getByTestId("outbox").getByText("Minute 45", { exact: true })).toBeVisible();
    const item = page.getByTestId("outbox-item").first();
    await item.locator("summary").click();
    await expect(item.locator("pre")).toBeVisible();
  });

  test("search and status filter narrow the guest table", async ({ page }) => {
    await loadSampleManual(page);
    await page.getByTestId("guest-search").fill("kabir");
    await expect(page.locator('[data-testid="guests"] tbody tr')).toHaveCount(1);
    await page.getByTestId("guest-search").fill("");
    await page.getByTestId("jump-close").click();
    await expect(page.getByTestId("event-status")).toHaveText("CLOSED");
    await page.getByTestId("status-filter").selectOption("NO_REPLY");
    await expect(page.locator('[data-testid="guests"] tbody tr')).toHaveCount(9);
  });
});

test.describe("guest drawer", () => {
  test("opens from a row, traps focus, steps prev/next, closes on overlay and returns focus to the row", async ({ page }) => {
    await loadSampleManual(page);
    const row = page.getByTestId("guest-G003");
    await row.focus();
    await page.keyboard.press("Enter");
    const drawer = page.getByTestId("sidebar");
    await expect(drawer).toContainText("Kabir Rao");
    await expect(page).toHaveURL(/guest=G003/);
    await expect(page.getByTestId("sidebar-close")).toBeFocused();
    for (let i = 0; i < 12; i++) await page.keyboard.press("Tab");
    expect(await drawer.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await page.getByTestId("guest-next").click();
    await expect(drawer).toContainText("G004");
    await page.getByTestId("guest-prev").click();
    await expect(drawer).toContainText("G003");
    await page.getByTestId("drawer-overlay").click({ position: { x: 20, y: 300 } });
    await expect(drawer).toHaveCount(0);
    await expect(page).not.toHaveURL(/guest=/);
    await expect(row).toBeFocused();
  });

  test("deep link ?run=…&guest=G003 opens that guest; Esc closes", async ({ page }) => {
    await loadSampleManual(page);
    const run = new URL(page.url()).searchParams.get("run");
    await page.goto(`/?run=${run}&guest=G003`);
    await expect(page.getByTestId("sidebar")).toContainText("Kabir Rao");
    await expect(page.getByTestId("thread-item").first()).toContainText("RSVP");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("sidebar")).toHaveCount(0);
  });

  test("demo replies appear in the timeline with the parsed reply", async ({ page }) => {
    await loadSampleManual(page);
    await page.getByTestId("reply-guest").selectOption("G001");
    await page.getByTestId("reply-text").fill("Yes, will bring my wife, she's vegan");
    await page.getByTestId("reply-send").click();
    await expect(page.getByTestId("parsed-intent")).toHaveText("attending");
    await page.getByTestId("guest-G001").click();
    await expect(page.getByTestId("thread-item").filter({ hasText: "she's vegan" })).toHaveCount(1);
    await expect(page.getByTestId("sidebar")).toContainText("attending");
  });
});

test.describe("brand link", () => {
  test("clicking the logo reloads a fresh home page: URL is / and the empty state shows", async ({ page }) => {
    await loadSampleManual(page);
    await page.getByTestId("guest-G001").click();
    await expect(page).toHaveURL(/\?run=.*guest=G001/);
    await page.keyboard.press("Escape");
    const brand = page.getByRole("link", { name: "Basil & Brass Headcount: reload home" });
    await expect(brand).toHaveAttribute("href", "/");
    await Promise.all([page.waitForEvent("load"), brand.click()]);
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe("/");
    await expect(page.getByText("Start an event")).toBeVisible();
    await expect(page.getByTestId("guests")).toHaveCount(0);
  });

  test("the brand link is keyboard reachable", async ({ page }) => {
    await page.goto("/");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Basil & Brass Headcount: reload home" })).toBeFocused();
  });
});

test.describe("how it works (demo)", () => {
  test("highlights where the event is: upload, then replies, then done", async ({ page }) => {
    await page.goto("/");
    const card = page.getByTestId("how-it-works");
    await expect(card.getByTestId("flow-step")).toHaveCount(6);
    await expect(card.locator('[data-state="current"]')).toContainText("Upload or load the sample");
    await expect(page.getByTestId("auto-approve-toggle")).toHaveCount(0);
    await page.getByTestId("speed").selectOption("0");
    await page.setInputFiles("#file", path.join(fixtures, "sample.xlsx"));
    await expect(card.locator('[data-state="current"]')).toContainText("Replies");
    await page.getByTestId("jump-close").click();
    await expect(page.getByTestId("flow-done")).toBeVisible();
    await expect(card.locator('[data-state="done"]')).toHaveCount(6);
  });
});

test.describe("sidebar and rules page", () => {
  test("the sidebar closes and opens, and the choice is remembered", async ({ page }) => {
    await loadSampleManual(page);
    const toggle = page.getByTestId("sidebar-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await toggle.click();
    await expect(page.getByRole("complementary", { name: "Controls" })).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("guests")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("complementary", { name: "Controls" })).toBeHidden();
    await page.getByTestId("sidebar-toggle").click();
    await expect(page.getByTestId("dropzone")).toBeVisible();
  });

  test("Rules lists every rule and check in one place, and links back", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("rules-link").click();
    await expect(page).toHaveURL(/\/rules$/);
    const rules = page.getByTestId("rules-page");
    await expect(rules.getByRole("heading", { name: "Rules", level: 1 })).toBeVisible();
    await expect(rules).toContainText("[EV-01] Final headcount");
    await expect(rules).toContainText("Stop wins over everything");
    await expect(page.getByTestId("rule-row")).toHaveCount(14);
    await page.getByTestId("rules-back").click();
    await expect(page.getByText("Start an event")).toBeVisible();
  });
});
