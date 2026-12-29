import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { type MapManifest, unproject } from "@tms/shared";
import { expect, mapOnScreen, test } from "./page.ts";

const manifest = JSON.parse(readFileSync(new URL("../public/lidar/manifest.json", import.meta.url), "utf8")) as MapManifest;

/**
 * One of the two closest lit ground-floor windows on the Ferry Building's bay side. The map's
 * renderer decides which windows light up, so read them from what it shipped.
 */
function ferryWindow(): { x: number; y: number } {
  const file = JSON.parse(readFileSync(new URL("../public/lidar/windows.json", import.meta.url), "utf8")) as { panes: number[][] };
  const row = file.panes
    .filter(([x, y, w]) => x! > 9850 && x! < 10650 && y! > 24230 && y! < 24360 && w! >= 12)
    .sort((a, b) => a[0]! - b[0]!);
  let best = row[0]!;
  let gap = Infinity;
  for (let i = 1; i < row.length; i++) {
    if (row[i]![0]! - row[i - 1]![0]! >= gap) continue;
    gap = row[i]![0]! - row[i - 1]![0]!;
    best = row[i]!;
  }
  if (gap > 25) throw new Error("No two adjacent Ferry Building windows are lit");
  return { x: best[0]!, y: best[1]! };
}

function ferryWindowLit(page: Page) {
  // Sample the adjacent ground-floor windows. At corridor scale an upper
  // pane spans only one device pixel and its edges are antialiased.
  return page.evaluate((point) => {
    const map = (window as unknown as { __tinyTransit: { screenOf(p: object): { x: number; y: number } } }).__tinyTransit;
    const canvas = document.querySelector<HTMLCanvasElement>("#map")!;
    const dpr = canvas.width / canvas.clientWidth;
    const { x, y } = map.screenOf(point);
    const patch = canvas.getContext("2d")!.getImageData(Math.round(x * dpr) - 5, Math.round(y * dpr) - 5, 10, 10).data;
    let warm = 0;
    for (let i = 0; i < patch.length; i += 4) {
      if (patch[i]! > 170 && patch[i]! > patch[i + 2]! + 55) warm++;
    }
    return warm > 6;
  }, unproject(manifest, ferryWindow()));
}

test.use({ timezoneId: "Asia/Tokyo", reducedMotion: "reduce" });

test("Auto uses San Francisco time and overrides survive a reload without moving the camera", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-14T22:00:00Z"));
  await page.goto("/?fixture=1");
  const toggle = page.getByRole("button", { name: /^Map settings/ });
  await expect(toggle).toHaveAccessibleName("Map settings, lighting Auto (day)");
  const camera = () => page.evaluate(() => {
    const h = (window as unknown as { __tinyTransit: { scale(): number; screenOf(p: object): object } }).__tinyTransit;
    return [h.scale(), h.screenOf({ lat: 37.7955, lon: -122.3937 })];
  });
  const before = await camera();
  await toggle.click();
  await expect(page.getByRole("button", { name: "Muni vehicle types" })).toBeFocused();
  await expect(page.locator("#light-auto")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#light-night").click();
  await expect(toggle).toHaveAccessibleName("Map settings, lighting night");
  expect(await camera()).toEqual(before);
  await page.reload();
  await expect(toggle).toHaveAccessibleName("Map settings, lighting night");
  await toggle.click();
  await expect(page.locator("#light-night")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#light-day").click();
  await page.clock.setFixedTime(new Date("2026-12-15T04:00:00Z"));
  await page.reload();
  await expect(toggle).toHaveAccessibleName("Map settings, lighting day");
  await toggle.click();
  await page.locator("#light-auto").click();
  await expect(toggle).toHaveAccessibleName("Map settings, lighting Auto (night)");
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
  const lit = () => ferryWindowLit(page);
  await expect.poll(lit).toBe(false);
  await page.route("**/lidar/windows.json", (route) => route.fulfill({ status: 503 }), { times: 1 });
  const failed = page.waitForResponse((r) => r.url().endsWith("/lidar/windows.json") && r.status() === 503);
  await page.clock.setFixedTime(new Date("2026-12-15T01:00:00Z"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await failed;
  const toggle = page.locator(".lighting-toggle");
  await toggle.click();
  await page.locator("#light-day").click();
  await toggle.click();
  await page.locator("#light-night").click();
  await expect.poll(lit).toBe(true);
});

test("real LiDAR lights the Ferry Building at Pacific sunset, reload and override", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-14T23:00:00Z"));
  await page.goto("/?fixture=1");
  const lit = () => ferryWindowLit(page);
  await expect.poll(lit).toBe(false);
  await page.clock.setFixedTime(new Date("2026-12-15T01:00:00Z"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(lit).toBe(true);
  await page.reload();
  await mapOnScreen(page);
  await expect.poll(lit).toBe(true);
  await page.locator(".lighting-toggle").click();
  await page.locator("#light-day").click();
  await expect.poll(lit).toBe(false);
});
