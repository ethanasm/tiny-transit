import { describe, expect, it } from "vitest";
import { FOG, cloudAlpha, cloudTexture, edgeAlpha, fogBounds } from "./fog";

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

describe("fogBounds", () => {
  const w = 390;
  const h = 844;

  it("is null when the art covers the screen with the band to spare", () => {
    expect(fogBounds({ x0: -300, y0: -300, x1: w + 300, y1: h + 300 }, w, h)).toBeNull();
    const i = FOG.inner;
    expect(fogBounds({ x0: -i, y0: -i, x1: w + i, y1: h + i }, w, h)).toBeNull();
  });

  it("is a strip along the one edge that is near", () => {
    expect(fogBounds({ x0: 20, y0: -900, x1: 2000, y1: 2000 }, w, h)).toEqual({ x0: 0, y0: 0, x1: 20 + FOG.inner, y1: h });
    expect(fogBounds({ x0: -900, y0: -900, x1: 2000, y1: h - 10 }, w, h)).toEqual({ x0: 0, y0: h - 10 - FOG.inner, x1: w, y1: h });
  });

  it("is the whole screen when the art is small on screen", () => {
    expect(fogBounds({ x0: 100, y0: 100, x1: 200, y1: 200 }, w, h)).toEqual({ x0: 0, y0: 0, x1: w, y1: h });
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
