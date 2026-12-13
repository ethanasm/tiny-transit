import type { Page } from "@playwright/test";
import { expect, test } from "./page.ts";

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

async function vehicleAt(page: Page, id: string): Promise<{ x: number; y: number }> {
  const pt = await page.evaluate((vid) => (window as unknown as { __tinyTransit: { vehicleScreen(id: string): { x: number; y: number } | null } }).__tinyTransit.vehicleScreen(vid), id);
  expect(pt, `${id} is drawn`).not.toBeNull();
  return pt!;
}

test("wide screens: the planner in a side panel, the map beside it, a vehicle's card as a popover", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");

  // The panel holds the top bar and the results; the map starts where it ends.
  const side = (await page.locator(".side").boundingBox())!;
  expect(side.x).toBe(0);
  expect(side.width).toBe(400);
  const map = (await page.locator("#map").boundingBox())!;
  expect(map.x).toBe(400);
  expect(map.width).toBe(1040);
  const sheet = (await page.locator(".sheet").boundingBox())!;
  expect(sheet.x + sheet.width).toBeLessThanOrEqual(400);
  expect(sheet.height).toBeGreaterThan(600); // the whole panel, no snaps
  await expect(page.locator(".sheet .grab-btn")).toBeHidden();
  // The credits sit at the panel's foot, under the results.
  await expect(page.getByRole("link", { name: "Powered by 511.org" })).toBeVisible();
  const attrib = (await page.locator(".attrib-line").boundingBox())!;
  expect(attrib.x + attrib.width).toBeLessThanOrEqual(400);
  expect(attrib.y).toBeGreaterThanOrEqual(sheet.y + sheet.height);

  // Follow a live option: the following view stays in the panel.
  await page.locator('.row[data-status="live"]').first().click();
  const ride = page.getByRole("region", { name: "Your ride" });
  await expect(ride).toBeVisible();
  expect((await ride.boundingBox())!.x).toBe(0);
  const id = (await page.locator("body").getAttribute("data-highlight"))!;
  await page.waitForTimeout(1200); // let the follow bring it to the middle

  // Tap the vehicle: its card opens beside it, pointing at it, and the panel stays.
  const v = await vehicleAt(page, id);
  await page.mouse.click(v.x, v.y);
  const card = page.getByRole("dialog", { name: /Judah/ });
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-side", /^(left|right)$/);
  await expect.poll(async () => Math.round((await card.boundingBox())!.width)).toBe(360); // once it has popped in
  const box = (await card.boundingBox())!;
  expect(box.x).toBeGreaterThan(400);
  const now = await vehicleAt(page, id);
  expect(Math.min(Math.abs(box.x - now.x), Math.abs(box.x + box.width - now.x))).toBeLessThan(60);
  expect(now.y).toBeGreaterThan(box.y);
  expect(now.y).toBeLessThan(box.y + box.height);
  await expect(ride).toBeVisible();

  // Escape closes the card; the planner is still there.
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(ride).toBeVisible();
  expect(errors).toEqual([]);
});
