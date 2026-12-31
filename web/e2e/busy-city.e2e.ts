// The overview used to leave out any train without room for a badge, which
// made a busy line look nearly empty.
import { readFileSync } from "node:fs";
import type { Network } from "../src/map/sf";
import { busyCity } from "../src/test/busy-city";
import { expect, test, withZoomButtons, zoomAllOut } from "./page";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const snapshot = read("../../shared/fixtures/snapshot.recorded.json");
const network: Network = read("../public/sf/rail.json");

test("every train is on the overview without streetcars and cable cars, and a dot in the subway opens its own card", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const vehicles = busyCity(network, snapshot.generatedAt);
  await page.route("**/api/snapshot", r => r.fulfill({ json: snapshot }));
  await page.route("**/api/sf-vehicles?buses=1", r => r.fulfill({ json: { vehicles } }));
  // Every badge and small marker (dot) starts with its own translate at the vehicle.
  await page.addInitScript(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const clear = proto.clearRect, translate = proto.translate, text = proto.fillText, outline = proto.roundRect;
    type Mark = { x: number; y: number; kind?: "badge" | "dot" };
    let marks: Mark[] = [];
    const vehicles = (c: CanvasRenderingContext2D) => c.canvas.classList.contains("sf-vehicles");
    proto.clearRect = function (...args) {
      if (vehicles(this)) marks = [];
      return clear.apply(this, args);
    };
    proto.translate = function (x, y) {
      if (vehicles(this)) marks.push({ x, y });
      return translate.call(this, x, y);
    };
    proto.fillText = function (...args) {
      if (vehicles(this)) marks.at(-1)!.kind = "badge";
      return text.apply(this, args);
    };
    // The color of a small marker is at most 12 px tall. Badges are all taller.
    proto.roundRect = function (...args) {
      if (vehicles(this) && args[3] <= 12) marks.at(-1)!.kind = "dot";
      return outline.apply(this, args);
    };
    Object.assign(window, { cityMarks: () => marks.filter(m => m.kind) });
  });
  await withZoomButtons(page);
  await page.goto("/");
  const marks = () => page.evaluate(() =>
    (window as unknown as { cityMarks(): { x: number; y: number; kind: string }[] }).cityMarks());

  // On a phone the whole city fits after this, apart from the fog's edge.
  const trains = vehicles.filter(v => !["F", "PH", "PM", "CA"].includes(v.line)).length;
  await zoomAllOut(page);
  await expect.poll(async () => (await marks()).length).toBeGreaterThan(trains - 6);
  expect((await marks()).length).toBeLessThanOrEqual(trains);
  const fitted = await marks();
  expect(fitted.filter(m => m.kind === "badge").length).toBeGreaterThan(0);

  // Clear of the controls and the credit over the map.
  const open = await page.evaluate(at => at.map(({ x, y }) => document.elementFromPoint(x, y)?.className === "sf-map"), fitted);
  const dots = fitted.filter((m, i) => m.kind === "dot" && open[i]);
  const names = new Set<string>();
  const map = page.locator(".sf-map");
  // Take a few spread over the feed.
  for (const dot of dots.filter((_, i) => i % Math.ceil(dots.length / 6) === 0)) {
    await map.tap({ position: dot });
    await expect(page.locator(".sf .vcard")).toBeVisible();
    names.add((await page.locator(".sf .vc-sub").textContent())!);
    await page.locator(".sf .vc-close").tap();
    await expect(page.locator(".sf .vcard")).toBeHidden();
    await expect.poll(async () => (await marks()).length).toBe(fitted.length);
  }
  expect(names.size).toBeGreaterThanOrEqual(5);
});
