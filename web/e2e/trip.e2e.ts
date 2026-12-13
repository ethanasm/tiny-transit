import { expect, test } from "@playwright/test";

test("Powell to Embarcadero on a phone: options listed, an assigned option highlights nothing", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // The hand-placed sample has one option of each status, so every branch below is reachable.
  await page.goto("/?fixture=sample");

  // No location permission in the test browser: the start comes from the map, changed by hand here.
  await page.getByRole("button", { name: /^Where to\? Leaving from / }).click();
  await page.getByRole("dialog").getByRole("textbox", { name: "From" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Powell", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Embarcadero", exact: true }).click();

  const rows = page.locator(".row");
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThanOrEqual(1);
  await expect(page.locator(".sheet h1")).toHaveText(/^\d+ ways? to Embarcadero$/);

  // A live option opens the following view and highlights its vehicle.
  await page.locator('.row[data-status="live"]').first().click();
  await expect(page.getByRole("region", { name: "Your ride" })).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-highlight", /^muni:/);
  await page.getByRole("button", { name: "All options" }).click();

  // An assigned option is followed too, with no vehicle to highlight, and nothing throws.
  await page.locator('.row[data-status="assigned"]').first().click();
  await expect(page.getByRole("region", { name: "Your ride" })).toContainText("Scheduled · not on its way yet");
  await expect(page.locator("body")).toHaveAttribute("data-highlight", "");
  await page.getByRole("button", { name: "All options" }).click();
  await expect(page.locator('.row[data-status="assigned"]').first()).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(500);
  expect(errors).toEqual([]);
});

test("Powell to Embarcadero on recorded real data: options listed, a live option highlights its vehicle", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/?fixture=1");
  await page.getByRole("button", { name: /^Where to\? Leaving from / }).click();
  await page.getByRole("dialog").getByRole("textbox", { name: "From" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Powell", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Embarcadero", exact: true }).click();
  await expect(page.locator(".row").first()).toBeVisible();
  const live = page.locator('.row[data-status="live"]');
  expect(await live.count()).toBeGreaterThanOrEqual(1);
  // A live vehicle reports a position, even when it is off the drawn map.
  await expect(live.first()).not.toContainText("Not reporting a position");
  await live.first().click();
  await expect(page.locator("body")).toHaveAttribute("data-highlight", /^muni:/);
  await page.waitForTimeout(500);
  expect(errors).toEqual([]);
});
