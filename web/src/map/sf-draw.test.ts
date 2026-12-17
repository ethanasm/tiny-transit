import { afterEach, expect, it, vi } from "vitest";
import { RailLayer, overlap } from "./sf-draw";
import { SfCamera } from "./sf";

afterEach(() => vi.unstubAllGlobals());

it("fits phone labels beside the visible tracks and hides unrelated stops during selection", () => {
  const noop = () => {};
  vi.stubGlobal("Path2D", class { moveTo = noop; lineTo = noop; });
  const ctx = {
    beginPath: noop, arc: noop, stroke: noop, fill: noop, clip: noop, save: noop, restore: noop,
    translate: noop, scale: noop, rect: noop, roundRect: noop, moveTo: noop, lineTo: noop,
    fillText: noop, measureText: () => ({ width: 80 }),
  } as unknown as CanvasRenderingContext2D;
  const cam = new SfCamera();
  cam.resize(390, 640);
  const stop = { name: "Powell", x: 750, y: 510, major: true, lines: ["T"] };
  cam.move(stop, cam.middle, 1);
  const rail = new RailLayer({
    routes: [{ mode: "metro", agency: "muni", color: "", line: "T", paths: [[[500, 510], [1000, 510]]] }],
    labels: [], stops: [stop],
  });
  rail.setBuses({ routes: [{ line: "7", name: "Haight", paths: [[[700, 250], [700, 800]]] }] });
  const train = { x: 215, y: 300, w: 32, h: 40 };
  function label() {
    rail.draw(ctx, cam, false);
    rail.drawStops(ctx, cam, false, [train]);
    const box = rail.labels.find((b) => b.stop === stop)!;
    expect(box).toBeDefined();
    expect(overlap(box, train)).toBe(false);
    return box;
  }
  const regular = label();
  expect(regular.y + regular.h).toBeLessThan(cam.middle.y - 4);
  rail.highlight = { line: "7", color: "#3178ba" };
  rail.draw(ctx, cam, false);
  rail.drawStops(ctx, cam, false, [train]);
  expect(rail.labels.some(b => b.stop === stop)).toBe(false);
  expect(rail.hit(cam, cam.middle)).toBeUndefined();
  rail.highlight = undefined;
  rail.filter = "bart";
  expect(rail.includes(stop)).toBe(false);
  rail.filter = "metro";
  expect(label()).toEqual(regular);
});

it("keeps station hits on their own painted track and leaves remote coordinates alone", () => {
  vi.stubGlobal("Path2D", class { moveTo() {} lineTo() {} });
  const cam = new SfCamera();
  cam.resize(390, 640);
  const near = { name: "Platform", x: 750, y: 511, lines: ["J"] };
  const far = { ...near, name: "Remote", y: 515 };
  const rail = new RailLayer({
    routes: [{ mode: "metro", agency: "muni", color: "", line: "J", paths: [[[500, 510], [1000, 510]]] }],
    labels: [], stops: [near, far],
  });
  cam.move(near, cam.middle, 64);
  expect(rail.hit(cam, cam.screen({ x: 750, y: 510 }))).toBe(near);
  expect(rail.hit(cam, cam.screen(near))).toBeUndefined();
  expect(rail.hit(cam, cam.screen(far))).toBe(far);
});
