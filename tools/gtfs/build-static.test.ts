import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { LatLon, Mode, StaticData } from "../../shared/src/contract";
import { carsFor, colorFor, type TripIndex } from "../../shared/src/lines";
import { type Pt, projectOnLine } from "../../shared/src/geo";
import { fromMetres, metresBetween, toMetres } from "../../shared/src/project";
import { ORIGIN } from "../osm/match";
import { readRoutesCache } from "../osm/routes";
import { portals, readTunnelsCache } from "../osm/tunnels";
import { buildStatic, osmMatcher, osmUnderground, stretches } from "./build-static";
import { corridorBounds } from "./corridor";

// The Muni and BART GTFS zips are not committed: put them in tools/gtfs/zips/ (gitignored) or
// point TMS_GTFS_DIR at the folder that holds them.
const SPIKE = process.env.TMS_GTFS_DIR ?? fileURLToPath(new URL("zips", import.meta.url));
const muniZip = `${SPIKE}/muni_gtfs.zip`;
const bartZip = `${SPIKE}/bart_gtfs.zip`;
const haveZips = existsSync(muniZip) && existsSync(bartZip);
if (!haveZips) console.warn(`GTFS zips not found in ${SPIKE}: skipping build-static tests (set TMS_GTFS_DIR)`);

const STATIONS = [
  "Embarcadero",
  "Montgomery",
  "Powell",
  "Civic Center",
  "Van Ness",
  "Church",
  "Castro",
  "Church & 16th",
  "Duboce & Church",
  "Duboce Park",
  "16th St Mission",
];
const EMBARCADERO = { lat: 37.7929, lon: -122.3971 };

describe("lines", () => {
  it("knows train lengths", () => {
    expect(carsFor("muni", "J")).toBe(1);
    expect(carsFor("muni", "N")).toBe(2);
    expect(carsFor("muni", "K")).toBe(2);
    expect(carsFor("muni", "38")).toBe(1);
    expect(carsFor("bart", "Yellow")).toBe(5);
    expect(carsFor("bart", "Red")).toBe(5);
  });
  it("gives every line a badge colour", () => {
    expect(colorFor("muni", "N")).toMatch(/^#[0-9a-f]{6}$/);
    expect(colorFor("bart", "Yellow")).toMatch(/^#[0-9a-f]{6}$/);
    expect(colorFor("muni", "no-such-line")).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("stretches", () => {
  // A line running north 2 km up the middle of the box, underground between n = 600 and n = 1400 m.
  const b = corridorBounds();
  const mid = { lat: (b.north + b.south) / 2, lon: (b.east + b.west) / 2 };
  const at = (n: number): Pt => {
    const p = fromMetres(mid, 0, n - 1000);
    return [p.lat, p.lon];
  };
  const path = [0, 300, 600, 1000, 1400, 1700, 2000].map(at);
  const portals: [LatLon, LatLon][] = [[{ lat: at(600)[0], lon: at(600)[1] }, { lat: at(1400)[0], lon: at(1400)[1] }]];

  it("map-matches street runs only, never the tunnel between them", () => {
    const seen: { run: Pt[]; mode: Mode }[] = [];
    // A matcher that moves everything 5 m east, so a matched run is easy to spot.
    const match = (run: Pt[], mode: Mode) => {
      seen.push({ run, mode });
      return run.map(([lat, lon]) => [lat, lon + 5 / 88_000] as Pt);
    };
    const out = stretches(path, portals, "metro", b, { mode: "metro", match });
    expect(out.map((s) => s.level)).toEqual(["street", "metro", "street"]);
    expect(seen).toHaveLength(2);
    for (const { run, mode } of seen) {
      expect(mode).toBe("metro");
      // No point the matcher saw lies inside the tunnel.
      for (const p of run) expect(p[0] <= at(600)[0] + 1e-9 || p[0] >= at(1400)[0] - 1e-9).toBe(true);
    }
    // The tunnel keeps the GTFS line exactly; the street runs were moved.
    for (const p of out[1]!.points) expect(Math.abs(p[1] - mid.lon)).toBeLessThan(1e-6);
    for (const p of out[0]!.points) expect(p[1]).toBeGreaterThan(mid.lon + 4e-5);
  });

  it("never matches a BART line (no street options)", () => {
    const out = stretches(path, [], "bart", b);
    expect(out.every((s) => s.level === "street")).toBe(true); // the caller relabels them "bart"
    for (const s of out) for (const p of s.points) expect(Math.abs(p[1] - mid.lon)).toBeLessThan(1e-6);
  });
});

// Checks on the committed static.json, so they run without the GTFS zips (and in CI).
describe("the shipped static.json", () => {
  const shipped = JSON.parse(readFileSync(new URL("../../shared/data/static.json", import.meta.url), "utf8")) as StaticData;

  it("bends the subways smoothly, at no tighter than a real tunnel's curve", () => {
    // Radius of the circle through each three consecutive points, in metres.
    const tightest = (pts: Pt[]) => {
      const en = pts.map((p) => toMetres(ORIGIN, { lat: p[0], lon: p[1] }));
      let min = Infinity;
      for (let i = 1; i + 1 < en.length; i++) {
        const [a, b, c] = [en[i - 1]!, en[i]!, en[i + 1]!];
        const l1 = Math.hypot(b.e - a.e, b.n - a.n);
        const l2 = Math.hypot(c.e - b.e, c.n - b.n);
        const cos = ((b.e - a.e) * (c.e - b.e) + (b.n - a.n) * (c.n - b.n)) / (l1 * l2);
        const turn = Math.acos(Math.max(-1, Math.min(1, cos)));
        if (turn > 1e-4) min = Math.min(min, (l1 + l2) / 2 / turn);
      }
      return min;
    };
    const underground = shipped.shapes.filter((s) => s.level !== "street");
    expect(underground.length).toBeGreaterThan(10);
    for (const s of underground) expect(tightest(s.points), s.id).toBeGreaterThan(s.level === "bart" ? 25 : 15);
  });

  it("brings the N out of the tunnel at the Duboce portal", () => {
    const portal = { lat: 37.76956, lon: -122.42718 };
    const ends = shipped.shapes
      .filter((s) => s.line === "N" && s.level === "metro")
      .flatMap((s) => [s.points[0]!, s.points[s.points.length - 1]!]);
    const nearest = Math.min(...ends.map((p) => metresBetween({ lat: p[0], lon: p[1] }, portal)));
    expect(nearest).toBeLessThan(15);
  });
});

describe.skipIf(!haveZips)("buildStatic from the real GTFS", () => {
  let data: StaticData;
  let index: TripIndex;
  beforeAll(async () => {
    const tunnels = readTunnelsCache()!;
    ({ staticData: data, tripIndex: index } = await buildStatic({
      muniZip,
      bartZip,
      match: osmMatcher(readRoutesCache()!),
      underground: osmUnderground(tunnels),
      portals: portals(tunnels),
    }));
  }, 180_000);

  it("rebuilds the committed static.json exactly (map-matching and tunnel smoothing included)", async () => {
    const committed = JSON.parse(readFileSync(new URL("../../shared/data/static.json", import.meta.url), "utf8"));
    expect(JSON.stringify(data)).toBe(JSON.stringify(committed));
  });

  const place = (id: string) => {
    const p = data.places.find((x) => x.id === id);
    if (!p) throw new Error(`no place ${id}`);
    return p;
  };
  const inside = ([lat, lon]: [number, number]) =>
    lat >= data.bounds.south && lat <= data.bounds.north && lon >= data.bounds.west && lon <= data.bounds.east;

  it("has the eleven station places exactly once each", () => {
    const stations = data.places.filter((p) => p.station);
    expect(stations.map((p) => p.name).sort()).toEqual([...STATIONS].sort());
  });

  it("puts BART, Metro and street stops in Powell", () => {
    const levels = new Set(place("powell").stops.map((s) => s.level));
    expect([...levels].sort()).toEqual(["bart", "metro", "street"]);
  });

  it("keeps the J and N surface places to their own line", () => {
    expect(place("church-16th").stops.length).toBeGreaterThan(0);
    expect(place("church-16th").stops.every((s) => s.lines.includes("J"))).toBe(true);
    expect(place("duboce-park").stops.length).toBeGreaterThan(0);
    expect(place("duboce-park").stops.every((s) => s.lines.includes("N"))).toBe(true);
  });

  it("puts no stop in two places", () => {
    const ids = data.places.flatMap((p) => p.stops.map((s) => s.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("gives every place a unique id", () => {
    const ids = data.places.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("serves both directions of the F at every F place", () => {
    for (const p of data.places.filter((x) => !x.station)) {
      expect(p.stops.length, p.name).toBeGreaterThanOrEqual(2);
    }
  });

  it("keeps Metro lines in the tunnel right up to the Embarcadero platforms", () => {
    for (const line of ["J", "K"]) {
      const pieces = data.shapes.filter((s) => s.line === line && s.direction === "inbound");
      expect(pieces.at(-1)!.level, line).toBe("metro");
    }
  });

  it("has F stops between stations as places named by cross street", () => {
    const fPlaces = data.places.filter((p) => !p.station);
    expect(fPlaces.length).toBeGreaterThan(5);
    for (const p of fPlaces) expect(p.stops.some((s) => s.lines.includes("F"))).toBe(true);
  });

  it("clips every shape to the bounds", () => {
    for (const s of data.shapes) for (const pt of s.points) expect(inside(pt)).toBe(true);
  });

  it("runs the inbound N in the Metro tunnel to Embarcadero", () => {
    const tunnels = data.shapes.filter((s) => s.line === "N" && s.direction === "inbound" && s.level === "metro");
    // The Market St subway and, at the west edge, the Sunset Tunnel past Duboce Park.
    expect(tunnels.length).toBe(2);
    const metro = tunnels.filter((s) => projectOnLine(s.points, EMBARCADERO).dist < 60);
    expect(metro.length).toBe(1);
    // Through Embarcadero station and on to the portal near Folsom, where it surfaces.
    expect(projectOnLine(metro[0]!.points, EMBARCADERO).dist).toBeLessThan(60);
    const last = metro[0]!.points.at(-1)!;
    // The portal itself is just outside the box, so the stretch ends at the box edge, east of the station.
    expect(last[1]).toBeGreaterThan(EMBARCADERO.lon + 0.004);
    const street = data.shapes.find((s) => s.line === "N" && s.direction === "inbound" && s.level === "street" && s.seq < metro[0]!.seq);
    expect(street, "N runs on the street before the Duboce portal").toBeDefined();
  });

  it("draws BART on the bart level and crossing lines on the street", () => {
    expect(data.shapes.some((s) => s.agency === "bart" && s.level === "bart")).toBe(true);
    expect(data.shapes.filter((s) => s.agency === "bart").every((s) => s.level === "bart")).toBe(true);
    expect(data.shapes.some((s) => s.line === "38" && s.level === "street")).toBe(true);
  });

  it("describes every line that has a shape", () => {
    const described = new Set(data.lines.map((l) => `${l.agency}:${l.line}`));
    for (const s of data.shapes) expect(described.has(`${s.agency}:${s.line}`)).toBe(true);
    const n = data.lines.find((l) => l.agency === "muni" && l.line === "N")!;
    expect(n).toMatchObject({ mode: "metro", cars: 2 });
    expect(n.name).toMatch(/Judah/i);
  });

  it("indexes trips so live feeds can be named", () => {
    expect(Object.keys(index.muni.trips).length).toBeGreaterThan(1000);
    expect(Object.keys(index.bart.trips).length).toBeGreaterThan(1000);
    expect(index.bart.platforms["M30-1"]).toBe("POWL");
    expect(index.muni.routes["N"]?.inboundDirectionId).toBe(1);
  });

  it("names BART trips by their destination", () => {
    for (const r of index.bart.routes) expect(index.headsigns[r.headsign]).not.toMatch(/\//);
    const toDaly = index.bart.routes.find((r) => r.line === "Green" && r.direction === "outbound")!;
    expect(index.headsigns[toDaly.headsign]).toBe("Daly City");
  });

  it("records scheduled BART run times between stations", () => {
    const inbound = index.bart.routes.find((r) => r.direction === "inbound" && r.stations.includes("POWL"))!;
    expect(inbound.runTimes.length).toBe(inbound.stations.length - 1);
    const i = inbound.stations.indexOf("POWL");
    expect(inbound.stations[i + 1]).toBe("MONT");
    expect(inbound.runTimes[i]).toBeGreaterThan(30);
    expect(inbound.runTimes[i]).toBeLessThan(200);
  });
});
