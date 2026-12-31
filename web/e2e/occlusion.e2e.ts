import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { mapOnScreenByClock } from "./page.ts";

type Hook = { __tinyTransit: { vehicleScreen(id: string): { x: number; y: number } | null; vehicleBehind(id: string): number | null } };
type Drawn = { cars: { x: number; y: number; a: number }[]; text: { t: string; a: number }[]; outlines: { x: number; y: number; a: number }[] };

// In the recorded snapshot, Powell-Mason car 10 waits at the Powell turntable, behind the
// buildings on the south side of Market in the art.
const CAR = "muni:10";

test("a cable car behind a building on Powell is drawn dimmed with an outline, its badge at full strength", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Every cable car image, white outline and text drawn, with the opacity it is drawn at.
  await page.addInitScript(() => {
    const w = window as unknown as { drawn: Drawn };
    w.drawn = { cars: [], text: [], outlines: [] };
    const P = CanvasRenderingContext2D.prototype;
    const draw = P.drawImage;
    P.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
      const img = args[0] as HTMLImageElement;
      if (img instanceof HTMLImageElement && img.src.endsWith("/sprites/cable.svg")) {
        const m = this.getTransform();
        w.drawn.cars.push({ x: m.e / devicePixelRatio, y: m.f / devicePixelRatio, a: this.globalAlpha });
      }
      return (draw as (...a: unknown[]) => void).apply(this, args);
    } as typeof draw;
    const stroke = P.stroke;
    P.stroke = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
      if (this.strokeStyle === "rgba(255, 255, 255, 0.95)" || this.strokeStyle === "rgba(255,255,255,0.95)") {
        const m = this.getTransform();
        w.drawn.outlines.push({ x: m.e / devicePixelRatio, y: m.f / devicePixelRatio, a: this.globalAlpha });
      }
      return (stroke as (...a: unknown[]) => void).apply(this, args);
    } as typeof stroke;
    const text = P.fillText;
    P.fillText = function (this: CanvasRenderingContext2D, t: string, ...rest: unknown[]) {
      w.drawn.text.push({ t, a: this.globalAlpha });
      return (text as (...a: unknown[]) => void).call(this, t, ...rest);
    } as typeof text;
  });
  await page.clock.install();
  await page.goto("/?fixture=1&from=powell");
  await expect(page.getByRole("button", { name: /^Where to\?/ })).toBeVisible();
  await page.waitForFunction(() => (window as unknown as Partial<Hook>).__tinyTransit);
  await mapOnScreenByClock(page);
  // From Powell the turntable is just off the right of the screen: drag the map left to bring it in,
  // starting clear of the slider at the right edge.
  await page.mouse.move(310, 300);
  await page.mouse.down();
  await page.mouse.move(160, 300, { steps: 5 });
  await page.mouse.move(10, 300, { steps: 5 });
  await page.mouse.up();
  // The mask loads alongside the page; draw frames until it is in and the car has eased behind.
  await expect
    .poll(async () => {
      await page.clock.runFor(500);
      return page.evaluate((id) => (window as unknown as Hook).__tinyTransit.vehicleBehind(id), CAR);
    })
    .toBe(1);
  const at = (await page.evaluate((id) => (window as unknown as Hook).__tinyTransit.vehicleScreen(id), CAR))!;
  expect(at.x).toBeGreaterThan(0);
  expect(at.x).toBeLessThan(390);

  await page.evaluate(() => ((window as unknown as { drawn: Drawn }).drawn = { cars: [], text: [], outlines: [] }));
  await page.clock.runFor(500);
  const drawn = await page.evaluate(() => (window as unknown as { drawn: Drawn }).drawn);
  const canvasTop = await page.locator("canvas").first().evaluate((c) => c.getBoundingClientRect().top);
  const near = drawn.cars.filter((c) => Math.hypot(c.x - at.x, c.y + canvasTop - at.y) < 40);
  expect(near.length).toBeGreaterThan(0);
  for (const c of near) {
    expect(c.a).toBeGreaterThan(0.3); // dimmed, never hidden
    expect(c.a).toBeLessThan(0.6);
  }
  const outlines = drawn.outlines.filter((o) => Math.hypot(o.x - at.x, o.y + canvasTop - at.y) < 40);
  expect(outlines.length).toBeGreaterThan(0);
  for (const o of outlines) expect(o.a).toBeCloseTo(1, 2);
  const badges = drawn.text.filter((t) => t.t === "PM");
  expect(badges.length).toBeGreaterThan(0);
  for (const b of badges) expect(b.a).toBe(1);

  const shot = await page.screenshot({ clip: { x: 0, y: Math.max(0, at.y - 220), width: 390, height: 440 } });
  await info.attach("cable car behind a building on Powell", { body: shot, contentType: "image/png" });
  expect(errors).toEqual([]);
});

test("the 30 stays subdued behind the 3rd Street garage while the building mask loads", async ({ page }) => {
  const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
  const id = "muni:9001";
  snapshot.vehicles = [{
    id, agency: "muni", line: "30", direction: "outbound", headsign: "Marina", label: "9001", cars: 1,
    bearing: null, source: "gps", fixTime: snapshot.generatedAt, tripId: null, lat: 37.786903, lon: -122.402812,
  }];
  snapshot.trips = [];
  await page.route(/snapshot\.recorded\.json/, (route) => route.fulfill({ contentType: "text/javascript", body: "export default " + JSON.stringify(snapshot) }));
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/lidar/occlusion.png", async (route) => {
    await pending;
    await route.continue();
  });
  const behind = () => page.evaluate((id) => (window as unknown as Partial<Hook>).__tinyTransit?.vehicleBehind(id), id);
  await page.goto("/?fixture=1&from=powell", { waitUntil: "domcontentloaded" });
  const loaded = page.waitForResponse("**/lidar/occlusion.png");
  try {
    await expect.poll(behind).toBe(1);
  } finally {
    release();
  }
  await loaded;
  await page.waitForTimeout(500);
  expect(await behind()).toBe(1);
});
