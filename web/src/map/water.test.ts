import { describe, expect, it } from "vitest";
import { BUDGET, Cost, cellGrid, fadeTexture, greyToAlpha, parseWaterMeta, swellTexture, waveletTexture } from "./water";

describe("parseWaterMeta", () => {
  it("reads the mask's path and scale", () => {
    expect(parseWaterMeta({ path: "lidar/water.png", scale: 4, units: "255 = water" })).toEqual({ path: "lidar/water.png", scale: 4 });
  });

  it("is null for anything else, such as the page answered in place of a missing file", () => {
    expect(parseWaterMeta(null)).toBeNull();
    expect(parseWaterMeta("<!doctype html>")).toBeNull();
    expect(parseWaterMeta({ path: "lidar/water.png" })).toBeNull();
    expect(parseWaterMeta({ path: "", scale: 4 })).toBeNull();
    expect(parseWaterMeta({ path: "lidar/water.png", scale: 0 })).toBeNull();
  });
});

describe("cellGrid", () => {
  it("covers the image exactly, with the last column and row cut short", () => {
    const cells = cellGrid(600, 300, 256);
    expect(cells).toHaveLength(6);
    expect(cells[2]).toEqual({ x: 512, y: 0, w: 88, h: 256 });
    expect(cells[5]).toEqual({ x: 512, y: 256, w: 88, h: 44 });
    expect(cells.reduce((a, c) => a + c.w * c.h, 0)).toBe(600 * 300);
  });
});

describe("greyToAlpha", () => {
  const px = (...greys: number[]) => new Uint8ClampedArray(greys.flatMap((g) => [g, g, g, 255]));

  it("makes the grey value the alpha of a white pixel, keeping the shore's soft values", () => {
    const data = px(0, 255, 97);
    expect(greyToAlpha(data)).toBe(true);
    expect([...data]).toEqual([255, 255, 255, 0, 255, 255, 255, 255, 255, 255, 255, 97]);
  });

  it("says when a square has no water, so it can be dropped", () => {
    expect(greyToAlpha(px(0, 0, 0, 0))).toBe(false);
  });
});

/** Mean absolute difference between a texture's opposite edges and between neighbouring rows inside it. */
function seam(tex: Uint8ClampedArray, size: number) {
  let edge = 0;
  let inner = 0;
  for (let i = 0; i < size; i++) {
    const a = (x: number, y: number) => tex[(y * size + x) * 4 + 3]!;
    edge += Math.abs(a(i, 0) - a(i, size - 1)) + Math.abs(a(0, i) - a(size - 1, i));
    inner += Math.abs(a(i, 40) - a(i, 41)) + Math.abs(a(40, i) - a(41, i));
  }
  return { edge: edge / (2 * size), inner: inner / (2 * size) };
}

describe("water textures", () => {
  const size = 64;

  it("the swell is light in places, shade in others and clear between, and tiles without a seam", () => {
    const tex = swellTexture(size);
    let light = 0;
    let shade = 0;
    let clear = 0;
    for (let i = 0; i < tex.length; i += 4) {
      if (tex[i + 3]! < 8) clear++;
      else if (tex[i]! > 128) light++;
      else shade++;
    }
    const n = size * size;
    for (const share of [light / n, shade / n, clear / n]) expect(share).toBeGreaterThan(0.08);
    const s = seam(tex, size);
    expect(s.edge).toBeLessThan(s.inner * 3 + 6);
  });

  it("the wavelets are sparse strokes: mostly clear water, some bright, and they tile without a seam", () => {
    const tex = waveletTexture(128);
    let bright = 0;
    let clear = 0;
    for (let i = 3; i < tex.length; i += 4) {
      if (tex[i]! > 160) bright++;
      if (tex[i]! < 8) clear++;
    }
    const n = 128 * 128;
    expect(bright / n).toBeGreaterThan(0.005);
    expect(bright / n).toBeLessThan(0.12);
    expect(clear / n).toBeGreaterThan(0.75);
    // A stroke that crosses the square's edge carries on at the opposite edge.
    const s = seam(tex, 128);
    expect(s.edge).toBeLessThan(s.inner * 3 + 6);
  });

  it("the fade that makes wavelets come and go hides about half of them, in soft patches", () => {
    const tex = fadeTexture(size);
    let shown = 0;
    for (let i = 3; i < tex.length; i += 4) shown += tex[i]! / 255;
    const share = shown / (size * size);
    expect(share).toBeGreaterThan(0.25);
    expect(share).toBeLessThan(0.75);
    const s = seam(tex, size);
    expect(s.edge).toBeLessThan(s.inner * 3 + 6);
  });

  it("is what the iPhone app makes too: ios/TinyTransit/Logic/Water.swift, pinned to these numbers in WaterTests.swift", () => {
    // FNV-1a over every byte. Change a texture here and the app's must follow, or the two bays differ.
    const fnv = (d: Uint8ClampedArray) => {
      let h = 0x811c9dc5;
      for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i]!, 0x01000193) >>> 0;
      return h;
    };
    expect(fnv(swellTexture(256))).toBe(637180744);
    expect(fnv(waveletTexture(256))).toBe(892184491);
    expect(fnv(fadeTexture(256))).toBe(848556773);
  });

  it("is the same every time", () => {
    expect(waveletTexture(64)).toEqual(waveletTexture(64));
    expect(swellTexture(32)).toEqual(swellTexture(32));
  });
});

describe("Cost: the water gets coarser where drawing it is slow", () => {
  it("holds full quality while frames are cheap, and through a few slow ones", () => {
    const c = new Cost();
    const full = c.resolution(3);
    expect(full).toBe(2);
    expect(c.resolution(1)).toBe(1);
    for (let i = 0; i < 500; i++) expect(c.note(0.4)).toBe(false);
    // A burst shorter than the run it takes, then cheap again: nothing changes.
    for (let i = 0; i < BUDGET.frames - 1; i++) expect(c.note(BUDGET.ms * 4)).toBe(false);
    expect(c.note(0.4)).toBe(false);
    for (let i = 0; i < BUDGET.frames - 1; i++) expect(c.note(BUDGET.ms * 4)).toBe(false);
    expect(c.resolution(3)).toBe(full);
  });

  it("drops a step after a run of slow frames, as far as the last step, and never comes back up", () => {
    const c = new Cost();
    const run = () => {
      let dropped = false;
      for (let i = 0; i < BUDGET.frames; i++) dropped = c.note(BUDGET.ms + 1) || dropped;
      return dropped;
    };
    expect(run()).toBe(true);
    expect(c.resolution(3)).toBe(1);
    expect(run()).toBe(true);
    expect(c.resolution(3)).toBe(0.5);
    expect(run()).toBe(false); // the coarsest there is
    expect(c.resolution(3)).toBe(0.5);
    for (let i = 0; i < 1000; i++) c.note(0.1);
    expect(c.resolution(3)).toBe(0.5);
  });
});
