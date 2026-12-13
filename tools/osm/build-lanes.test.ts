import { beforeAll, describe, expect, it } from "vitest";
import type { Pt } from "../../shared/src/geo";
import { signalGreen, type Lane, type LaneData } from "../../shared/src/lanes";
import { metresBetween } from "../../shared/src/project";
import { buildLanes, CLIP_METRES, carAllowed, loadStatic, parseSpeed, profile, spineDistance, spinesXY, type BuildReport } from "./build-lanes";
import { corridorSpines, readCache, type OsmNode, type OsmWay, type OverpassResponse } from "./overpass";
import { fromMetres, toMetres } from "../../shared/src/project";

const ORIGIN = { lat: 37.778, lon: -122.415 };
const xy = (p: Pt) => {
  const m = toMetres(ORIGIN, { lat: p[0], lon: p[1] });
  return { x: m.e, y: m.n };
};
/** Compass bearing in degrees of a lane's overall direction. */
function bearing(l: Lane): number {
  const a = xy(l.points[0]!);
  const b = xy(l.points[l.points.length - 1]!);
  return ((Math.atan2(b.x - a.x, b.y - a.y) * 180) / Math.PI + 360) % 360;
}
const angleBetween = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
};
/** Lanes whose polyline passes within r metres of p and run within 25 degrees of the given bearing. */
function lanesNear(data: LaneData, p: Pt, r: number, bearingDeg: number): Lane[] {
  return data.lanes.filter(
    (l) =>
      l.points.length > 1 &&
      metresBetween({ lat: l.points[0]![0], lon: l.points[0]![1] }, { lat: p[0], lon: p[1] }) < 400 &&
      spineDistance([l.points.map(xy)], xy(p)) <= r &&
      angleBetween(bearing(l), bearingDeg) <= 25,
  );
}

// Market St runs about 45 degrees east of north here; eastbound is toward the Embarcadero.
const EASTBOUND = 45;
const WESTBOUND = 225;
// Points on Market, placed by distance along the street from the Embarcadero.
const MARKET_POWELL_5TH: Pt = [37.7848, -122.40703]; // 1520 m: between 4th and 5th, at Powell
const MARKET_10TH_11TH: Pt = [37.776, -122.41816]; // 2900 m: between 10th and 11th
const MARKET_GOUGH: Pt = [37.7727, -122.42237]; // 3420 m: between Gough and Valencia, west of Van Ness

describe("tag rules", () => {
  it("reads speeds in mph and km/h", () => {
    expect(parseSpeed("25 mph")).toBe(40);
    expect(parseSpeed("30")).toBe(30);
    expect(parseSpeed("signals")).toBeUndefined();
  });

  it("splits lanes by direction and marks designated bus lanes", () => {
    const p = profile({ highway: "primary", lanes: "4", "lanes:forward": "2", "lanes:backward": "2", "bus:lanes:forward": "designated|yes" });
    expect(p.forward.map((l) => l.transitOnly)).toEqual([true, false]);
    expect(p.backward.map((l) => l.transitOnly)).toEqual([false, false]);
  });

  it("gives a one-way street with a contraflow bus lane one transit-only lane back", () => {
    const p = profile({ highway: "secondary", oneway: "yes", lanes: "3", "oneway:bus": "no" });
    expect(p.forward).toHaveLength(3);
    expect(p.backward.map((l) => l.transitOnly)).toEqual([true]);
  });

  it("puts a bus lane on the side busway names, else on the kerb side", () => {
    const left = profile({ highway: "primary", oneway: "yes", lanes: "3", "busway:left": "lane", "lanes:psv": "1" });
    expect(left.forward.map((l) => l.transitOnly)).toEqual([true, false, false]);
    const count = profile({ highway: "primary", oneway: "yes", lanes: "2", "lanes:bus": "1" });
    expect(count.forward.map((l) => l.transitOnly)).toEqual([false, true]);
  });

  it("bans cars by direction", () => {
    const tags = { highway: "primary", "motor_vehicle:forward": "no", psv: "yes" };
    expect(carAllowed(tags, "forward")).toBe(false);
    expect(carAllowed(tags, "backward")).toBe(true);
    expect(carAllowed({ highway: "busway" }, "forward")).toBe(false);
  });
});

describe("a synthetic crossroads", () => {
  // A two-way street (2 lanes each way) running east-west, crossed by a one-way street (2 lanes,
  // northbound) with a signal at the crossing. The corridor runs 100 m either side of the crossing
  // along the east-west street, so that street is cut 245 m out and the other one 145 m out.
  const at = (e: number, n: number) => fromMetres(ORIGIN, e, n);
  const node = (id: number, e: number, n: number, tags?: Record<string, string>): OsmNode => ({ type: "node", id, ...at(e, n), tags });
  const osm: OverpassResponse = {
    elements: [
      node(1, -400, 0),
      node(2, 0, 0, { highway: "traffic_signals" }),
      node(3, 400, 0),
      node(4, 0, -400),
      node(5, 0, 400),
      { type: "way", id: 10, nodes: [1, 2, 3], tags: { highway: "primary", lanes: "4", maxspeed: "25 mph" } },
      { type: "way", id: 20, nodes: [4, 2, 5], tags: { highway: "secondary", lanes: "2", oneway: "yes" } },
    ],
  };
  const spine: Pt[] = [[at(-100, 0).lat, at(-100, 0).lon], [at(100, 0).lat, at(100, 0).lon]];
  const { data } = buildLanes(osm, [spine]);
  const northing = (l: Lane) => xy(l.points[0]!).y;
  const easting = (l: Lane) => xy(l.points[0]!).x;

  it("offsets each lane from the centreline at 3.3 m per lane", () => {
    // Coordinates are rounded to 6 decimals (about 0.1 m), so compare to 0.06 m.
    const offsets = (bearingDeg: number, across: (l: Lane) => number) =>
      [...new Set(data.lanes.filter((l) => angleBetween(bearing(l), bearingDeg) < 5).map((l) => Math.round(across(l) * 10) / 10))]
        .sort((a, b) => a - b);
    const near = (got: number[], want: number[]) => {
      expect(got).toHaveLength(want.length);
      got.forEach((g, i) => expect(Math.abs(g - want[i]!)).toBeLessThan(0.11));
    };
    near(offsets(90, northing), [-4.95, -1.65]); // eastbound: right of the direction of travel is south
    near(offsets(270, northing), [1.65, 4.95]);
    near(offsets(0, easting), [-1.65, 1.65]); // the one-way street is centred on its centreline
    expect(data.lanes.every((l) => angleBetween(bearing(l), 180) > 5)).toBe(true); // nothing drives south
  });

  it("cuts the street at the clip line and joins lanes through the crossing", () => {
    const ends = data.lanes.filter((l) => l.next.length === 0).map((l) => xy(l.points[l.points.length - 1]!));
    expect(ends).toHaveLength(6); // 2 lanes each way off the east-west street, 2 north
    for (const p of ends) {
      if (Math.abs(p.x) > 10) expect(Math.abs(p.x)).toBeCloseTo(100 + CLIP_METRES, 0);
      else expect(p.y).toBeCloseTo(CLIP_METRES, 0);
    }
    const byId = new Map(data.lanes.map((l) => [l.id, l]));
    const intoCrossing = data.lanes.filter((l) => l.next.length > 0 && byId.get(l.next[0]!)!.next.length > 0);
    expect(intoCrossing.length).toBeGreaterThan(0);
    for (const l of intoCrossing)
      for (const c of l.next) {
        const conn = byId.get(c)!;
        const gap = Math.hypot(xy(l.points[l.points.length - 1]!).x - xy(conn.points[0]!).x, xy(l.points[l.points.length - 1]!).y - xy(conn.points[0]!).y);
        expect(gap).toBeLessThan(0.2);
      }
  });

  it("gives the two crossing directions alternating phases", () => {
    expect(data.signals).toHaveLength(2);
    const [a, b] = data.signals as [LaneData["signals"][number], LaneData["signals"][number]];
    expect(a.phaseSec).toBe(b.phaseSec);
    expect(a.lanes.length + b.lanes.length).toBe(6); // 4 east-west approaches, 2 northbound
    for (let t = 0; t < 4 * a.phaseSec; t += 0.5) expect(signalGreen(a, t)).not.toBe(signalGreen(b, t));
  });
});

describe("lanes from the cached Overpass response", () => {
  let data: LaneData;
  let report: BuildReport;
  const spines = corridorSpines(loadStatic());
  const spineXY = spinesXY(spines);

  beforeAll(() => {
    ({ data, report } = buildLanes(readCache(), spines));
  });

  it("marks Market St between Powell and 5th transit-only in both directions", () => {
    const east = lanesNear(data, MARKET_POWELL_5TH, 20, EASTBOUND);
    const west = lanesNear(data, MARKET_POWELL_5TH, 20, WESTBOUND);
    expect(east.length).toBeGreaterThan(0);
    expect(west.length).toBeGreaterThan(0);
    // Private cars have been banned from this stretch of Market in both directions since 2020.
    expect([...east, ...west].filter((l) => !l.transitOnly).map((l) => l.id)).toEqual([]);
  });

  it("lets cars drive Market eastbound only, between 11th and 10th", () => {
    // The eastbound ban starts at 10th St, the westbound one runs to Van Ness.
    expect(lanesNear(data, MARKET_10TH_11TH, 20, EASTBOUND).some((l) => !l.transitOnly)).toBe(true);
    const west = lanesNear(data, MARKET_10TH_11TH, 20, WESTBOUND);
    expect(west.length).toBeGreaterThan(0);
    expect(west.filter((l) => !l.transitOnly).map((l) => l.id)).toEqual([]);
  });

  it("lets cars drive Market west of Van Ness in both directions", () => {
    for (const b of [EASTBOUND, WESTBOUND]) {
      const lanes = lanesNear(data, MARKET_GOUGH, 20, b);
      expect(lanes.some((l) => !l.transitOnly)).toBe(true);
    }
  });

  it("has unique ids and every next id exists", () => {
    const ids = new Set(data.lanes.map((l) => l.id));
    expect(ids.size).toBe(data.lanes.length);
    const missing = data.lanes.flatMap((l) => l.next.filter((n) => !ids.has(n)));
    expect(missing).toEqual([]);
  });

  it("never sends a car lane into a transit-only lane", () => {
    const byId = new Map(data.lanes.map((l) => [l.id, l]));
    const bad = data.lanes.filter((l) => !l.transitOnly && l.next.some((n) => byId.get(n)!.transitOnly));
    expect(bad.map((l) => l.id)).toEqual([]);
  });

  it("has no car dead end inside the area, only at its edge", () => {
    const deadEnds = data.lanes.filter((l) => !l.transitOnly && l.next.length === 0);
    expect(deadEnds.length).toBeGreaterThan(0); // lanes do leave the area
    // The area's edge is where a street's centreline crosses the clip line; a lane offset to one
    // side of a street that crosses the line at a slant ends a few metres short of it.
    const inside = deadEnds.filter((l) => spineDistance(spineXY, xy(l.points[l.points.length - 1]!)) < CLIP_METRES - 10);
    expect(inside.map((l) => l.id)).toEqual([]);
  });

  it("puts each signal within 15 m of an intersection and lists real approach lanes", () => {
    const raw = readCache();
    const nodes = new Map(raw.elements.filter((e): e is OsmNode => e.type === "node").map((n) => [n.id, n]));
    const ways = raw.elements.filter((e): e is OsmWay => e.type === "way");
    // An intersection: a node shared by two or more roads.
    const count = new Map<number, number>();
    for (const w of ways) for (const id of new Set(w.nodes)) count.set(id, (count.get(id) ?? 0) + 1);
    const intersections = [...count.entries()].filter(([, c]) => c >= 2).map(([id]) => nodes.get(id)!);
    const byId = new Map(data.lanes.map((l) => [l.id, l]));
    expect(data.signals.length).toBeGreaterThan(20);
    for (const s of data.signals) {
      const nearest = Math.min(...intersections.map((n) => metresBetween(n, s)));
      expect(nearest, s.id).toBeLessThanOrEqual(15);
      expect(s.lanes.length, s.id).toBeGreaterThan(0);
      for (const id of s.lanes) {
        const l = byId.get(id);
        expect(l, `${s.id} lane ${id}`).toBeDefined();
        expect(l!.transitOnly).toBe(false);
        const end = l!.points[l!.points.length - 1]!;
        expect(metresBetween({ lat: end[0], lon: end[1] }, s), `${s.id} lane ${id}`).toBeLessThan(60);
      }
      expect(s.phaseSec).toBeGreaterThan(0);
      expect(s.offsetSec).toBeGreaterThanOrEqual(0);
      expect(s.offsetSec).toBeLessThan(2 * s.phaseSec);
    }
  });

  it("is deterministic", () => {
    expect(JSON.stringify(buildLanes(readCache(), spines).data)).toBe(JSON.stringify(data));
  });

  it("matches the committed lanes.json", async () => {
    const committed = (await import("../../shared/data/lanes.json", { with: { type: "json" } })).default as LaneData;
    // Exact apart from coordinates, which may differ in the last digit between Node versions.
    const strip = (d: LaneData) => JSON.stringify({ ...d, lanes: d.lanes.map((l) => ({ ...l, points: l.points.length })) });
    expect(strip(committed)).toBe(strip(data));
    data.lanes.forEach((l, i) =>
      l.points.forEach((p, j) => {
        const q = committed.lanes[i]!.points[j]!;
        expect(Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]), l.id).toBeLessThan(3e-6);
      }),
    );
    expect(report.edges).toBeGreaterThan(0);
  });
});
