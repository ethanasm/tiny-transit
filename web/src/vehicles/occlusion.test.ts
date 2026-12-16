import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { LineInfo, MapManifest, StaticData } from "@tms/shared";
import realStatic from "@tms/shared/data/static.json";
import { parseExtent } from "../map/extent";
import { Camera } from "../map/view";
import type { MapView } from "../map/view";
import { manifest, vehicleAt } from "../test/fixtures";
import { readGreyPng } from "../test/png";
import { BEHIND_DIM, type Placed, drawVehicles } from "./layer";
import { BEHIND_SEC, Behind, FourthStreetDeck, type OcclusionInfo, OcclusionMask, VEHICLE_Z } from "./occlusion";
import { pageTracks } from "./page-tracks";
import type { Sprites } from "./sprites";

const MAP = new URL("../../public/lidar/", import.meta.url);
const realManifest = JSON.parse(readFileSync(new URL("manifest.json", MAP), "utf8")) as MapManifest;
const realDrawn = parseExtent(JSON.parse(readFileSync(new URL("extent.json", MAP), "utf8")), realManifest) ?? [{ x0: 0, y0: 0, x1: realManifest.width, y1: realManifest.height }];
const info = JSON.parse(readFileSync(new URL("occlusion.json", MAP), "utf8")) as OcclusionInfo;
const png = readGreyPng(new URL("occlusion.png", MAP).pathname);
const realMask = new OcclusionMask(png.pixels, png.width, png.height, info.scale, info.kPxPerMetre);

/** A 4x4-px mask (scale 10, so 40x40 map px): one 20 m building in mask px (1, 1), the rest open. */
function tinyMask(): OcclusionMask {
  const h = new Uint8Array(16);
  h[1 * 4 + 1] = 20;
  return new OcclusionMask(h, 4, 4, 10, 2);
}

describe("OcclusionMask.hidden", () => {
  it("hides a point when the building in front of it is taller than the point", () => {
    // z = 1.5 m shifts the lookup up 3 map px: (15, 18) reads mask (1, 1).
    expect(tinyMask().hidden(15, 18)).toBe(true);
    expect(tinyMask().hidden(15, 25)).toBe(false); // reads mask (1, 2): open ground
    expect(tinyMask().hidden(25, 18)).toBe(false); // mask (2, 1)
  });

  it("looks higher up the screen for a higher point, and nothing hides a point above the roof", () => {
    // At z = 3 m the lookup moves up 6 px: (15, 25) reads mask (1, 1).
    expect(tinyMask().hidden(15, 25, 3)).toBe(true);
    expect(tinyMask().hidden(15, 15 + 20 * 2, 20)).toBe(false); // level with the roof: not hidden
  });

  it("hides nothing outside the mask", () => {
    const m = tinyMask();
    for (const [x, y] of [[-1, 15], [15, -50], [45, 15], [15, 45]] as const) expect(m.hidden(x, y)).toBe(false);
  });

  it("refuses pixels that don't match its size", () => {
    expect(() => new OcclusionMask(new Uint8Array(15), 4, 4, 10, 2)).toThrow();
  });
});

describe("the map's mask", () => {
  it("covers the whole map at its scale", () => {
    expect(Math.abs(png.width * info.scale - realManifest.width)).toBeLessThanOrEqual(info.scale);
    expect(Math.abs(png.height * info.scale - realManifest.height)).toBeLessThanOrEqual(info.scale);
  });

  // A shifted or flipped mask, or the wrong height scale, would hide Market Street's streetcars and
  // leave the cable cars in the open. Measured: 0.3% of the F's street track, 58-83% of the cable cars'.
  // Only where the art is drawn: off it the page shows fog, and the map's box now takes in stretches of
  // Powell St north of the art (the Embarcadero ends widened it) that the art never drew.
  const tracks = pageTracks(realStatic as StaticData, realManifest).tracks;
  const share = (lines: string[]) => {
    let n = 0;
    let hidden = 0;
    for (const lt of tracks.all.filter((t) => t.agency === "muni" && lines.includes(t.line))) {
      for (const st of lt.stretches.filter((s) => s.level === "street")) {
        for (let m = st.from; m <= st.to; m += 5) {
          const p = lt.track.pointAt(lt.track.sAt(m));
          if (!realDrawn.some((r) => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1)) continue;
          n++;
          if (realMask.hidden(p.x, p.y)) hidden++;
        }
      }
    }
    return { n, share: hidden / n };
  };

  // Run fixes through the actual street lane. Coordinates stay valid when a larger map moves the tiles.
  it.each([
    ["30", "outbound", 37.786682, -122.402536, false, "Jessie Street"],
    ["30", "outbound", 37.786903, -122.402812, true, "3rd Street garage"],
    ["30", "outbound", 37.787049, -122.402995, false, "Stevenson Street"],
    ["2", "outbound", 37.789941, -122.403162, true, "Hallidie Building"],
    ["1", "inbound", 37.795088, -122.399784, true, "One Maritime Plaza"],
    ["19", "inbound", 37.778829, -122.416625, false, "open street by the Main Library"],
  ] as const)("places the %s %s at %f, %f (hidden %s) by %s", (line, direction, lat, lon, hidden, _location) => {
    const v = vehicleAt(0, 0, { line, direction, lat, lon, cars: 1 });
    const fix = tracks.locateVehicle(v)!;
    expect(fix.lineTrack.direction).toBe(direction);
    const p = fix.lineTrack.track.pointAt(fix.s);
    expect(realMask.hidden(p.x, p.y)).toBe(hidden);
  });

  it("leaves Market Street's streetcars in the open", () => {
    const f = share(["F"]);
    expect(f.n).toBeGreaterThan(1000);
    expect(f.share).toBeLessThan(0.01);
  });

  it("hides most of the cable cars' short stretches between buildings", () => {
    for (const line of ["PM", "PH", "CA"]) {
      const c = share([line]);
      expect(c.n).toBeGreaterThan(40);
      expect(c.share).toBeGreaterThan(0.5);
    }
  });
});

const yellow: LineInfo = { agency: "bart", line: "Yellow", name: "Yellow Line", mode: "bart", color: "#ffd200", textColor: "#000000", cars: 5 };
const powell: LineInfo = { agency: "muni", line: "PM", name: "Powell-Mason", mode: "cablecar", color: "#ad8b5a", textColor: "#ffffff", cars: 1 };

function placed(id: string, x: number, y: number, level: "street" | "bart" = "street"): Placed {
  const line = level === "street" ? powell : yellow;
  return {
    vehicle: vehicleAt(x, y, { id, agency: line.agency, line: line.line, cars: 1 }),
    placement: { x, y, screenAngle: 0, view: "tail", level, lane: 0 },
    fresh: "live",
    line,
  };
}

describe("Behind", () => {
  // In tinyMask, (15, 18) is behind the building and (35, 35) is in the open.
  it("eases a vehicle behind a building over BEHIND_SEC and back out", () => {
    const b = new Behind();
    const m = tinyMask();
    const p = () => placed("muni:1", 15, 18);
    const at = (t: number, x = 15, y = 18) => {
      const q = { ...p(), placement: { ...p().placement, x, y } };
      b.step([q], m, t);
      return q.behind!;
    };
    expect(at(0, 35, 35)).toBe(0);
    expect(at(BEHIND_SEC / 2)).toBeCloseTo(0.5, 5);
    expect(at(BEHIND_SEC)).toBeCloseTo(1, 5);
    expect(at(BEHIND_SEC * 2)).toBe(1);
    expect(at(BEHIND_SEC * 2.25, 35, 35)).toBeCloseTo(0.75, 5);
  });

  it("puts a vehicle first seen behind a building straight there, with no fade from the open", () => {
    const q = placed("muni:1", 15, 18);
    new Behind().step([q], tinyMask(), 0);
    expect(q.behind).toBe(1);
  });

  it("draws an underground train x-rayed wherever it is, mask or no mask", () => {
    for (const [x, y] of [[15, 18], [35, 35]] as const) {
      const q = placed("bart:1", x, y, "bart");
      new Behind().step([q], tinyMask(), 0);
      expect(q.behind).toBe(1);
    }
    const q = placed("bart:1", 35, 35, "bart");
    new Behind().step([q], null, 0);
    expect(q.behind).toBe(1);
  });

  it("switches each T lane at its painted mouth with reduced motion, not at a shared latitude", () => {
    const { tracks } = pageTracks(realStatic as unknown as StaticData, realManifest);
    const deck = new FourthStreetDeck(tracks, realManifest);
    expect(deck.spans.size).toBe(2);
    for (const lt of tracks.all.filter((l) => l.agency === "muni" && l.line === "T")) {
      const { track, direction } = lt;
      const mouth = track.locate(deck.ramp).s;
      const towardDeck = direction === "outbound" ? -1 : 1;
      const behind = new Behind({ reducedMotion: true, deck });
      for (const delta of [-8, 8, -8]) {
        const s = mouth + towardDeck * delta;
        const { x, y } = track.pointAt(s);
        const q = placed("muni:1", x, y);
        Object.assign(q.vehicle, { line: "T", direction, ...tracks.groundAt(lt, s) });
        Object.assign(q, { track, s });
        expect(tracks.levelAt(lt, s)).toBe("street");
        expect(realMask.hidden(x, y)).toBe(false);
        behind.step([q], realMask, 0);
        expect(q.behind).toBe(delta > 0 ? 1 : 0);
      }
    }
  });

  it("hides no street vehicle before the mask has loaded", () => {
    const q = placed("muni:1", 15, 18);
    new Behind().step([q], null, 0);
    expect(q.behind).toBe(0);
  });

  it("jumps with reduced motion", () => {
    const b = new Behind({ reducedMotion: true });
    const out = placed("muni:1", 35, 35);
    b.step([out], tinyMask(), 0);
    const inn = placed("muni:1", 15, 18);
    b.step([inn], tinyMask(), 0.01);
    expect(inn.behind).toBe(1);
  });

  it("forgets a vehicle that has gone, so one coming back starts fresh", () => {
    // Back in the open within BEHIND_SEC: remembered, it would still be easing out; forgotten, it is at 0.
    const b = new Behind();
    b.step([placed("muni:1", 15, 18)], tinyMask(), 0);
    b.step([], tinyMask(), 0.01);
    const back = placed("muni:1", 35, 35);
    b.step([back], tinyMask(), 0.02);
    expect(back.behind).toBe(0);
  });

  it("eases a train into the x-ray look as it goes underground at a portal, and out as it comes up", () => {
    const b = new Behind();
    const at = (t: number, level: "street" | "metro") => {
      const q = { ...placed("muni:1", 35, 35), placement: { ...placed("muni:1", 35, 35).placement, level } };
      b.step([q], tinyMask(), t);
      return q.behind!;
    };
    expect(at(0, "street")).toBe(0);
    expect(at(BEHIND_SEC / 2, "metro")).toBeCloseTo(0.5, 5);
    expect(at(BEHIND_SEC, "metro")).toBeCloseTo(1, 5);
    expect(at(BEHIND_SEC * 1.5, "street")).toBeCloseTo(0.5, 5);
  });

  it("keeps a train behind a building at full x-ray as it enters a portal: no dip", () => {
    const b = new Behind();
    const at = (t: number, level: "street" | "metro") => {
      const q = { ...placed("muni:1", 15, 18), placement: { ...placed("muni:1", 15, 18).placement, level } };
      b.step([q], tinyMask(), t);
      return q.behind!;
    };
    at(0, "street");
    expect(at(BEHIND_SEC, "street")).toBeCloseTo(1, 5); // settled behind the building
    for (let t = BEHIND_SEC + 0.02; t < BEHIND_SEC * 3; t += 0.02) expect(at(t, "metro")).toBe(1);
  });

  it("switches at a portal at once with reduced motion", () => {
    const b = new Behind({ reducedMotion: true });
    const at = (t: number, level: "street" | "metro") => {
      const q = { ...placed("muni:1", 35, 35), placement: { ...placed("muni:1", 35, 35).placement, level } };
      b.step([q], tinyMask(), t);
      return q.behind!;
    };
    expect(at(0, "street")).toBe(0);
    expect(at(0.02, "metro")).toBe(1);
    expect(at(0.04, "street")).toBe(0);
  });

  it("on a switch from a street track to a tunnel track, starts the live copy in the x-ray look and eases the ghost out of it", () => {
    // A track switch is a reroute, not a portal (a portal is inside one line's track): the live copy
    // starts afresh where it is, and the copy fading off the street track keeps its own easing.
    const b = new Behind();
    const street = {} as never;
    const tunnel = {} as never;
    b.step([{ ...placed("muni:1", 35, 35), track: street }], tinyMask(), 0);
    const live = { ...placed("muni:1", 35, 35), track: tunnel, placement: { ...placed("muni:1", 35, 35).placement, level: "metro" as const } };
    const ghost = { ...placed("muni:1", 35, 35), track: street, ghost: true as const };
    b.step([live, ghost], tinyMask(), 0.02);
    expect(live.behind).toBe(1);
    expect(ghost.behind).toBe(0);
  });

  it("on a track switch, starts the live copy afresh and lets the ghost carry the old easing", () => {
    const b = new Behind();
    const oldTrack = {} as never;
    const newTrack = {} as never;
    const on = (track: never, x: number, y: number, ghost = false) => ({ ...placed("muni:1", x, y), track, ...(ghost ? { ghost: true as const } : {}) });
    b.step([on(oldTrack, 15, 18)], tinyMask(), 0); // behind the building, settled
    b.step([on(oldTrack, 15, 18)], tinyMask(), BEHIND_SEC);
    const live = on(newTrack, 35, 35);
    const ghost = on(oldTrack, 35, 35, true); // the ghost moves out into the open
    b.step([live, ghost], tinyMask(), BEHIND_SEC + 0.01);
    expect(live.behind).toBe(0); // afresh where it is
    expect(ghost.behind).toBeGreaterThan(0.9); // easing out, not snapping
    const ghost2 = on(oldTrack, 35, 35, true);
    b.step([on(newTrack, 35, 35), ghost2], tinyMask(), BEHIND_SEC * 1.5 + 0.01);
    expect(ghost2.behind).toBeCloseTo(0.5, 1);
  });

  it("eases a ghost across a building's edge as it moves, under its own state", () => {
    const b = new Behind();
    const track = {} as never;
    const g = (x: number, y: number) => ({ ...placed("muni:1", x, y), track, ghost: true as const });
    const live = () => ({ ...placed("muni:1", 35, 35), track });
    const g1 = g(35, 35);
    b.step([live(), g1], tinyMask(), 0);
    expect(g1.behind).toBe(0);
    const g2 = g(15, 18); // into the building
    const l2 = live();
    b.step([l2, g2], tinyMask(), BEHIND_SEC / 2);
    expect(g2.behind).toBeCloseTo(0.5, 5);
    expect(l2.behind).toBe(0); // the live copy, in the open, untouched by the ghost
  });

  it("tests the vehicle a little above the street", () => {
    expect(VEHICLE_Z).toBeGreaterThan(0);
    expect(VEHICLE_Z).toBeLessThan(4); // under a cable car's roof
  });
});

/** A 2D context that records the alpha each car image, outline and badge text is drawn at. */
function recorder() {
  const log: { op: string; alpha: number; style?: string }[] = [];
  const state = { globalAlpha: 1, strokeStyle: "" as unknown, stack: [] as number[] };
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(_t, k: string) {
      if (k === "globalAlpha") return state.globalAlpha;
      if (k === "measureText") return () => ({ width: 20 });
      if (k === "save") return () => state.stack.push(state.globalAlpha);
      if (k === "restore") return () => (state.globalAlpha = state.stack.pop() ?? 1);
      if (k === "drawImage" || k === "fillText" || k === "fill") return () => log.push({ op: k, alpha: state.globalAlpha });
      if (k === "stroke") return () => log.push({ op: k, alpha: state.globalAlpha, style: String(state.strokeStyle) });
      return () => {};
    },
    set(_t, k: string, v) {
      if (k === "globalAlpha") state.globalAlpha = v;
      if (k === "strokeStyle") state.strokeStyle = v;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, log };
}

describe("drawing a vehicle behind a building", () => {
  const cam = new Camera(manifest.width, manifest.height, 390, 844);
  const view = { manifest, camera: cam, get scale() { return cam.scale; }, toScreen: (p: { x: number; y: number }) => cam.toScreen(p) } as unknown as MapView;
  const sprites = new Proxy({}, { get: () => ({}) }) as Sprites;
  const c = cam.toImage({ x: 195, y: 300 });
  const draw = (behind: number, o: Partial<Placed> = {}, selected: string | null = null) => {
    const { ctx, log } = recorder();
    drawVehicles(ctx, view, [{ ...placed("muni:1", c.x, c.y), behind, ...o }], selected, sprites, null);
    return log;
  };
  const white = (l: ReturnType<typeof draw>) => l.filter((e) => e.op === "stroke" && e.style!.includes("255,255,255,0.95"));

  it("dims the car and outlines it, but keeps the badge at full strength", () => {
    const open = draw(0);
    const hid = draw(1);
    const cars = (l: typeof open) => l.filter((e) => e.op === "drawImage");
    expect(cars(open).length).toBeGreaterThan(0);
    for (const e of cars(open)) expect(e.alpha).toBe(1);
    for (const e of cars(hid)) expect(e.alpha).toBeCloseTo(1 - BEHIND_DIM, 5);
    expect(1 - BEHIND_DIM).toBeGreaterThanOrEqual(0.4); // dimmed, never hidden
    const outline = (l: typeof open) => l.filter((e) => e.op === "stroke" && e.style!.includes("255,255,255,0.95"));
    expect(outline(open)).toHaveLength(0);
    expect(outline(hid)).toHaveLength(1);
    for (const l of [open, hid]) {
      const text = l.filter((e) => e.op === "fillText");
      expect(text.length).toBeGreaterThan(0);
      for (const e of text) expect(e.alpha).toBe(1);
    }
  });

  it("keeps the selection glow at full strength behind a building", () => {
    const fills = draw(1, {}, "muni:1").filter((e) => e.op === "fill");
    expect(fills.length).toBeGreaterThan(0);
    for (const e of fills.slice(0, 2)) expect(e.alpha).toBe(1); // the halo's two passes
  });

  it("draws an estimated BART train underground see-through, with one dashed outline", () => {
    const bart = placed("bart:Y1", c.x, c.y, "bart");
    const log = draw(1, { ...bart, fresh: "estimated" });
    const cars = log.filter((e) => e.op === "drawImage");
    expect(cars.length).toBeGreaterThan(0);
    for (const e of cars) expect(e.alpha).toBeCloseTo(0.88 * (1 - BEHIND_DIM), 5);
    expect(white(log)).toHaveLength(1);
  });

  it("gives an estimated vehicle behind a building one outline, not two", () => {
    expect(white(draw(1, { fresh: "estimated" }))).toHaveLength(1);
    expect(white(draw(0, { fresh: "estimated" }))).toHaveLength(1); // the dashed one, in the open
  });

  it("keeps a faded vehicle behind a building visible, with its outline faded too", () => {
    const l = draw(1, { fresh: "faded" });
    for (const e of l.filter((x) => x.op === "drawImage")) expect(e.alpha).toBeCloseTo(0.3, 5);
    expect(white(l)[0]!.alpha).toBeCloseTo(0.6, 5);
  });

  it("fades a vehicle behind a building evenly with its presence", () => {
    const car = (o: Partial<Placed>) => draw(1, o).find((e) => e.op === "drawImage")?.alpha ?? 0;
    expect(car({ presence: 1 })).toBeCloseTo(1 - BEHIND_DIM, 5);
    expect(car({ presence: 0.5 })).toBeCloseTo((1 - BEHIND_DIM) * 0.5, 5);
    expect(car({ presence: 0 })).toBe(0);
    expect(car({ fresh: "faded", presence: 0.5 })).toBeCloseTo(0.3 * 0.5, 5); // the floor, then the fade
    expect(white(draw(1, { presence: 0.5 }))[0]!.alpha).toBeCloseTo(0.5, 5);
  });

  it("fades the outline in with the dimming", () => {
    const half = draw(0.5);
    expect(half.find((e) => e.op === "drawImage")!.alpha).toBeCloseTo(1 - BEHIND_DIM / 2, 5);
    expect(half.find((e) => e.op === "stroke" && e.style!.includes("255,255,255,0.95"))!.alpha).toBeCloseTo(0.5, 5);
  });
});

describe("loadOcclusion", () => {
  // The browser pieces it uses, faked: a bitmap that reports 0 x 0 once closed, as a real one does.
  function fakeBrowser(grey: number[], w: number, h: number) {
    const restore: (() => void)[] = [];
    const stub = (k: string, v: unknown) => {
      const g = globalThis as Record<string, unknown>;
      const old = g[k];
      g[k] = v;
      restore.push(() => (g[k] = old));
    };
    stub("fetch", async (url: string) => ({
      json: async () => ({ path: "lidar/occlusion.png", scale: 4, kPxPerMetre: 3.9 }),
      blob: async () => ({ url }),
    }));
    stub("createImageBitmap", async () => {
      let open = true;
      return { get width() { return open ? w : 0; }, get height() { return open ? h : 0; }, close: () => (open = false) };
    });
    const rgba = new Uint8ClampedArray(grey.flatMap((g) => [g, g, g, 255]));
    stub("document", { createElement: () => ({ getContext: () => ({ drawImage: () => {}, getImageData: () => ({ data: rgba }) }) }) });
    return () => restore.forEach((r) => r());
  }

  it("reads the mask's size and heights", async () => {
    const undo = fakeBrowser([0, 7, 0, 0, 30, 0], 3, 2);
    try {
      const { loadOcclusion } = await import("./occlusion");
      const m = await loadOcclusion("/");
      expect(m).not.toBeNull();
      expect([m!.width, m!.height, m!.scale]).toEqual([3, 2, 4]);
      expect([...m!.heights]).toEqual([0, 7, 0, 0, 30, 0]);
    } finally {
      undo();
    }
  });

  it("gives no mask, and hides nothing, when the files can't be read", async () => {
    const g = globalThis as Record<string, unknown>;
    const old = g.fetch;
    g.fetch = async () => {
      throw new Error("offline");
    };
    const warn = console.warn;
    console.warn = () => {};
    try {
      const { loadOcclusion } = await import("./occlusion");
      expect(await loadOcclusion("/")).toBeNull();
    } finally {
      g.fetch = old;
      console.warn = warn;
    }
  });
});
