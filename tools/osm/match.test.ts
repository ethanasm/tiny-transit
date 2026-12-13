import { describe, expect, it } from "vitest";
import { cumulative, type Pt } from "../../shared/src/geo";
import { fromMetres, toMetres } from "../../shared/src/project";
import { buildGraph, deloop, despur, matchLine } from "./match";
import type { OsmElement, OverpassResponse } from "./overpass";

const ORIGIN = { lat: 37.778, lon: -122.415 };
const at = (e: number, n: number): Pt => {
  const p = fromMetres(ORIGIN, e, n);
  return [p.lat, p.lon];
};
const en = (p: Pt) => toMetres(ORIGIN, { lat: p[0], lon: p[1] });

/** A small OSM extract from ways given as metre coordinates (each way gets its own nodes, shared where they coincide). */
function osm(ways: { pts: [number, number][]; tags: Record<string, string> }[]): OverpassResponse {
  const ids = new Map<string, number>();
  const elements: OsmElement[] = [];
  const node = (e: number, n: number) => {
    const k = `${e},${n}`;
    let id = ids.get(k);
    if (id === undefined) {
      ids.set(k, (id = ids.size + 1));
      const [lat, lon] = at(e, n);
      elements.push({ type: "node", id, lat, lon });
    }
    return id;
  };
  ways.forEach((w, i) => elements.push({ type: "way", id: 1000 + i, nodes: w.pts.map(([e, n]) => node(e, n)), tags: w.tags }));
  return { elements };
}

/** Distance from p to the nearest of the polylines (metre coordinates). */
function distTo(lines: [number, number][][], p: { e: number; n: number }): number {
  let best = Infinity;
  for (const l of lines) {
    for (let i = 1; i < l.length; i++) {
      const [ax, ay] = l[i - 1]!;
      const [bx, by] = l[i]!;
      const dx = bx - ax;
      const dy = by - ay;
      const t = Math.max(0, Math.min(1, ((p.e - ax) * dx + (p.n - ay) * dy) / (dx * dx + dy * dy)));
      best = Math.min(best, Math.hypot(p.e - (ax + t * dx), p.n - (ay + t * dy)));
    }
  }
  return best;
}

const length = (pts: Pt[]) => cumulative(pts).at(-1)!;

// A street grid with 120 m blocks: avenues run north (e = 0, 120, 240), streets east (n = 0, 120, 240, 360).
const avenues: [number, number][][] = [0, 120, 240].map((e) => [
  [e, -60],
  [e, 0],
  [e, 120],
  [e, 240],
  [e, 360],
  [e, 420],
]);
const streets: [number, number][][] = [0, 120, 240, 360].map((n) => [
  [-60, n],
  [0, n],
  [120, n],
  [240, n],
  [300, n],
]);
const grid = osm([...avenues, ...streets].map((pts) => ({ pts, tags: { highway: "residential" } })));

describe("matchLine", () => {
  it("puts a coarse chord on the street it cuts across", () => {
    // Up avenue e = 0 from n = 0 to n = 240, then east along n = 240 to e = 240: drawn by GTFS as two
    // chords that cut the corner by up to 25 m.
    const gtfs = [at(5, 0), at(-15, 220), at(240, 245)];
    const { points, matched } = matchLine(buildGraph(grid, "road"), gtfs);
    expect(matched).toBe(1);
    for (const p of points) expect(distTo([avenues[0]!, streets[2]!], en(p))).toBeLessThan(0.5);
    // The real route: 240 m north and 240 m east.
    expect(length(points)).toBeGreaterThan(470);
    expect(length(points)).toBeLessThan(490);
  });

  it("does not wander onto a parallel street", () => {
    const gtfs = [at(10, 10), at(10, 350)]; // 10 m east of avenue 0, 110 m west of avenue 120
    const { points } = matchLine(buildGraph(grid, "road"), gtfs);
    for (const p of points) expect(Math.abs(en(p).e)).toBeLessThan(0.5);
  });

  it("keeps the GTFS position where no road is near", () => {
    const gtfs = [at(0, 0), at(0, 120), at(600, 120)]; // the last 300 m are off the grid
    const { points, matched } = matchLine(buildGraph(grid, "road"), gtfs);
    expect(matched).toBeLessThan(0.75);
    const end = en(points.at(-1)!);
    expect(end.e).toBeCloseTo(600, 0);
    expect(end.n).toBeCloseTo(120, 0);
  });

  it("does not leave out-and-back spurs at a jittery corner", () => {
    // Samples that overshoot the corner at (0, 120) by 30 m before turning east.
    const gtfs = [at(2, 0), at(-2, 150), at(30, 121), at(120, 119)];
    const { points } = matchLine(buildGraph(grid, "road"), gtfs);
    const ps = points.map(en);
    for (let i = 1; i + 1 < ps.length; i++) {
      const a = ps[i - 1]!;
      const b = ps[i]!;
      const c = ps[i + 1]!;
      const cos =
        ((b.e - a.e) * (c.e - b.e) + (b.n - a.n) * (c.n - b.n)) / (Math.hypot(b.e - a.e, b.n - a.n) * Math.hypot(c.e - b.e, c.n - b.n));
      expect(cos, `turn at vertex ${i}`).toBeGreaterThan(-0.5);
    }
  });

  it("is deterministic", () => {
    const gtfs = [at(5, 0), at(-15, 220), at(240, 245)];
    const a = matchLine(buildGraph(grid, "road"), gtfs);
    const b = matchLine(buildGraph(grid, "road"), gtfs);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("matches rail lines to rails in the open, never to rails in a tunnel", () => {
    // A surface track and, 15 m off it, a track in a tunnel that the GTFS shape is nearer to.
    const tracks = osm([
      { pts: [[0, 0], [0, 400]], tags: { railway: "tram" } },
      { pts: [[15, 0], [15, 400]], tags: { railway: "light_rail", tunnel: "yes", layer: "-1" } },
    ]);
    const { points } = matchLine(buildGraph(tracks, "rail"), [at(12, 20), at(12, 380)]);
    for (const p of points) expect(Math.abs(en(p).e)).toBeLessThan(0.5);
  });

  it("lets buses use road tunnels and underpasses", () => {
    const roads = osm([
      { pts: [[0, 0], [0, 400]], tags: { highway: "primary", tunnel: "yes" } },
      { pts: [[20, 0], [20, 400]], tags: { highway: "service" } },
    ]);
    const { points } = matchLine(buildGraph(roads, "road"), [at(4, 20), at(4, 380)]);
    for (const p of points) expect(Math.abs(en(p).e)).toBeLessThan(0.5);
  });

  it("prefers the carriageway that runs the bus's way on a divided road", () => {
    // Two one-way carriageways 12 m apart; the shape runs north down the middle.
    const roads = osm([
      { pts: [[-6, 0], [-6, 400]], tags: { highway: "primary", oneway: "yes" } }, // northbound
      { pts: [[6, 400], [6, 0]], tags: { highway: "primary", oneway: "yes" } }, // southbound
    ]);
    const { points } = matchLine(buildGraph(roads, "road"), [at(0.5, 20), at(0.5, 380)]);
    for (const p of points) expect(en(p).e).toBeCloseTo(-6, 0);
  });
});

describe("despur", () => {
  it("cuts a short out-and-back and keeps real corners", () => {
    const line = [
      { e: 0, n: 0 },
      { e: 0, n: 100 },
      { e: 0, n: 125 }, // 25 m past the corner and back
      { e: 0, n: 100 },
      { e: 100, n: 100 },
    ];
    expect(despur(line)).toEqual([
      { e: 0, n: 0 },
      { e: 0, n: 100 },
      { e: 100, n: 100 },
    ]);
    // A 90° corner stays.
    expect(despur([line[0]!, line[1]!, line[4]!])).toHaveLength(3);
  });
});

describe("deloop", () => {
  it("cuts a small loop back through a point the line already passed", () => {
    // South down one carriageway, on past the turn, round by the other carriageway and back
    // through the junction before heading west: the 28 at Van Ness and Lombard.
    const line = [
      { e: 0, n: 100 },
      { e: 0, n: -10 }, // 10 m past the turn at (0, 0)
      { e: 14, n: 0 },
      { e: -40, n: 0 }, // back through (0, 0), going west
      { e: -300, n: 0 },
    ];
    // The turn is now at the junction; the vertex west of it stays where it was.
    expect(deloop(line)).toEqual([
      { e: 0, n: 100 },
      { e: 0, n: 0 },
      { e: -40, n: 0 },
      { e: -300, n: 0 },
    ]);
  });

  it("cuts a loop that returns to one of its own vertices", () => {
    const line = [
      { e: 0, n: 0 },
      { e: 100, n: 0 },
      { e: 110, n: 15 },
      { e: 90, n: 15 },
      { e: 100, n: 0 },
      { e: 200, n: 0 },
    ];
    expect(deloop(line)).toEqual([
      { e: 0, n: 0 },
      { e: 100, n: 0 },
      { e: 200, n: 0 },
    ]);
  });

  it("keeps a loop round a block, a plain corner and a crossing far along the line", () => {
    const block = [
      { e: 0, n: 0 },
      { e: 100, n: 0 },
      { e: 100, n: 100 },
      { e: 50, n: 100 },
      { e: 50, n: -50 }, // crosses the first leg after 200 m of path
    ];
    expect(deloop(block)).toEqual(block);
    // Two long legs joined by a short one: 80 m of whole segments between the two that cross, but
    // 160 m all the way round, which is what counts.
    const narrow = [
      { e: 0, n: 0 },
      { e: 100, n: 0 },
      { e: 100, n: 30 },
      { e: 50, n: 30 },
      { e: 50, n: -50 },
    ];
    expect(deloop(narrow)).toEqual(narrow);
    const corner = [
      { e: 0, n: 0 },
      { e: 100, n: 0 },
      { e: 100, n: 100 },
    ];
    expect(deloop(corner)).toEqual(corner);
  });
});
