import type { CDPSession, Page } from "@playwright/test";
import { expect, test } from "./page.ts";
import { useLongMap } from "./long-map.ts";
import { useWideMap } from "./wide-map.ts";

// The opening view, scrolling and the water, on the shipped map and on a stand-in for the wider
// T-shaped art (Market's corridor, the bay end past the Ferry Building, the Embarcadero strip), so
// none of it depends on the size of today's art. The stand-in's tiles are painted flat colours.

const FERRY_BUILDING = { lat: 37.7955, lon: -122.3937 };
const POWELL = { lat: 37.7844, lon: -122.408 };

interface Hook {
  screenOf(at: { lat: number; lon: number }): { x: number; y: number };
  placeScreen(id: string): { x: number; y: number } | null;
  scale(): number;
}
const screenOf = (page: Page, at: { lat: number; lon: number }) => page.evaluate((p) => (window as unknown as { __tinyTransit: Hook }).__tinyTransit.screenOf(p), at);
const placeOf = async (page: Page, id: string) => {
  const p = await page.evaluate((i) => (window as unknown as { __tinyTransit: Hook }).__tinyTransit.placeScreen(i), id);
  expect(p, `${id} is a place`).not.toBeNull();
  return p!;
};
const scaleOf = (page: Page) => page.evaluate(() => (window as unknown as { __tinyTransit: Hook }).__tinyTransit.scale());
const valueNow = async (page: Page) => Number(await page.getByRole("slider").getAttribute("aria-valuenow"));

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  return errors;
}

async function centreOf(page: Page, selector: string) {
  const b = (await page.locator(selector).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/**
 * One finger down at `from` and across to `to` in steps, left down: real touch events, as a phone
 * sends. The touches carry their own times, a step apart, so the speed the page reads is the
 * stroke's and not the speed of the machine running the test: on a slow one each event waits for
 * a frame, and a flick sent without times arrives as a slow drag. Returns the time of the last
 * move, in seconds.
 */
async function press(cdp: CDPSession, from: { x: number; y: number }, to: { x: number; y: number }, steps = 8, stepMs = 16): Promise<number> {
  const at = (k: number) => [{ x: from.x + ((to.x - from.x) * k) / steps, y: from.y + ((to.y - from.y) * k) / steps, id: 1 }];
  const t0 = Date.now() / 1000;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0), timestamp: t0 });
  for (let k = 1; k <= steps; k++) {
    await new Promise((r) => setTimeout(r, stepMs));
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(k), timestamp: t0 + (k * stepMs) / 1000 });
  }
  return t0 + (steps * stepMs) / 1000;
}
/** The finger up: now, after however long it was held, or at a given time. */
const lift = (cdp: CDPSession, timestamp?: number) =>
  cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [], ...(timestamp === undefined ? {} : { timestamp }) });

/** A whole stroke: down, across, up one step after the last move. */
async function swipe(cdp: CDPSession, from: { x: number; y: number }, to: { x: number; y: number }, steps = 8, stepMs = 16): Promise<void> {
  const last = await press(cdp, from, to, steps, stepMs);
  await lift(cdp, last + stepMs / 1000);
}

/** Zoom all the way out: a wheel with Ctrl held zooms, as a trackpad pinch does. */
async function zoomRightOut(page: Page): Promise<void> {
  await page.mouse.move(195, 300);
  await page.keyboard.down("Control");
  // Stop once the camera clamps. Redrawing dozens of identical night frames
  // can exhaust the test timeout on software-rendered CI workers.
  let previous = await scaleOf(page);
  for (let i = 0; i < 10; i++) {
    for (let step = 0; step < 3; step++) await page.mouse.wheel(0, 400);
    const current = await scaleOf(page);
    if (current === previous) break;
    previous = current;
  }
  await page.keyboard.up("Control");
}

test("Market opens with Embarcadero and the Ferry Building clear of the controls", async ({ page }) => {
  await page.goto("/?fixture=1");
  await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero");
  const controls = (await page.locator(".coverage").boundingBox())!;
  const credit = (await page.locator(".attrib-line").boundingBox())!;
  const station = await placeOf(page, "embarcadero");
  const ferry = await screenOf(page, FERRY_BUILDING);
  expect(station.y).toBeGreaterThan(controls.y + controls.height + 30);
  expect(ferry.y).toBeGreaterThan(station.y + 130);
  expect(ferry.y + 25).toBeLessThan(credit.y);
  // An explicit place still opens at the usual detail zoom.
  await page.goto("/?fixture=1&from=powell");
  await expect(page.locator(".sheet h1")).toHaveText("Leaving Powell");
  expect(await scaleOf(page)).toBeCloseTo(.8);
});

test.describe("Market with a docked departures panel", () => {
  test.use({ viewport: { width: 1728, height: 890 }, deviceScaleFactor: 2, isMobile: false, hasTouch: false });
  test("the opening shows both corridor edges and the bay end of Market", async ({ page }) => {
    await page.goto("/?fixture=1");
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero");
    const map = (await page.locator("#map").boundingBox())!;
    expect(map.x).toBe(400);
    expect((await placeOf(page, "embarcadero")).y / map.height).toBeCloseTo(.38);
    expect((await screenOf(page, FERRY_BUILDING)).y / map.height).toBeCloseTo(.87);
    // At the minimum scale the side fog is visible on both sides of Market.
    expect(await scaleOf(page)).toBeCloseTo((map.width - 72) / (12800 - 7872));
  });
});

test("a map that stops short of the Ferry Building opens on Embarcadero station, with its departures", async ({ page }) => {
  const errors = trackErrors(page);
  await useLongMap(page);
  await page.goto("/?fixture=sample");
  await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero");
  await expect(page.getByRole("button", { name: "Where to? Leaving from Embarcadero" })).toBeVisible();
  await expect(page.getByRole("slider")).toHaveAttribute("aria-valuetext", "Near Embarcadero");
  await page.waitForTimeout(600); // the sheet settles
  // The station the sheet names is on the open map, at the usual zoom, with the map's end below it.
  const top = (await page.locator(".top").boundingBox())!;
  const sheet = (await page.locator(".sheet").boundingBox())!;
  const st = await placeOf(page, "embarcadero");
  expect(Math.abs(st.x - 195)).toBeLessThan(100);
  expect(st.y).toBeGreaterThan(top.y + top.height);
  expect(st.y).toBeLessThan(sheet.y);
  expect(await scaleOf(page)).toBeCloseTo(0.8, 5);
  expect(errors).toEqual([]);
});

test.describe("on a wide map with the bay and the Embarcadero drawn", () => {
  test("opens on the Ferry Building, between the top bar and the sheet, with Embarcadero's departures", async ({ page }) => {
    const errors = trackErrors(page);
    await useWideMap(page, { water: true });
    await page.goto("/?fixture=sample");
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero");
    await page.waitForTimeout(600); // the sheet settles and the frame is refitted to the open map
    const top = (await page.locator(".top").boundingBox())!;
    const sheet = (await page.locator(".sheet").boundingBox())!;
    const fb = await screenOf(page, FERRY_BUILDING);
    expect(Math.abs(fb.x - 195)).toBeLessThan(2);
    expect(fb.y).toBeGreaterThan(top.y + top.height);
    expect(fb.y).toBeLessThan(sheet.y);
    // The foot of Market is above it and open water below it, both clear of the bar and the sheet.
    const foot = await screenOf(page, { lat: 37.79443, lon: -122.39493 });
    const bay = await screenOf(page, { lat: 37.79626, lon: -122.39273 });
    expect(foot.y).toBeGreaterThan(top.y + top.height);
    expect(foot.y).toBeLessThan(fb.y);
    expect(bay.y).toBeGreaterThan(fb.y);
    expect(bay.y).toBeLessThan(sheet.y);
    expect(errors).toEqual([]);
  });

  test("the sheet stays on Embarcadero through a small drag, and follows the map once it has left the opening's hold", async ({ page }) => {
    await useWideMap(page);
    await page.goto("/?fixture=1");
    const heading = page.locator(".sheet h1");
    await expect(heading).toHaveText("Leaving Embarcadero");
    await page.waitForTimeout(600); // the sheet settles
    // 20 px, held before lifting so nothing glides. The map has been moved by hand, and the stop in
    // front of the Ferry Building is nearer the middle than the station, but the frame still holds.
    const cdp = await page.context().newCDPSession(page);
    const before = await screenOf(page, FERRY_BUILDING);
    await press(cdp, { x: 195, y: 300 }, { x: 195, y: 280 }, 4, 60);
    await page.waitForTimeout(250);
    await lift(cdp);
    await page.waitForTimeout(400);
    expect((await screenOf(page, FERRY_BUILDING)).y).toBeLessThan(before.y - 10); // it did move
    await expect(heading).toHaveText("Leaving Embarcadero");
    await expect(page.getByRole("button", { name: "Where to? Leaving from Embarcadero" })).toBeVisible();
    // Out along the Embarcadero, past the edge of the opening's hold: now it is the place in view.
    for (let i = 0; i < 3; i++) {
      await press(cdp, { x: 60, y: 300 }, { x: 330, y: 300 }, 8, 30);
      await page.waitForTimeout(250);
      await lift(cdp);
    }
    await expect(heading).not.toHaveText("Leaving Embarcadero");
  });

  test("zooming in at the opening keeps Embarcadero up to the usual zoom, and past it the sheet follows the map", async ({ page }) => {
    await useWideMap(page);
    await page.goto("/?fixture=1");
    const heading = page.locator(".sheet h1");
    await expect(heading).toHaveText("Leaving Embarcadero");
    await page.waitForTimeout(600); // the sheet settles
    // Ctrl and the wheel zooms about the pointer, as a trackpad pinch does: the middle stays put.
    await page.mouse.move(195, 300);
    await page.keyboard.down("Control");
    for (let i = 0; i < 40 && (await scaleOf(page)) < 0.5; i++) await page.mouse.wheel(0, -60);
    await page.waitForTimeout(300);
    expect(await scaleOf(page)).toBeLessThan(0.8);
    await expect(heading).toHaveText("Leaving Embarcadero");
    // Closer than the usual zoom is a look at one spot: the station is no longer what is on screen.
    for (let i = 0; i < 60 && (await scaleOf(page)) < 1; i++) await page.mouse.wheel(0, -60);
    await page.keyboard.up("Control");
    await expect(heading).not.toHaveText("Leaving Embarcadero");
  });

  test("choosing a place after a small drag at the opening shows Embarcadero station, where the trip starts", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("tiny-transit:recent-places", JSON.stringify(["powell"])));
    await useWideMap(page);
    await page.goto("/?fixture=1");
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero");
    await page.waitForTimeout(600); // the sheet settles
    const cdp = await page.context().newCDPSession(page);
    await press(cdp, { x: 195, y: 300 }, { x: 195, y: 280 }, 4, 60);
    await page.waitForTimeout(250);
    await lift(cdp);
    await page.waitForTimeout(400);
    expect(await scaleOf(page)).toBeLessThan(0.5); // still the opening's wide frame
    await page.getByRole("button", { name: "Go to Powell" }).click();
    await expect(page.getByRole("button", { name: "Change trip, Embarcadero to Powell" })).toBeVisible();
    await page.waitForTimeout(600);
    const top = (await page.locator(".top").boundingBox())!;
    const sheet = (await page.locator(".sheet").boundingBox())!;
    const st = await placeOf(page, "embarcadero");
    expect(await scaleOf(page)).toBeCloseTo(0.8, 5);
    expect(Math.abs(st.x - 195)).toBeLessThan(100);
    expect(st.y).toBeGreaterThan(top.y + top.height);
    expect(st.y).toBeLessThan(sheet.y);
  });

  test("a stop the art leaves out opens on the nearest drawn part to it, and stays there as the sheet is dragged", async ({ page }) => {
    const errors = trackErrors(page);
    await useWideMap(page);
    await page.goto("/?fixture=1&from=embarcadero-brannan");
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero & Brannan");
    await page.waitForTimeout(600); // the sheet settles
    // How far the stop is from the middle of the open map, in map px. The stop is 110 m off the
    // art: level with it the view gets no nearer than Market's column, about 4900 px away. Aimed
    // at the nearest drawn point it is about 1040 px once the sheet has settled, and about 1170 px
    // if the aim were not taken again as the sheet came up.
    const off = async () => {
      const top = (await page.locator(".top").boundingBox())!;
      const sheet = (await page.locator(".sheet").boundingBox())!;
      const at = await placeOf(page, "embarcadero-brannan");
      // The stop is above the strip's top edge: its column of the strip stays on screen.
      expect(at.x).toBeGreaterThan(0);
      expect(at.x).toBeLessThan(390);
      return Math.hypot(at.x - 195, at.y - (top.y + top.height + sheet.y) / 2) / (await scaleOf(page));
    };
    expect(await scaleOf(page)).toBeCloseTo(0.8, 5);
    expect(await off()).toBeLessThan(1100);
    // The sheet pulled down and held there, then let go: the view is aimed again at each height.
    const cdp = await page.context().newCDPSession(page);
    const head = await centreOf(page, ".sheet h1");
    const before = (await page.locator(".sheet").boundingBox())!.height;
    await press(cdp, head, { x: head.x, y: head.y + 120 }, 12, 30);
    await page.waitForTimeout(250);
    expect((await page.locator(".sheet").boundingBox())!.height).toBeLessThan(before - 60);
    expect(await off()).toBeLessThan(1200);
    await lift(cdp);
    await page.waitForTimeout(700);
    expect(await off()).toBeLessThan(1200);
    expect(errors).toEqual([]);
  });

  test("choosing a departure leaves the opening's wide frame for the usual zoom", async ({ page }) => {
    await useWideMap(page);
    await page.goto("/?fixture=1");
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero");
    await page.waitForTimeout(600);
    expect(await scaleOf(page)).toBeLessThan(0.5); // framed wide, to take in the building and the bay
    await page.locator("button.dep").first().click();
    await expect.poll(() => scaleOf(page)).toBeCloseTo(0.8, 5);
  });

  test("a look around first does not keep the opening's wide frame", async ({ page }) => {
    await useWideMap(page);
    await page.goto("/?fixture=1");
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero");
    await page.waitForTimeout(600);
    const wide = await scaleOf(page);
    expect(wide).toBeLessThan(0.5);
    // A slow drag, held before lifting so nothing glides: the map moves, the zoom stays.
    const cdp = await page.context().newCDPSession(page);
    await press(cdp, { x: 195, y: 300 }, { x: 195, y: 260 }, 4, 60);
    await page.waitForTimeout(250);
    await lift(cdp);
    await page.waitForTimeout(300);
    expect(await scaleOf(page)).toBeCloseTo(wide, 6);
    await page.locator("button.dep").first().click();
    await expect.poll(() => scaleOf(page)).toBeCloseTo(0.8, 5);
  });

  test("the slider runs to Castro, with the map carrying on above it", async ({ page }) => {
    await useWideMap(page);
    await page.goto("/?fixture=1&from=church");
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Church");
    const slider = page.getByRole("slider");
    await slider.focus();
    // The top is Castro itself, even when the map continues beyond it.
    await page.keyboard.press("End");
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Castro");
    await expect(slider).toHaveAttribute("aria-valuenow", "100");
    await expect.poll(async () => Math.abs((await placeOf(page, "castro")).x - 195)).toBeLessThan(3);
    const top = (await page.locator(".top").boundingBox())!;
    const sheet = (await page.locator(".sheet").boundingBox())!;
    const castro = await placeOf(page, "castro");
    expect(Math.abs(castro.x - 195)).toBeLessThan(3);
    expect(castro.y).toBeGreaterThan(top.y + top.height);
    expect(castro.y).toBeLessThan(sheet.y);
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Castro");
    await page.keyboard.press("ArrowDown");
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Church");
  });

  test("a chosen origin still opens on that place", async ({ page }) => {
    await useWideMap(page);
    await page.goto("/?fixture=sample&from=powell");
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Powell");
    const top = (await page.locator(".top").boundingBox())!;
    const sheet = (await page.locator(".sheet").boundingBox())!;
    const p = await screenOf(page, POWELL);
    expect(Math.abs(p.x - 195)).toBeLessThan(150); // the station's entrance, give or take
    expect(p.y).toBeGreaterThan(top.y + top.height);
    expect(p.y).toBeLessThan(sheet.y);
    const fb = await screenOf(page, FERRY_BUILDING);
    expect(fb.y).toBeGreaterThan(844);
  });

  for (const extent of ["wide", "spine"] as const) {
    test(`zoomed right out (${extent} body), the slider is still there and a finger drags it`, async ({ page }) => {
      const errors = trackErrors(page);
      await useWideMap(page, { extent });
      await page.goto("/?fixture=sample");
      await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero");
      await zoomRightOut(page);
      const least = await scaleOf(page);
      await zoomRightOut(page);
      expect(await scaleOf(page)).toBe(least); // as far out as it goes
      expect(least).toBeLessThan(0.4);
      const slider = page.getByRole("slider");
      await expect(slider).toBeVisible();

      // By touch: the thumb follows the finger up the track and the map moves along Market with it.
      const cdp = await page.context().newCDPSession(page);
      const before = await valueNow(page);
      const powell = await screenOf(page, POWELL);
      const t = await centreOf(page, ".scrub-thumb");
      // Checked with the finger still down: the sheet below may change height as the place in view
      // changes, and the thumb has to stay under the finger through that.
      await press(cdp, t, { x: t.x, y: t.y - 120 });
      await expect.poll(async () => Math.abs((await centreOf(page, ".scrub-thumb")).y - (t.y - 120))).toBeLessThan(2);
      await page.waitForTimeout(500);
      expect(Math.abs((await centreOf(page, ".scrub-thumb")).y - (t.y - 120))).toBeLessThan(2);
      await lift(cdp);
      expect(await valueNow(page)).toBeGreaterThan(before);
      expect((await screenOf(page, POWELL)).y).toBeGreaterThan(powell.y + 100);
      expect(await scaleOf(page)).toBe(least);
      expect(errors).toEqual([]);
    });
  }

  test("a finger scrolls the map, and a flick carries on after it lifts", async ({ page }) => {
    await useWideMap(page);
    await page.goto("/?fixture=sample&from=powell");
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Powell");
    const cdp = await page.context().newCDPSession(page);

    // A slow drag, held a moment before lifting: the map moves with the finger and stays where it is left.
    const a = await screenOf(page, POWELL);
    await press(cdp, { x: 195, y: 330 }, { x: 195, y: 230 }, 10, 100);
    await page.waitForTimeout(250);
    await lift(cdp);
    await page.waitForTimeout(150);
    const b = await screenOf(page, POWELL);
    expect(b.y - a.y).toBeGreaterThan(-104);
    expect(b.y - a.y).toBeLessThan(-96);
    expect(Math.abs(b.x - a.x)).toBeLessThan(2);
    await page.waitForTimeout(300);
    expect((await screenOf(page, POWELL)).y).toBeCloseTo(b.y, 0);

    // A flick: the same distance, fast. The map keeps going the way it was thrown, then comes to rest.
    await swipe(cdp, { x: 195, y: 330 }, { x: 195, y: 230 }, 5, 12);
    await page.waitForTimeout(900);
    const c = await screenOf(page, POWELL);
    expect(c.y - b.y).toBeLessThan(-140); // the 100 px of the stroke and at least 40 more after it
    // The glide advances at most 50 ms per frame. On slower runners it can
    // need more wall time. Require an exact stop across frames and 300 ms.
    await expect(async () => {
      const y = (await screenOf(page, POWELL)).y;
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await page.waitForTimeout(300);
      expect((await screenOf(page, POWELL)).y).toBe(y);
    }).toPass({ timeout: 8000, intervals: [100] });
    const d = await screenOf(page, POWELL);
    // Sideways too: the body of the map is wider than the screen.
    await swipe(cdp, { x: 250, y: 300 }, { x: 150, y: 300 }, 10, 60);
    await page.waitForTimeout(200);
    expect((await screenOf(page, POWELL)).x - d.x).toBeLessThan(-90);
    // The zoom buttons are for a mouse: a phone pinches.
    await expect(page.getByRole("button", { name: "Zoom out" })).toBeHidden();
  });

  test("with reduced motion, a flick stops where the finger lifts", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await useWideMap(page);
    await page.goto("/?fixture=sample&from=powell");
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Powell");
    const cdp = await page.context().newCDPSession(page);
    const a = await screenOf(page, POWELL);
    await swipe(cdp, { x: 195, y: 330 }, { x: 195, y: 230 }, 5, 12);
    await page.waitForTimeout(600);
    const b = await screenOf(page, POWELL);
    expect(b.y - a.y).toBeGreaterThan(-104);
    expect(b.y - a.y).toBeLessThan(-96);
  });

  test("arrow keys glide along Market from the bay end and back", async ({ page }) => {
    await useWideMap(page);
    await page.goto("/?fixture=sample");
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero");
    await page.waitForTimeout(600);
    const start = await valueNow(page);
    const fb = await screenOf(page, FERRY_BUILDING);
    await page.keyboard.down("ArrowUp");
    await page.waitForTimeout(900);
    await page.keyboard.up("ArrowUp");
    await page.waitForTimeout(500);
    expect(await valueNow(page)).toBeGreaterThan(start);
    const up = await screenOf(page, FERRY_BUILDING);
    expect(up.y).toBeGreaterThan(fb.y + 150);
    await page.keyboard.down("ArrowDown");
    await page.waitForTimeout(400);
    await page.keyboard.up("ArrowDown");
    await page.waitForTimeout(500);
    expect((await screenOf(page, FERRY_BUILDING)).y).toBeLessThan(up.y - 50);
  });
});

test.describe("the water", () => {
  /** A patch of open bay under the Ferry Building in the opening view, clear of the sheet. */
  async function bayPatch(page: Page) {
    const bay = await screenOf(page, { lat: 37.79626, lon: -122.39273 });
    return { x: Math.round(bay.x) - 60, y: Math.round(bay.y) - 24, width: 120, height: 36 };
  }
  const shot = async (page: Page, clip: { x: number; y: number; width: number; height: number }) => (await page.screenshot({ clip })).toString("base64");

  async function openOnTheBay(page: Page): Promise<void> {
    await page.goto("/?fixture=sample");
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero");
    await page.waitForTimeout(800); // the sheet and the frame settle
  }

  test("moves where the mask says water, and leaves the land alone", async ({ page }) => {
    const errors = trackErrors(page);
    await useWideMap(page, { water: true });
    await openOnTheBay(page);
    const clip = await bayPatch(page);
    // The mask is cut up after the page opens; once it is, the bay never holds still.
    await expect
      .poll(async () => {
        const a = await shot(page, clip);
        await page.waitForTimeout(250);
        return a !== (await shot(page, clip));
      })
      .toBe(true);
    // Land up Market stays as painted.
    const foot = await screenOf(page, { lat: 37.79443, lon: -122.39493 });
    const land = { x: Math.round(foot.x) + 40, y: Math.round(foot.y) - 30, width: 60, height: 24 };
    const l1 = await shot(page, land);
    await page.waitForTimeout(400);
    expect(await shot(page, land)).toBe(l1);
    expect(errors).toEqual([]);
  });

  test("holds still with reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await useWideMap(page, { water: true });
    await openOnTheBay(page);
    const clip = await bayPatch(page);
    // Drawn (not the flat painted sea of a map with no mask), but the same from one moment to the next.
    const plain = await page.context().newPage();
    await plain.emulateMedia({ reducedMotion: "reduce" });
    await useWideMap(plain, { water: false });
    await openOnTheBay(plain);
    const flat = await shot(plain, clip);
    await plain.close();
    await expect.poll(async () => (await shot(page, clip)) !== flat).toBe(true);
    const a = await shot(page, clip);
    await page.waitForTimeout(500);
    expect(await shot(page, clip)).toBe(a);
  });

  test("draws nothing, and raises no errors, when the art ships no mask", async ({ page }) => {
    const errors = trackErrors(page);
    await useWideMap(page, { water: false });
    await openOnTheBay(page);
    const clip = await bayPatch(page);
    const a = await shot(page, clip);
    await page.waitForTimeout(600);
    expect(await shot(page, clip)).toBe(a);
    expect(errors).toEqual([]);
  });

  test("the shipped map opens without errors, and its bay moves while Market's land holds still", async ({ page }) => {
    // The shipped water.png, not the stand-in: catches a mask that doesn't line up with the art.
    const errors = trackErrors(page);
    await openOnTheBay(page);
    await expect(page.getByRole("slider")).toBeVisible();
    const clip = await bayPatch(page);
    await expect
      .poll(async () => {
        const a = await shot(page, clip);
        await page.waitForTimeout(250);
        return a !== (await shot(page, clip));
      })
      .toBe(true);
    const foot = await screenOf(page, { lat: 37.79443, lon: -122.39493 });
    const land = { x: Math.round(foot.x) + 40, y: Math.round(foot.y) - 30, width: 60, height: 24 };
    const l1 = await shot(page, land);
    await page.waitForTimeout(400);
    expect(await shot(page, land)).toBe(l1);
    expect(errors).toEqual([]);
  });
});

test.describe("in a window too wide to zoom out to the usual zoom", () => {
  test.use({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

  test("the opening is closer than the usual zoom, and a small scroll still leaves the sheet on Embarcadero", async ({ page }) => {
    await useWideMap(page, { extent: "spine" }); // Market's column as narrow as the shipped art's
    await page.goto("/?fixture=1");
    const heading = page.locator(".sheet h1");
    await expect(heading).toHaveText("Leaving Embarcadero");
    await page.waitForTimeout(600);
    const opened = await scaleOf(page);
    expect(opened).toBeGreaterThan(0.8); // as far out as this window goes
    const before = await screenOf(page, FERRY_BUILDING);
    await page.mouse.move(1200, 500);
    await page.mouse.wheel(0, 20);
    await page.waitForTimeout(700);
    expect((await screenOf(page, FERRY_BUILDING)).y).toBeLessThan(before.y - 10); // it did move
    expect(await scaleOf(page)).toBeCloseTo(opened, 5);
    await expect(heading).toHaveText("Leaving Embarcadero");
    // Zooming in by hand from there is a closer look: the sheet follows the map.
    await page.keyboard.down("Control");
    for (let i = 0; i < 20 && (await scaleOf(page)) < opened * 1.3; i++) await page.mouse.wheel(0, -60);
    await page.keyboard.up("Control");
    await expect(heading).not.toHaveText("Leaving Embarcadero");
  });
});

test.describe("with a mouse", () => {
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

  test("the wheel scrolls the map, Ctrl and the wheel zooms, and there are zoom buttons", async ({ page }) => {
    const errors = trackErrors(page);
    await useWideMap(page);
    await page.goto("/?fixture=sample&from=powell");
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Powell");
    await page.waitForTimeout(400);
    await page.mouse.move(900, 450);

    // Wheel down: the page scrolls down the map, towards the bay. Sideways works too.
    const scale = await scaleOf(page);
    const a = await screenOf(page, POWELL);
    await page.mouse.wheel(0, 240);
    await page.waitForTimeout(100);
    const b = await screenOf(page, POWELL);
    expect(b.y - a.y).toBeCloseTo(-240, 0);
    expect(b.x).toBeCloseTo(a.x, 0);
    await page.mouse.wheel(120, 0);
    await page.waitForTimeout(100);
    expect((await screenOf(page, POWELL)).x - b.x).toBeCloseTo(-120, 0);
    expect(await scaleOf(page)).toBe(scale);

    // Ctrl and the wheel (what a trackpad pinch sends) zooms about the pointer.
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 200);
    await page.keyboard.up("Control");
    await page.waitForTimeout(100);
    const out = await scaleOf(page);
    expect(out).toBeLessThan(scale);

    // The buttons step in and out, and say when there is no further to go.
    const zoomIn = page.getByRole("button", { name: "Zoom in" });
    const zoomOut = page.getByRole("button", { name: "Zoom out" });
    await expect(zoomIn).toBeVisible();
    await zoomIn.click();
    await expect.poll(() => scaleOf(page)).toBeGreaterThan(out * 1.3);
    for (let i = 0; i < 8; i++) {
      if (await zoomOut.isDisabled()) break;
      await zoomOut.click();
      await page.waitForTimeout(260);
    }
    await expect(zoomOut).toBeDisabled();
    await expect(zoomIn).toBeEnabled();
    // The keys do the same.
    const least = await scaleOf(page);
    await page.locator("body").press("+");
    await expect.poll(() => scaleOf(page)).toBeGreaterThan(least * 1.3);
    expect(errors).toEqual([]);
  });
});

test("the shipped Market view stays on the Castro–Ferry strip after diagonal swipes", async ({ page }) => {
  await page.goto("/?fixture=1");
  for (let i = 0; i < 8; i++) await page.keyboard.press("-");
  await expect(page.locator('[aria-label="Zoom out"]')).toHaveAttribute("aria-disabled", "true");
  const cdp = await page.context().newCDPSession(page);
  for (let i = 0; i < 4; i++) {
    const end = await press(cdp, { x: 58, y: 180 }, { x: 330, y: 310 }, 12);
    await lift(cdp, end + 0.2);
    expect((await placeOf(page, "4th-king")).x).toBeLessThan(0);
    expect((await placeOf(page, "4th-brannan")).x).toBeLessThan(0);
    expect((await placeOf(page, "embarcadero-folsom")).x).toBeLessThan(0);
    expect((await placeOf(page, "powell")).x).toBeCloseTo(195, -1);
  }
  // At minimum zoom the open view spans several stations. Check that
  // the actual endpoints are reachable above the sheet in both directions.
  const slider = page.getByRole("slider");
  for (const [key, name] of [["End", "castro"], ["Home", "ferry-building"]] as const) {
    await slider.press(key);
    await expect.poll(async () => {
      const { y } = await placeOf(page, name);
      const top = (await page.locator(".top").boundingBox())!;
      const sheet = (await page.locator(".sheet").boundingBox())!;
      return y > top.y + top.height && y < sheet.y;
    }).toBe(true);
  }
});

test("at minimum zoom the Market slider centres Castro and has a separate Church tick", async ({ page }) => {
  await page.goto("/?fixture=1&from=church");
  for (let i = 0; i < 8; i++) await page.keyboard.press("-");
  await expect(page.locator('[aria-label="Zoom out"]')).toHaveAttribute("aria-disabled", "true");
  const least = await scaleOf(page);
  const rail = (await page.locator(".scrub").boundingBox())!;
  await page.mouse.click(rail.x + rail.width / 2, rail.y + 1);
  const slider = page.getByRole("slider");
  await expect(slider).toHaveAttribute("aria-valuetext", "Near Castro");
  await expect(page.locator(".sheet h1")).toHaveText("Leaving Castro");
  const checkCastro = () => expect.poll(async () => {
    const top = (await page.locator(".top").boundingBox())!;
    const sheet = (await page.locator(".sheet").boundingBox())!;
    const p = await placeOf(page, "castro");
    return Math.hypot(p.x - 195, p.y - (top.y + top.height + sheet.y) / 2);
  }).toBeLessThan(2);
  await checkCastro();
  const church = await centreOf(page, '.scrub-label[data-station="church"]');
  const tick = await centreOf(page, ".scrub-tick:nth-of-type(2)");
  expect(Math.abs(church.y - tick.y)).toBeLessThan(2);
  expect(tick.y - (await centreOf(page, ".scrub-thumb")).y).toBeGreaterThan(24);
  // A viewport resize changes camera offsets, just as a pan does.
  for (const height of [944, 844]) {
    await page.setViewportSize({ width: 390, height });
    await expect.poll(async () => (await page.locator("#map").boundingBox())!.height).toBe(height);
    await checkCastro();
  }
  await slider.press("ArrowDown");
  await expect(slider).toHaveAttribute("aria-valuetext", "Near Church");
  await expect.poll(() => scaleOf(page)).toBeCloseTo(least, 5);
});
