import { expect, test } from "./page.ts";

const name = "How to read the map";

test("on touch screens the map key stays open for taps inside and closes on a second tap of i", async ({ page }) => {
  await page.goto("/?fixture=sample&from=powell");
  const button = page.getByRole("button", { name });
  const card = page.getByRole("dialog", { name });
  await button.tap();
  await card.getByText("Reading the map").tap();
  await expect(card).toBeVisible();
  await button.tap();
  await expect(card).toBeHidden();
  await expect(button).toHaveAttribute("aria-expanded", "false");
});

test.describe("desktop map key", () => {
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, reducedMotion: "reduce" });

  test("the key covers both zoom buttons until dismissed", async ({ page }) => {
    await page.goto("/?fixture=sample&from=powell");
    const button = page.getByRole("button", { name });
    const card = page.getByRole("dialog", { name });
    const zoomIn = page.getByRole("button", { name: "Zoom in" });
    const zoomOut = page.getByRole("button", { name: "Zoom out" });
    const scale = () => page.evaluate(() => (window as unknown as { __tinyTransit: { scale(): number } }).__tinyTransit.scale());
    const initial = await scale();
    await button.click();
    await expect(card).toBeVisible();
    for (const zoom of [zoomIn, zoomOut]) {
      const { x, y, width, height } = (await zoom.boundingBox())!;
      const centre = { x: x + width / 2, y: y + height / 2 };
      expect(await card.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), centre)).toBe(true);
      await page.mouse.click(centre.x, centre.y);
      await expect(card).toBeVisible();
      expect(await scale()).toBe(initial);
    }

    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await expect(button).toBeFocused();
    await button.click();
    await expect(card).toBeVisible();
    await zoomIn.focus();
    await expect(card).toBeHidden();

    await zoomIn.click();
    expect(await scale()).toBeGreaterThan(initial);
    await zoomOut.click();
    expect(await scale()).toBeCloseTo(initial);
  });
});
