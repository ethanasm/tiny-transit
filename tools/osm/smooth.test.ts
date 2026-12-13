import { describe, expect, it } from "vitest";
import { fromMetres, toMetres } from "../../shared/src/project";
import { snapToPortal } from "../gtfs/build-static";
import { TUNNELS } from "../gtfs/corridor";
import { buildGraph, ORIGIN, routeAlong } from "./match";
import type { OsmElement, OverpassResponse } from "./overpass";
import { centreTwinTracks, type EN, maxTurnDegrees, resample, roundCorners, shareCourse, taperEnd, underStreetMiddle } from "./smooth";
import { portals, readTunnelsCache } from "./tunnels";

/** A small OSM extract from ways given as metre coordinates (nodes shared where they coincide). */
function osm(ways: { pts: [number, number][]; tags: Record<string, string> }[]): OverpassResponse {
  const ids = new Map<string, number>();
  const elements: OsmElement[] = [];
  const node = (e: number, n: number) => {
    const k = `${e},${n}`;
    let id = ids.get(k);
    if (id === undefined) {
      ids.set(k, (id = ids.size + 1));
      const p = fromMetres(ORIGIN, e, n);
      elements.push({ type: "node", id, lat: p.lat, lon: p.lon });
    }
    return id;
  };
  ways.forEach((w, i) => elements.push({ type: "way", id: 1000 + i, nodes: w.pts.map(([e, n]) => node(e, n)), tags: w.tags }));
  return { elements };
}

const subway = { railway: "light_rail", tunnel: "yes", layer: "-2" };
const line = (...pts: [number, number][]): EN[] => pts.map(([e, n]) => ({ e, n }));
const dist = (a: EN, b: EN) => Math.hypot(a.e - b.e, a.n - b.n);

describe("roundCorners", () => {
  it("keeps a straight line straight, ends and all", () => {
    expect(roundCorners(line([0, 0], [50, 0.2], [100, 0]))).toEqual(line([0, 0], [100, 0]));
  });

  it("turns a right-angle corner into an arc tangent to both straights", () => {
    const out = roundCorners(line([0, 0], [100, 0], [100, 100]), { maxRadius: 30 });
    expect(out[0]).toEqual({ e: 0, n: 0 });
    expect(out.at(-1)).toEqual({ e: 100, n: 100 });
    expect(maxTurnDegrees(out)).toBeLessThanOrEqual(3.01);
    // The arc is the 30 m circle centred at (70, 30), from (70, 0) to (100, 30).
    const arc = out.filter((p) => p.e > 70.01 && p.n < 29.99);
    expect(arc.length).toBeGreaterThan(5);
    for (const p of arc) expect(dist(p, { e: 70, n: 30 })).toBeCloseTo(30, 6);
  });

  it("shrinks the radius to fit between two corners close together", () => {
    // A jog: two 90° turns 10 m apart can each use only 5 m of the straight between them.
    const out = roundCorners(line([0, 0], [100, 0], [100, 10], [200, 10]), { maxRadius: 300 });
    expect(maxTurnDegrees(out)).toBeLessThanOrEqual(3.01);
    for (const p of out) expect(p.n).toBeGreaterThanOrEqual(-1e-9);
    expect(out.some((p) => Math.abs(p.e - 100) < 6 && p.n > 2 && p.n < 8)).toBe(true);
  });

  it("follows a curve drawn as a few OSM vertices without leaving it by more than a metre", () => {
    // A 40 m radius quarter circle as 7 vertices, then straights.
    const R = 40;
    const curve: EN[] = [{ e: -50, n: 0 }];
    for (let k = 0; k <= 6; k++) {
      const a = -Math.PI / 2 + (k / 6) * (Math.PI / 2);
      curve.push({ e: R * Math.cos(a), n: R + R * Math.sin(a) });
    }
    curve.push({ e: R, n: R + 50 });
    const out = roundCorners(curve, { maxRadius: 400 });
    expect(maxTurnDegrees(out)).toBeLessThanOrEqual(3.01);
    for (const p of out) {
      if (p.e > 0 && p.n < R) expect(Math.abs(dist(p, { e: 0, n: R }) - R)).toBeLessThan(1);
    }
  });
});

describe("centreTwinTracks", () => {
  const tracks = osm([
    { pts: [[0, 0], [300, 0]], tags: subway },
    { pts: [[0, 4], [300, 4]], tags: subway },
    { pts: [[100, 0], [130, 4]], tags: { ...subway, service: "crossover" } },
  ]);
  const g = buildGraph(tracks, "metro-tunnel");

  it("moves a route on either track of a double-track tunnel onto the middle", () => {
    for (const p of centreTwinTracks(line([0, 0], [300, 0]), g)) expect(p.n).toBeCloseTo(2, 6);
    for (const p of centreTwinTracks(line([300, 4], [0, 4]), g)) expect(p.n).toBeCloseTo(2, 6);
  });

  it("leaves single track alone, and eases off where the bores part", () => {
    const parting = buildGraph(
      osm([
        { pts: [[0, 0], [400, 0]], tags: subway },
        { pts: [[0, 4], [100, 4], [200, 60]], tags: subway },
      ]),
      "metro-tunnel",
    );
    const out = centreTwinTracks(line([0, 0], [400, 0]), parting);
    const at = (e: number) => out.reduce((a, b) => (Math.abs(b.e - e) < Math.abs(a.e - e) ? b : a));
    expect(at(40).n).toBeCloseTo(2, 3);
    expect(at(300).n).toBeCloseTo(0, 6);
    // No step anywhere: consecutive 2 m samples differ sideways by well under a metre.
    for (let i = 1; i < out.length; i++) expect(Math.abs(out[i]!.n - out[i - 1]!.n)).toBeLessThan(0.3);
  });
});

describe("underStreetMiddle", () => {
  it("pulls a subway drawn beside the middle of a divided street onto the middle", () => {
    const street = buildGraph(
      osm([
        { pts: [[-50, -6], [400, -6]], tags: { highway: "primary", oneway: "yes" } },
        { pts: [[400, 6], [-50, 6]], tags: { highway: "primary", oneway: "yes" } },
      ]),
      "street",
    );
    const out = underStreetMiddle(line([0, 4], [300, 4]), street);
    for (const p of out) expect(p.n).toBeCloseTo(0, 6);
  });

  it("keeps the course of a subway that leaves the street under a block", () => {
    const street = buildGraph(osm([{ pts: [[-50, 0], [400, 0]], tags: { highway: "primary" } }]), "street");
    // Runs under the street, then turns off at 45° under the buildings.
    const route = resample(line([0, 3], [150, 3], [300, 153]), 2);
    const out = underStreetMiddle(route, street);
    const near = (e: number, n: number) => out.reduce((a, b) => (dist(b, { e, n }) < dist(a, { e, n }) ? b : a));
    expect(near(50, 3).n).toBeCloseTo(0, 3);
    const off = near(260, 113);
    expect(dist(off, { e: 260, n: 113 })).toBeLessThan(0.5);
  });

  it("ignores streets that cross it", () => {
    const street = buildGraph(osm([{ pts: [[100, -50], [100, 50]], tags: { highway: "primary" } }]), "street");
    for (const p of underStreetMiddle(line([0, 3], [300, 3]), street)) expect(p.n).toBeCloseTo(3, 6);
  });
});

describe("portals", () => {
  it("finds where a running tunnel track meets a surface track, and only there", () => {
    const r = osm([
      { pts: [[0, 0], [100, 0]], tags: subway },
      { pts: [[100, 0], [200, 0]], tags: { railway: "light_rail" } },
      { pts: [[50, 0], [60, 20]], tags: { ...subway, service: "spur" } },
      { pts: [[60, 20], [80, 40]], tags: { railway: "light_rail" } },
    ]);
    const found = portals(r);
    expect(found).toHaveLength(1);
    const p = fromMetres(ORIGIN, 100, 0);
    expect(found[0]!.lat).toBeCloseTo(p.lat, 7);
    expect(found[0]!.lon).toBeCloseTo(p.lon, 7);
  });

  it("moves a tunnel end read off a map to the nearest portal within reach", () => {
    const portal = fromMetres(ORIGIN, 0, 0);
    expect(snapToPortal(fromMetres(ORIGIN, 90, 40), [portal])).toEqual(portal);
    const far = fromMetres(ORIGIN, 500, 0);
    expect(snapToPortal(far, [portal])).toEqual(far);
  });
});

describe("underStreetMiddle with rails", () => {
  it("takes the middle of the street from its surface tracks before its road ways", () => {
    const g = osm([
      { pts: [[-50, -4], [400, -4]], tags: { highway: "tertiary", oneway: "yes" } },
      { pts: [[-50, 2], [400, 2]], tags: { highway: "tertiary" } },
      { pts: [[-50, 0.5], [400, 0.5]], tags: { railway: "tram" } },
      { pts: [[-50, 4.5], [400, 4.5]], tags: { railway: "tram" } },
      { pts: [[100, 4.5], [130, 10]], tags: { railway: "tram", service: "siding" } },
    ]);
    const out = underStreetMiddle(line([0, -6], [300, -6]), buildGraph(g, "rail"), buildGraph(g, "street"));
    for (const p of out) expect(p.n).toBeCloseTo(2.5, 6);
  });
});

describe("shareCourse", () => {
  it("puts a line running half a metre off one already drawn exactly onto it, and lets it part at a junction", () => {
    const drawnLine = line([0, 0], [100, 0], [200, 0]);
    // Runs 0.5 m off, then from 120 m turns away at 10° (a junction).
    const own = line([0, 0.5], [120, 0.5], [320, 35.8]);
    const out = shareCourse(own, [drawnLine]);
    for (const p of out.filter((q) => q.e <= 110)) expect(p.n).toBeCloseTo(0, 9);
    const far = out.at(-1)!;
    expect(far.e).toBeCloseTo(320, 6);
    expect(far.n).toBeCloseTo(35.8, 6);
    expect(maxTurnDegrees(resample(out, 4))).toBeLessThan(12);
  });

  it("leaves a crossing line alone", () => {
    const out = shareCourse(line([50, -100], [50, 100]), [line([0, 0], [100, 0])]);
    expect(out).toEqual(line([50, -100], [50, 100]));
  });
});

describe("routeAlong", () => {
  const toPt = ([e, n]: [number, number]): [number, number] => {
    const p = fromMetres(ORIGIN, e, n);
    return [p.lat, p.lon];
  };
  const toEN = (p: [number, number]): EN => toMetres(ORIGIN, { lat: p[0], lon: p[1] });
  // An L-shaped bore with a second bore alongside the first leg that leads elsewhere.
  const g = buildGraph(
    osm([
      { pts: [[0, 0], [0, 200], [200, 200]], tags: subway },
      { pts: [[25, 0], [25, 180], [25, 400]], tags: subway },
    ]),
    "metro-tunnel",
  );

  it("follows the track round a corner a coarse shape cuts", () => {
    const out = routeAlong(g, [[0, 0], [30, 170], [200, 200]].map((p) => toPt(p as [number, number])))!;
    expect(out).not.toBeNull();
    const pts = out.map(toEN);
    const nearL = (p: EN) => Math.min(p.n <= 200 ? Math.abs(p.e) : Infinity, p.e >= 0 ? Math.abs(p.n - 200) : Infinity);
    for (const p of pts) expect(nearL(p)).toBeLessThan(0.5);
    expect(pts.some((p) => dist(p, { e: 0, n: 200 }) < 0.5)).toBe(true);
  });

  it("gives up when no track runs near the shape", () => {
    expect(routeAlong(g, [[500, 0], [500, 300]].map((p) => toPt(p as [number, number])))).toBeNull();
  });
});

describe("taperEnd", () => {
  const straight = resample(line([0, 0], [0, 100]), 2);

  it("moves the end onto the target and leaves the line alone past the taper", () => {
    const out = taperEnd(straight, { e: 6, n: 100 }, "end", 40);
    expect(dist(out.at(-1)!, { e: 6, n: 100 })).toBeLessThan(1e-9);
    for (const p of out.filter((q) => q.n <= 60)) expect(p.e).toBe(0);
    // Half way along the taper, half the shift.
    expect(out.find((p) => Math.abs(p.n - 80) < 1e-6)!.e).toBeCloseTo(3, 6);
  });

  it("bends no more than the gap over the taper allows", () => {
    const out = taperEnd(straight, { e: -8, n: 0 }, "start", 40);
    expect(out[0]).toEqual({ e: -8, n: 0 });
    expect(maxTurnDegrees(out)).toBeLessThan(12);
  });
});

describe("the tunnel ends in corridor.ts, snapped to the cached OSM portals", () => {
  const ps = portals(readTunnelsCache()!);
  const near = (p: { lat: number; lon: number }, lat: number, lon: number) => toMetres({ lat, lon }, p);
  // Where each end lands. A cache refresh that moves one, or a new portal nearer a hand-read end,
  // fails here instead of quietly moving a portal.
  const expected: [string, number, number][] = [
    ["Embarcadero (Folsom)", 37.79204, -122.39082],
    ["Duboce", 37.76955, -122.42717],
    ["Sunset Tunnel east", 37.76924, -122.43451],
    ["Central Subway (4th St)", 37.78031, -122.39898],
  ];
  const snapped = Object.values(TUNNELS).flatMap((pairs) => pairs.flat()).map((p) => snapToPortal(p, ps));

  for (const [name, lat, lon] of expected) {
    it(`puts the ${name} portal where OSM's tunnel ends`, () => {
      const hits = snapped.filter((p) => {
        const d = near(p, lat, lon);
        return Math.hypot(d.e, d.n) < 3;
      });
      expect(hits.length, name).toBeGreaterThan(0);
    });
  }

  it("moves each hand-read end by the expected distance, and leaves the ends with no portal near alone", () => {
    // Metres each end moves, ±5: West Portal and Chinatown are outside the cache or a dead end.
    const moves: [string, number, number, number][] = [
      ["Embarcadero (Folsom)", 37.79204, -122.39082, 0],
      ["Duboce", 37.7694, -122.428, 75],
      ["Sunset Tunnel east", 37.76924, -122.43451, 1],
      ["Sunset Tunnel west", 37.76642, -122.4487, 0],
      ["West Portal", 37.7406, -122.4658, 0],
      ["Chinatown", 37.7975, -122.4085, 0],
      ["Central Subway (4th St)", 37.78031, -122.39898, 0],
    ];
    const ends = Object.values(TUNNELS).flatMap((pairs) => pairs.flat());
    for (const end of ends) {
      const row = moves.find(([, lat, lon]) => Math.hypot(toMetres(end, { lat, lon }).e, toMetres(end, { lat, lon }).n) < 70);
      expect(row, `${end.lat},${end.lon} is not in the table`).toBeDefined();
      const d = toMetres(end, snapToPortal(end, ps));
      expect(Math.abs(Math.hypot(d.e, d.n) - row![3]), row![0]).toBeLessThanOrEqual(5);
    }
  });
});
