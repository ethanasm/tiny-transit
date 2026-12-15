import { readFileSync } from "node:fs";
import { type MapManifest, unproject } from "@tms/shared";
import { expect, test } from "./page.ts";

const manifest = JSON.parse(readFileSync(new URL("../public/map/manifest.json", import.meta.url), "utf8")) as MapManifest;

test.use({ timezoneId: "Asia/Tokyo", reducedMotion: "reduce" });

test("Auto uses San Francisco time and overrides survive a reload without moving the camera", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-14T22:00:00Z"));
  await page.goto("/?fixture=1");
  const toggle = page.getByRole("button", { name: /^Map style and lighting/ });
  await expect(toggle).toHaveAccessibleName("Map style and lighting, Auto (day)");
  const camera = () => page.evaluate(() => {
    const h = (window as unknown as { __tinyTransit: { scale(): number; screenOf(p: object): object } }).__tinyTransit;
    return [h.scale(), h.screenOf({ lat: 37.7955, lon: -122.3937 })];
  });
  const before = await camera();
  await toggle.click();
  await expect(page.locator("#style-classic")).toBeFocused();
  await expect(page.locator("#style-lidar")).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(page.locator("#style-lidar")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("#light-auto")).toBeFocused();
  await page.locator("#light-night").click();
  await expect(toggle).toHaveAccessibleName("Map style and lighting, night");
  expect(await camera()).toEqual(before);
  await page.reload();
  await expect(toggle).toHaveAccessibleName("Map style and lighting, night");
  await toggle.click();
  await expect(page.locator("#light-night")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#light-day").click();
  await page.clock.setFixedTime(new Date("2026-12-15T04:00:00Z"));
  await page.reload();
  await expect(toggle).toHaveAccessibleName("Map style and lighting, day");
  await toggle.click();
  await page.locator("#light-auto").click();
  await expect(toggle).toHaveAccessibleName("Map style and lighting, Auto (night)");
});

test("switching and dismissing lighting leave the followed trip alone", async ({ page }) => {
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  await page.locator('.row[data-status="live"]').first().click();
  const ride = page.getByRole("region", { name: "Your ride" });
  await expect(ride).toBeVisible();
  const id = await page.locator("body").getAttribute("data-highlight");
  const toggle = page.locator(".lighting-toggle");
  await toggle.click();
  await page.locator("#light-night").click();
  await toggle.click();
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(ride).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-highlight", id!);
});

test("the open map lights the Ferry Building windows when returning after sunset", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-14T23:00:00Z"));
  await page.goto("/?fixture=1");
  const points = [10401, 10415, 10428, 10440].map((x) => unproject(manifest, { x, y: 23930 }));
  const lit = () => page.evaluate((points) => {
    const h = (window as unknown as { __tinyTransit: { screenOf(p: object): { x: number; y: number } } }).__tinyTransit;
    const canvas = document.querySelector<HTMLCanvasElement>("#map")!;
    const ctx = canvas.getContext("2d")!;
    const dpr = canvas.width / canvas.clientWidth;
    return points.filter((p) => {
      const { x, y } = h.screenOf(p);
      const rgb = ctx.getImageData(Math.round(x * dpr), Math.round(y * dpr), 1, 1).data;
      return rgb[0]! > 190 && rgb[0]! > rgb[2]! + 35;
    }).length;
  }, points);
  expect(await lit()).toBe(0);
  await page.route("**/map/windows.json", (route) => route.fulfill({ status: 503 }), { times: 1 });
  const failed = page.waitForResponse((r) => r.url().endsWith("/map/windows.json") && r.status() === 503);
  await page.clock.setFixedTime(new Date("2026-12-15T01:00:00Z"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await failed;
  const toggle = page.locator(".lighting-toggle");
  await toggle.click();
  await page.locator("#light-day").click();
  await toggle.click();
  await page.locator("#light-night").click();
  await expect.poll(lit).toBe(4);
});
