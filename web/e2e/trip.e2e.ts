import { expect, test } from "@playwright/test";

test("Powell to Embarcadero on a phone: options listed, an assigned option highlights nothing", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/?fixture=1");

  // No location permission in the test browser: the origin is chosen by hand.
  await page.getByRole("button", { name: "Choose places" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Powell", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Embarcadero", exact: true }).click();

  const rows = page.locator(".row");
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThanOrEqual(1);
  await expect(page.locator("h1")).toHaveText("Powell to Embarcadero");

  // A live option highlights its vehicle.
  await page.locator('.row[data-status="live"]').first().click();
  await expect(page.locator("body")).toHaveAttribute("data-highlight", /^muni:/);

  // An assigned option selects the row but highlights no vehicle, and nothing throws.
  await page.locator('.row[data-status="assigned"]').first().click();
  await expect(page.locator('.row[data-status="assigned"]').first()).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("body")).toHaveAttribute("data-highlight", "");
  await page.waitForTimeout(500);
  expect(errors).toEqual([]);
});
