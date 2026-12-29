import { expect, test } from "@playwright/test";

// A dropped connection while the page starts must leave a message and a way to retry, never a blank page.
for (const [what, path] of [
  ["the map description", "**/lidar/manifest.json"],
  ["a sprite", "**/sprites/lrv.svg"],
  ["the page's script", "**/src/main.ts*"],
] as const) {
  test(`offers a retry when ${what} fails to load`, async ({ page }) => {
    await page.route(path, (route) => route.abort());
    await page.goto("/?fixture=1");
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("The map didn’t load");
    await expect(page.locator("#app")).toHaveAttribute("inert", "");
    await page.unroute(path);
    await alert.getByRole("button", { name: "Try again" }).click();
    await expect(page.locator("#map")).toBeVisible();
    await expect(page.locator("#failed")).toBeHidden();
  });
}

test("a blocked third-party script does not cover the map", async ({ page }) => {
  await page.goto("/?fixture=1");
  await expect(page.locator("#map")).toBeVisible();
  await page.evaluate(() => new Promise<void>((done) => {
    const s = document.createElement("script");
    s.src = "/cdn-cgi/challenge-platform/scripts/jsd/main.js";
    s.onload = s.onerror = () => done();
    document.head.append(s);
  }));
  await expect(page.locator("#failed")).toBeHidden();
});
