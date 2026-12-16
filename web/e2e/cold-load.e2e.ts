import { type Page, expect, test } from "@playwright/test";
import { chooseLevel } from "../src/map/tiles.ts";
import { SHOW_BY_MS } from "../src/map/view.ts";
import { wideManifest } from "../src/test/wide-map.ts";
import { png, useWideMap } from "./wide-map.ts";

// A first visit, before the service worker has any tiles: the art can take seconds to arrive. Until
// it does the map is not shown at all, so vehicles, station names and the track band never sit on
// an empty map, and the first map on screen is the opening view.

const TILE = /\/lidar\/z\d\/\d+_\d+\.jpg$/;

interface Hook {
  screenOf(at: { lat: number; lon: number }): { x: number; y: number };
  scale(): number;
  mapShown(): boolean;
}
const hook = <T>(page: Page, f: (h: Hook) => T) => page.evaluate(`(${f.toString()})(window.__tinyTransit)`) as Promise<T>;

/**
 * Follows the page's tile requests. The function it returns waits until every tile asked for has
 * been answered and ten more frames have gone by, so the tiles are decoded and the map has had
 * every chance to show itself.
 */
function followTiles(page: Page): () => Promise<void> {
  let asked = 0;
  let answered = 0;
  page.on("request", (r) => {
    if (TILE.test(r.url())) asked++;
  });
  const over = (r: { url(): string }) => {
    if (TILE.test(r.url())) answered++;
  };
  page.on("requestfinished", over);
  page.on("requestfailed", over);
  return async () => {
    await expect.poll(() => asked > 0 && answered === asked).toBe(true);
    await page.evaluate(
      () =>
        new Promise<void>((done) => {
          let n = 0;
          const frame = () => (++n < 10 ? requestAnimationFrame(frame) : done());
          requestAnimationFrame(frame);
        }),
    );
  };
}

const FERRY = { lat: 37.7955, lon: -122.3937 };
const FOG = [234, 238, 243]; // what the canvas holds where no tile is drawn
interface FirstShown {
  scale: number;
  at: { x: number; y: number };
  /** The canvas pixel on the Ferry Building in that frame. */
  rgb: number[];
}
/**
 * Records the frame in which the map is first shown, from inside the page: the view and what is
 * drawn. The canvas's style changes inside the frame's draw, and the observer runs as soon as that
 * draw returns, before the next frame can move anything.
 */
async function watchFirstShown(page: Page, point = FERRY): Promise<() => Promise<FirstShown | null>> {
  await page.addInitScript((ferry) => {
    addEventListener("DOMContentLoaded", () => {
      const canvas = document.getElementById("map") as HTMLCanvasElement;
      const w = window as unknown as { firstShown?: unknown; __tinyTransit?: { screenOf(at: unknown): { x: number; y: number }; scale(): number } };
      new MutationObserver(() => {
        if (w.firstShown || canvas.style.visibility === "hidden" || !w.__tinyTransit) return;
        const at = w.__tinyTransit.screenOf(ferry);
        const dpr = canvas.width / canvas.clientWidth;
        const rgb = Array.from(canvas.getContext("2d")!.getImageData(Math.round((at.x - canvas.offsetLeft) * dpr), Math.round((at.y - canvas.offsetTop) * dpr), 1, 1).data.slice(0, 3));
        w.firstShown = { scale: w.__tinyTransit.scale(), at, rgb };
      }).observe(canvas, { attributes: true, attributeFilter: ["style"] });
    });
  }, point);
  return () => page.evaluate(() => (window as unknown as { firstShown?: FirstShown }).firstShown ?? null);
}

// Two points on the band, where it crosses the Ferry Building and where it runs up Market.
// Use flat grey tiles and an empty height mask so only the waterfront fade can dim the crossing.
const CROSSING = { lat: 37.79509658, lon: -122.3934427 };
const MARKET = { lat: 37.79462949, lon: -122.3945267 };

async function checkTunnelOpening(page: Page, fail = false, night = false) {
  // The grey-tile reference must use a known palette regardless of Pacific time.
  await page.addInitScript((mode) => localStorage.setItem("mapLighting", mode), night ? "night" : "day");
  await useWideMap(page);
  const tile = png(512, 512, 1, new Uint8Array(512 * 512).fill(200));
  await page.route(TILE, (r) => r.fulfill({ body: tile, contentType: "image/png" }));
  const firstShown = await watchFirstShown(page, CROSSING);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/lidar/occlusion.png", async (r) => {
    await held;
    if (fail) return r.abort();
    await r.fulfill({ body: png(1, 1, 1, new Uint8Array(1)), contentType: "image/png" });
  });
  await page.goto("/?fixture=1");
  await expect(page.locator("#map")).toBeVisible();
  const expected = night ? [68, 89, 143] : [200, 200, 200];
  expect((await firstShown())?.rgb).toEqual(expected);
  release();

  const red = (point: typeof CROSSING) =>
    page.evaluate((at) => {
      const canvas = document.getElementById("map") as HTMLCanvasElement;
      const p = (window as unknown as { __tinyTransit: Hook }).__tinyTransit.screenOf(at);
      const dpr = canvas.width / canvas.clientWidth;
      return canvas.getContext("2d")!.getImageData(Math.round((p.x - canvas.offsetLeft) * dpr), Math.round((p.y - canvas.offsetTop) * dpr), 1, 1).data[0]!;
    }, point);
  // The tunnel must actually appear, subdued across the roof and dark on Market unless the mask failed.
  if (night) {
    // The rails are lighter than the blue tile. Market must change but the roof should barely move.
    await expect.poll(() => red(MARKET)).toBeGreaterThan(76);
    expect(Math.abs((await red(CROSSING)) - 68)).toBeLessThan(7);
    return;
  }
  await expect.poll(() => red(CROSSING)).toBeLessThan(198);
  expect(await red(CROSSING)).toBeGreaterThan(165);
  if (fail) expect(await red(MARKET)).toBeGreaterThan(155);
  else expect(await red(MARKET)).toBeLessThan(155);
}

test("a late mask never puts a dark tunnel over the Ferry Building", ({ page }) => checkTunnelOpening(page));
test("a late mask keeps the Ferry Building clear at night", ({ page }) => checkTunnelOpening(page, false, true));
test("a failed mask leaves a subdued tunnel", ({ page }) => checkTunnelOpening(page, true));

test("on a slow first visit the map stays hidden until its art arrives, then comes up on the opening view", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await useWideMap(page);
  const firstShown = await watchFirstShown(page);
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
  // The very first frame shown already had the art in it, and was that view: nothing moved after.
  const first = (await firstShown())!;
  expect(first.rgb).not.toEqual(FOG);
  expect(first.rgb).not.toEqual([40, 60, 96]); // Bare night fog, #283c60.
  expect(first.scale).toBeCloseTo(after.scale, 6);
  expect(Math.abs(first.at.x - after.at.x)).toBeLessThan(1);
  expect(Math.abs(first.at.y - after.at.y)).toBeLessThan(1);
  await page.waitForTimeout(600);
  const settled = await hook(page, (h) => h.screenOf({ lat: 37.7955, lon: -122.3937 }));
  expect(Math.abs(settled.y - first.at.y)).toBeLessThan(1);
  expect(errors).toEqual([]);
});

test("when the first data comes after the art, the first map shown is already fitted round the sheet", async ({ page }) => {
  await useWideMap(page);
  const firstShown = await watchFirstShown(page);
  // The page asks for data only while it is in front. Told it is not, it starts, loads its art and
  // waits; told it is, the data comes, the sheet grows to hold the departures, and the map must
  // move up to suit before it is shown, not a frame after.
  await page.addInitScript(() => {
    (window as unknown as { behind: boolean }).behind = true;
    Object.defineProperty(Document.prototype, "hidden", { get: () => (window as unknown as { behind: boolean }).behind });
  });
  const tilesIn = followTiles(page);
  await page.goto("/?fixture=1");
  await expect(page.locator(".sheet h1")).toBeVisible();
  await tilesIn();
  await expect(page.locator("#map")).toBeHidden();
  const waiting = (await page.locator(".sheet").boundingBox())!;
  await page.evaluate(() => {
    (window as unknown as { behind: boolean }).behind = false;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("#map")).toBeVisible();
  await expect(page.locator("button.dep").first()).toBeVisible();
  await page.waitForTimeout(600);
  const first = (await firstShown())!;
  const sheet = (await page.locator(".sheet").boundingBox())!;
  expect(sheet.height).toBeGreaterThan(waiting.height + 100); // the sheet did grow
  const now = { at: await hook(page, (h) => h.screenOf({ lat: 37.7955, lon: -122.3937 })), scale: await hook(page, (h) => h.scale()) };
  expect(first.rgb).not.toEqual(FOG);
  expect(first.rgb).not.toEqual([40, 60, 96]); // Bare night fog, #283c60.
  expect(first.scale).toBeCloseTo(now.scale, 6);
  expect(Math.abs(first.at.y - now.at.y)).toBeLessThan(1);
  expect(first.at.y).toBeLessThan(sheet.y); // not behind the sheet
});

test("a first visit asks only for the tiles of the zoom it opens at, while it waits for its data", async ({ page }) => {
  await useWideMap(page);
  // Data held back, as on a phone whose first snapshot is slow: the page draws its hidden map while
  // it waits, and every frame drawn asks for tiles. Framed for the top as built, with all three of
  // its bars showing before the first refresh hid two, the first frame was at another zoom and asked
  // for a whole level of tiles the map never showed (15 of them on a phone, on the shipped art).
  await page.addInitScript(() => {
    (window as unknown as { behind: boolean }).behind = true;
    Object.defineProperty(Document.prototype, "hidden", { get: () => (window as unknown as { behind: boolean }).behind });
  });
  const levels: number[] = [];
  page.on("request", (r) => {
    const m = r.url().match(/\/lidar\/z(\d)\/\d+_\d+\.jpg$/);
    if (m) levels.push(Number(m[1]));
  });
  const tilesIn = followTiles(page);
  await page.goto("/?fixture=1");
  await expect(page.locator(".sheet h1")).toBeVisible();
  await tilesIn();
  await page.evaluate(() => {
    (window as unknown as { behind: boolean }).behind = false;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("#map")).toBeVisible();
  await tilesIn();
  const dpr = await page.evaluate(() => Math.min(3, devicePixelRatio));
  const want = chooseLevel(wideManifest.levels, (await hook(page, (h) => h.scale())) * dpr);
  const coarsest = wideManifest.levels.length - 1;
  expect(want).not.toBe(coarsest); // so a wrong level would show
  const count = (z: number) => levels.filter((l) => l === z).length;
  expect(count(want)).toBeGreaterThan(0);
  expect(count(coarsest)).toBeGreaterThan(0);
  // Only the level the opening view draws, and the coarsest one under it.
  expect(levels.filter((l) => l !== want && l !== coarsest)).toEqual([]);
});

test("the map waits for the first word on live data, and no data is word enough", async ({ page }) => {
  await useWideMap(page);
  let answer!: () => void;
  const held = new Promise<void>((r) => (answer = r));
  await page.route("**/api/snapshot", async (r) => {
    await held;
    await r.fulfill({ status: 503, body: "unavailable" });
  });
  const tilesIn = followTiles(page);
  await page.goto("/?from=embarcadero");
  await expect(page.getByRole("button", { name: /^Where to\?/ })).toBeVisible();
  await tilesIn();
  await expect(page.locator("#map")).toBeHidden();
  answer();
  await expect(page.locator("#map")).toBeVisible();
});

test("art that never arrives does not keep the map away for good", async ({ page }) => {
  await useWideMap(page);
  await page.route(TILE, () => undefined); // never answered
  await page.clock.install();
  await page.goto("/?fixture=1");
  await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero");
  // The installed clock also runs by itself, so leave seconds of room on the early side.
  await page.clock.runFor(SHOW_BY_MS - 5000);
  await expect(page.locator("#map")).toBeHidden();
  await page.clock.runFor(5500);
  await expect(page.locator("#map")).toBeVisible();
});

test("tiles that fail do not keep the map hidden", async ({ page }) => {
  await useWideMap(page);
  await page.route(TILE, (r) => r.fulfill({ status: 503, body: "unavailable" }));
  await page.goto("/?fixture=1");
  await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero");
  await expect(page.locator("#map")).toBeVisible();
});

test.describe("at desktop width", () => {
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

  test("a late mask never puts a dark tunnel over the Ferry Building", ({ page }) => checkTunnelOpening(page));

  test("a departure opened before the map is shown gets its card parked, and pointed at its vehicle once there is a map", async ({ page }) => {
    await useWideMap(page);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route(TILE, async (r) => {
      await held;
      await r.fallback();
    });
    await page.goto("/?fixture=1");
    await page.locator("button.dep").first().click();
    const card = page.locator(".vcard");
    await expect(card).toBeVisible();
    await expect(page.locator("#map")).toBeHidden();
    await page.waitForTimeout(300);
    await expect(card).toHaveAttribute("data-side", "none");
    release();
    await expect(page.locator("#map")).toBeVisible();
    await expect(card).toHaveAttribute("data-side", /^(left|right)$/);
  });
});
