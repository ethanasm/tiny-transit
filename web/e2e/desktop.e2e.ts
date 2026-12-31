import { readFileSync } from "node:fs";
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
  const attrib = (await page.locator(".attrib").boundingBox())!;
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

test("desktop recent places: no scroll cue when chips fit, edge fade and step buttons when they overflow", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const places = [
    { name: "Oracle Park", detail: "Ballpark", x: 1030, y: 560 },
    { name: "9th Ave & Irving St", detail: "Inner Sunset", x: 430, y: 650 },
    { name: "555 Market St", detail: "Financial District", x: 980, y: 430 },
    { name: "Ferry Building", detail: "Embarcadero", x: 1045, y: 395 },
    { name: "California Academy of Sciences", detail: "Golden Gate Park", x: 410, y: 610 },
  ];
  const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
  await page.route("**/api/snapshot", (r) => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles*", (r) => r.fulfill({ json: { vehicles: [] } }));

  // Two recent places fit inside the 390 px panel: neither fade nor step button shows.
  await page.addInitScript((saved) => {
    if (!localStorage.getItem("tiny-transit:recent-places")) {
      localStorage.setItem("tiny-transit:recent-places", JSON.stringify(saved));
    }
  }, places.slice(0, 2));
  await page.goto("/?fixture=1&from=powell");
  const marketRecents = page.locator(".sheet .home-recents");
  await expect(marketRecents).toBeVisible();
  await expect(marketRecents).not.toHaveAttribute("data-can-prev");
  await expect(marketRecents).not.toHaveAttribute("data-can-next");
  await expect(marketRecents.getByRole("button", { name: "Scroll recent places right" })).toBeHidden();
  await expect(marketRecents.getByRole("button", { name: "Scroll recent places left" })).toBeHidden();

  // Three overflowing places on All SF show only the right cue and button (and none leaks from the inert Market sheet).
  await page.evaluate((saved) => localStorage.setItem("tiny-transit:recent-places", JSON.stringify(saved)), places);
  await page.goto("/");
  await expect(page.locator(".sf-status")).toBeHidden();
  const strip = page.locator(".sf-home .home-recents");
  const prev = strip.getByRole("button", { name: "Scroll recent places left" });
  const next = strip.getByRole("button", { name: "Scroll recent places right" });
  await expect(strip).toHaveAttribute("data-can-next", "");
  await expect(strip).not.toHaveAttribute("data-can-prev");
  await expect(next).toBeVisible();
  await expect(prev).toBeHidden();
  await expect(page.locator(".chip-strip-step:visible")).toHaveCount(1);

  // Tabbing to the covered third chip scrolls it clear of the fade and the button.
  await strip.getByRole("button", { name: "Go to Oracle Park" }).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(strip.getByRole("button", { name: "Go to 555 Market St" })).toBeFocused();
  await expect(next).toBeHidden();
  await strip.locator(".chip-strip-track").evaluate((el) => { el.scrollLeft = 0; });
  await expect(next).toBeVisible();

  // Clicking the right step reveals the third chip cleanly inside the card and flips the cue to the left edge.
  await next.click();
  await expect(strip).toHaveAttribute("data-can-prev", "");
  await expect(strip).not.toHaveAttribute("data-can-next");
  await expect(next).toBeHidden();
  await expect(prev).toBeVisible();
  const panelBox = (await page.locator(".sf-home").boundingBox())!;
  const thirdChip = (await strip.getByRole("button", { name: "Go to 555 Market St" }).boundingBox())!;
  expect(thirdChip.x + thirdChip.width).toBeLessThanOrEqual(panelBox.x + panelBox.width);

  // Clicking the left step returns to the start.
  await prev.click();
  await expect(strip).toHaveAttribute("data-can-next", "");
  await expect(strip).not.toHaveAttribute("data-can-prev");
  await expect(prev).toBeHidden();
  await expect(next).toBeVisible();

  // A last chip that shows whole, with only the strip's padding out of view, isn't covered.
  const track = strip.locator(".chip-strip-track");
  await track.evaluate((el) => {
    const last = el.lastElementChild as HTMLElement;
    const spare = last.offsetWidth - (el.scrollWidth - el.clientWidth) + 4;
    last.style.cssText = `box-sizing: border-box; overflow: hidden; flex: none; width: ${spare}px`;
    el.dispatchEvent(new Event("scroll"));
  });
  const spill = await track.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(spill).toBeGreaterThan(1); // it does scroll, by less than the 16 px of padding
  expect(spill).toBeLessThan(16);
  await expect(strip).not.toHaveAttribute("data-can-next");
  await expect(next).toBeHidden();

  // Five recent places in the search picker step through a middle state with both cues active.
  await page.locator(".sf-where:visible").click();
  const pkStrip = page.locator(".picker .pk-recents");
  const pkPrev = pkStrip.getByRole("button", { name: "Scroll recent places left" });
  const pkNext = pkStrip.getByRole("button", { name: "Scroll recent places right" });
  await expect(pkStrip).toHaveAttribute("data-can-next", "");
  await expect(pkPrev).toBeHidden();
  await expect(pkNext).toBeVisible();
  await pkNext.click();
  const pkTrack = pkStrip.locator(".chip-strip-track");
  const settle = () => pkTrack.evaluate((el) => new Promise<number>((resolve) => {
    let last = el.scrollLeft;
    let same = 0;
    const tick = () => {
      if (Math.abs(el.scrollLeft - last) < 0.5) same++;
      else { last = el.scrollLeft; same = 0; }
      if (same >= 5) resolve(el.scrollLeft);
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
  await settle();
  await expect(pkStrip).toHaveAttribute("data-can-prev", "");
  await expect(pkStrip).toHaveAttribute("data-can-next", "");
  await expect(pkPrev).toBeVisible();
  await expect(pkNext).toBeVisible();
  for (let i = 0; i < 4 && (await pkNext.isEnabled()); i++) {
    await pkNext.click();
    await settle();
  }
  await expect(pkStrip).toHaveAttribute("data-can-prev", "");
  await expect(pkStrip).not.toHaveAttribute("data-can-next");
  await expect(pkNext).toBeHidden();
  const pickerBox = (await page.locator(".picker").boundingBox())!;
  const lastChip = (await pkStrip.getByRole("button", { name: "Recent: California Academy of Sciences" }).boundingBox())!;
  expect(lastChip.x + lastChip.width).toBeLessThanOrEqual(pickerBox.x + pickerBox.width);
  expect(errors).toEqual([]);
});
