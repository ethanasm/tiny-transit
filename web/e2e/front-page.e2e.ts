// The website's front page, before it opens and after, and the pages it leads to. They are plain files;
// which one a visitor gets is tested in worker/test/billing.test.ts.
import { expect, test } from "@playwright/test";

for (const width of [320, 390, 600, 860, 1440]) test(`every public page fits ${width} wide, with its pictures`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  for (const name of ["closed", "open", "about", "support", "privacy", "terms"]) {
    await page.goto(`/${name}.html`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), name).toBeLessThanOrEqual(0);
    // The picture fills its box, so the hero has no hard edge.
    if (name === "closed" || name === "open") {
      const [box, map] = [await page.locator(".hero-map").boundingBox(), await page.locator(".hero-map img").boundingBox()];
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
  await expect(page.getByRole("heading", { name: "Opening soon on iPhone and web" })).toBeVisible();
  await expect(page.getByText("If you’ve been invited, sign in here.")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("$");
  await expect(page.locator('a[href*="demo"]')).toHaveCount(0);
});

test("once open, it offers the trial, the demo and the prices, or only a sign-in where nothing is sold", async ({ page }) => {
  await page.goto("/open.html");
  await expect(page.getByText("14 days free, then $1.99 a month or $19.99 a year.")).toBeVisible();
  await expect(page.getByText("Not sold on our website")).toBeHidden();
  await expect(page.getByRole("link", { name: "Look around the recorded demo" })).toHaveAttribute("href", "/?demo");
  await page.getByRole("link", { name: "Try it free" }).click();
  await expect(page.getByRole("link", { name: "Continue with Google" })).toBeInViewport();
  await page.evaluate(() => document.documentElement.toggleAttribute("data-unsold", true));
  await expect(page.getByText("Not sold on our website")).toBeVisible();
  await expect(page.getByText(/\$\d/).filter({ visible: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Try it free" })).toBeHidden();
  await expect(page.getByRole("link", { name: "Continue with Google" })).toBeVisible();
});
