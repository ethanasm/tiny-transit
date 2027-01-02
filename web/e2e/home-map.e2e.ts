// The map behind /?home=new: every vehicle shows, and it moves as the rider moves it and not otherwise.
import { type Page, expect, test } from "@playwright/test";
import { frame, open, read, resize } from "./home-page";

const shown = (page: Page) => page.locator(".h-live").evaluate((e) => Number((e as HTMLElement).dataset.vehicles ?? 0));
const where = (page: Page) => page.locator(".h-map").evaluate((e) => [(e as HTMLElement).dataset.ox, (e as HTMLElement).dataset.oy]);
/** CSS px for each unit of the art. */
const scale = (page: Page) => page.locator(".h-map").evaluate((e) => Number((e as HTMLElement).dataset.scale));
const wheel = (page: Page, deltaY: number, ctrlKey: boolean, times = 1, [x, y] = [0.5, 0.5]) => page.locator(".h-map").evaluate((e, { deltaY, ctrlKey, times, x, y }) => {
  const r = e.getBoundingClientRect();
  for (let n = 0; n < times; n++) e.dispatchEvent(new WheelEvent("wheel", { deltaY, ctrlKey, bubbles: true, cancelable: true, clientX: r.left + r.width * x!, clientY: r.top + r.height * y! }));
}, { deltaY, ctrlKey, times, x, y });
/** Long enough for a frame. */
const settled = async (page: Page) => { await page.waitForTimeout(150); return scale(page); };

for (const size of ["phone", "desktop"] as const) test(`every vehicle on rails shows from the whole city in, and buses from street level (${size})`, async ({ page }) => {
  const modes = new Map<string, string>(read("../public/sf/rail.json").routes.map((r: { line: string; mode: string }) => [r.line, r.mode]));
  await resize(page, size);
  await open(page);
  await expect.poll(() => shown(page)).toBeGreaterThan(50);
  const view = await page.locator(".h-map").evaluate((e) => ({ width: e.clientWidth, height: e.clientHeight, ...(e as HTMLElement).dataset }) as Record<string, number | string>);
  const [k, ox, oy] = [view.scale, view.ox, view.oy].map(Number) as [number, number, number];
  // Well inside the view, as vehicles glide on from where they were recorded.
  const inside = frame.changed.filter((f: { line: string; x: number; y: number }) => modes.has(f.line) && f.x * k + ox > 12 && f.x * k + ox < Number(view.width) - 12 && f.y * k + oy > 12 && f.y * k + oy < Number(view.height) - 12);
  expect(new Set(inside.map((f: { line: string }) => modes.get(f.line)))).toEqual(new Set(["metro", "f", "bart", "train", "cable"]));
  expect(Math.abs(await shown(page) - inside.length)).toBeLessThanOrEqual(5);
  // Over downtown, until just before buses show on today's map.
  const downtown = [(1010 * k + ox) / Number(view.width), (420 * k + oy) / Number(view.height)];
  const factor = (to: number, from: number) => -Math.log(to / from) / 0.006;
  const to = async (target: number) => {
    const delta = factor(target, await settled(page)), times = Math.ceil(Math.abs(delta) / 20);
    await wheel(page, delta / times, true, times, downtown);
    expect(await settled(page)).toBeCloseTo(target, 2);
  };
  await to(2.45);
  const before = await shown(page);
  await to(2.55);
  // Closer, so there is less of the city, and yet more in it.
  expect(await shown(page)).toBeGreaterThan(before);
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
  await page.evaluate(() => document.getElementById("h-locate")!.click());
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
    await page.evaluate(() => document.getElementById("h-locate")!.click());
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
