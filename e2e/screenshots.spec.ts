/** README screenshots of the redesigned page at desktop (1440) and phone (390) widths. */
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";

const fixtures = path.resolve(__dirname, "..", "fixtures");
const shots = path.resolve(__dirname, "..", "screenshots");
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

for (const vp of [
  { name: "1440", width: 1440, height: 1000 },
  { name: "390", width: 390, height: 844 },
]) {
  test.describe(`screenshots ${vp.name}px`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test("empty, drag-over, sample loaded, drawer, closed", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/");
      await expect(page.getByText("Start an event")).toBeVisible();
      await page.screenshot({ path: path.join(shots, `ui-${vp.name}-1-empty.png`), fullPage: true });

      const b64 = readFileSync(path.join(fixtures, "sample.xlsx")).toString("base64");
      const dt = await page.evaluateHandle(
        ({ b64, type }) => {
          const t = new DataTransfer();
          t.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "sample.xlsx", { type }));
          return t;
        },
        { b64, type: XLSX },
      );
      await page.dispatchEvent('[data-testid="dropzone"]', "dragenter", { dataTransfer: dt });
      await expect(page.getByTestId("dropzone")).toContainText("Drop to upload");
      await page.getByTestId("dropzone").screenshot({ path: path.join(shots, `ui-${vp.name}-2-drag-over.png`) });
      await page.dispatchEvent('[data-testid="dropzone"]', "dragleave", { dataTransfer: dt });

      await page.getByTestId("speed").selectOption("0");
      await page.setInputFiles("#file", path.join(fixtures, "sample.xlsx"));
      await expect(page.locator('[data-testid="guests"] tbody tr')).toHaveCount(9);
      for (const [g, text] of [
        ["G001", "Yes, will bring my wife, she's vegan"],
        ["G003", "maybe, let me check"],
        ["G002", "Sorry, can't make it"],
      ]) {
        await page.getByTestId("reply-guest").selectOption(g);
        await page.getByTestId("reply-text").fill(text);
        await page.getByTestId("reply-send").click();
        await expect(page.getByTestId("reply-result")).toContainText(g);
      }
      await page.screenshot({ path: path.join(shots, `ui-${vp.name}-3-loaded.png`), fullPage: true });

      await page.getByTestId("guest-G003").click();
      await expect(page.getByTestId("sidebar")).toBeVisible();
      await page.waitForTimeout(300); // let the drawer paint before capturing
      await page.screenshot({ path: path.join(shots, `ui-${vp.name}-4-drawer.png`) });
      await page.keyboard.press("Escape");

      await page.getByTestId("jump-close").click();
      await expect(page.getByTestId("event-status")).toHaveText("CLOSED");
      await page.screenshot({ path: path.join(shots, `ui-${vp.name}-5-closed.png`), fullPage: true });
    });
  });
}
