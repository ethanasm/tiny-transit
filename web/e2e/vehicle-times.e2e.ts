// The selected vehicle, its neighbors and the full line share one feed.
import { expect, test } from "@playwright/test";
import { frame, open } from "./home-page";

test("following the N keeps its place but loses live times and gaps until Muni answers again", async ({ page }) => {
  await open(page, { rows: false });
  await page.locator("#h-find").click();
  await page.locator("#h-query").fill("N");
  await page.locator("#h-l-N").click();
  await page.locator("#h-follow").click();
  await page.locator("#h-all").click();

  const panel = page.locator(".h-panel"), vanNess = panel.locator(".h-call").first();
  const behind = panel.locator('[id="h-b-muni:2124"]'), others = panel.locator('[id^="h-b-"], .h-train button');
  const expanded = panel.locator(".h-line li:not(.h-train) button").filter({ hasText: "Van Ness" }).last();
  await expect(vanNess).toContainText("Van Ness");
  await expect(panel.locator(".h-line strong").first()).toBeAttached();
  await expect(behind).toContainText("Expected 9 min behind");

  let stale = { muni: false, bart: false };
  await page.route("**/api/sf-vehicles?buses=1", (r) => r.fulfill({
    json: { vehicles: frame.changed, upcoming: frame.upcoming, stale },
  }));
  const refresh = async (muni: boolean, bart: boolean) => {
    stale = { muni, bart };
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  };
  await refresh(true, false);
  await expect(vanNess).toContainText("Last prediction");
  await expect(expanded).toHaveAccessibleName(/Last prediction/);
  const montgomery = panel.locator(".h-call", { hasText: "Montgomery" });
  await expect(montgomery).toHaveAccessibleName(/Find Montgomery on the map, Last prediction/);
  await expect(panel).not.toContainText("Tap one to ride there");
  await expect(panel.locator(".h-call strong, .h-line strong")).toHaveCount(0);
  await expect(behind).toContainText("Behind");
  await expect(panel.locator(".h-train button").first()).toBeAttached();
  for (const label of await others.evaluateAll((buttons) => buttons.map((b) => b.getAttribute("aria-label"))))
    expect(label).toMatch(/, (Ahead|Behind)\. Open it$/);
  await expect(panel.locator("#h-stop-follow")).toBeVisible();

  // Same positions, same predictions. A stale BART feed leaves Muni alone.
  await refresh(false, true);
  await expect(behind).toContainText("Expected 9 min behind");
  await expect(expanded.locator("strong")).toBeAttached();
  await expect(montgomery).toHaveAccessibleName(/Ride to Montgomery/);
  await expect(vanNess.locator("strong")).toBeAttached();
  await expect(panel.locator("#h-own")).toBeAttached();
  await expect(panel.locator("#h-stop-follow")).toBeVisible();

  // A stale clock can locate the stop, but must never open a trip based on the old fix.
  await refresh(true, false);
  await expect(montgomery).toHaveAccessibleName(/Find Montgomery/);
  await montgomery.click();
  await expect(panel.locator(".h-identity")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start trip" })).toHaveCount(0);
  await refresh(false, false);
  await expect(montgomery).toHaveAccessibleName(/Ride to Montgomery/);
  await montgomery.click();
  await expect(page.getByRole("button", { name: "Start trip" })).toBeVisible();
});
