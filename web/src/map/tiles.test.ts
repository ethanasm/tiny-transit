import { describe, expect, it, vi } from "vitest";
import type { MapManifest } from "@tms/shared";
import manifestJson from "@tms/shared/fixtures/manifest.sample.json";
import { TileLayer, chooseLevel, visibleTiles } from "./tiles";
import { Camera } from "./view";
import overviewGrid from "./overview.json";
import shippedManifest from "../../public/lidar/manifest.json";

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
    expect(t[0]!.url).toBe("lidar/z0/0_0.jpg");
  });
  it("covers a level-1 tile with its footprint in full-resolution px", () => {
    const [t] = visibleTiles(m, 1, { x0: 0, y0: 0, x1: 10, y1: 10 });
    expect(t).toMatchObject({ col: 0, row: 0, x: 0, y: 0, size: 1024 });
  });
});

// The map stays hidden until the art for the view on screen is in (MapView.render).
describe("TileLayer", () => {
  /** Images that load only when the test says so. */
  function layer(map = m) {
    const made: HTMLImageElement[] = [];
    const tiles = new TileLayer(map, () => {
      const img = {
        src: "", complete: false, naturalWidth: 0, naturalHeight: 0,
        removeAttribute(name: string) { if (name === "src") img.src = ""; },
      };
      made.push(img as unknown as HTMLImageElement);
      return made.at(-1)!;
    });
    const finish = (level: string, ok = true) => {
      for (const img of made.filter((i) => i.src.includes(`/${level}/`) && !i.complete)) {
        finishImage(img, ok);
      }
    };
    return { tiles, made, finish };
  }
  function finishImage(img: HTMLImageElement, ok = true) {
    Object.assign(img, { complete: true, naturalWidth: ok ? 512 : 0, naturalHeight: ok ? 512 : 0 });
  }
  function canvas() {
    const drawImage = vi.fn();
    return { drawImage, ctx: { drawImage } as unknown as CanvasRenderingContext2D };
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

  it("opens on the matching overview while requesting coarse before detail, once each", () => {
    const { tiles, made } = layer(shippedManifest as unknown as MapManifest);
    const c = new Camera(overviewGrid.width, overviewGrid.height, 390, 844);
    c.zoomAt(1 / c.scale, 0, 0);
    tiles.loadOverview({ ...overviewGrid, width: 123 }, "/wrong-size");
    tiles.loadOverview({ ...overviewGrid, origin: m.origin }, "/wrong-origin");
    tiles.loadOverview({ ...overviewGrid, georef: m.georef }, "/wrong-projection");
    expect(made).toHaveLength(0);
    tiles.loadOverview(overviewGrid, "/overview.webp");
    tiles.loadOverview(overviewGrid, "/overview.webp");
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ src: "/overview.webp", fetchPriority: "high" });
    expect(tiles.covers(c, 3)).toBe(false);
    expect(made[1]).toMatchObject({ src: expect.stringContaining("/z2/"), fetchPriority: "high" });
    expect(made.at(-1)).toMatchObject({ src: expect.stringContaining("/z0/"), fetchPriority: "auto" });
    const count = made.length;
    finishImage(made[0]!);
    expect(tiles.covers(c, 3)).toBe(true);
    expect(made).toHaveLength(count);
  });

  it("does not count a broken overview as coverage or draw it over failed tiles", () => {
    const { tiles, made, finish } = layer();
    tiles.loadOverview(m, "/overview.webp");
    finishImage(made[0]!, false);
    expect(tiles.covers(cam(), 3)).toBe(false);
    finish(coarsest, false);
    expect(tiles.covers(cam(), 3)).toBe(true);
    const { ctx, drawImage } = canvas();
    tiles.draw(ctx, cam(), 3);
    expect(drawImage).not.toHaveBeenCalled();
  });

  it("fills gaps after a pan and zoom and removes each underlay once the next level covers it", () => {
    const { tiles, made, finish } = layer();
    tiles.loadOverview(m, "/overview.webp");
    const c = cam();
    const { ctx, drawImage } = canvas();
    const preview = made[0]!;
    finishImage(preview);
    tiles.draw(ctx, c, 3);
    const obsolete = made.find((img) => img.src.endsWith("/z0/0_0.jpg"))!;
    const obsoleteURL = obsolete.src;
    c.zoomAt(2, 0, 0);
    c.centreOn({ x: m.width, y: m.height });
    drawImage.mockClear();
    tiles.draw(ctx, c, 3);
    expect(obsolete.src).toBe("");
    expect(drawImage.mock.calls).toEqual([[preview, c.ox, c.oy, m.width * c.scale, m.height * c.scale]]);
    const coarse = made.find((img) => img.src.includes("/z1/"))!;
    const detail = made.find((img) => img.src.includes("/z0/"))!;
    finishImage(coarse);
    finishImage(detail);
    drawImage.mockClear();
    tiles.draw(ctx, c, 3);
    expect(drawImage.mock.calls.map(([img]) => img)).toEqual([preview, coarse, detail]);
    finish(coarsest);
    drawImage.mockClear();
    tiles.draw(ctx, c, 3);
    expect(drawImage.mock.calls[0]![0]).toBe(coarse);
    finish("z0");
    drawImage.mockClear();
    tiles.draw(ctx, c, 3);
    expect(drawImage.mock.calls.every(([img]) => img.src.includes("/z0/"))).toBe(true);
    tiles.draw(ctx, cam(), 3);
    expect(made.some((img) => img.src === obsoleteURL)).toBe(true);
  });

  it("grades the overview once for a night pan and restores the day image", () => {
    const { tiles, made } = layer();
    const { ctx, drawImage } = canvas();
    const grade = { drawImage: vi.fn(), fillRect: vi.fn() };
    const night = { getContext: () => grade };
    vi.stubGlobal("document", { createElement: () => night });
    vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
    try {
      tiles.loadOverview(m, "/overview.webp");
      finishImage(made[0]!);
      const c = cam();
      tiles.setNight(true);
      tiles.draw(ctx, c, 1);
      c.panBy(0, -100);
      tiles.draw(ctx, c, 1);
      expect(grade.drawImage).toHaveBeenCalledOnce();
      expect(grade.fillRect).toHaveBeenCalledTimes(2);
      tiles.setNight(false);
      tiles.draw(ctx, c, 1);
      expect(drawImage.mock.calls.map(([img]) => img)).toEqual([night, night, made[0]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
