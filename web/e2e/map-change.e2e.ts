import { type Page, expect, test } from "@playwright/test";
import { unproject } from "@tms/shared";
import { BODY, wideManifest } from "../src/test/wide-map.ts";
import { useWideMap } from "./wide-map.ts";

// A page that outlives a change of map art: left open in a tab, restored from the browser's
// back/forward cache, or served by an old service worker until the new one takes over. Its tiles
// would be the new art laid out by the old description, so it loads itself afresh instead. A page
// whose map has not changed is left alone.

interface Hook {
  screenOf(at: { lat: number; lon: number }): { x: number; y: number };
  lookAt(lat: number, lon: number, scale?: number): void;
}
// A spot on the west side of the wide map's body, half way up Market: drawn on the wide map, and
// well outside the narrower extent that replaces it.
const WEST = unproject(wideManifest, { x: BODY.x0 + 300, y: 12000 });
/** Turns the map to that spot and says where on screen it ends up: mid-screen only if the extent lets the map go there. */
const lookWest = (page: Page) =>
  page.evaluate((at) => {
    const h = (window as unknown as { __tinyTransit: Hook }).__tinyTransit;
    h.lookAt(at.lat, at.lon, 0.8);
    return h.screenOf(at).x;
  }, WEST);
const FILE = /\/lidar\/(manifest|extent|water|version)\.json$/;
/** The page has started: its map is on screen and the test hook is there. */
async function started(page: Page) {
  await expect(page.locator("#map")).toBeVisible();
  await page.waitForFunction(() => "__tinyTransit" in window);
}

/** Opens the page on the wide map and counts page loads and reads of the map's files from here on. */
async function open(page: Page) {
  const seen = { loads: 0, reads: 0 };
  await useWideMap(page);
  await page.goto("/?fixture=1");
  await started(page);
  page.on("load", () => seen.loads++);
  page.on("request", (r) => {
    if (FILE.test(r.url())) seen.reads++;
  });
  // Something only this load of the page has.
  await page.evaluate(() => ((window as unknown as { firstLoad: boolean }).firstLoad = true));
  return seen;
}
const isFirstLoad = (page: Page) => page.evaluate(() => (window as unknown as { firstLoad?: boolean }).firstLoad === true);
/** The art is replaced: the same manifest, a narrower drawn extent. */
const changeMap = (page: Page) => useWideMap(page, { extent: "spine" });
const shownAgain = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
const restored = (page: Page) => page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
const newWorker = (page: Page) => page.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event("controllerchange")));

test("a page left open while the map changes loads itself afresh when it is shown again, once", async ({ page }) => {
  const seen = await open(page);
  expect(Math.abs((await lookWest(page)) - 195)).toBeLessThan(5);
  await changeMap(page);
  await shownAgain(page);
  await expect.poll(() => seen.loads).toBe(1);
  await started(page);
  expect(await isFirstLoad(page)).toBe(false);
  // The new page is built from the new extent: the map no longer goes out to the west side.
  expect(await lookWest(page)).toBeLessThan(0);
  // And it is now up to date: checking again changes nothing.
  await page.evaluate(() => ((window as unknown as { firstLoad: boolean }).firstLoad = true));
  await restored(page);
  await page.waitForTimeout(500);
  expect(seen.loads).toBe(1);
  expect(await isFirstLoad(page)).toBe(true);
});

test("a page shown again with the same map is left alone; restored after a change moments later, it reloads", async ({ page }) => {
  const seen = await open(page);
  await shownAgain(page);
  await expect.poll(() => seen.reads).toBe(4); // it did look
  await page.waitForTimeout(300);
  expect(seen.loads).toBe(0);
  expect(await isFirstLoad(page)).toBe(true);
  // Shown again straight away: it looked a moment ago, and does not look again.
  await shownAgain(page);
  await page.waitForTimeout(300);
  expect(seen.reads).toBe(4);
  // Coming back from the back/forward cache is not spaced out like that.
  await changeMap(page);
  await restored(page);
  await expect.poll(() => seen.loads).toBe(1);
  expect(await isFirstLoad(page)).toBe(false);
});

test("a new service worker taking over reloads the page only if the map changed with it", async ({ page }) => {
  const seen = await open(page);
  // A first visit: the worker that takes over has the same map the page was built from.
  await newWorker(page);
  await expect.poll(() => seen.reads).toBe(4);
  await page.waitForTimeout(300);
  expect(seen.loads).toBe(0);
  // A returning visit after new art: the old worker served the old page, then the new one takes over.
  await changeMap(page);
  await newWorker(page);
  await expect.poll(() => seen.loads).toBe(1);
  expect(await isFirstLoad(page)).toBe(false);
  await started(page);
});

test("a repainted map with the same description reloads the page too", async ({ page }) => {
  // The build names the art in lidar/version.json; it changes when any file of the art does.
  await page.route("**/lidar/version.json", (r) => r.fulfill({ json: { art: "one" } }));
  const seen = await open(page);
  await shownAgain(page);
  await expect.poll(() => seen.reads).toBe(4);
  await page.waitForTimeout(300);
  expect(seen.loads).toBe(0);
  await page.route("**/lidar/version.json", (r) => r.fulfill({ json: { art: "two" } }));
  await restored(page);
  await expect.poll(() => seen.loads).toBe(1);
  expect(await isFirstLoad(page)).toBe(false);
});

test("a server in trouble when the page looks again is not a change of map", async ({ page }) => {
  const seen = await open(page);
  await page.route("**/lidar/extent.json", (r) => r.fulfill({ status: 503, body: "unavailable" }));
  await shownAgain(page);
  await expect.poll(() => seen.reads).toBe(4);
  await page.waitForTimeout(300);
  expect(seen.loads).toBe(0);
  // Nor is the page sent in place of the manifest: a reload now would find no map at all.
  await page.unroute("**/lidar/extent.json");
  await useWideMap(page);
  await page.route("**/lidar/manifest.json", (r) => r.fulfill({ body: "<!doctype html>", contentType: "text/html" }));
  await restored(page);
  await expect.poll(() => seen.reads).toBe(8);
  await page.waitForTimeout(300);
  expect(seen.loads).toBe(0);
  expect(await isFirstLoad(page)).toBe(true);
  // It did not count as having looked: back in order and changed, the next look reloads.
  await changeMap(page);
  await shownAgain(page);
  await expect.poll(() => seen.loads).toBe(1);
});
