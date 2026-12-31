// The website's front page, before it opens and after, and the pages it leads to. They are plain files;
// which one a visitor gets is tested in worker/test/billing.test.ts.
import { expect, type Page, test } from "@playwright/test";

for (const width of [320, 390, 600, 860, 1440]) test(`every public page fits ${width} wide, with its pictures`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  for (const name of ["closed", "open", "about", "support", "privacy", "terms"]) {
    await page.goto(`/${name}.html`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), name).toBeLessThanOrEqual(0);
    // The picture fills its box, so the hero has no hard edge.
    if (name === "closed" || name === "open") {
      const [box, map] = [await page.locator(".map").boundingBox(), await page.locator(".map img").boundingBox()];
      expect(map!.x + map!.width, name).toBeGreaterThanOrEqual(box!.x + box!.width - 1);
    }
    for (const img of await page.locator("img").all()) {
      await img.scrollIntoViewIfNeeded();
      await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth), name).toBeGreaterThan(0);
    }
  }
});

test("before it opens, only an invited sign-in is offered, and no price", async ({ page }) => {
  await page.goto("/closed.html");
  await expect(page.getByRole("heading", { name: "See your train coming" })).toBeVisible();
  await expect(page.getByText("Every train and bus in San Francisco, live on one map. Invited? Sign in.")).toBeVisible();
  for (const name of ["Google", "Apple"]) await expect(page.getByRole("link", { name: `Continue with ${name}` })).toBeInViewport({ ratio: 1 });
  await expect(page.locator("body")).not.toContainText("$");
  await expect(page.locator('a[href*="demo"]')).toHaveCount(0);
});

test("once open, it offers the trial, the demo and the prices, or only a sign-in where nothing is sold", async ({ page }) => {
  await page.goto("/open.html");
  await expect(page.getByRole("heading", { name: "See your train coming" })).toBeVisible();
  await expect(page.getByText("Every train and bus in San Francisco, live on one map.")).toBeVisible();
  await expect(page.getByText("14 days free, then $1.99 a month or $19.99 a year.")).toBeVisible();
  await expect(page.getByText("Not sold on our website")).toBeHidden();
  await expect(page.getByRole("link", { name: "Look around first" })).toHaveAttribute("href", "/?demo");
  for (const name of ["Google", "Apple"]) await expect(page.getByRole("link", { name: `Continue with ${name}` })).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => document.documentElement.toggleAttribute("data-unsold", true));
  await expect(page.getByText("Not sold on our website")).toBeVisible();
  await expect(page.getByText(/\$\d/).filter({ visible: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Continue with Google" })).toBeVisible();
});

/** What the lights look like now, as one string. */
const lights = (page: Page) => page.locator(".map canvas").evaluate((c: HTMLCanvasElement) => c.toDataURL());

test("the lights move until they are paused", async ({ page }) => {
  await page.goto("/closed.html");
  await expect(page.locator(".map canvas.lit")).toBeVisible();
  const first = await lights(page);
  await expect.poll(() => lights(page)).not.toBe(first);
  await page.getByRole("button", { name: "Pause" }).click();
  const stopped = await lights(page);
  await page.waitForTimeout(400);
  expect(await lights(page)).toBe(stopped);
  await page.getByRole("button", { name: "Play" }).click();
  await expect.poll(() => lights(page)).not.toBe(stopped);
});

test("the lights are drawn but stay still for someone who asks for less motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/open.html");
  await expect(page.locator(".map canvas.lit")).toBeVisible();
  const first = await lights(page);
  await page.waitForTimeout(400);
  expect(await lights(page)).toBe(first);
  const lit = await page.locator(".map canvas").evaluate((c: HTMLCanvasElement) => c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data.some((v) => v > 0));
  expect(lit).toBe(true);
  await expect(page.locator(".pause")).toBeHidden();
});
