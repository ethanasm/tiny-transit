import { afterEach, expect, it, vi } from "vitest";
import { RailLayer, overlap } from "./sf-draw";
import { SfCamera } from "./sf";

afterEach(() => vi.unstubAllGlobals());

it("fits phone labels beside the visible tracks, including a selected bus casing", () => {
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
  const selected = label();
  expect(selected.x).toBeGreaterThan(cam.middle.x - 50 + 6.5);
});
