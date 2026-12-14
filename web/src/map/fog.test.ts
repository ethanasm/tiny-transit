import { describe, expect, it } from "vitest";
import { drawnArea } from "./extent";
import { FOG, cloudAlpha, cloudTexture, edgeAlpha, fogGrid } from "./fog";

describe("edge fog band", () => {
  it("is opaque past the art and just inside its rim", () => {
    for (const d of [-500, -FOG.outer, -1, 0, FOG.solid]) {
      expect(edgeAlpha(d)).toBe(1);
      expect(cloudAlpha(d)).toBe(1);
    }
  });

  it("has cleared completely a margin inside the art", () => {
    expect(edgeAlpha(FOG.solidReach)).toBe(0);
    expect(cloudAlpha(FOG.inner)).toBe(0);
    expect(cloudAlpha(FOG.inner + 400)).toBe(0);
  });

  it("thins steadily inwards, the even fog before the wisps", () => {
    let prevEdge = 1;
    let prevCloud = 1;
    for (let d = FOG.solid; d <= FOG.inner; d += 2) {
      expect(edgeAlpha(d)).toBeLessThanOrEqual(prevEdge);
      expect(cloudAlpha(d)).toBeLessThanOrEqual(prevCloud);
      expect(edgeAlpha(d)).toBeLessThanOrEqual(cloudAlpha(d));
      prevEdge = edgeAlpha(d);
      prevCloud = cloudAlpha(d);
    }
    const mid = (FOG.solid + FOG.inner) / 2;
    expect(cloudAlpha(mid)).toBeCloseTo(0.5, 6);
  });
});

describe("fogGrid", () => {
  const w = 390;
  const h = 844;
  const at = (g: ReturnType<typeof fogGrid>, x: number, y: number) => g.depth[Math.round(y / g.cell) * g.cols + Math.round(x / g.cell)]!;
  // An L: a tall column and a strip along its foot to the right, like the side column and the
  // waterfront at Brannan. The corner above the strip is undrawn.
  const L = drawnArea([{ x0: 0, y0: 0, x1: 1000, y1: 3000 }, { x0: 1000, y0: 2500, x1: 2000, y1: 3000 }], 2000, 3000);

  it("has no fog when the art covers the screen with the band to spare", () => {
    const one = drawnArea(null, 4000, 4000);
    expect(fogGrid(one, { scale: 1, ox: -1000, oy: -1000 }, w, h).box).toBeNull();
  });

  it("fogs a strip along the one edge that is near", () => {
    const one = drawnArea(null, 4000, 4000);
    const g = fogGrid(one, { scale: 1, ox: 20, oy: -1000 }, w, h);
    expect(g.box!.x0).toBe(0);
    expect(g.box!.x1).toBeGreaterThanOrEqual(20 + FOG.inner);
    expect(g.box!.x1).toBeLessThanOrEqual(20 + FOG.inner + 2 * g.cell);
    expect(at(g, 0, 400)).toBeLessThan(0);
    expect(at(g, 72, 408)).toBeCloseTo(52, 0); // grid points fall every 12 CSS px
  });

  it("fogs the undrawn corner inside the image's box, not just past the box", () => {
    // The view takes in the column's right edge (screen x 100) and the corner above the strip.
    const g = fogGrid(L, { scale: 0.5, ox: -400, oy: -900 }, w, h);
    expect(at(g, 348, 96)).toBeLessThan(0); // map (1496, 1992): undrawn, inside the image's box
    expect(edgeAlpha(at(g, 348, 96))).toBe(1);
    expect(at(g, 348, 444)).toBeGreaterThan(0); // map (1496, 2688): on the strip
  });

  it("measures depth in CSS px, so the fog band is the same width at any zoom", () => {
    for (const scale of [0.1, 0.5, 2]) {
      // The column's right edge at screen x 204, a grid line.
      const g = fogGrid(L, { scale, ox: 204 - 1000 * scale, oy: 408 - 1500 * scale }, w, h);
      expect(at(g, 156, 408)).toBeCloseTo(48, 3);
      expect(at(g, 252, 408)).toBeCloseTo(-48, 3);
    }
  });

  it("zoomed far out, holds the even fog to evenMetres and the wisps to wispMetres, so a narrow piece of art still shows", () => {
    const ppm = 6.1;
    // At 0.8 the band's CSS px are well short of its metres: nothing changes.
    const near = fogGrid(L, { scale: 0.8, ox: 204 - 1000 * 0.8, oy: 408 - 1500 * 0.8 }, w, h, FOG.cell, ppm);
    expect(at(near, 156, 408)).toBeCloseTo(48, 3);
    expect(near.even).toBe(1);
    // At 3 px a metre and 0.12, the wisps would reach 104 / 0.12 / 3 = 289 m in. The column is
    // 333 m across, 120 CSS px.
    const groundPx = 3;
    const s = 0.12;
    const far = fogGrid(L, { scale: s, ox: 204 - 1000 * s, oy: 408 - 1500 * s }, w, h, FOG.cell, groundPx);
    const g = far.cell;
    const row = Math.round(408 / g) * far.cols;
    const metresIn = (m: number) => far.depth[row + Math.floor((204 - m * groundPx * s - g) / g)]!;
    // A grid point past 30 m in has no even fog; past 80 m, no wisps either.
    expect(edgeAlpha(metresIn(FOG.evenMetres) * far.even)).toBe(0);
    expect(cloudAlpha(metresIn(FOG.wispMetres))).toBe(0);
    // 12 CSS px (33 m) in: wisps, but no even fog, so the edge breaks up into cloud.
    expect(cloudAlpha(at(far, 192, 408))).toBeGreaterThan(0);
    expect(edgeAlpha(at(far, 192, 408) * far.even)).toBe(0);
  });

  it("has no step at an inside corner", () => {
    const g = fogGrid(L, { scale: 1, ox: -800, oy: -2300 }, w, h);
    for (let j = 1; j < g.rows; j++)
      for (let i = 1; i < g.cols; i++) {
        const d = g.depth[j * g.cols + i]!;
        expect(Math.abs(d - g.depth[j * g.cols + i - 1]!)).toBeLessThanOrEqual(g.cell + 1e-3);
        expect(Math.abs(d - g.depth[(j - 1) * g.cols + i]!)).toBeLessThanOrEqual(g.cell + 1e-3);
      }
  });
});

describe("cloudTexture", () => {
  const n = 64;
  const tex = cloudTexture(n, 3);
  const alpha = (x: number, y: number) => tex[((((y % n) + n) % n) * n + (((x % n) + n) % n)) * 4 + 3]!;

  it("is the same every time for a seed", () => {
    expect(cloudTexture(n, 3)).toEqual(tex);
  });

  it("tiles without a seam", () => {
    // Across the wrap, neighbours differ no more than neighbours elsewhere do.
    let worstInside = 0;
    let worstSeam = 0;
    for (let y = 0; y < n; y++) {
      for (let x = 1; x < n; x++) worstInside = Math.max(worstInside, Math.abs(alpha(x, y) - alpha(x - 1, y)));
      worstSeam = Math.max(worstSeam, Math.abs(alpha(0, y) - alpha(n - 1, y)));
    }
    for (let x = 0; x < n; x++) worstSeam = Math.max(worstSeam, Math.abs(alpha(x, 0) - alpha(x, n - 1)));
    expect(worstSeam).toBeLessThanOrEqual(worstInside);
  });

  it("has both clear gaps and dense cloud", () => {
    let clear = 0;
    let dense = 0;
    for (let i = 3; i < tex.length; i += 4) {
      if (tex[i]! < 20) clear++;
      if (tex[i]! > 235) dense++;
    }
    expect(clear).toBeGreaterThan(n * n * 0.05);
    expect(dense).toBeGreaterThan(n * n * 0.05);
  });
});
