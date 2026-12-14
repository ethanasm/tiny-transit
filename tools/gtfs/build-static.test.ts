import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { LatLon, Mode, StaticData } from "../../shared/src/contract";
import { carsFor, colorFor, type TripIndex } from "../../shared/src/lines";
import { type Pt, projectOnLine } from "../../shared/src/geo";
import { fromMetres, metresBetween, toMetres } from "../../shared/src/project";
import { isTransbayTube } from "../../shared/src/tube";
import { ORIGIN } from "../osm/match";
import { readRoutesCache } from "../osm/routes";
import { portals, readTunnelsCache } from "../osm/tunnels";
import { buildStatic, osmMatcher, osmUnderground, stretches } from "./build-static";
import { corridorBounds, TRANSBAY_TUBE } from "./corridor";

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
  // The wider map: the T south of Market, the N on The Embarcadero.
  "Union Square",
  "Yerba Buena/Moscone",
  "Embarcadero & Folsom",
  "Embarcadero & Brannan",
  // SoMa: the N on King St and the T on 4th St.
  "2nd & King",
  "4th & King",
  "4th & Brannan",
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

  it("hands back the run between two points as the underground one, which is how BART is cut at the shore", () => {
    const out = stretches(path, portals, "bart", b);
    expect(out.map((s) => s.level)).toEqual(["street", "bart", "street"]);
    // The pieces meet where they were cut.
    expect(out[0]!.points.at(-1)).toEqual(out[1]!.points[0]);
    expect(out[1]!.points.at(-1)).toEqual(out[2]!.points[0]);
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

  it("has every station place exactly once", () => {
    const stations = data.places.filter((p) => p.station);
    expect(stations.map((p) => p.name).sort()).toEqual([...STATIONS].sort());
  });

  it("puts BART, Metro and street stops in Powell", () => {
    const levels = new Set(place("powell").stops.map((s) => s.level));
    expect([...levels].sort()).toEqual(["bart", "metro", "street"]);
  });

  it("has both ends of the F's terminal in Castro: where some runs end on 17th at Noe, and where it loads at Castro St", () => {
    const f = place("castro").stops.filter((x) => x.lines.includes("F")).map((x) => x.name).sort();
    expect(f).toEqual(["17th St & Castro St", "17th St & Noe St"]);
  });

  it("keeps the J and N surface places to their own line", () => {
    expect(place("church-16th").stops.length).toBeGreaterThan(0);
    expect(place("church-16th").stops.every((s) => s.lines.includes("J"))).toBe(true);
    expect(place("duboce-park").stops.length).toBeGreaterThan(0);
    expect(place("duboce-park").stops.every((s) => s.lines.includes("N"))).toBe(true);
  });

  it("has the wider map's stations: the T underground south of Market, the N on The Embarcadero", () => {
    // Exactly the T's two platforms, one each way, and no bus stop swept in from the street.
    expect(place("yerba-buena").stops.map((s) => [s.level, s.lines.join()])).toEqual([["metro", "T"], ["metro", "T"]]);
    // Union Square too: the 5's stop on Market at Grant is 144 m away and stays out of it.
    expect(place("union-square").stops.map((s) => [s.level, s.lines.join()])).toEqual([["metro", "T"], ["metro", "T"]]);
    for (const id of ["embarcadero-folsom", "embarcadero-brannan"]) {
      const stops = place(id).stops;
      expect(stops, id).toHaveLength(2);
      expect(stops.every((s) => s.level === "street" && s.lines.includes("N")), id).toBe(true);
    }
    // The N's surface shape passes both places.
    const n = data.shapes.filter((s) => s.line === "N" && s.level === "street");
    for (const id of ["embarcadero-folsom", "embarcadero-brannan"]) {
      expect(Math.min(...n.map((s) => projectOnLine(s.points, place(id)).dist)), id).toBeLessThan(15);
    }
  });

  it("gives the F's waterfront stops street places, ahead of its stops on Market", () => {
    const ids = data.places.map((p) => p.id);
    const waterfront = ["embarcadero-broadway", "embarcadero-washington", "ferry-building"];
    expect(ids.filter((id) => waterfront.includes(id))).toEqual(waterfront);
    expect(ids.indexOf("ferry-building")).toBeLessThan(ids.indexOf("market-1st"));
    for (const id of waterfront) {
      expect(place(id).station, id).toBe(false);
      expect(place(id).stops.every((s) => s.level === "street" && s.lines.includes("F")), id).toBe(true);
    }
    // The stop at the building and the one on Don Chee Way beside it, both ways.
    expect(place("ferry-building").stops.map((s) => s.name).sort()).toEqual([
      "Don Chee Way/Steuart St",
      "Don Chee Way/Steuart St",
      "The Embarcadero & Ferry Building",
      "The Embarcadero & Ferry Building",
    ]);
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
    // Through Embarcadero station and on to the portal on The Embarcadero, where it surfaces: the
    // portal is inside the box, so the stretch ends there and a street stretch follows it.
    expect(projectOnLine(metro[0]!.points, EMBARCADERO).dist).toBeLessThan(60);
    const last = metro[0]!.points.at(-1)!;
    expect(metresBetween({ lat: last[0], lon: last[1] }, { lat: 37.79204, lon: -122.39082 })).toBeLessThan(15);
    const after = data.shapes.find((s) => s.line === "N" && s.direction === "inbound" && s.seq === metro[0]!.seq + 1);
    expect(after?.level, "N runs on the street after the Embarcadero portal").toBe("street");
    const street = data.shapes.find((s) => s.line === "N" && s.direction === "inbound" && s.level === "street" && s.seq < metro[0]!.seq);
    expect(street, "N runs on the street before the Duboce portal").toBeDefined();
  });

  it("cuts BART at the shore and marks the stretch under the bay", () => {
    const tubes = data.shapes.filter(isTransbayTube);
    expect(tubes).toHaveLength(8); // four lines, two directions
    // Listed after every other shape (see extent.test.ts for why).
    expect(data.shapes.slice(-8)).toEqual(tubes);
    for (const t of tubes) expect(t.points.every(([, lon]) => lon >= TRANSBAY_TUBE[0].lon - 1e-4), t.id).toBe(true);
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
