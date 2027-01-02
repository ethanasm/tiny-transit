// The map behind /?home=new: every vehicle shows, and it moves as the rider moves it and not otherwise.
import { type Page, expect, test } from "@playwright/test";
import { streetRailFrom } from "../src/map/sf";
import { SIZES, open, read, recording, resize } from "./home-page";

const snapshot = read("../../shared/fixtures/snapshot.recorded.json");
const where = (page: Page) => page.locator(".h-map").evaluate((e) => [(e as HTMLElement).dataset.ox, (e as HTMLElement).dataset.oy]);
/** CSS px for each unit of the art. */
const scale = (page: Page) => page.locator(".h-map").evaluate((e) => Number((e as HTMLElement).dataset.scale));
const wheel = (page: Page, deltaY: number, ctrlKey: boolean, times = 1) => page.locator(".h-map").evaluate((e, { deltaY, ctrlKey, times }) => {
  const r = e.getBoundingClientRect();
  for (let n = 0; n < times; n++) e.dispatchEvent(new WheelEvent("wheel", { deltaY, ctrlKey, bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
}, { deltaY, ctrlKey, times });
/** Long enough for a frame. */
const settled = async (page: Page) => { await page.waitForTimeout(150); return scale(page); };

const wholeCity = async (page: Page) => {
  await page.locator("#h-layers").click();
  await page.locator('[data-map="all"]').click();
  await page.keyboard.press("Escape");
};

/** What a map has drawn: its scale, and how many vehicles of each kind show in the whole city. */
const drawn = (page: Page, canvas: string) => page.locator(canvas).evaluate((e) => ({ scale: Number((e as HTMLElement).dataset.scale), shown: (e as HTMLElement).dataset.shown }));
/** Zooms a map to a scale as a trackpad does. `speed` is what one px does. */
async function zoomTo(page: Page, root: string, canvas: string, speed: number, target: number) {
  await expect.poll(async () => {
    const delta = Math.log((await drawn(page, canvas)).scale / target) / speed, times = Math.ceil(Math.abs(delta) / 20) || 1;
    await page.locator(root).evaluate((e, { deltaY, times }) => {
      const r = e.getBoundingClientRect();
      for (let n = 0; n < times; n++) e.dispatchEvent(new WheelEvent("wheel", { deltaY, ctrlKey: true, bubbles: true, cancelable: true, clientX: r.left + r.width * 0.6, clientY: r.top + r.height * 0.4 }));
    }, { deltaY: delta / times, times });
    await page.waitForTimeout(100);
    return Math.abs((await drawn(page, canvas)).scale / target - 1);
  }, { timeout: 20_000 }).toBeLessThan(0.0005);
}

for (const size of ["phone", "desktop", "upright"] as const) test(`the same vehicles show as on today's map at the same zoom (${size})`, async ({ page, context }) => {
  const today = await context.newPage(), [width, height] = SIZES[size];
  for (const p of [page, today]) await resize(p, size);
  // Two maps, and much of the city to draw.
  test.slow();
  const began = Date.now();
  await today.route("**/api/snapshot", (r) => r.fulfill({ json: { ...snapshot, generatedAt: recording.recordedAt + 5 + Math.floor((Date.now() - began) / 1000) } }));
  await open(today, { url: "/", rows: false });
  await today.locator(".sf-map").waitFor();
  await open(page);
  await expect.poll(async () => (await drawn(page, ".h-live")).shown).toContain("metro");
  const streetRail = streetRailFrom(width, height), seen = new Map<number, string>();
  for (const scale of [streetRail * 0.8, streetRail * 0.99, streetRail * 1.01, 2.45, 2.55, 5.95, 6.05, 15]) {
    await zoomTo(today, ".sf-map", ".sf-vehicles", 0.01, scale);
    await zoomTo(page, ".h-map", ".h-live", 0.006, scale);
    await expect.poll(async () => (await drawn(page, ".h-live")).shown).toBe((await drawn(today, ".sf-vehicles")).shown);
    seen.set(scale, (await drawn(page, ".h-live")).shown!);
  }
  const kinds = [...seen.values()].map((shown) => shown.replace(/ \d+/g, ""));
  const trains = "bart,metro,train", rails = "bart,cable,f,metro,train", all = "bart,bus,cable,f,metro,train";
  expect(kinds).toEqual([trains, trains, rails, rails, all, all, all, all]);
});

test("the vehicles coming to an open stop show at any zoom, and no others", async ({ page }) => {
  await open(page);
  await page.locator(".h-stop").first().click();
  await expect.poll(async () => (await drawn(page, ".h-live")).shown).toMatch(/^bus \d$/);
});

test("a pinch on a trackpad zooms halfway between the older map's speed and a slow one, and scrolling only moves the map", async ({ page }) => {
  await resize(page, "desktop");
  await open(page);
  const whole = await settled(page);
  await wheel(page, -10, true, 10);
  const close = await settled(page);
  expect(close / whole).toBeCloseTo(Math.exp(0.6), 1);
  const before = await where(page);
  // What is left of the movement after the fingers let go comes without the key.
  await wheel(page, 30, false, 6);
  expect(await settled(page)).toBe(close);
  expect(await where(page)).not.toEqual(before);
  await wheel(page, 10, true, 10);
  expect(await settled(page)).toBeCloseTo(whole, 2);
});

test("Safari's own pinch, the buttons and two presses on the map zoom too", async ({ page }) => {
  await resize(page, "desktop");
  await open(page);
  const whole = await settled(page);
  await page.locator(".h-map").evaluate((e) => {
    for (const [type, scale] of [["gesturestart", 1], ["gesturechange", 1.5], ["gesturechange", 2], ["gestureend", 2]] as const)
      e.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 900, clientY: 450 }), { scale }));
  });
  const pinched = await settled(page);
  expect(pinched / whole).toBeCloseTo(2 ** 0.6, 2);
  await page.getByRole("button", { name: "Zoom in" }).click();
  const pressed = await settled(page);
  expect(pressed / pinched).toBeCloseTo(1.5, 2);
  // The sea, where there is nothing to press.
  await page.getByRole("button", { name: "Zoom out" }).click();
  await wholeCity(page);
  expect(await settled(page)).toBe(whole);
  await page.mouse.dblclick(560, 250);
  expect(await settled(page) / whole).toBeCloseTo(1.5, 2);
});

test.describe("with fingers", () => {
  test.use({ hasTouch: true });
  test("two fingers keep what is under them, and two taps zoom in", async ({ page }) => {
    await open(page);
    const whole = await settled(page), cdp = await page.context().newCDPSession(page);
    const touch = (type: string, xs: number[]) => cdp.send("Input.dispatchTouchEvent", { type: type as "touchStart", touchPoints: xs.map((x, id) => ({ x, y: 250, id })) });
    await touch("touchStart", [150, 200]);
    for (let n = 1; n <= 10; n++) await touch("touchMove", [150 - n * 5, 200 + n * 5]);
    await touch("touchEnd", []);
    const close = await settled(page);
    expect(close / whole).toBeGreaterThan(2.3);
    expect(close / whole).toBeLessThan(3.1);
    await wholeCity(page);
    expect(await settled(page)).toBe(whole);
    await page.touchscreen.tap(60, 130);
    await page.touchscreen.tap(60, 130);
    expect(await settled(page) / whole).toBeCloseTo(1.5, 2);
  });
});

test("once zoomed the map stays put through new times, a new size and going back", async ({ page }) => {
  let polls = 0;
  await resize(page, "desktop");
  page.on("request", (r) => { if (r.url().includes("/api/sf-vehicles")) polls++; });
  await open(page);
  await wheel(page, -20, true, 8);
  await settled(page);
  const close = await scale(page), there = await where(page);
  const ask = async () => {
    const seen = polls;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(() => polls).toBeGreaterThan(seen);
    await page.waitForTimeout(700);
  };
  for (let n = 0; n < 4; n++) await ask();
  expect(await scale(page)).toBe(close);
  expect(await where(page)).toEqual(there);

  // With a stop open, and zoomed further.
  await page.locator(".h-stop").first().click();
  await wheel(page, -20, true, 3);
  const closer = await settled(page);
  expect(closer).toBeGreaterThan(close);
  await ask();
  expect(await scale(page)).toBe(closer);
  await resize(page, "laptop");
  expect(await settled(page)).toBeCloseTo(closer, 4);
  await page.goBack();
  await expect(page.locator(".h-panel h1")).toContainText("Nearby stops");
  expect(await settled(page)).toBeCloseTo(closer, 4);
});

test("going back after the page changed size keeps the scale, and a stop that was moved away stays away", async ({ page }) => {
  await resize(page, "desktop");
  await open(page);
  await wheel(page, -20, true, 8);
  const close = await settled(page);
  await page.locator(".h-stop").first().click();
  await resize(page, "compact");
  expect(await settled(page)).toBeCloseTo(close, 4);
  await page.goBack();
  expect(await settled(page)).toBeCloseTo(close, 4);

  await page.locator(".h-stop").first().click();
  await page.locator(".h-compare").first().click();
  await wheel(page, 250, false, 12);
  await settled(page);
  const there = await where(page);
  await expect(page.locator("#h-pin")).toHaveCount(0);
  await page.goBack();
  await expect(page.locator(".h-compare").first()).toBeVisible();
  await settled(page);
  expect(await where(page)).toEqual(there);
});

test("planning a trip, which gives the map another size, and going back keep the scale", async ({ page }) => {
  await resize(page, "short");
  await open(page);
  await wheel(page, -20, true, 8);
  const close = await settled(page);
  await page.getByRole("button", { name: "Map menu and layers" }).click();
  await page.getByRole("button", { name: "Plan a trip" }).click();
  await settled(page);
  await page.goBack();
  await expect(page.locator(".h-panel h1")).toContainText("Nearby stops");
  expect(await settled(page)).toBeCloseTo(close, 4);
});
