import { describe, expect, it } from "vitest";
import { cityTiles, detailIndex } from "./sf-tiles";
import { drawnDepth } from "./extent";
import { SF, SF_ART, SF_DRAWN, SF_SOUTH, SfCamera, VEHICLE_DETAIL, opacity, vehicleVisibility } from "./sf";
import { ZOOM_STEP } from "../ui/zoom";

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
    expect(c.world({ x: 0, y: 0 }).x).toBe(0);
    expect(drawnDepth(SF_DRAWN, c.world(c.middle))).toBeGreaterThanOrEqual(0);
    c.zoom(0.001);
    expect(c.scale).toBe(c.min);
  });

  it("crops the camera without squashing the original projection or losing Bayshore", () => {
    expect(SF_ART).toEqual({ width: 1500, height: 1080 });
    const c = new SfCamera();
    c.resize(1500, 1032);
    c.fit();
    expect(c.scale).toBe(1);
    expect(c.screen({ x: 1500, y: 1080 })).toEqual({ x: 1500, y: 1080 });
    c.resize(390, 699);
    c.move({ x: SF.width, y: SF_ART.height }, c.middle, c.max);
    expect(c.world({ x: c.width, y: c.height })).toEqual({ x: 1500, y: 1016.25 });
    expect(vehicleVisibility({ x: 980, y: 1013 }, c.scale)).toBe(1);
    expect(vehicleVisibility({ x: 980, y: 1017 }, c.scale)).toBe(0);
  });

  it("fills every window with the art on the new home, and keeps the city in it", () => {
    const c = new SfCamera();
    c.edges = true;
    for (const [w, h, left, bottom] of [[390, 844, 0, 537], [390, 664, 0, 388], [1440, 810, 336, 0], [1180, 820, 276, 0], [768, 1024, 0, 599]] as const) {
      c.resize(w, h);
      c.makeRoom(left, bottom);
      const filled = () => {
        expect(c.screen({ x: 0, y: 0 }).x).toBeLessThanOrEqual(left + 1e-8);
        expect(c.screen({ x: 0, y: 0 }).y).toBeLessThanOrEqual(1e-8);
        expect(c.screen({ x: SF_ART.width, y: 0 }).x).toBeGreaterThanOrEqual(w - 1e-8);
        // As far as behind the sheet's round corners.
        expect(c.screen({ x: 0, y: SF_ART.height }).y).toBeGreaterThanOrEqual(h - bottom + (bottom ? 30 : 0) - 1e-8);
      };
      filled();
      expect(c.framed).toBe(true);
      // Ocean Beach and the T at Bayview.
      expect(c.screen({ x: 141.94, y: 609 }).x).toBeGreaterThan(left);
      expect(c.screen({ x: 1177, y: 808 }).x).toBeLessThan(w);
      expect(c.scale).toBeGreaterThanOrEqual(c.streetRail);
      c.zoom(0.1);
      c.pan(1e5, -1e5);
      filled();
      c.fit();
    }
    expect(vehicleVisibility({ x: 980, y: 1070 }, 1, true)).toBe(1);
    expect(vehicleVisibility({ x: 980, y: 1081 }, 1, true)).toBe(0);
    c.resize(1000, 1080);
    c.move({ x: 0, y: SF_ART.height }, { x: 0, y: c.height }, c.min);
    const bottomRow = Math.max(...cityTiles(c, 2).base.map(t => t.row));
    expect(bottomRow).toBe(Math.floor((SF_ART.height - 1) * cityTiles(c, 2).base[0]!.scale / 512));
  });

  it("keeps the fog level and lets the camera reach the Marin landing", () => {
    for (const x of [25, 269, 270, 373, 414, 415, 750, 1490]) {
      expect(drawnDepth(SF_DRAWN, { x, y: 10 })).toBe(10);
      expect(vehicleVisibility({ x, y: -1 }, 1)).toBe(0);
    }
    const c = new SfCamera();
    c.resize(390, 699);
    const landing = { x: 372.58, y: 71.69 };
    c.move(landing, c.middle, c.max);
    expect(c.world(c.middle)).toEqual(landing);
    expect(vehicleVisibility(landing, 1)).toBe(1);
    expect(vehicleVisibility({ x: 380, y: 170 }, 1)).toBe(1);
    expect(vehicleVisibility({ x: 1307, y: 92 }, 1)).toBe(1);
    expect(vehicleVisibility({ x: 1491, y: 330 }, 1)).toBe(0.5);
    expect(vehicleVisibility({ x: 1501, y: 330 }, 1)).toBe(0);
  });

  it("fades at three minutes and expires at ten", () => {
    expect([0, 179, 180, 599, 600, 900].map((age) => opacity(age, "N"))).toEqual([1, 1, 0.45, 0.45, 0, 0]);
  });

  it("keeps the agencies fetched every three minutes clear for five, as the boards do", () => {
    for (const line of ["Caltrain", "GG:130", "SM:292"]) {
      expect([299, 300, 600].map((age) => opacity(age, line))).toEqual([1, 0.45, 0]);
    }
  });
});

it("brings streetcars and cable cars in one zoom step from the opening view, before buses", () => {
  // Phones upright and on their side, a tablet and desktops.
  for (const [width, height] of [[390, 699], [390, 560], [390, 500], [844, 390], [667, 375], [390, 844], [1024, 1366], [1440, 780], [1920, 960], [2560, 1300]] as const) {
    const c = new SfCamera();
    c.resize(width, height);
    expect(c.scale).toBeLessThan(c.streetRail);
    expect(c.min).toBeLessThan(c.streetRail);
    c.zoom(ZOOM_STEP);
    expect(c.scale).toBeGreaterThanOrEqual(c.streetRail);
    expect(c.streetRail).toBeLessThan(VEHICLE_DETAIL);
  }
});

describe("All SF survey tiles", () => {
  it("keeps continuous z3 under sparse detail and skips unlisted cells", () => {
    const cam = new SfCamera();
    cam.resize(390, 699);
    cam.move({ x: 1057.17, y: 486.73 }, cam.middle, 100);
    expect(cam.scale).toBe(64);
    const loading = cityTiles(cam, 3);
    expect(loading.base.map((t) => t.url)).toEqual(["sf/z3/16_7.jpg"]);
    expect(loading.detail).toEqual([]);
    const index = detailIndex({ levels: [{ z: 6, tiles: ["66_30"] }] });
    const ready = cityTiles(cam, 3, index);
    expect(ready.base).toEqual(loading.base);
    expect(ready.detail).toEqual([
      expect.objectContaining({ url: "sf/z6/66_30.webp", x: 1056, y: 480, size: 16, scale: 64 }),
    ]);
    cam.move({ x: 98, y: 343 }, cam.middle, 64);
    const ocean = cityTiles(cam, 1, index);
    expect(ocean.detail).toEqual([]);
    expect(ocean.base.every((t) => t.z === 3)).toBe(true);
  });

  it("uses 1024 px cells on all deep levels and respects the edge crop", () => {
    const cam = new SfCamera();
    cam.resize(390, 699);
    for (const z of [4, 5, 6]) {
      const s = 2 ** z;
      cam.move({ x: SF.width, y: SF.height }, cam.middle, s / 2);
      const key = `${Math.floor(1499 * s / 1024)}_${Math.floor((SF_SOUTH - 1) * s / 1024)}`;
      const result = cityTiles(cam, 2, detailIndex({ levels: [{ z, tiles: [key] }] }));
      expect(result.detail).toEqual([expect.objectContaining({ z, size: 1024 / s, url: `sf/z${z}/${key}.webp` })]);
      expect(result.detail[0]!.x + result.detail[0]!.size).toBeGreaterThan(SF.width);
    }
  });
});
