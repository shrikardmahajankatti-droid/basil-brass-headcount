import { expect, test } from "@playwright/test";
import path from "node:path";
import { SAMPLE_FINAL_REPORT } from "../lib/sample-data";

const fixtures = path.resolve(__dirname, "..", "fixtures");
const shots = path.resolve(__dirname, "..", "screenshots");

test("upload, reply, close and final report", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("speed").selectOption("0");
  await page.setInputFiles("#file", path.join(fixtures, "sample.xlsx"));
  await expect(page.getByTestId("outbox")).toContainText("Subject: [EV-01] RSVP: Basil & Brass Diwali Dinner");
  await expect(page.locator('[data-testid="guests"] tbody tr')).toHaveCount(9);

  await page.getByTestId("reply-guest").selectOption("G001");
  await page.getByTestId("reply-text").fill("Yes, will bring my wife, she's vegan");
  await page.getByTestId("reply-send").click();
  await expect(page.getByTestId("parsed-intent")).toHaveText("attending");
  await expect(page.getByTestId("parsed-plus-ones")).toHaveText("1");

  await page.getByTestId("reply-guest").selectOption("G003");
  await page.getByTestId("reply-text").fill("maybe, let me check");
  await page.getByTestId("reply-send").click();
  await expect(page.getByTestId("outbox")).toContainText("Subject: [EV-01] Quick clarification: Basil & Brass Diwali Dinner");

  await page.getByTestId("advance-5").click();
  await expect(page.getByTestId("virtual-now")).toHaveText("5");
  await page.screenshot({ path: path.join(shots, "01-open.png"), fullPage: true });

  await page.getByTestId("jump-close").click();
  await expect(page.getByTestId("event-status")).toHaveText("CLOSED");
  await expect(page.getByTestId("final-report")).toContainText("G001 | ATTENDING | 2");
  await expect(page.getByTestId("final-report")).toContainText("Escalated VIPs (not counted): G004");
  await expect(page.getByTestId("outbox")).toContainText("Subject: [EV-01] Final headcount");
  await page.screenshot({ path: path.join(shots, "02-closed.png"), fullPage: true });
});

test("invalid file shows every error and only the host is emailed", async ({ page }) => {
  await page.goto("/");
  await page.setInputFiles('[data-testid="upload"]', path.join(fixtures, "invalid", "invalid-email.xlsx"));
  await expect(page.getByTestId("errors")).toContainText('invalid email "kabir.rao(at)example"');
  await expect(page.getByTestId("outbox")).toContainText("Subject: [EV-01] Input error: guest list not processed");
  await expect(page.getByTestId("outbox")).not.toContainText("RSVP:");
  await page.screenshot({ path: path.join(shots, "03-invalid.png"), fullPage: true });

  await page.setInputFiles("#file", path.join(fixtures, "invalid", "not-xlsx.csv"));
  await expect(page.getByTestId("errors")).toContainText("not an .xlsx");
});

test("Run demo script reaches the golden final report", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("speed").selectOption("300");
  await page.getByTestId("run-demo").click();
  await expect(page.getByTestId("demo-log")).toContainText("All scripted replies sent", { timeout: 60_000 });
  await expect(page.getByTestId("event-status")).toHaveText("CLOSED", { timeout: 60_000 });
  await expect(page.getByTestId("final-report")).toHaveText(SAMPLE_FINAL_REPORT);
  await expect(page.getByTestId("outbox")).toContainText("You are on the waitlist");
  await expect(page.getByTestId("outbox")).toContainText("Subject: [EV-01] ESCALATION [G004]");
  await page.screenshot({ path: path.join(shots, "04-demo-final.png"), fullPage: true });
});
