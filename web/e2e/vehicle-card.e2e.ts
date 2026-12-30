import type { Page } from "@playwright/test";
import { expect, test } from "./page.ts";

/** Taps a vehicle where it is drawn right now. */
async function tapVehicle(page: Page, id: string): Promise<void> {
  const pt = await page.evaluate((vid) => (window as unknown as { __tinyTransit: { vehicleScreen(id: string): { x: number; y: number } | null } }).__tinyTransit.vehicleScreen(vid), id);
  expect(pt, `${id} is drawn`).not.toBeNull();
  await page.mouse.click(pt!.x, pt!.y);
}

test("tap a train for its card, ride it to a stop, tap the map to close it", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");

  // Follow the live N so it is on screen, then read which vehicle it is.
  const live = page.locator('.row[data-status="live"]').first();
  await live.click();
  await expect(page.locator("body")).toHaveAttribute("data-highlight", /^muni:/);
  await page.getByRole("button", { name: "All options" }).click(); // back to the list, still following
  const id = (await page.locator("body").getAttribute("data-highlight"))!;
  await page.waitForTimeout(1200); // let the follow bring it to the middle

  await tapVehicle(page, id);
  const card = page.getByRole("dialog", { name: /Judah/ });
  await expect(card).toBeVisible();
  await expect(card).toContainText("To Embarcadero");
  await expect(card).toContainText("Live · position");
  await expect(card).toContainText("Your ride");
  await expect(card.getByRole("button", { name: "Following" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".sheet")).toBeHidden();

  // Tap empty map: the card closes and the trip list comes back.
  await page.mouse.click(300, 200); // clear of the slider on the right edge
  await expect(card).toBeHidden();
  await expect(page.locator(".sheet")).toBeVisible();

  // Open it again and ride to Montgomery: the trip becomes Powell to Montgomery on this train.
  await tapVehicle(page, id);
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: /^Ride to Montgomery/ }).click();
  await expect(card).toBeHidden();
  const ride = page.getByRole("region", { name: "Your ride" });
  await expect(ride).toBeVisible();
  await expect(ride.locator(".fw-pip.alight")).toContainText("Montgomery");
  await expect(page).toHaveURL(/to=montgomery/);
  await page.getByRole("button", { name: "All options" }).click();
  await expect(page.locator(".sheet h1")).toHaveText(/ways? to Montgomery$/);
  await expect(page.locator('.row[aria-pressed="true"]')).toHaveCount(1);
  await expect(page.locator("body")).toHaveAttribute("data-highlight", id);

  // Escape closes it too.
  await tapVehicle(page, id);
  await expect(card).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();

  expect(errors).toEqual([]);
});

test("the card lists the trains either side and leads back to the one opened first", async ({ page }) => {
  await page.goto("/?fixture=1&from=powell&to=embarcadero");
  // Follow an N so it is on screen. The recording has four running each way.
  await page.locator('.row[data-status="live"]', { has: page.getByText("N", { exact: true }) }).first().click();
  const highlight = page.locator("body");
  await expect(highlight).toHaveAttribute("data-highlight", /^muni:/);
  await page.getByRole("button", { name: "All options" }).click();
  const first = (await highlight.getAttribute("data-highlight"))!;
  const card = page.getByRole("dialog", { name: /Judah/ });
  await expect(async () => {
    await tapVehicle(page, first);
    await expect(card).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 10_000 });
  const back = card.getByRole("button", { name: /^Back to the train you opened/ });
  const ahead = card.getByRole("button", { name: /^Vehicle \d ahead of it$/ });
  const behind = card.getByRole("button", { name: /^Vehicle \d behind it$/ });
  const count = await ahead.count();
  expect(count + await behind.count()).toBeGreaterThan(1);
  await expect(back).toHaveCount(0);

  const step = (await behind.count()) ? behind : ahead;
  await step.last().click();
  await expect(highlight).not.toHaveAttribute("data-highlight", first);
  await expect(back).toContainText(/\d (ahead|behind)$/);
  await back.click();
  await expect(highlight).toHaveAttribute("data-highlight", first);
  await expect(back).toHaveCount(0);
  await expect(ahead).toHaveCount(count);

  // A stop is found on the map with the card still open.
  await card.getByRole("button", { name: "All 11 stops on the map" }).click();
  await card.getByRole("list", { name: "Stops in travel order" }).getByRole("button", { name: "Powell" }).click();
  await expect(card.getByRole("button", { name: "Follow", exact: true })).toBeVisible();
});
