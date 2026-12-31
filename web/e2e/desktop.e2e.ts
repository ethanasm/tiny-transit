import type { Page } from "@playwright/test";
import { expect, test } from "./page.ts";

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

async function vehicleAt(page: Page, id: string): Promise<{ x: number; y: number }> {
  const pt = await page.evaluate((vid) => (window as unknown as { __tinyTransit: { vehicleScreen(id: string): { x: number; y: number } | null } }).__tinyTransit.vehicleScreen(vid), id);
  expect(pt, `${id} is drawn`).not.toBeNull();
  return pt!;
}

test("wide screens: the planner in a panel at the left, the map under it, a vehicle's card as a popover", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");

  // The map fills the window; the panel stands on it, with the trip and the results.
  const map = (await page.locator("#map").boundingBox())!;
  expect(map).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
  const sheet = (await page.locator(".sheet").boundingBox())!;
  const panel = sheet.x + sheet.width;
  expect(sheet.x).toBe(16);
  expect(sheet.width).toBe(390);
  expect(sheet.y).toBe(16);
  expect(sheet.y + sheet.height).toBeLessThanOrEqual(884);
  await expect(page.locator(".sheet .top")).toBeVisible();
  // As tall as its contents, no snaps: every way to go is in view.
  await expect(page.locator(".sheet .panel-grab")).toBeHidden();
  await expect(page.locator(".sheet .row").last()).toBeInViewport({ ratio: 1 });
  // The credit is over the map, beside the panel.
  await expect(page.getByRole("link", { name: "Powered by 511.org" })).toBeVisible();
  const attrib = (await page.locator(".attrib-511").boundingBox())!;
  expect(attrib.x).toBeGreaterThan(panel);
  expect(attrib.y + attrib.height).toBeLessThanOrEqual(900);

  // Follow a live option: the following view stays in the panel.
  await page.locator('.row[data-status="live"]').first().click();
  const ride = page.getByRole("region", { name: "Your ride" });
  await expect(ride).toBeVisible();
  expect((await ride.boundingBox())!.x).toBe(16);
  const id = (await page.locator("body").getAttribute("data-highlight"))!;
  await page.waitForTimeout(1200); // let the follow bring it to the middle

  // Tap the vehicle: its card opens beside it, pointing at it, and the panel stays.
  const v = await vehicleAt(page, id);
  await page.mouse.click(v.x, v.y);
  const card = page.getByRole("dialog", { name: /Judah/ });
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-side", /^(left|right)$/);
  await expect.poll(async () => Math.round((await card.boundingBox())!.width)).toBe(340); // once it has popped in
  const box = (await card.boundingBox())!;
  expect(box.x).toBeGreaterThan(panel);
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
