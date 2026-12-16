import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { type MapManifest, unproject } from "@tms/shared";
import { expect, mapOnScreen, test } from "./page.ts";

const base = JSON.parse(readFileSync(new URL("../public/map/manifest.json", import.meta.url), "utf8")) as MapManifest;
const lidar = { ...base, levels: base.levels.map((l) => ({ ...l, path: l.path.replace("map/", "lidar/") })) };

test.use({ reducedMotion: "reduce" });

// Match the app's deadline for preparing a new style's tiles, masks and windows.
const switchTimeout = { timeout: 10_000 };

// Exercise two independent sets using the existing art and masks, with no
// windows in the second set. No alternate art is required by these tests.
async function secondStyle(page: Page) {
  const files = new Set<string>();
  await page.route("**/lidar/**", (route) => {
    const url = new URL(route.request().url());
    const file = url.pathname.slice("/lidar/".length);
    files.add(file);
    if (file === "manifest.json") return route.fulfill({ json: lidar });
    if (file === "windows.json") return route.fulfill({ json: { width: base.width, height: base.height, panes: [] } });
    return route.continue({ url: new URL("/map/" + file, url).href });
  });
  return files;
}

test("switches every layer at the live camera and keeps lighting independent across reload", async ({ page }) => {
  // Two page loads and switching both ways can leave less than two seconds
  // for Classic to repaint on a busy runner. Keep the per-switch deadline below.
  test.setTimeout(60_000);
  const files = await secondStyle(page);
  let releaseWindows!: () => void;
  const windowGate = new Promise<void>((resolve) => { releaseWindows = resolve; });
  await page.route("**/lidar/windows.json", async (route) => {
    await windowGate;
    await route.fallback();
  }, { times: 1 });
  await page.goto("/?fixture=1");
  const toggle = page.locator(".lighting-toggle");
  const camera = () => page.evaluate(() => {
    const h = (window as unknown as { __tinyTransit: { scale(): number; screenOf(p: object): object } }).__tinyTransit;
    return [h.scale(), h.screenOf({ lat: 37.7955, lon: -122.3937 })];
  });
  const lit = () => page.evaluate((point) => {
    const h = (window as unknown as { __tinyTransit: { screenOf(p: object): { x: number; y: number } } }).__tinyTransit;
    const canvas = document.querySelector<HTMLCanvasElement>("#map")!;
    const dpr = canvas.width / canvas.clientWidth;
    const { x, y } = h.screenOf(point);
    const rgb = canvas.getContext("2d")!.getImageData(Math.round(x * dpr), Math.round(y * dpr), 1, 1).data;
    return rgb[0]! > 190 && rgb[0]! > rgb[2]! + 35;
  }, unproject(base, { x: 10401, y: 23930 }));
  await toggle.click();
  await page.locator("#light-night").click();
  await expect.poll(lit).toBe(true);
  const before = await camera();
  await toggle.click();
  const waitingForWindows = page.waitForRequest("**/lidar/windows.json");
  try {
    await page.getByRole("button", { name: "LiDAR" }).click();
    await waitingForWindows;
    await expect(page.locator("#map-lighting [role=status]")).toContainText("Loading LiDAR");
    await expect(page.locator("#style-classic")).toHaveAttribute("aria-pressed", "true");
    expect(await page.evaluate(() => localStorage.getItem("mapStyle"))).toBeNull();
    expect(await lit()).toBe(true);
  } finally {
    releaseWindows();
  }
  await expect(page.locator("#style-lidar")).toHaveAttribute("aria-pressed", "true", switchTimeout);
  await expect.poll(lit).toBe(false);
  expect(await camera()).toEqual(before);
  for (const path of ["windows.json", "water.png", "occlusion.png"]) expect(files.has(path)).toBe(true);
  expect([...files].some((path) => path.endsWith(".jpg"))).toBe(true);
  await page.reload();
  await mapOnScreen(page);
  await toggle.click();
  await expect(page.locator("#style-lidar")).toHaveAttribute("aria-pressed", "true", switchTimeout);
  await expect(page.locator("#light-night")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(lit).toBe(false);
  const classic = page.locator("#style-classic");
  await classic.click();
  await expect(classic).toHaveAttribute("aria-pressed", "true", switchTimeout);
  await expect.poll(lit).toBe(true);
  await expect(page.locator("#light-night")).toHaveAttribute("aria-pressed", "true");
});

test("keeps Classic when the LiDAR window index fails and retries while still in Night", async ({ page }) => {
  await secondStyle(page);
  await page.addInitScript(() => { localStorage.mapLighting = "night"; });
  await page.route("**/lidar/windows.json", (route) => route.fulfill({ status: 503 }), { times: 1 });
  await page.goto("/?fixture=1");
  await page.locator(".lighting-toggle").click();
  const lidar = page.locator("#style-lidar");
  await lidar.click();
  await expect(page.locator("#map-lighting [role=status]")).toContainText("Still using Classic");
  await expect(page.locator("#style-classic")).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => localStorage.getItem("mapStyle"))).toBeNull();
  await lidar.click();
  await expect(lidar).toHaveAttribute("aria-pressed", "true", switchTimeout);
  await expect(page.locator("#light-night")).toHaveAttribute("aria-pressed", "true");
});

test("switches styles in Day while the nighttime window index is still loading", async ({ page }) => {
  await secondStyle(page);
  await page.addInitScript(() => { localStorage.mapLighting = "night"; });
  let releaseWindows!: () => void;
  const windowGate = new Promise<void>((resolve) => { releaseWindows = resolve; });
  await page.route("**/lidar/windows.json", async (route) => {
    await windowGate;
    await route.fallback();
  });
  await page.goto("/?fixture=1");
  const toggle = page.locator(".lighting-toggle");
  const lidar = page.locator("#style-lidar");
  const waitingForWindows = page.waitForRequest("**/lidar/windows.json");
  try {
    await toggle.click();
    await lidar.click();
    await waitingForWindows;
    await page.locator("#light-day").click();
    await toggle.click();
    await expect(lidar).toHaveAttribute("aria-pressed", "true", switchTimeout);
    await expect(page.locator("#light-day")).toHaveAttribute("aria-pressed", "true");
  } finally {
    releaseWindows();
  }
});

test("keeps the followed ride when loading, cancelling and retrying a style", async ({ page }) => {
  await secondStyle(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/lidar/occlusion.json", async (route) => {
    await gate;
    await route.fallback();
  }, { times: 1 });
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  await page.locator('.row[data-status="live"]').first().click();
  const id = await page.locator("body").getAttribute("data-highlight");
  await page.locator(".lighting-toggle").click();
  const waiting = page.waitForRequest("**/lidar/occlusion.json");
  await page.locator("#style-lidar").click();
  await waiting;
  await page.locator("#style-classic").click();
  release();
  await expect(page.locator("#style-classic")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#style-lidar").click();
  await expect(page.locator("#style-lidar")).toHaveAttribute("aria-pressed", "true", switchTimeout);
  await expect(page.getByRole("region", { name: "Your ride" })).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-highlight", id!);
});

test("keeps Classic on missing masks or mismatched LiDAR geometry", async ({ page }) => {
  await secondStyle(page);
  await page.route("**/lidar/occlusion.png", (route) => route.abort());
  await page.goto("/?fixture=1");
  await page.locator(".lighting-toggle").click();
  await page.locator("#style-lidar").click();
  await expect(page.locator("#map-lighting [role=status]")).toContainText("Still using Classic");
  await expect(page.locator("#style-classic")).toHaveAttribute("aria-pressed", "true");
  await page.route("**/lidar/manifest.json", (route) => route.fulfill({ json: { ...lidar, width: 1 } }));
  await page.evaluate(() => localStorage.setItem("mapStyle", "lidar"));
  await page.reload();
  await mapOnScreen(page);
  await page.locator(".lighting-toggle").click();
  await expect(page.locator("#style-lidar")).toBeDisabled();
  await expect(page.locator("#style-classic")).toHaveAttribute("aria-pressed", "true");
});

test("real LiDAR lights the Ferry Building at Pacific sunset, reload and override", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-14T23:00:00Z"));
  await page.addInitScript(() => { localStorage.mapStyle ??= "lidar"; });
  await page.goto("/?fixture=1");
  const selected = page.locator("#style-lidar");
  await expect(selected).toHaveAttribute("aria-pressed", "true");
  // Sample a window just east of the clock on the real LiDAR waterfront facade.
  const lit = () => page.evaluate((point) => {
    const map = (window as unknown as { __tinyTransit: { screenOf(p: object): { x: number; y: number } } }).__tinyTransit;
    const canvas = document.querySelector<HTMLCanvasElement>("#map")!;
    const dpr = canvas.width / canvas.clientWidth;
    const { x, y } = map.screenOf(point);
    const patch = canvas.getContext("2d")!.getImageData(Math.round(x * dpr) - 3, Math.round(y * dpr) - 3, 7, 7).data;
    let warm = 0;
    for (let i = 0; i < patch.length; i += 4) {
      if (patch[i]! > 170 && patch[i]! > patch[i + 2]! + 55) warm++;
    }
    return warm > 6;
  }, unproject(base, { x: 10440, y: 24278 }));
  await expect.poll(lit).toBe(false);
  await page.clock.setFixedTime(new Date("2026-12-15T01:00:00Z"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(lit).toBe(true);
  await page.reload();
  await mapOnScreen(page);
  await expect(selected).toHaveAttribute("aria-pressed", "true");
  await expect.poll(lit).toBe(true);
  await page.locator(".lighting-toggle").click();
  await page.locator("#light-day").click();
  await expect.poll(lit).toBe(false);
  await expect(selected).toHaveAttribute("aria-pressed", "true");
});
