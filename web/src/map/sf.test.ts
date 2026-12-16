import { describe, expect, it } from "vitest";
import { SF, SfCamera, opacity } from "./sf";

describe("All SF camera", () => {
  it("fits all the rail artwork at any aspect ratio and keeps fit on rotation", () => {
    const c = new SfCamera();
    c.resize(390, 699);
    expect(c.scale).toBeGreaterThan(c.min);
    c.fit();
    for (const [w, h] of [[390, 699], [900, 340], [1600, 900]] as const) {
      c.resize(w, h);
      expect(c.screen({ x: 0, y: 0 }).x).toBeGreaterThanOrEqual(-1e-8);
      expect(c.screen({ x: 0, y: 0 }).y).toBeGreaterThanOrEqual(-1e-8);
      expect(c.screen({ x: SF.width, y: SF.height }).x).toBeLessThanOrEqual(w + 1e-8);
      expect(c.screen({ x: SF.width, y: SF.height }).y).toBeLessThanOrEqual(h + 1e-8);
    }
  });

  it("pinches around a moving midpoint and cannot lose the map", () => {
    const c = new SfCamera();
    c.resize(1100, 800);
    const anchor = c.world({ x: 480, y: 315 });
    c.move(anchor, { x: 521, y: 440 }, 3);
    expect(c.screen(anchor)).toEqual({ x: 521, y: 440 });
    c.zoom(100);
    expect(c.scale).toBe(c.max);
    c.pan(1e5, 1e5);
    expect(c.world({ x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    c.zoom(0.001);
    expect(c.scale).toBe(c.min);
  });

  it("fades at three minutes and expires at ten", () => {
    expect([0, 179, 180, 599, 600, 900].map(opacity)).toEqual([1, 1, 0.45, 0.45, 0, 0]);
  });
});
