// Checks that the committed static.json and recorded snapshot reach the whole of the map's planned
// extent: the bay end with the Transbay Tube under it and the Embarcadero strip with the N on it.
// Runs without the GTFS zips, so CI runs it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { LatLon, Shape, Snapshot, StaticData } from "../../shared/src/contract";
import { cumulative, inBounds, type Pt, pointAlong, projectOnLine } from "../../shared/src/geo";
import { metresBetween, project } from "../../shared/src/project";
import type { MapManifest } from "../../shared/src/contract";
import { isTransbayTube } from "../../shared/src/tube";
import { buildGraph } from "../osm/match";
import { offsets } from "../osm/offsets";
import { readRoutesCache } from "../osm/routes";
import { corridorBounds, MAP_EXTENT, MARGIN_METRES, TRANSBAY_TUBE } from "./corridor";

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")) as T;
const data = read<StaticData>("shared/data/static.json");
const recorded = read<Snapshot>("shared/fixtures/snapshot.recorded.json");

/** The box of the first map, Market and 300 m either side, which stopped at the Ferry Building. */
const FIRST_BOX = { south: 37.759986, north: 37.797214, west: -122.43871, east: -122.39139 };
// Where OSM's tunnel ways end on The Embarcadero, and the N's two surface stops in the map's strip.
const PORTAL: LatLon = { lat: 37.79204, lon: -122.39082 };
const FOLSOM_STOP: LatLon = { lat: 37.7905, lon: -122.3898 };
const BRANNAN_STOP: LatLon = { lat: 37.7843, lon: -122.3882 };
const EMBARCADERO_STATION: LatLon = { lat: 37.7929, lon: -122.3969 };

const dist = (s: Pick<Shape, "points">, p: LatLon) => projectOnLine(s.points as Pt[], p).dist;
const end = (s: Shape, which: "first" | "last"): LatLon => {
  const p = which === "first" ? s.points[0]! : s.points.at(-1)!;
  return { lat: p[0], lon: p[1] };
};
const length = (s: Shape) => cumulative(s.points as Pt[]).at(-1)!;
/** Even-odd test in lat/lon, fine for a quadrilateral a few hundred metres across. */
function inQuad(p: LatLon, quad: LatLon[]): boolean {
  let inside = false;
  for (let i = 0, j = quad.length - 1; i < quad.length; j = i++) {
    const a = quad[i]!;
    const b = quad[j]!;
    if (a.lat > p.lat !== b.lat > p.lat && p.lon < ((b.lon - a.lon) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lon) inside = !inside;
  }
  return inside;
}

describe("the corridor box", () => {
  it("is the one static.json was built with", () => {
    expect(data.bounds).toEqual(corridorBounds());
  });

  it("holds every corner of the map's extent with the margin to spare", () => {
    for (const [part, corners] of Object.entries(MAP_EXTENT)) {
      for (const c of corners) {
        expect(inBounds(data.bounds, c), `${part} corner ${c.lat},${c.lon}`).toBe(true);
        // The margin, to within the metre the box is rounded to.
        const toEdge = Math.min(
          metresBetween(c, { lat: data.bounds.south, lon: c.lon }),
          metresBetween(c, { lat: data.bounds.north, lon: c.lon }),
          metresBetween(c, { lat: c.lat, lon: data.bounds.west }),
          metresBetween(c, { lat: c.lat, lon: data.bounds.east }),
        );
        expect(toEdge, `${part} corner ${c.lat},${c.lon}`).toBeGreaterThan(MARGIN_METRES - 1);
      }
    }
  });

  it("has a quad for each waterfront end that is the art's own rectangle there", () => {
    // The ends' quads are the boxes of extent.json rectangles (one, or Brannan's two) unprojected
    // through the map's georef; this catches either drifting when the art moves. Broadway's northern
    // corner is set 15 m out on purpose (see corridor.ts), so a corner may sit up to 20 m from its box's.
    const m = read<MapManifest>("web/public/lidar/manifest.json");
    const rects = read<{ rects: number[][] }>("web/public/lidar/extent.json").rects;
    const boxes = [
      ...rects,
      ...rects.flatMap((a, i) => rects.slice(i + 1).map((b) => [Math.min(a[0]!, b[0]!), Math.min(a[1]!, b[1]!), Math.max(a[2]!, b[2]!), Math.max(a[3]!, b[3]!)])),
    ];
    const near = 20 * m.pxPerMetre;
    for (const key of ["brannan", "kingSt", "broadway"] as const) {
      const q = MAP_EXTENT[key].map((p) => project(m, p));
      const fits = boxes.some(([x0, y0, x1, y1]) => {
        const corners = [[x0!, y0!], [x1!, y0!], [x1!, y1!], [x0!, y1!]] as const;
        return q.every((p) => corners.some(([x, y]) => Math.hypot(p.x - x, p.y - y) < near));
      });
      expect(fits, `${key} matches an extent.json rectangle`).toBe(true);
    }
  });

  it("has a SoMa quad that is the box around the art's SoMa rectangles", () => {
    // SoMa is drawn as a dozen rectangles and no one of them spans it, so the quad is matched to the
    // box around every rectangle that lies inside it (grown by 20 m). Art drawn past the quad drops
    // its edge rectangles out of that set, and art drawn short of it pulls the box in: either way a
    // corner moves more than 20 m off.
    const m = read<MapManifest>("web/public/lidar/manifest.json");
    const rects = read<{ rects: number[][] }>("web/public/lidar/extent.json").rects;
    const near = 20 * m.pxPerMetre;
    const q = MAP_EXTENT.soma.map((p) => project(m, p));
    const [qx0, qx1] = [Math.min(...q.map((p) => p.x)) - near, Math.max(...q.map((p) => p.x)) + near];
    const [qy0, qy1] = [Math.min(...q.map((p) => p.y)) - near, Math.max(...q.map((p) => p.y)) + near];
    const inside = rects.filter(([x0, y0, x1, y1]) => x0! >= qx0 && x1! <= qx1 && y0! >= qy0 && y1! <= qy1);
    expect(inside.length).toBeGreaterThan(1);
    const box = [Math.min(...inside.map((r) => r[0]!)), Math.min(...inside.map((r) => r[1]!)), Math.max(...inside.map((r) => r[2]!)), Math.max(...inside.map((r) => r[3]!))] as const;
    const corners = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]] as const;
    for (const p of q) expect(Math.min(...corners.map(([x, y]) => Math.hypot(p.x - x, p.y - y))) / m.pxPerMetre, `${p.x.toFixed(0)},${p.y.toFixed(0)}`).toBeLessThan(20);
  });

  it("still holds all of the first map's box", () => {
    expect(data.bounds.south).toBeLessThanOrEqual(FIRST_BOX.south);
    expect(data.bounds.north).toBeGreaterThanOrEqual(FIRST_BOX.north);
    expect(data.bounds.west).toBeLessThanOrEqual(FIRST_BOX.west);
    expect(data.bounds.east).toBeGreaterThanOrEqual(FIRST_BOX.east);
  });
});

describe("the N on the Embarcadero", () => {
  for (const direction of ["inbound", "outbound"] as const) {
    const stretches = data.shapes.filter((s) => s.line === "N" && s.direction === direction).sort((a, b) => a.seq - b.seq);
    // The Market St subway stretch (the one through Embarcadero station) and the surface stretch it joins.
    const subway = stretches.find((s) => s.level === "metro" && dist(s, EMBARCADERO_STATION) < 60)!;
    const surface = stretches.find((s) => s.level === "street" && Math.abs(s.seq - subway.seq) === 1 && dist(s, FOLSOM_STOP) < 60)!;

    it(`${direction}: comes out of the subway at the portal between Howard and Folsom`, () => {
      expect(subway, "a Metro stretch through Embarcadero station").toBeDefined();
      expect(surface, "a street stretch next to it in travel order").toBeDefined();
      // Inbound trains leave the subway at the portal; outbound trains enter it there.
      const [out, back] = direction === "inbound" ? [end(subway, "last"), end(surface, "first")] : [end(surface, "last"), end(subway, "first")];
      expect(metresBetween(out, PORTAL)).toBeLessThan(15);
      expect(metresBetween(out, back), "the two stretches meet").toBeLessThan(2);
      expect(surface.seq).toBe(direction === "inbound" ? subway.seq + 1 : subway.seq - 1);
    });

    it(`${direction}: runs on the surface past the Folsom and Brannan stops to King St`, () => {
      expect(dist(surface, FOLSOM_STOP)).toBeLessThan(15);
      expect(dist(surface, BRANNAN_STOP)).toBeLessThan(15);
      expect(length(surface)).toBeGreaterThan(2000); // the portal to 4th and King is about 2.4 km
      // All the way across the map's Embarcadero strip, on the ground.
      const inStrip = (s: Pt[]) => s.some((p) => inQuad({ lat: p[0], lon: p[1] }, MAP_EXTENT.embarcadero));
      expect(inStrip(surface.points as Pt[])).toBe(true);
      for (const s of stretches.filter((x) => x.level === "metro")) {
        const strayed = (s.points as Pt[]).filter((p) => p[0] < PORTAL.lat - 0.0003 && p[1] > PORTAL.lon - 0.004);
        expect(strayed, `${s.id} underground south of the portal`).toEqual([]);
      }
    });
  }

  it("follows the light rail tracks OSM maps there, like every other street stretch", () => {
    const rail = buildGraph(readRoutesCache()!, "rail");
    // The surface stretches only: the part of each from the portal to King St.
    const surface = data.shapes.filter((s) => s.line === "N" && s.level === "street" && dist(s, FOLSOM_STOP) < 60);
    expect(surface).toHaveLength(2);
    const o = offsets(surface, [rail]);
    expect(o.p95).toBeLessThan(2.5);
    expect(o.farShare).toBeLessThan(0.015);
  });
});

describe("BART through the Transbay Tube", () => {
  const bart = data.shapes.filter((s) => s.agency === "bart");
  const tubes = bart.filter(isTransbayTube);
  const shore = TRANSBAY_TUBE[0];

  it("gives every BART line one stretch under the bay in each direction", () => {
    const lines = [...new Set(bart.map((s) => s.line))].sort();
    expect(lines).toEqual(["Blue", "Green", "Red", "Yellow"]);
    expect(tubes.map((s) => s.id).sort()).toEqual(lines.flatMap((l) => [`bart:${l}:inbound:tube`, `bart:${l}:outbound:tube`]));
    for (const s of tubes) expect(s.level).toBe("bart");
    // Nothing else is marked: no Muni shape, no BART stretch on land.
    expect(data.shapes.filter(isTransbayTube)).toEqual(tubes);
  });

  it("runs each from the pierhead behind the Ferry Building to the box's edge, past the map's bay edge", () => {
    for (const s of tubes) {
      const [land, sea] = s.direction === "inbound" ? [end(s, "first"), end(s, "last")] : [end(s, "last"), end(s, "first")];
      expect(metresBetween(land, shore), s.id).toBeLessThan(15);
      expect(sea.lon, s.id).toBe(data.bounds.east);
      // 280 m of water lie between the Ferry Building and the map's bay edge; the tube goes on well past it.
      expect(length(s), s.id).toBeGreaterThan(1000);
      // It leaves the map's bay end through the far side: 100 m out from the shore is on the map, its far end is not.
      const along = s.direction === "inbound" ? 100 : length(s) - 100;
      const [lat, lon] = pointAlong(s.points as Pt[], along);
      expect(metresBetween({ lat, lon }, land), s.id).toBeCloseTo(100, 0);
      expect(inQuad({ lat, lon }, MAP_EXTENT.bayEnd), s.id).toBe(true);
      expect(inQuad(sea, MAP_EXTENT.bayEnd), s.id).toBe(false);
    }
  });

  it("meets the Market St subway stretch end to end, next to it in travel order", () => {
    for (const tube of tubes) {
      const land = bart.filter((s) => s.line === tube.line && s.direction === tube.direction && !isTransbayTube(s));
      expect(land, tube.id).toHaveLength(1);
      const subway = land[0]!;
      // Trains from Oakland run the tube first; trains to Oakland run it last.
      expect(tube.seq, tube.id).toBe(tube.direction === "outbound" ? 0 : 1);
      expect(subway.seq, subway.id).toBe(tube.direction === "outbound" ? 1 : 0);
      const [a, b] = tube.direction === "outbound" ? [end(tube, "last"), end(subway, "first")] : [end(subway, "last"), end(tube, "first")];
      expect(metresBetween(a, b), tube.id).toBeLessThan(1);
    }
  });

  it("lists the stretches under the bay last, so the first BART shape is still the Market St subway", () => {
    const firstTube = data.shapes.findIndex(isTransbayTube);
    expect(data.shapes.slice(firstTube).every(isTransbayTube)).toBe(true);
    // The page and the iPhone app hang a station's platforms on the first outbound shape of its level.
    const first = data.shapes.find((s) => s.level === "bart" && s.direction === "outbound")!;
    for (const place of data.places) {
      for (const stop of place.stops.filter((s) => s.agency === "bart")) expect(dist(first, stop), stop.id).toBeLessThan(60);
    }
  });
});

describe("stations and the shape their platforms hang on", () => {
  it("puts every underground station on a line that calls there, with every other line well clear", () => {
    // The page and the iPhone app draw a station's platform strip and move its label onto the
    // nearest outbound shape of its level within 150 m. Union Square is 148 m from the Market St
    // subway and must land on the T's tunnel under Stockton St, not on Market; a station that sat
    // between two tunnels would flip with a metre of drift in a refresh. So: its own line under
    // 30 m, and no other line's shape within 100 m.
    for (const level of ["metro", "bart"] as const) {
      const outbound = data.shapes.filter((s) => s.level === level && s.direction === "outbound");
      for (const place of data.places.filter((p) => p.station)) {
        const stops = place.stops.filter((s) => s.level === level);
        if (stops.length === 0) continue;
        const lines = new Set(stops.flatMap((s) => s.lines));
        for (const at of [place, ...stops]) {
          const label = `${place.id} ${"id" in at && at !== place ? at.id : "place"}`;
          const own = Math.min(...outbound.filter((s) => lines.has(s.line)).map((s) => dist(s, at)));
          const other = Math.min(...outbound.filter((s) => !lines.has(s.line)).map((s) => dist(s, at)));
          expect(own, label).toBeLessThan(30);
          expect(other, label).toBeGreaterThan(100);
        }
      }
    }
  });

  it("keeps every place clearly on the F's route or clearly off it", () => {
    // The picker lists a place "Along Market Street" when it is within 75 m of the F's route
    // (web/src/ui/places.ts, Places.swift). Union Square is a block off, at 150 m.
    const f = data.shapes.filter((s) => s.agency === "muni" && s.line === "F" && s.direction === "outbound");
    for (const place of data.places) {
      const d = Math.min(...f.map((s) => dist(s, place)));
      expect(d < 40 || d > 110, `${place.id} is ${d.toFixed(0)} m from the F`).toBe(true);
    }
  });

  it("has Union Square on the T, a block off Market", () => {
    const place = data.places.find((p) => p.id === "union-square")!;
    const nearest = data.shapes
      .filter((s) => s.level === "metro" && s.direction === "outbound")
      .map((s) => ({ s, d: dist(s, place) }))
      .sort((x, y) => x.d - y.d)[0]!;
    expect(nearest.s.line).toBe("T");
    expect(nearest.d).toBeLessThan(10);
  });
});

describe("SoMa: the N to 4th & King and the T up 4th St", () => {
  // The places along King St and 4th St, the lines that call at each, and the Central Subway's
  // portal on 4th St between Bryant and Harrison (where OSM's tunnel ends).
  const SOMA: Record<string, string[]> = { "2nd-king": ["N"], "4th-king": ["N", "T"], "4th-brannan": ["T"] };
  const CENTRAL_SUBWAY_PORTAL: LatLon = { lat: 37.78031, lon: -122.39898 };

  for (const [id, lines] of Object.entries(SOMA)) {
    it(`has ${id} on the street track of ${lines.join(" and ")}, with every one of its stops there`, () => {
      const place = data.places.find((p) => p.id === id)!;
      expect(place.station).toBe(true);
      expect([...new Set(place.stops.flatMap((s) => s.lines))].sort()).toEqual(lines);
      for (const line of lines) {
        const street = data.shapes.filter((s) => s.agency === "muni" && s.line === line && s.level === "street");
        for (const at of [place, ...place.stops.filter((s) => s.lines.includes(line))]) {
          expect(Math.min(...street.map((s) => dist(s, at))), `${id} ${line}`).toBeLessThan(25);
        }
      }
    });
  }

  it("brings the T out of the Central Subway at the 4th St portal, each way", () => {
    for (const direction of ["inbound", "outbound"] as const) {
      const t = data.shapes.filter((s) => s.line === "T" && s.direction === direction);
      const under = t.find((s) => s.level === "metro")!;
      const street = t.find((s) => s.level === "street")!;
      const [tunnelEnd, streetEnd] = direction === "outbound" ? [end(under, "last"), end(street, "first")] : [end(under, "first"), end(street, "last")];
      expect(metresBetween(tunnelEnd, CENTRAL_SUBWAY_PORTAL), direction).toBeLessThan(30);
      expect(metresBetween(tunnelEnd, streetEnd), direction).toBeLessThan(5);
    }
  });

  it("has a T and an N in the recorded snapshot within 500 m of 4th & King", () => {
    const place = data.places.find((p) => p.id === "4th-king")!;
    for (const line of ["N", "T"]) {
      expect(recorded.vehicles.some((v) => v.line === line && metresBetween(v, place) < 500), line).toBe(true);
    }
  });
});

describe("the recorded snapshot", () => {
  it("has vehicles beyond the first map's box, and none outside the new one", () => {
    const beyond = recorded.vehicles.filter((v) => !inBounds(FIRST_BOX, v));
    expect(beyond.length).toBeGreaterThan(10);
    for (const v of recorded.vehicles) expect(inBounds(data.bounds, v), v.id).toBe(true);
  });

  it("has an N train on the Embarcadero surface stretch", () => {
    const surface = data.shapes.filter((s) => s.line === "N" && s.level === "street" && dist(s, FOLSOM_STOP) < 60);
    const onIt = recorded.vehicles.filter((v) => v.line === "N" && v.lat > 37.778 && v.lon > -122.3915 && surface.some((s) => dist(s, v) < 20));
    expect(onIt.length).toBeGreaterThan(0);
  });
});
