import { expect, openMapMenu, test } from "./page.ts";

const name = "How to read the map";

test("the map key opens in the menu, by touch, and folds on a second tap", async ({ page }) => {
  await page.goto("/?fixture=sample&from=powell");
  const menu = await openMapMenu(page);
  const button = menu.getByRole("button", { name });
  const key = page.locator("#map-key");
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await button.tap();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  for (const row of ["Live", "Faded", "See-through", "Dashed outline"]) await expect(key.getByText(row, { exact: true })).toBeVisible();
  // A tap on the words doesn't close it.
  await key.getByText("Dashed outline").tap();
  await expect(key).toBeVisible();
  // The pictures follow the services that are on.
  await menu.getByRole("switch", { name: "BART" }).tap();
  await button.tap();
  await expect(key).toBeHidden();
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await button.tap();
  await expect(key.getByText("Dashed outline")).toHaveCount(0);
});

test.describe("with a mouse and keyboard", () => {
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, reducedMotion: "reduce" });

  test("the menu opens at its title, Escape gives the button its focus back, and the zoom buttons work beside it", async ({ page }) => {
    await page.goto("/?fixture=sample&from=powell");
    const opener = page.getByRole("button", { name: /^Map settings/ });
    const scale = () => page.evaluate(() => (window as unknown as { __tinyTransit: { scale(): number } }).__tinyTransit.scale());
    const initial = await scale();
    await opener.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("region", { name: "Map" }).or(page.getByRole("dialog", { name: "Map" }));
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("heading", { name: "Map" })).toBeFocused();
    await expect(page.locator(".sheet")).toBeHidden();

    await page.getByRole("button", { name: "Zoom in" }).click();
    expect(await scale()).toBeGreaterThan(initial);
    await page.getByRole("button", { name: "Zoom out" }).click();
    expect(await scale()).toBeCloseTo(initial);
    await expect(menu).toBeVisible();

    await menu.getByRole("button", { name }).focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#map-key")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(opener).toBeFocused();
    await expect(page.locator(".sheet")).toBeVisible();
  });
});
