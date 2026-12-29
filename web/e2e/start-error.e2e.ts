import { expect, test } from "@playwright/test";

// A dropped connection while the page starts must leave a message and a way to retry, never a blank page.
for (const [what, path] of [
  ["the map description", "**/lidar/manifest.json"],
  ["a sprite", "**/sprites/lrv.svg"],
] as const) {
  test(`offers a retry when ${what} fails to load`, async ({ page }) => {
    await page.route(path, (route) => route.abort());
    await page.goto("/?fixture=1");
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("The map didn’t load");
    await page.unroute(path);
    await alert.getByRole("button", { name: "Try again" }).click();
    await expect(page.locator("#map")).toBeVisible();
    await expect(page.locator(".start-error")).toHaveCount(0);
  });
}
