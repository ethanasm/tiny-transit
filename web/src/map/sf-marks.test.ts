import { describe, expect, it } from "vitest";
import type { Service } from "./sf-fleet";
import { SMALL, type Size, noseBase, outline, reach } from "./sf-marks";

const services = Object.keys(SMALL) as Service[];

describe("marker outlines", () => {
  it("reaches the edge of each shape in every direction", () => {
    for (const mode of services) {
      const [w, h] = SMALL[mode];
      // Rounding takes the points off a diamond.
      if (mode === "f") continue;
      expect(reach(mode, SMALL[mode], 0)).toBeCloseTo(h / 2);
      expect(reach(mode, SMALL[mode], Math.PI)).toBeCloseTo(h / 2);
      expect(reach(mode, SMALL[mode], Math.PI / 2)).toBeCloseTo(w / 2);
      for (let a = 0; a < 2 * Math.PI; a += .1) {
        const r = reach(mode, SMALL[mode], a);
        expect(r).toBeGreaterThan(0);
        expect(Math.abs(r * Math.sin(a))).toBeLessThanOrEqual(w / 2 + 1e-9);
        expect(Math.abs(r * Math.cos(a))).toBeLessThanOrEqual(h / 2 + 1e-9);
      }
    }
    // A diamond's sides are nearer than its points, a square's corners further than its sides.
    expect(reach("f", [20, 20], Math.PI / 4)).toBeCloseTo(10 / Math.SQRT2);
    expect(reach("f", [20, 20], 0)).toBeCloseTo(10 - 2.8 * (Math.SQRT2 - 1));
    expect(reach("bart", [20, 20], Math.PI / 4)).toBeGreaterThan(13);
    expect(reach("metro", [20, 20], 1)).toBeCloseTo(10);
    // A dome is round at the top and square at the foot.
    expect(reach("cable", [20, 20], 3 * Math.PI / 4)).toBeGreaterThan(reach("cable", [20, 20], Math.PI / 4) + 2);
  });

  it("keeps the arrowhead clear of the badge, whichever way it points", () => {
    for (const [mode, size] of [["metro", [25, 25]], ["f", [33, 33]], ["cable", [32, 25]], ["train", [40, 23]], ["bus", [57, 23]]] as [Service, Size][]) {
      for (let degrees = 0; degrees < 360; degrees += 5) {
        const a = degrees * Math.PI / 180, base = noseBase(mode, size, a);
        expect(base - reach(mode, size, a)).toBeGreaterThan(3.999);
        // It never drifts off either.
        expect(base - reach(mode, size, a)).toBeLessThan(15);
        for (const side of [-4, 4]) {
          expect(Math.hypot(side, base)).toBeGreaterThanOrEqual(reach(mode, size, a + Math.atan2(side, base)) + 2.9);
        }
      }
    }
  });

  it("draws a different outline for each service", () => {
    const drawn = services.map(mode => {
      const calls: string[] = [];
      const ctx = new Proxy({}, { get: (_, name) => (...args: unknown[]) => { calls.push(`${String(name)} ${JSON.stringify(args)}`); } });
      outline(ctx as CanvasRenderingContext2D, mode, [20, 20]);
      return calls.join();
    });
    // Metro and Caltrain round their ends the same way, and differ in width.
    expect(new Set(drawn).size).toBe(services.length - 1);
    expect(SMALL.train[0]).toBeGreaterThan(SMALL.metro[0] * 1.4);
  });
});
