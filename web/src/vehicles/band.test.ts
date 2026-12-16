import type { MapManifest, Shape, StaticData } from "@tms/shared";
import { fromMetres } from "@tms/shared";
import { describe, expect, it } from "vitest";
import { enToPx, nearestOnLine, shapeLine, toEN } from "../map/geom";
import { manifest, staticData } from "../test/fixtures";
import { readFileSync } from "node:fs";
import realStatic from "@tms/shared/data/static.json";
import { readGreyPng } from "../test/png";
import {
  BAND_METRES,
  BART_STRETCH,
  FADE_CELL,
  FADE_EASE,
  OVER_BUILDINGS,
  STRETCH_EASE_METRES,
  bandBodies,
  bandStrength,
  fadeBartStretch,
  layoutTunnels,
  shiftFor,
} from "./band";

const o = manifest.origin;
/** A shape from ground metres east and north of the map origin. */
function shape(id: string, level: Shape["level"], direction: Shape["direction"], pts: [number, number][]): Shape {
  const [agency, line] = id.split(":") as [Shape["agency"], string];
  return {
    id, agency, line, direction, level, seq: 0,
    points: pts.map(([e, n]) => {
      const p = fromMetres(o, e, n);
      return [p.lat, p.lon];
    }),
  };
}
const data = (shapes: Shape[]): StaticData => ({ ...staticData, shapes });

/** Signed metres to the right of a north-running line at x = e0: how far east a laid-out shape sits. */
const eastOf = (d: StaticData, id: string, n: number) => {
  const s = d.shapes.find((x) => x.id === id)!;
  const on = nearestOnLine(shapeLine(manifest, s), { e: 0, n })!;
  return on.e;
};

describe("shiftFor", () => {
  it("centres a shared pair on the street and a lone subway on itself", () => {
    expect(shiftFor("bart", true)).toBe(BAND_METRES);
    expect(shiftFor("metro", true)).toBe(BAND_METRES);
    expect(shiftFor("bart", false)).toBe(3);
    expect(shiftFor("metro", false)).toBe(9);
  });
});

describe("layoutTunnels", () => {
  // Outbound runs north; LANES are to the left (west) of outbound, so a move to the right is east.
  const bart = shape("bart:Red", "bart", "outbound", [[0, 0], [0, 1000]]);
  const bartIn = shape("bart:Red", "bart", "inbound", [[0, 1000], [0, 0]]);
  const metro = shape("muni:K", "metro", "outbound", [[0, 0], [0, 2000]]);
  const street = shape("muni:F", "street", "outbound", [[0, 0], [0, 2000]]);
  const laid = layoutTunnels(data([bart, bartIn, metro, street]), manifest);

  it("moves both subways 6 m right where they share the street, so the pair is centred", () => {
    expect(eastOf(laid, "bart:Red", 500)).toBeCloseTo(6, 6);
    expect(eastOf(laid, "muni:K", 500)).toBeCloseTo(6, 6);
  });

  it("moves an inbound shape the same way on the ground", () => {
    const s = laid.shapes[1]!;
    expect(s.direction).toBe("inbound");
    expect(nearestOnLine(shapeLine(manifest, s), { e: 0, n: 500 })!.e).toBeCloseTo(6, 6);
  });

  it("centres the Metro band on its shape where BART has left, easing across", () => {
    expect(eastOf(laid, "muni:K", 1500)).toBeCloseTo(9, 6);
    // Easing: the 3 m move is spread along the line, never sharper than 1 in 10.
    const pts = shapeLine(manifest, laid.shapes[2]!).pts;
    for (let i = 1; i < pts.length; i++) expect(Math.abs(pts[i]!.e - pts[i - 1]!.e) / Math.abs(pts[i]!.n - pts[i - 1]!.n)).toBeLessThan(0.1);
  });

  it("keeps street shapes as they are, and straight shapes light", () => {
    expect(laid.shapes[3]).toBe(street);
    expect(laid.shapes[0]!.points.length).toBe(2);
  });

  it("puts the sample data's tunnel band under the middle of Market", () => {
    const laidSample = layoutTunnels(staticData, manifest);
    for (const s of laidSample.shapes) {
      if (s.level === "street") continue;
      const line = shapeLine(manifest, s);
      const mid = line.pts[Math.floor(line.pts.length / 2)]!;
      // The original shape is the street's centreline: the laid one is moved off it by its shift.
      const orig = staticData.shapes.find((x) => x.id === s.id)!;
      const on = nearestOnLine(shapeLine(manifest, orig), mid)!;
      expect(on.dist).toBeGreaterThan(2.9);
      expect(on.dist).toBeLessThan(9.1);
      expect(toEN(manifest, { lat: s.points[0]![0], lon: s.points[0]![1] })).toBeTruthy();
    }
  });
});

describe("vehicle tracks on the laid-out tunnels (shipped data)", () => {
  it("cross from tunnel to street at every portal without doubling back", async () => {
    const built = (await import("../../../shared/data/static.json")).default as unknown as StaticData;
    const map = (await import("../../public/lidar/manifest.json")).default as unknown as typeof manifest;
    const { pageTracks } = await import("./page-tracks");
    const { tracks } = pageTracks(built, map);
    let joins = 0;
    for (const lt of tracks.all) {
      const { pts, cum } = lt.ground;
      // Stretch boundaries between street and tunnel: the portals.
      const portals = lt.stretches.slice(1).filter((s, i) => (s.level === "street") !== (lt.stretches[i]!.level === "street")).map((s) => s.from);
      joins += portals.length;
      for (let i = 1; i + 1 < pts.length; i++) {
        if (!portals.some((at) => Math.abs(cum[i]! - at) < 50)) continue;
        const [a, b, c] = [pts[i - 1]!, pts[i]!, pts[i + 1]!];
        const cos = ((b.e - a.e) * (c.e - b.e) + (b.n - a.n) * (c.n - b.n)) / (Math.hypot(b.e - a.e, b.n - a.n) * Math.hypot(c.e - b.e, c.n - b.n));
        const turn = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
        expect(turn, `${lt.line} ${lt.direction} at ${cum[i]!.toFixed(0)} m`).toBeLessThan(45);
      }
    }
    expect(joins).toBeGreaterThanOrEqual(8);
  });
});

describe("bandStrength", () => {
  /** A mask `w` by `h` px with building (height 10) wherever `on(x, y)`. */
  const mask = (w: number, h: number, on: (x: number, y: number) => boolean) => {
    const m = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (on(x, y)) m[y * w + x] = 10;
    return m;
  };

  it("is full strength on open ground, and past the mask's edge", () => {
    const out = bandStrength(new Uint8Array(40 * 30), 40, 30, 25, 20);
    expect(out.every((v) => v === 255)).toBe(true);
  });

  it("fades to OVER_BUILDINGS inside a building and eases out over FADE_EASE either side", () => {
    // Building on the right half of a 60 px wide strip: cells 15 on are building.
    const w = 60, h = 20;
    const out = bandStrength(mask(w, h, (x) => x >= 30), w, h, w / FADE_CELL, h / FADE_CELL);
    const row = Array.from(out.slice(5 * (w / FADE_CELL), 6 * (w / FADE_CELL)));
    const edge = 30 / FADE_CELL;
    const reach = 2 * FADE_EASE; // the box applied twice
    expect(row[edge + reach]).toBe(OVER_BUILDINGS);
    expect(row[edge - reach - 1]).toBe(255);
    // A steady ramp across the edge, never brighter going in.
    for (let i = 1; i <= edge + reach; i++) expect(row[i]!).toBeLessThanOrEqual(row[i - 1]!);
    expect(row[edge - 1]!).toBeGreaterThan(OVER_BUILDINGS);
    expect(row[edge]!).toBeLessThan(255);
  });

  it("doesn't stripe the band across a narrow gap between two buildings", () => {
    // Two buildings with a gap of one cell (FADE_CELL px) between them.
    const w = 40, h = 10, gap = 20;
    const out = bandStrength(mask(w, h, (x) => x < gap || x >= gap + FADE_CELL), w, h, w / FADE_CELL, h / FADE_CELL);
    const mid = 2 * (w / FADE_CELL) + gap / FADE_CELL;
    expect(out[mid]!).toBeLessThan(128); // still well faded, not back to full strength
  });

  it("gives these bytes for a small mask (TunnelFadeTests in the iPhone app pins the same)", () => {
    const w = 8, h = 6;
    const m = mask(w, h, (x, y) => x >= 2 && x <= 5 && y >= 1 && y <= 2);
    m[5 * w + 7] = 3;
    expect(Array.from(bandStrength(m, w, h, 5, 4))).toEqual([
      238, 226, 226, 236, 248, 234, 219, 217, 230, 245, 243, 232, 230, 237, 247, 251, 247, 245, 247, 251,
    ]);
  });
});

describe("fadeBartStretch", () => {
  const bodies = [
    { level: "bart" as const, pts: [{ x: 0, y: 20 }, { x: 128, y: 20 }] },
    { level: "metro" as const, pts: [{ x: 0, y: 50 }, { x: 128, y: 50 }] },
  ];
  // 16 by 8 cells of 8 px, 2 px a metre: half a band 6 px, the ease 16 px, centred on x 40 with the shoreline at x 90.
  const run = (start: Uint8Array) => {
    fadeBartStretch(start, 16, 8, 8, bodies, { x: 40, y: 20 }, { x: 90, y: 20 }, 2);
    return start;
  };

  it("keeps the full building fade from the Market transition through the bay", () => {
    const out = run(new Uint8Array(16 * 8).fill(255));
    const row = Array.from(out.slice(2 * 16, 3 * 16)); // the cells on BART's line
    expect(row.slice(6).every((v) => v === OVER_BUILDINGS)).toBe(true);
    expect(row[4]).toBe(OVER_BUILDINGS + Math.round((255 - OVER_BUILDINGS) * 0.75)); // 4 px short of the ease's middle
    expect(row[3]).toBe(255);
    expect(row.at(-1)).toBe(OVER_BUILDINGS);
    expect(out.slice(5 * 16).every((v) => v === 255)).toBe(true); // too far from BART
  });

  it("leaves cells by Muni's band alone and never raises a cell", () => {
    const start = new Uint8Array(16 * 8).fill(255);
    start[2 * 16 + 7] = 10;
    const out = run(start);
    expect(out[2 * 16 + 7]).toBe(10);
    // Row 4's middles are 16 px from BART (within reach) but 14 px from Muni's (within clear).
    expect(Array.from(out.slice(4 * 16, 5 * 16)).every((v) => v === 255)).toBe(true);
  });

  it("gives these bytes (TunnelFadeTests in the iPhone app pins the same)", () => {
    const start = new Uint8Array(16 * 8).fill(255);
    start[2 * 16 + 3] = 10;
    const top = [255, 255, 255, 255, 199, 87, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31];
    const rows = [top, top, [...top.slice(0, 3), 10, ...top.slice(4)], top, ...Array.from({ length: 4 }, () => new Array(16).fill(255))];
    expect(Array.from(run(start))).toEqual(rows.flat());
  });
});

describe("BART's run to the bay (shipped map)", () => {
  const MAP = new URL("../../public/lidar/", import.meta.url);
  const m = JSON.parse(readFileSync(new URL("manifest.json", MAP), "utf8")) as MapManifest;
  const water = readGreyPng(new URL("water.png", MAP).pathname);
  const waterScale = (JSON.parse(readFileSync(new URL("water.json", MAP), "utf8")) as { scale: number }).scale;
  const occ = readGreyPng(new URL("occlusion.png", MAP).pathname);
  const at = (p: { lat: number; lon: number }) => enToPx(m, toEN(m, p));
  const market = at(BART_STRETCH.market);
  const shore = at(BART_STRETCH.shore);
  const len = Math.hypot(shore.x - market.x, shore.y - market.y);
  const dir = { x: (shore.x - market.x) / len, y: (shore.y - market.y) / len };

  it("puts `shore` on the drawn shoreline: land a few metres before it, water a few metres past", () => {
    const wet = (d: number) => {
      const x = shore.x + dir.x * d * m.pxPerMetre;
      const y = shore.y + dir.y * d * m.pxPerMetre;
      return water.pixels[Math.floor(y / waterScale) * water.width + Math.floor(x / waterScale)]!;
    };
    expect(wet(-4)).toBeLessThan(128);
    expect(wet(4)).toBeGreaterThanOrEqual(128);
  });

  it("fades BART's band along the run to OVER_BUILDINGS, and leaves Market and Muni's band as they were", () => {
    const scale = 4 * FADE_CELL;
    const w = Math.ceil(m.width / scale);
    const h = Math.ceil(m.height / scale);
    const base = bandStrength(occ.pixels, occ.width, occ.height, w, h);
    const out = base.slice();
    const bodies = bandBodies(layoutTunnels(realStatic as StaticData, m).shapes, m);
    fadeBartStretch(out, w, h, scale, bodies, market, shore, m.pxPerMetre);
    const cell = (p: { x: number; y: number }) => Math.floor(p.y / scale) * w + Math.floor(p.x / scale);
    const along = (p: { x: number; y: number }) => ((p.x - market.x) * dir.x + (p.y - market.y) * dir.y) / m.pxPerMetre;
    const ease = STRETCH_EASE_METRES / 2;
    let onRun = 0;
    let offshore = 0;
    for (const b of bodies) {
      for (let i = 1; i < b.pts.length; i++) {
        const p = b.pts[i - 1]!;
        const q = b.pts[i]!;
        const n = Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / scale);
        for (let k = 0; k <= n; k++) {
          const pt = { x: p.x + ((q.x - p.x) * k) / n, y: p.y + ((q.y - p.y) * k) / n };
          if (pt.x < 0 || pt.y < 0 || pt.x >= m.width || pt.y >= m.height) continue;
          const u = along(pt);
          if (b.level === "metro") {
            // Across Muni's whole band, not just its middle.
            const nx = -(q.y - p.y) / Math.hypot(q.x - p.x, q.y - p.y);
            const ny = (q.x - p.x) / Math.hypot(q.x - p.x, q.y - p.y);
            for (let o = -BAND_METRES / 2; o <= BAND_METRES / 2; o += 1) {
              const c = cell({ x: pt.x + nx * o * m.pxPerMetre, y: pt.y + ny * o * m.pxPerMetre });
              if (c >= 0 && c < out.length) expect(out[c]).toBe(base[c]);
            }
          }
          else if (u > ease) {
            onRun++;
            if (u > len / m.pxPerMetre + ease) offshore++;
            expect(out[cell(pt)]).toBe(OVER_BUILDINGS);
          } else if (u < -ease - BAND_METRES) expect(out[cell(pt)]).toBe(base[cell(pt)]);
        }
      }
    }
    expect(onRun).toBeGreaterThan(100);
    expect(offshore).toBeGreaterThan(20);
  });
});

describe("the iPhone app's copy of BART's run", () => {
  it("has the page's reference points and ease (TunnelFade.swift)", () => {
    const swift = readFileSync(new URL("../../../ios/TinyTransit/Logic/TunnelFade.swift", import.meta.url), "utf8");
    const point = (name: string) => {
      const r = new RegExp(`${name} = LatLon\\(lat: (-?[\\d.]+), lon: (-?[\\d.]+)\\)`).exec(swift);
      return r ? { lat: Number(r[1]), lon: Number(r[2]) } : null;
    };
    expect(point("bartMarket")).toEqual(BART_STRETCH.market);
    expect(point("bartShore")).toEqual(BART_STRETCH.shore);
    expect(Number(/stretchEaseMetres = ([\d.]+)/.exec(swift)?.[1])).toBe(STRETCH_EASE_METRES);
    expect(Number(/static let overBuildings = (\d+)/.exec(swift)?.[1])).toBe(OVER_BUILDINGS);
  });
});
