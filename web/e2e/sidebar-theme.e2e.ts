import { expect, test } from "./page.ts";

const afternoon = new Date("2026-12-14T22:00:00Z");
const evening = new Date("2026-12-15T04:00:00Z");
const navy = "rgb(16, 27, 51)";
const white = "rgb(255, 255, 255)";

test.use({ reducedMotion: "reduce" });

test("the side panel and planner follow sunset in Auto without recolouring route badges", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.clock.setFixedTime(afternoon);
  await page.goto("/?fixture=1");
  const sidebar = page.locator(".sheet");
  // The first departure can be replaced while map assets settle. Compare
  // the same recorded route in both themes and retry until the badge is styled.
  const badge = page.locator(".dep .ln").filter({ hasText: /^7$/ }).first();
  const lineColor = "rgb(0, 91, 149)";
  await expect(sidebar).toBeVisible();
  await expect(sidebar).toHaveCSS("background-color", white);
  await expect(badge).toHaveCSS("background-color", lineColor);

  await page.clock.setFixedTime(evening);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(sidebar).toHaveCSS("background-color", navy);
  // The rows have no ground of their own: their words turn light on the panel's.
  await expect(page.locator(".dep").first()).toHaveCSS("color", "rgb(244, 247, 255)");
  await expect(badge).toHaveCSS("background-color", lineColor);
  await page.locator(".where:visible").click();
  await expect(page.locator(".picker")).toHaveCSS("background-color", navy);
  await expect(page.locator(".pk-input").first()).toHaveCSS("color", "rgb(244, 247, 255)");
});

test("the phone sheet and controls respect the saved lighting override", async ({ page }) => {
  await page.clock.setFixedTime(afternoon);
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  const sheet = page.locator(".sheet");
  const toggle = page.locator(".float-menu");
  await expect(sheet).toHaveCSS("background-color", white);
  await toggle.click();
  await page.locator("#light-night").click();
  await expect(sheet).toHaveCSS("background-color", navy);
  await page.reload();
  await expect(sheet).toHaveCSS("background-color", navy);
  await toggle.click();
  await expect(page.locator("#map-menu")).toHaveCSS("background-color", navy);
  await expect(page.getByRole("heading", { name: "Map", exact: true })).toBeFocused();
  await expect(page.locator("#light-night")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#light-day").click();
  await expect(sheet).toHaveCSS("background-color", white);
});
