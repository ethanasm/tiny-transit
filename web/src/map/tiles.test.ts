import { describe, expect, it } from "vitest";
import type { MapManifest } from "@tms/shared";
import manifestJson from "@tms/shared/fixtures/manifest.sample.json";
import { chooseLevel, visibleTiles } from "./tiles";

const m = manifestJson as unknown as MapManifest;

describe("chooseLevel", () => {
  it("takes the full-size tiles when the screen shows more than one device px per image px", () => {
    expect(chooseLevel(m.levels, 0.8 * 3)).toBe(0);
  });
  it("takes the half-size tiles when zoomed far out on a low-density screen", () => {
    expect(chooseLevel(m.levels, 0.39)).toBe(1);
  });
});

describe("visibleTiles", () => {
  it("lists only the tiles that overlap the screen, clipped to the level's grid", () => {
    // Screen shows image px x 0..512, y 0..600 at level 0 (512 px tiles): columns 0, rows 0..1.
    const t = visibleTiles(m, 0, { x0: 0, y0: 0, x1: 511, y1: 600 });
    expect(t.map((k) => `${k.col}_${k.row}`).sort()).toEqual(["0_0", "0_1"]);
    expect(t[0]!.url).toBe("map/z0/0_0.jpg");
  });
  it("covers a level-1 tile with its footprint in full-resolution px", () => {
    const [t] = visibleTiles(m, 1, { x0: 0, y0: 0, x1: 10, y1: 10 });
    expect(t).toMatchObject({ col: 0, row: 0, x: 0, y: 0, size: 1024 });
  });
});
