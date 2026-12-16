// Checks the street shapes in the committed static.json against the cached OSM roads and rails
// they were map-matched to. Runs without the GTFS zips, so CI runs it.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { Shape, StaticData } from "../../shared/src/contract";
import { cumulative, type Pt, projectOnLine, slice } from "../../shared/src/geo";
import { metresBetween, toMetres } from "../../shared/src/project";
import { joinStretches } from "../../shared/src/tube";
import { buildGraph, type Graph, ORIGIN } from "../osm/match";
import { offsetAt, offsets } from "../osm/offsets";
import type { OsmNode, OsmWay } from "../osm/overpass";
import { readRoutesCache } from "../osm/routes";
import { maxTurnDegrees } from "../osm/smooth";
import { TUNNELS } from "./corridor";

const data = JSON.parse(readFileSync(new URL("../../shared/data/static.json", import.meta.url), "utf8")) as StaticData;
const osm = readRoutesCache()!;
const modeOf = new Map(data.lines.map((l) => [`${l.agency}:${l.line}`, l.mode]));
const street = data.shapes.filter((s) => s.agency === "muni" && s.level === "street");

/** OSM centreline of the named road, as polylines. */
function road(name: string): Pt[][] {
  const nodes = new Map(osm.elements.filter((e): e is OsmNode => e.type === "node").map((n) => [n.id, n]));
  return osm.elements
    .filter((e): e is OsmWay => e.type === "way" && e.tags?.name === name && !!e.tags?.highway)
    .map((w) => w.nodes.flatMap((id) => (nodes.has(id) ? [[nodes.get(id)!.lat, nodes.get(id)!.lon] as Pt] : [])));
}

/** Points every `step` metres along a shape. */
function samples(s: Pick<Shape, "points">, step = 5): Pt[] {
  const out: Pt[] = [];
  const pts = s.points as Pt[];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d = metresBetween({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });
    for (let x = 0; x < d; x += step) out.push([a[0] + ((b[0] - a[0]) * x) / d, a[1] + ((b[1] - a[1]) * x) / d]);
  }
  out.push(pts.at(-1)!);
  return out;
}

const shape = (id: string) => {
  const s = data.shapes.find((x) => x.id === id);
  if (!s) throw new Error(`no shape ${id}`);
  return s;
};

// Powell St between Ellis and Washington, where both cable car lines run on it (OSM has no road on
// the block from Market to Ellis, the turntable plaza).
const POWELL_SOUTH = 37.7857;
const POWELL_NORTH = 37.794;

describe("street shapes follow OpenStreetMap", () => {
  let road_: Graph;
  let rail: Graph;
  beforeAll(() => {
    road_ = buildGraph(osm, "road");
    rail = buildGraph(osm, "rail");
  });

  it("keeps the Powell cable cars within a few metres of the Powell St centreline, on a track", () => {
    const powell = road("Powell Street");
    expect(powell.length).toBeGreaterThan(0);
    for (const id of ["muni:PM:outbound:0", "muni:PM:inbound:0", "muni:PH:outbound:0", "muni:PH:inbound:0"]) {
      const toPowell = (p: Pt) => Math.min(...powell.map((l) => projectOnLine(l, { lat: p[0], lon: p[1] }).dist));
      // The samples on Powell (the window also holds a little of Hyde St for the PH, 700 m away).
      const on = samples(shape(id)).filter((p) => p[0] > POWELL_SOUTH && p[0] < POWELL_NORTH && toPowell(p) < 30);
      expect(on.length, id).toBeGreaterThan(150); // about 900 m of Powell
      for (const p of on) {
        // The two tracks run about 1.7 to 2.2 m either side of the centreline OSM draws.
        expect(toPowell(p), `${id} at ${p}`).toBeLessThan(4.5);
        // And on a mapped cable car track (to within the 2 m the shapes are simplified to), not
        // between or beside the tracks: the GTFS shape was up to 4 m off them here.
        expect(offsetAt([rail], p), `${id} off the track at ${p}`).toBeLessThan(2.1);
      }
    }
  });

  it("gives the Powell cable cars Powell St's real length, not a chord's", () => {
    for (const id of ["muni:PM:outbound:0", "muni:PH:outbound:0"]) {
      const on = samples(shape(id), 2).filter((p) => p[0] > POWELL_SOUTH && p[0] < POWELL_NORTH);
      const along = cumulative(on).at(-1)!;
      const direct = metresBetween({ lat: on[0]![0], lon: on[0]![1] }, { lat: on.at(-1)![0], lon: on.at(-1)![1] });
      // Powell is straight here: the shape is as long as the street, to within 1%.
      expect(along / direct, id).toBeLessThan(1.01);
      expect(direct, id).toBeGreaterThan(850);
    }
  });

  it("puts every street shape on its own network: buses on roads, cable cars, the F and Metro on rails", () => {
    for (const line of new Set(street.map((s) => s.line))) {
      const mode = modeOf.get(`muni:${line}`);
      const o = offsets(
        street.filter((s) => s.line === line),
        [mode === "bus" ? road_ : rail],
      );
      // The cable car lines leave their mapped rails for about 30 m at the Powell & Market turntable.
      expect(o.farShare, `${line} share more than 6 m off`).toBeLessThan(0.015);
      expect(o.p95, `${line} p95 metres off`).toBeLessThan(2.5);
    }
  });

  it("matched shapes do not double back on themselves", () => {
    // The 39 Coit really does: its GTFS shape (3950, points 52 to 81) runs out along Union St to
    // Montgomery and straight back the way it came. It is at the box's north edge, far off the map.
    // Since the Broadway end of the art moved that edge 143 m north, the box cuts the 39 into one more
    // piece first, so the Union St out-and-back is the second inbound piece.
    const turnsBackInGtfs = new Set(["muni:39:inbound:1"]);
    for (const s of street) {
      if (turnsBackInGtfs.has(s.id)) continue;
      const pts = (s.points as Pt[]).map((p) => toMetres({ lat: 37.778, lon: -122.415 }, { lat: p[0], lon: p[1] }));
      for (let i = 1; i + 1 < pts.length; i++) {
        const a = pts[i - 1]!;
        const b = pts[i]!;
        const c = pts[i + 1]!;
        const l1 = Math.hypot(b.e - a.e, b.n - a.n);
        const l2 = Math.hypot(c.e - b.e, c.n - b.n);
        const cos = ((b.e - a.e) * (c.e - b.e) + (b.n - a.n) * (c.n - b.n)) / (l1 * l2 || 1);
        expect(cos, `${s.id} turns back at vertex ${i}`).toBeGreaterThan(-0.87); // no turn sharper than 150°
      }
    }
  });

  it.each([
    // Distances outbound in metres from the T portal and the start of the N shape.
    { street: "Fourth", ids: ["muni:T:outbound:1", "muni:T:inbound:0"], from: 0, to: 720 },
    { street: "King", ids: ["muni:N:outbound:0", "muni:N:inbound:3"], from: 140, to: 1100 },
  ])("keeps both directions straight on $street and rounds the adjacent bends", ({ ids, from, to }) => {
    for (const id of ids) {
      const s = shape(id);
      const course = s.direction === "outbound" ? s.points : s.points.slice().reverse();
      const straight = slice(course, from, to);
      const chord = [straight[0]!, straight.at(-1)!];
      expect(cumulative(chord).at(-1), id).toBeCloseTo(to - from, 1);
      for (const [lat, lon] of straight) expect(projectOnLine(chord, { lat, lon }).dist, id).toBeLessThan(0.05);

      const turns = slice(course, 0, to + 150).map(([lat, lon]) => toMetres(ORIGIN, { lat, lon }));
      expect(maxTurnDegrees(turns), id).toBeLessThan(5);
    }
  });

  it("runs the N underground through the Sunset Tunnel, not over Duboce Triangle", () => {
    const portalLon = -122.4345;
    for (const s of data.shapes.filter((x) => x.line === "N" && x.level === "street")) {
      for (const p of s.points) expect(p[1], s.id).toBeGreaterThan(portalLon - 0.0002);
    }
    for (const direction of ["inbound", "outbound"]) {
      const sunset = data.shapes.filter(
        (x) => x.line === "N" && x.direction === direction && x.level === "metro" && x.points.some((p) => p[1] < portalLon - 0.002),
      );
      expect(sunset.length, direction).toBe(1);
    }
  });

  describe("on the waterfront", () => {
    // Where OSM's tunnel ends (tools/osm/cache/tunnels.json); EMBARCADERO_PORTAL in corridor.ts is
    // the same point.
    const FOLSOM_PORTAL = { lat: 37.79204, lon: -122.39082 };

    it("runs the N on the surface along the Embarcadero from the Folsom portal to King St, on its rails", () => {
      for (const direction of ["inbound", "outbound"] as const) {
        const own = data.shapes.filter((x) => x.line === "N" && x.direction === direction);
        const embarcadero = own.find((x) => x.level === "street" && x.points.some((p) => p[0] > 37.79));
        expect(embarcadero, direction).toBeDefined();
        const pts = embarcadero!.points;
        // It meets the subway at the portal: one end at the metro stretch's end, near the portal.
        const end = direction === "outbound" ? pts.at(-1)! : pts[0]!;
        const at = { lat: end[0], lon: end[1] };
        expect(metresBetween(at, FOLSOM_PORTAL), direction).toBeLessThan(15);
        const subway = own.find((x) => x.level === "metro" && x.points.some((p) => metresBetween({ lat: p[0], lon: p[1] }, at) < 5));
        expect(subway, direction).toBeDefined();
        const joined = direction === "outbound"
          ? [...pts.slice(-2), subway!.points[1]!]
          : [subway!.points.at(-2)!, ...pts.slice(0, 2)];
        const turn = maxTurnDegrees(joined.map(([lat, lon]) => toMetres(ORIGIN, { lat, lon })));
        expect(turn, direction).toBeLessThan(2);
        // Down the Embarcadero past Brannan to King St, on the N's tracks the whole way.
        const lats = pts.map((p) => p[0]);
        expect(Math.min(...lats), direction).toBeLessThan(37.779);
        const embarcaderoSamples = samples(embarcadero!).filter(([lat]) => lat > 37.7795 && lat < 37.7905);
        expect(embarcaderoSamples.length).toBeGreaterThan(200);
        const off = embarcaderoSamples.map((p) => offsetAt([rail], p)).sort((a, b) => a - b);
        // The 2 m simplify cuts a little inside the curve at Brannan: the worst point is under 4 m off.
        expect(off[Math.floor(off.length * 0.95)], direction).toBeLessThan(2.5);
        expect(off.at(-1), direction).toBeLessThan(4);
      }
    });

    it("runs BART's shapes out under the bay past the Ferry Building, where trains come out of the tube", () => {
      const ferryBuilding = { lat: 37.7955, lon: -122.3935 };
      // Each line's track one way: the stretch under the bay joined to the Market St subway.
      for (const s of joinStretches(data.shapes.filter((x) => x.agency === "bart"))) {
        const east = s.points.reduce((a, p) => (p[1] > a[1] ? p : a));
        expect(toMetres(ferryBuilding, { lat: east[0], lon: east[1] }).e, s.id).toBeGreaterThan(400);
      }
    });
  });
});
