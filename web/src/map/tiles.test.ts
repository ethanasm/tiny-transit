import { describe, expect, it } from "vitest";
import type { MapManifest } from "@tms/shared";
import manifestJson from "@tms/shared/fixtures/manifest.sample.json";
import { TileLayer, chooseLevel, visibleTiles } from "./tiles";
import { Camera } from "./view";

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

// The map stays hidden until the art for the view on screen is in (MapView.render).
describe("TileLayer.covers", () => {
  /** Images that load only when the test says so. */
  function layer() {
    const made: { src: string; complete: boolean; naturalWidth: number; decoding: string }[] = [];
    const tiles = new TileLayer(m, () => {
      const img = { src: "", complete: false, naturalWidth: 0, decoding: "" };
      made.push(img);
      return img as unknown as HTMLImageElement;
    });
    const finish = (level: string, ok = true) => {
      for (const img of made.filter((i) => i.src.includes(`/${level}/`) && !i.complete)) {
        img.complete = true;
        img.naturalWidth = ok ? 512 : 0;
      }
    };
    return { tiles, made, finish };
  }
  // A phone at half zoom on a dense screen wants the full-size tiles; the coarsest fill in underneath.
  const cam = () => {
    const c = new Camera(m.width, m.height, 390, 844);
    c.zoomAt(0.5 / c.scale, 0, 0);
    return c;
  };
  const coarsest = `z${m.levels.length - 1}`;

  it("asks for the tiles of both levels, and is not covered while any are loading", () => {
    const { tiles, made } = layer();
    expect(chooseLevel(m.levels, 0.5 * 3)).toBe(0);
    expect(tiles.covers(cam(), 3)).toBe(false);
    expect(made.some((i) => i.src.includes("/z0/"))).toBe(true);
    expect(made.some((i) => i.src.includes(`/${coarsest}/`))).toBe(true);
    // All of them at once: one slow tile does not hold back the requests for the rest.
    const c = cam();
    const a = c.toImage({ x: 0, y: 0 });
    const b = c.toImage({ x: c.width, y: c.height });
    const rect = { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
    const onScreen = visibleTiles(m, 0, rect).length + visibleTiles(m, m.levels.length - 1, rect).length;
    expect(made.length).toBe(onScreen);
    expect(tiles.covers(cam(), 3)).toBe(false);
    expect(made.length).toBe(onScreen);
  });

  it("is covered once the coarse tiles are in, though the sharp ones are still loading", () => {
    const { tiles, finish } = layer();
    tiles.covers(cam(), 3);
    finish(coarsest);
    expect(tiles.covers(cam(), 3)).toBe(true);
  });

  it("is covered once the sharp tiles are in, though the coarse ones are still loading", () => {
    const { tiles, finish } = layer();
    tiles.covers(cam(), 3);
    finish("z0");
    expect(tiles.covers(cam(), 3)).toBe(true);
  });

  it("a tile that fails counts, so a missing tile does not hide the map for good", () => {
    const { tiles, finish } = layer();
    tiles.covers(cam(), 3);
    finish(coarsest, false);
    expect(tiles.covers(cam(), 3, true)).toBe(false); // a style swap needs actual artwork
    expect(tiles.covers(cam(), 3)).toBe(true);
  });

  it("is judged for the view asked about: somewhere else on the map is not covered yet", () => {
    const { tiles, finish } = layer();
    tiles.covers(cam(), 3);
    finish(coarsest);
    finish("z0");
    const far = cam();
    far.panBy(0, -(m.height * far.scale - 900));
    expect(tiles.covers(far, 3)).toBe(false);
  });
});
