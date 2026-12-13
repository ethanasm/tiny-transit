import { type Page, expect, test } from "@playwright/test";
import { useWideMap } from "./wide-map.ts";

// A first visit, before the service worker has any tiles: the art can take seconds to arrive. Until
// it does the map is not shown at all, so vehicles, station names and the track band never sit on
// an empty map, and the first map on screen is the opening view.

const TILE = /\/map\/z\d\/\d+_\d+\.jpg$/;

interface Hook {
  screenOf(at: { lat: number; lon: number }): { x: number; y: number };
  scale(): number;
  mapShown(): boolean;
}
const hook = <T>(page: Page, f: (h: Hook) => T) => page.evaluate(`(${f.toString()})(window.__tinyTransit)`) as Promise<T>;

test("on a slow first visit the map stays hidden until its art arrives, then comes up on the opening view", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await useWideMap(page);
  // Every tile held back until the test lets go. Added after the map's own routes, so it runs
  // first and then hands the request on to them.
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let asked = 0;
  await page.route(TILE, async (r) => {
    asked++;
    await held;
    await r.fallback();
  });
  await page.goto("/?fixture=1");
  // The rest of the page does not wait for the art: the sheet has the station's departures.
  await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero");
  await expect(page.locator("button.dep").first()).toBeVisible();
  await page.waitForTimeout(800); // the sheet settles, and many frames go by
  expect(asked).toBeGreaterThan(0);
  const map = page.locator("#map");
  await expect(map).toBeHidden();
  expect(await hook(page, (h) => h.mapShown())).toBe(false);
  // The camera is already on the opening view, behind the loading colour.
  const before = { at: await hook(page, (h) => h.screenOf({ lat: 37.7955, lon: -122.3937 })), scale: await hook(page, (h) => h.scale()) };

  release();
  await expect(map).toBeVisible();
  expect(await hook(page, (h) => h.mapShown())).toBe(true);
  // What comes up is that same view: the Ferry Building between the top bar and the sheet.
  const top = (await page.locator(".top").boundingBox())!;
  const sheet = (await page.locator(".sheet").boundingBox())!;
  const after = { at: await hook(page, (h) => h.screenOf({ lat: 37.7955, lon: -122.3937 })), scale: await hook(page, (h) => h.scale()) };
  expect(after.scale).toBeCloseTo(before.scale, 6);
  expect(Math.abs(after.at.x - before.at.x)).toBeLessThan(1);
  expect(Math.abs(after.at.y - before.at.y)).toBeLessThan(1);
  expect(after.at.y).toBeGreaterThan(top.y + top.height);
  expect(after.at.y).toBeLessThan(sheet.y);
  expect(errors).toEqual([]);
});

test("tiles that fail do not keep the map hidden", async ({ page }) => {
  await useWideMap(page);
  await page.route(TILE, (r) => r.fulfill({ status: 503, body: "unavailable" }));
  await page.goto("/?fixture=1");
  await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero");
  await expect(page.locator("#map")).toBeVisible();
});
