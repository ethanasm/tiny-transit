// Builds shared/data/static.json (StaticData, for the page and the worker) and
// shared/data/trip-index.json (TripIndex, worker only) from the Muni and BART GTFS zips.
//
//   npm run build:static -- --muni <muni_gtfs.zip> --bart <bart_gtfs.zip>
//
// An agency that has published its next schedule before the current one ends can be given both,
// "now.zip,next.zip", so trips are named on either side of the change. `--only bart` replaces the
// BART half of trip-index.json and BART's version in static.json, and leaves the rest of both files alone.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import type { Agency, Direction, LatLon, Level, LineInfo, Mode, Place, Shape, StaticData, Stop } from "../../shared/src/contract";
import { type Bounds, clampPt, clipToBounds, cumulative, inBounds, projectOnLine, type Pt, simplify, slice } from "../../shared/src/geo";
import { carsFor, colorFor, type TripIndex } from "../../shared/src/lines";
import { fromMetres, metresBetween, toMetres } from "../../shared/src/project";
import { TUBE_ID_SUFFIX } from "../../shared/src/tube";
import { buildGraph, matchLine, ORIGIN, routeAlong } from "../osm/match";
import type { OverpassResponse } from "../osm/overpass";
import { fetchRoutesOnce, readRoutesCache, routesQuery } from "../osm/routes";
import { centreTwinTracks, type EN, roundCorners, shareCourse, simplifyEN, smoothCourse, taperEnd, underStreetMiddle } from "../osm/smooth";
import { portals, readTunnelsCache } from "../osm/tunnels";
import { smoothSurfaceRails } from "./surface-rails";
import {
  corridorBounds,
  EMBARCADERO,
  METRO_LINES,
  OPPOSITE_PAIR_METRES,
  PAIR_METRES,
  STATIONS,
  STREET_PLACES,
  SURFACE_LINES,
  SURFACE_RADIUS_METRES,
  TRANSBAY_TUBE,
  TUBE_JOIN_METRES,
  TUBE_LEAD_METRES,
  TUNNELS,
} from "./corridor";

type Row = Record<string, string>;

// ---------- reading GTFS ----------

/** Files whose rows repeat from one schedule to the next, by the id that names the same thing in both.
 * A trip belongs to one schedule, so a trip id in two of them is an error. */
const SHARED_IDS: Record<string, string> = { stops: "stop_id", routes: "route_id", shapes: "shape_id" };

/** One feed, or several schedules of the same agency read as one. */
export class Gtfs {
  private zips: Record<string, Uint8Array>[];
  constructor(zipPaths: string) {
    this.zips = zipPaths
      .split(",")
      .map((path) => unzipSync(new Uint8Array(readFileSync(path)), { filter: (f) => f.name.endsWith(".txt") }));
  }
  has(name: string): boolean {
    return this.zips.every((files) => `${name}.txt` in files);
  }
  /** Calls fn for each row of every schedule. A stop, route or shape is read from the last one that has it. */
  each(name: string, fn: (row: Row) => void): void {
    const id = name === "trips" ? "trip_id" : SHARED_IDS[name];
    const seen = new Set<string>();
    for (const files of [...this.zips].reverse()) {
      const own = new Set<string>();
      this.eachIn(files, name, (row) => {
        if (id) {
          if (seen.has(row[id]!)) {
            if (name === "trips") throw new Error(`trip ${row[id]} is in more than one schedule`);
            return;
          }
          own.add(row[id]!);
        }
        fn(row);
      });
      for (const x of own) seen.add(x);
    }
  }
  /** Reuses no state, so large files stream without building a table. */
  private eachIn(files: Record<string, Uint8Array>, name: string, fn: (row: Row) => void): void {
    const raw = files[`${name}.txt`];
    if (!raw) throw new Error(`GTFS file ${name}.txt missing`);
    const text = new TextDecoder().decode(raw).replace(/^﻿/, "");
    let start = 0;
    let header: string[] | null = null;
    while (start < text.length) {
      let end = text.indexOf("\n", start);
      if (end < 0) end = text.length;
      const line = text.slice(start, end).replace(/\r$/, "");
      start = end + 1;
      if (!line) continue;
      const cells = parseCsvLine(line);
      if (!header) {
        header = cells;
        continue;
      }
      const row: Row = {};
      for (let i = 0; i < header.length; i++) row[header[i]!] = cells[i] ?? "";
      fn(row);
    }
  }
  rows(name: string): Row[] {
    const out: Row[] = [];
    this.each(name, (r) => out.push(r));
    return out;
  }
}

function parseCsvLine(line: string): string[] {
  if (!line.includes('"')) return line.split(",");
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') ((cur += '"'), i++);
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") (out.push(cur), (cur = ""));
    else cur += c;
  }
  out.push(cur);
  return out;
}

/**
 * The feed's version and the days its trips run. The days come from the calendar, because BART leaves
 * the dates in feed_info.txt as they were several schedules ago.
 */
export function feedVersion(g: Gtfs): string {
  const version = (g.has("feed_info") && g.rows("feed_info")[0]?.feed_version) || "unknown";
  const days = g.has("calendar") ? g.rows("calendar").flatMap((c) => [c.start_date!, c.end_date!]).sort() : [];
  return days.length ? `${version} (${days[0]}-${days.at(-1)})` : version;
}

/** `index` with its BART half taken from `fresh`. Muni's trips and headsign numbers stay as they are. */
export function replaceBart(index: TripIndex, fresh: TripIndex): TripIndex {
  const headsigns = [...index.headsigns];
  const move = (i: number) => {
    const name = fresh.headsigns[i]!;
    const at = headsigns.indexOf(name);
    return at >= 0 ? at : headsigns.push(name) - 1;
  };
  return {
    generatedFrom: { ...index.generatedFrom, bart: fresh.generatedFrom.bart },
    headsigns,
    muni: index.muni,
    bart: {
      routes: fresh.bart.routes.map((r) => ({ ...r, headsign: move(r.headsign) })),
      trips: Object.fromEntries(Object.entries(fresh.bart.trips).map(([id, [route, h]]) => [id, [route, move(h)]])),
      platforms: fresh.bart.platforms,
    },
  };
}

// ---------- small helpers ----------

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;
const ll = (r: Row) => ({ lat: Number(r.stop_lat), lon: Number(r.stop_lon) });
const centroid = (ps: { lat: number; lon: number }[]) => ({
  lat: round6(ps.reduce((s, p) => s + p.lat, 0) / ps.length),
  lon: round6(ps.reduce((s, p) => s + p.lon, 0) / ps.length),
});
const titleCase = (s: string) => s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
const cleanHeadsign = (s: string) => s.replace(/`/g, "'").trim();
/** BART headsigns list the stops on the way ("SF / OAK Airport / Berryessa"); the last is the destination. */
const bartHeadsign = (s: string) => cleanHeadsign(s.split("/").at(-1) ?? s);

function countMax<K>(m: Map<K, number>): K | undefined {
  let best: K | undefined;
  let n = -1;
  for (const [k, v] of m) if (v > n) ((best = k), (n = v));
  return best;
}

function bump<K>(m: Map<K, number>, k: K): void {
  m.set(k, (m.get(k) ?? 0) + 1);
}

function shapePoints(g: Gtfs, wanted: Set<string>): Map<string, Pt[]> {
  const raw = new Map<string, [number, Pt][]>();
  g.each("shapes", (r) => {
    if (!wanted.has(r.shape_id!)) return;
    let a = raw.get(r.shape_id!);
    if (!a) raw.set(r.shape_id!, (a = []));
    a.push([Number(r.shape_pt_sequence), [Number(r.shape_pt_lat), Number(r.shape_pt_lon)]]);
  });
  const out = new Map<string, Pt[]>();
  for (const [id, a] of raw) out.set(id, a.sort((x, y) => x[0] - y[0]).map((x) => x[1]));
  return out;
}

/** Splits a full path into level runs, then clips each run to the box, in travel order. */
/** Map-matches one street run (padded box, before simplifying) to OSM geometry. */
export type StreetMatcher = (run: Pt[], mode: Mode) => Pt[];

/** Turns one underground run (padded box) into the tunnel's alignment, from OSM subway tracks. */
export type UndergroundMatcher = (run: Pt[], level: Exclude<Level, "street">) => Pt[];

/** Street runs are matched inside the box grown by this much, so a run is matched up to the box edge with context. */
export const MATCH_PAD_METRES = 250;

function padBounds(b: Bounds, metres: number): Bounds {
  const dLat = metres / 110_540;
  const dLon = metres / (111_320 * Math.cos((((b.north + b.south) / 2) * Math.PI) / 180));
  return { south: b.south - dLat, north: b.north + dLat, west: b.west - dLon, east: b.east + dLon };
}

interface StreetOpts {
  mode: Mode;
  match?: StreetMatcher;
  /** Receives every street run the matcher would see (for the Overpass query). */
  collect?: Pt[][];
  /** Matches and smooths underground runs; without it they keep the raw GTFS geometry. */
  underground?: UndergroundMatcher;
}

export function stretches(
  points: Pt[],
  tunnels: [{ lat: number; lon: number }, { lat: number; lon: number }][],
  underground: Level,
  b: Bounds,
  street?: StreetOpts,
) {
  const cum = cumulative(points);
  const total = cum[cum.length - 1]!;
  const intervals = tunnels
    .map(([a, c]) => {
      const s0 = projectOnLine(points, a, cum).along;
      const s1 = projectOnLine(points, c, cum).along;
      return [Math.min(s0, s1), Math.max(s0, s1)] as [number, number];
    })
    .sort((x, y) => x[0] - y[0]);
  const runs: { level: Level; points: Pt[] }[] = [];
  let at = 0;
  for (const [s0, s1] of intervals) {
    if (s0 > at) runs.push({ level: "street", points: slice(points, at, s0, cum) });
    runs.push({ level: underground, points: slice(points, Math.max(at, s0), s1, cum) });
    at = Math.max(at, s1);
  }
  if (at < total) runs.push({ level: "street", points: slice(points, at, total, cum) });
  const out: { level: Level; points: Pt[] }[] = [];
  const padded = padBounds(b, MATCH_PAD_METRES);
  for (const run of runs) {
    let full = [run.points];
    const level = run.level;
    const smooth = level !== "street" && !!street?.underground;
    if (level === "street" && street) {
      full = clipToBounds(run.points, padded);
      street.collect?.push(...full);
      if (street.match) full = full.map((p) => street.match!(p, street.mode));
    } else if (level !== "street" && street?.underground) {
      full = clipToBounds(run.points, padded).map((p) => street.underground!(p, level));
    }
    for (const piece of full.flatMap((p) => clipToBounds(p, b))) {
      // Smoothed tunnels keep their arcs: simplifying at 2 m would turn them back into corners.
      const pts = (smooth ? simplify(piece, 0.05) : simplify(piece, 2)).map((p) => clampPt([round6(p[0]), round6(p[1])], b));
      if (pts.length > 1) out.push({ level: run.level, points: pts });
    }
  }
  if (street?.underground) joinAtPortals(out);
  return out;
}

/** A smoothed tunnel end this close to the street track before or after it is moved onto that track. */
export const PORTAL_JOIN_METRES = 25;

/**
 * Smoothing moves a tunnel's ends off the point where it met the street stretch, and the street
 * matcher moves that stretch's end too. Taper each tunnel end onto its street neighbour's, so
 * the street track and the tunnel band meet at one point.
 */
function joinAtPortals(pieces: { level: Level; points: Pt[] }[]): void {
  const en = (p: Pt) => toMetres(ORIGIN, { lat: p[0], lon: p[1] });
  const pt = (p: EN): Pt => {
    const q = fromMetres(ORIGIN, p.e, p.n);
    return [round6(q.lat), round6(q.lon)];
  };
  for (let i = 0; i + 1 < pieces.length; i++) {
    const a = pieces[i]!;
    const b = pieces[i + 1]!;
    if ((a.level === "street") === (b.level === "street")) continue;
    const street = a.level === "street" ? a : b;
    const tunnel = a.level === "street" ? b : a;
    const join = a.level === "street" ? street.points.at(-1)! : street.points[0]!;
    const end = a.level === "street" ? "start" : "end";
    const near = end === "start" ? tunnel.points[0]! : tunnel.points.at(-1)!;
    if (metresBetween({ lat: near[0], lon: near[1] }, { lat: join[0], lon: join[1] }) > PORTAL_JOIN_METRES) continue;
    const moved = taperEnd(tunnel.points.map(en), en(join), end).map(pt);
    moved[end === "start" ? 0 : moved.length - 1] = join;
    tunnel.points = moved;
  }
}

// ---------- the build ----------

export interface BuildResult {
  staticData: StaticData;
  tripIndex: TripIndex;
}

export interface BuildOpts {
  muniZip: string;
  bartZip: string;
  /** Map-matches Muni street stretches; without it they keep the raw GTFS geometry. */
  match?: StreetMatcher;
  /** Collects the Muni street stretches (padded box, before matching). */
  collect?: Pt[][];
  /** Matches and smooths the underground stretches (Muni Metro and BART subways). */
  underground?: UndergroundMatcher;
  /** Real tunnel portals: each tunnel end in TUNNELS moves to the nearest within PORTAL_SNAP_METRES. */
  portals?: LatLon[];
}

/** A tunnel end in TUNNELS (read off a map) farther than this from every OSM portal stays where it is. */
export const PORTAL_SNAP_METRES = 120;

export function snapToPortal(p: LatLon, portals: LatLon[]): LatLon {
  let best = p;
  let bestD = PORTAL_SNAP_METRES;
  for (const q of portals) {
    const d = metresBetween(p, q);
    if (d < bestD) ((best = q), (bestD = d));
  }
  return best;
}

export async function buildStatic(opts: BuildOpts): Promise<BuildResult> {
  const bounds = corridorBounds();
  const muni = new Gtfs(opts.muniZip);
  const bart = new Gtfs(opts.bartZip);
  const headsigns: string[] = [];
  const headsignIdx = new Map<string, number>();
  const hs = (s: string) => {
    const k = cleanHeadsign(s);
    let i = headsignIdx.get(k);
    if (i === undefined) (headsignIdx.set(k, (i = headsigns.length)), headsigns.push(k));
    return i;
  };

  // ----- Muni -----
  const mRoutes = new Map(muni.rows("routes").map((r) => [r.route_id!, r]));
  const mTrips = new Map(muni.rows("trips").map((t) => [t.trip_id!, t]));
  const mStops = new Map(muni.rows("stops").map((s) => [s.stop_id!, s]));
  const mDirLabel = new Map(muni.rows("directions").map((d) => [`${d.route_id}:${d.direction_id}`, d.direction!]));

  // Lines serving each stop inside the box, and the directions the F serves at each.
  const stopLines = new Map<string, Set<string>>();
  const fDirections = new Map<string, Set<string>>();
  muni.each("stop_times", (st) => {
    const s = mStops.get(st.stop_id!);
    if (!s || !inBounds(bounds, ll(s))) return;
    const trip = mTrips.get(st.trip_id!);
    const route = trip?.route_id;
    if (!route) return;
    if (route === "F") {
      let d = fDirections.get(st.stop_id!);
      if (!d) fDirections.set(st.stop_id!, (d = new Set()));
      d.add(trip.direction_id!);
    }
    let set = stopLines.get(st.stop_id!);
    if (!set) stopLines.set(st.stop_id!, (set = new Set()));
    set.add(mRoutes.get(route)?.route_short_name || route);
  });
  const linesOf = (id: string) => [...(stopLines.get(id) ?? [])].sort();
  const isMetroStop = (id: string, name: string) => /Station/.test(name) && linesOf(id).some((l) => METRO_LINES.includes(l));
  const muniStop = (id: string): Stop => {
    const s = mStops.get(id)!;
    return {
      id: `muni:${id}`,
      agency: "muni",
      name: s.stop_name!,
      level: isMetroStop(id, s.stop_name!) ? "metro" : "street",
      lines: linesOf(id),
      ...centroid([ll(s)]),
    };
  };

  // ----- BART stations and routes -----
  const bStopsRows = bart.rows("stops");
  const bStops = new Map(bStopsRows.map((s) => [s.stop_id!, s]));
  const platforms: Record<string, string> = {};
  for (const s of bStopsRows) if (s.parent_station) platforms[s.stop_id!] = s.parent_station;
  const stationOf = (stopId: string) => platforms[stopId] ?? stopId;
  const bRoutes = new Map(bart.rows("routes").map((r) => [r.route_id!, r]));
  const bTrips = new Map(bart.rows("trips").map((t) => [t.trip_id!, t]));
  const hms = (x: string) => x.split(":").reduce((acc, part) => acc * 60 + Number(part), 0);
  // trip_id -> [stop_sequence, station, arrival s, departure s]
  const bTripStations = new Map<string, [number, string, number, number][]>();
  bart.each("stop_times", (st) => {
    let a = bTripStations.get(st.trip_id!);
    if (!a) bTripStations.set(st.trip_id!, (a = []));
    a.push([Number(st.stop_sequence), stationOf(st.stop_id!), hms(st.arrival_time!), hms(st.departure_time!)]);
  });
  for (const a of bTripStations.values()) a.sort((x, y) => x[0] - y[0]);
  const bartStation = (id: string): Stop => {
    const parent = bStops.get(id);
    const plats = bStopsRows.filter((s) => s.parent_station === id);
    return {
      id: `bart:${id}`,
      agency: "bart",
      name: (parent?.stop_name || plats[0]?.stop_name || id).replace(/ BART$/, ""),
      level: "bart",
      lines: [], // filled in once routes are known
      ...centroid(plats.length ? plats.map(ll) : [ll(parent!)]),
    };
  };

  // ----- places -----
  const assigned = new Set<string>();
  const places: Place[] = [];
  const inBox = [...stopLines.keys()];
  for (const def of STATIONS) {
    const stops: Stop[] = [];
    if (def.bart) stops.push(bartStation(def.bart));
    if (def.metro) {
      for (const id of inBox) {
        const s = mStops.get(id)!;
        if (def.metro.test(s.stop_name!) && isMetroStop(id, s.stop_name!)) stops.push(muniStop(id));
      }
    }
    if (def.surface) {
      const { lines, near, radius } = def.surface;
      for (const id of inBox) {
        const s = mStops.get(id)!;
        if (isMetroStop(id, s.stop_name!)) continue;
        if (linesOf(id).some((l) => lines.includes(l)) && metresBetween(near, ll(s)) <= radius) stops.push(muniStop(id));
      }
    }
    const anchor = centroid(stops.filter((s) => s.level !== "street").length ? stops.filter((s) => s.level !== "street") : stops);
    for (const id of inBox) {
      const s = mStops.get(id)!;
      if (stops.some((x) => x.id === `muni:${id}`) || isMetroStop(id, s.stop_name!)) continue;
      if (!def.surface && !def.offMarket && linesOf(id).some((l) => SURFACE_LINES.includes(l)) && metresBetween(anchor, ll(s)) <= SURFACE_RADIUS_METRES) {
        stops.push(muniStop(id));
      } else if (def.also && linesOf(id).some((l) => def.also!.lines.includes(l)) && metresBetween(def.also.near, ll(s)) <= def.also.radius) {
        stops.push(muniStop(id));
      }
    }
    if (!stops.length) throw new Error(`station ${def.id} matched no stops`);
    if (def.also && !stops.some((s) => s.level === "street" && s.lines.some((l) => def.also!.lines.includes(l)) && metresBetween(def.also!.near, s) <= def.also!.radius)) {
      throw new Error(`station ${def.id}: its extra stops matched none`);
    }
    for (const s of stops) assigned.add(s.id);
    places.push({ id: def.id, name: def.name, station: true, stops, ...anchor });
  }

  // Street stops off Market with a place of their own (the F on the waterfront).
  const streetPlaces: Place[] = STREET_PLACES.map((def) => {
    const ids = inBox.filter((id) => {
      const s = mStops.get(id)!;
      return !assigned.has(`muni:${id}`) && !isMetroStop(id, s.stop_name!) && linesOf(id).some((l) => def.lines.includes(l)) && metresBetween(def.near, ll(s)) <= def.radius;
    });
    if (!ids.length) throw new Error(`street place ${def.id} matched no stops`);
    const stops = ids.map(muniStop);
    for (const s of stops) assigned.add(s.id);
    return { id: def.id, name: def.name, station: false, stops, ...centroid(stops) };
  });

  // F stops on Market that no station took: pair stops across the street, then one place per group.
  const fOnMarket = inBox.filter((id) => {
    const s = mStops.get(id)!;
    return linesOf(id).includes("F") && /^Market St &/.test(s.stop_name!) && !assigned.has(`muni:${id}`);
  });
  const leftovers: string[] = [];
  for (const id of fOnMarket) {
    const s = ll(mStops.get(id)!);
    const host = places.find((p) => p.stops.some((x) => x.agency === "muni" && x.level === "street" && metresBetween(x, s) <= PAIR_METRES));
    if (host) {
      host.stops.push(muniStop(id));
      assigned.add(`muni:${id}`);
    } else leftovers.push(id);
  }
  let groups: string[][] = [];
  for (const id of leftovers) {
    const s = ll(mStops.get(id)!);
    const g = groups.find((grp) => grp.some((o) => metresBetween(ll(mStops.get(o)!), s) <= PAIR_METRES));
    if (g) g.push(id);
    else groups.push([id]);
  }
  // A group the F serves in one direction only joins the nearest group that has only the other.
  const dirsOf = (grp: string[]) => new Set(grp.flatMap((id) => [...(fDirections.get(id) ?? [])]));
  const gap = (a: string[], b: string[]) =>
    Math.min(...a.flatMap((x) => b.map((y) => metresBetween(ll(mStops.get(x)!), ll(mStops.get(y)!)))));
  for (let changed = true; changed; ) {
    changed = false;
    for (const a of groups) {
      const da = dirsOf(a);
      if (da.size !== 1) continue;
      const partner = groups
        .filter((b) => b !== a && dirsOf(b).size === 1 && !dirsOf(b).has([...da][0]!) && gap(a, b) <= OPPOSITE_PAIR_METRES)
        .sort((x, y) => gap(a, x) - gap(a, y))[0];
      if (partner) {
        a.push(...partner);
        groups = groups.filter((g) => g !== partner);
        changed = true;
        break;
      }
    }
  }
  const crossStreet = (name: string) => name.replace(/^Market St &\s*/, "").replace(/\s+/g, " ").trim();
  const shortStreet = (x: string) => x.replace(/ (St|Ave)$/, "");
  const usedSlugs = new Set([...places, ...streetPlaces].map((p) => p.id));
  const fPlaces: Place[] = groups.map((grp) => {
    const streets = [...new Set(grp.map((id) => crossStreet(mStops.get(id)!.stop_name!)))].sort((a, b) => {
      const na = /^\d/.test(a) ? 0 : 1;
      const nb = /^\d/.test(b) ? 0 : 1;
      return na - nb || a.localeCompare(b);
    });
    const stops = grp.map(muniStop);
    for (const s of stops) assigned.add(s.id);
    const slugOf = (x: string) => shortStreet(x).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-+$/, "");
    let slug = `market-${slugOf(streets[0]!)}`;
    if (usedSlugs.has(slug)) slug = `market-${streets.map(slugOf).join("-")}`;
    for (let n = 2; usedSlugs.has(slug); n++) slug = `market-${slugOf(streets[0]!)}-${n}`;
    usedSlugs.add(slug);
    return { id: slug, name: `Market & ${streets.map(shortStreet).join(" / ")}`, station: false, stops, ...centroid(stops) };
  });
  const byDistance = (p: Place) => metresBetween(EMBARCADERO, p);
  fPlaces.sort((a, b) => byDistance(a) - byDistance(b));
  places.push(...streetPlaces, ...fPlaces);
  const placeOfStop = new Map<string, string>();
  for (const p of places) for (const s of p.stops) placeOfStop.set(s.id, p.id);

  // ----- Muni shapes, directions and trip index -----
  const mDominant = new Map<string, Map<string, number>>(); // route:dir -> shape counts
  const mHeadsigns = new Map<string, Map<string, number>>(); // route:dir -> headsign counts
  for (const t of mTrips.values()) {
    const k = `${t.route_id}:${t.direction_id}`;
    if (!mDominant.has(k)) mDominant.set(k, new Map());
    bump(mDominant.get(k)!, t.shape_id!);
    if (!mHeadsigns.has(k)) mHeadsigns.set(k, new Map());
    bump(mHeadsigns.get(k)!, cleanHeadsign(t.trip_headsign!));
  }
  const mShapeIds = new Set([...mDominant.values()].map((m) => countMax(m)!));
  const mShapes = shapePoints(muni, mShapeIds);

  const shapes: Shape[] = [];
  const lineInfo = new Map<string, LineInfo>();
  const muniRoutesIndex: TripIndex["muni"]["routes"] = {};
  for (const [routeId, route] of mRoutes) {
    const dirs = [0, 1].filter((d) => mDominant.has(`${routeId}:${d}`));
    if (!dirs.length) continue;
    const pathOf = (d: number) => mShapes.get(countMax(mDominant.get(`${routeId}:${d}`)!)!) ?? [];
    // Inbound is toward Embarcadero: from the feed's direction name, else from geometry.
    let inboundId: 0 | 1 | null = null;
    for (const d of dirs) if (/^inbound$/i.test(mDirLabel.get(`${routeId}:${d}`) ?? "")) inboundId = d as 0 | 1;
    if (inboundId === null && dirs.length === 2) {
      const endDist = (d: number) => {
        const p = pathOf(d).at(-1);
        return p ? metresBetween(EMBARCADERO, { lat: p[0], lon: p[1] }) : Infinity;
      };
      inboundId = endDist(0) < endDist(1) ? 0 : 1;
    }
    if (inboundId === null && dirs.length === 1) {
      const outbound = /^outbound$/i.test(mDirLabel.get(`${routeId}:${dirs[0]}`) ?? "");
      inboundId = (outbound ? 1 - dirs[0]! : dirs[0]!) as 0 | 1;
    }
    const usual = (d: number) => {
      const m = mHeadsigns.get(`${routeId}:${d}`);
      return m ? hs(countMax(m)!) : null;
    };
    muniRoutesIndex[routeId] = { inboundDirectionId: inboundId, headsigns: [usual(0), usual(1)] };

    const line = route.route_short_name || routeId;
    const type = Number(route.route_type);
    const mode: Mode = type === 5 ? "cablecar" : type === 0 ? (line === "F" ? "streetcar" : "metro") : "bus";
    let any = false;
    for (const d of dirs) {
      const direction: Direction = d === inboundId ? "inbound" : "outbound";
      const tunnels = (TUNNELS[line] ?? []).map(([a, c]) => [snapToPortal(a, opts.portals ?? []), snapToPortal(c, opts.portals ?? [])] as [LatLon, LatLon]);
      const parts = stretches(pathOf(d), tunnels, "metro", bounds, { mode, match: opts.match, collect: opts.collect, underground: opts.underground });
      parts.forEach((p, seq) => {
        shapes.push({ id: `muni:${line}:${direction}:${seq}`, agency: "muni", line, direction, level: p.level, seq, points: p.points });
        any = true;
      });
    }
    if (!any) continue;
    const color = route.route_color ? `#${route.route_color.toLowerCase()}` : colorFor("muni", line);
    lineInfo.set(`muni:${line}`, {
      agency: "muni",
      line,
      name: route.route_long_name ? `${line} ${titleCase(route.route_long_name)}` : line,
      mode,
      color,
      textColor: route.route_text_color ? `#${route.route_text_color.toLowerCase()}` : "#ffffff",
      cars: carsFor("muni", line),
    });
  }

  // Trips that stop in a corridor place, for headsigns.
  const muniTripsIndex: Record<string, number> = {};
  muni.each("stop_times", (st) => {
    if (st.trip_id! in muniTripsIndex) return;
    if (!placeOfStop.has(`muni:${st.stop_id}`)) return;
    const t = mTrips.get(st.trip_id!);
    if (t) muniTripsIndex[st.trip_id!] = hs(t.trip_headsign!);
  });

  // ----- BART routes, shapes and trip index -----
  const corridorStations = new Set(STATIONS.flatMap((s) => (s.bart ? [s.bart] : [])));
  const bartRoutes: TripIndex["bart"]["routes"] = [];
  const bartRouteIdx = new Map<string, number>();
  const bartTripsIndex: TripIndex["bart"]["trips"] = {};
  const bShapeCount = new Map<string, Map<string, number>>();
  const patternCount = new Map<string, Map<string, number>>();
  const bHeadsignCount = new Map<string, Map<string, number>>();
  const bartSeen = new Set<string>();
  const tubeShapes: Shape[] = [];
  for (const t of bTrips.values()) {
    const route = bRoutes.get(t.route_id!);
    if (!route || route.route_type !== "1") continue;
    const stations = (bTripStations.get(t.trip_id!) ?? []).map((x) => x[1]);
    if (!stations.some((s) => corridorStations.has(s))) continue;
    const k = t.route_id!;
    if (!bShapeCount.has(k)) (bShapeCount.set(k, new Map()), patternCount.set(k, new Map()), bHeadsignCount.set(k, new Map()));
    bump(bShapeCount.get(k)!, t.shape_id!);
    bump(patternCount.get(k)!, stations.join(" "));
    bump(bHeadsignCount.get(k)!, bartHeadsign(t.trip_headsign!));
  }
  const bShapes = shapePoints(bart, new Set([...bShapeCount.values()].map((m) => countMax(m)!)));
  for (const [routeId, counts] of patternCount) {
    const route = bRoutes.get(routeId)!;
    const line = route.route_short_name!.replace(/-[NS]$/, "");
    const pattern = countMax(counts)!;
    const stations = pattern.split(" ");
    const samples: number[][] = stations.slice(1).map(() => []);
    for (const t of bTrips.values()) {
      if (t.route_id !== routeId) continue;
      const st = bTripStations.get(t.trip_id!) ?? [];
      if (st.map((x) => x[1]).join(" ") !== pattern) continue;
      for (let i = 1; i < st.length; i++) samples[i - 1]!.push(st[i]![2] - st[i - 1]![3]);
    }
    const median = (xs: number[]) => {
      const v = [...xs].sort((a, b) => a - b);
      return v.length ? v[Math.floor(v.length / 2)]! : 120;
    };
    const runTimes = samples.map(median);
    const iEmb = stations.indexOf("EMBR");
    const iOther = stations.findIndex((s) => corridorStations.has(s) && s !== "EMBR");
    const direction: Direction = iEmb >= 0 && iOther >= 0 && iEmb > iOther ? "inbound" : "outbound";
    bartRouteIdx.set(routeId, bartRoutes.length);
    bartRoutes.push({
      line,
      direction,
      headsign: hs(countMax(bHeadsignCount.get(routeId)!)!),
      stations,
      runTimes,
      trips: [...counts.values()].reduce((a, b) => a + b, 0),
    });
    const path = bShapes.get(countMax(bShapeCount.get(routeId)!)!) ?? [];
    // Cut at the pierhead. The part on land is underground the whole way through the box and is
    // routed and smoothed on OSM's tunnel rails; the part under the bay keeps its GTFS geometry
    // and is a stretch of its own, so the page can tell the Transbay Tube from the subway.
    const cum = cumulative(path);
    const total = cum[cum.length - 1] ?? 0;
    const pier = projectOnLine(path, TRANSBAY_TUBE[0], cum).along;
    const far = projectOnLine(path, TRANSBAY_TUBE[1], cum).along;
    const tubeFirst = far < pier; // trains from Oakland run the tube first
    const landPts = tubeFirst ? slice(path, pier, total, cum) : slice(path, 0, pier, cum);
    const tubePts = tubeFirst ? slice(path, far, pier, cum) : slice(path, pier, far, cum);
    const whole = (pts: Pt[]): [LatLon, LatLon][] => (pts.length > 1 ? [[{ lat: pts[0]![0], lon: pts[0]![1] }, { lat: pts.at(-1)![0], lon: pts.at(-1)![1] }]] : []);
    const land = stretches(landPts, whole(landPts), "bart", bounds, { mode: "bart", underground: opts.underground }).map((p) => ({ points: p.points, tube: false }));
    const under = stretches(tubePts, whole(tubePts), "bart", bounds).map((p) => ({ points: p.points, tube: true }));
    if (under.length !== 1) throw new Error(`BART ${line} ${direction} has ${under.length} stretches under the bay, not one`);
    // The two meet at one point: the tube's land end moves onto the subway's end, which the
    // smoothing has shifted a little from the GTFS line.
    const tube = under[0]!;
    const meet = tubeFirst ? land[0]?.points[0] : land.at(-1)?.points.at(-1);
    if (meet) {
      const end = tubeFirst ? tube.points.at(-1)! : tube.points[0]!;
      const gap = metresBetween({ lat: end[0], lon: end[1] }, { lat: meet[0], lon: meet[1] });
      if (gap > TUBE_JOIN_METRES) throw new Error(`BART ${line} ${direction}: the subway ends ${gap.toFixed(0)} m from the pierhead`);
      tube.points = tubeFirst ? [...tube.points.slice(0, -1), meet] : [meet, ...tube.points.slice(1)];
    }
    // A vertex just off the land end (see TUBE_LEAD_METRES).
    {
      const pts = tubeFirst ? [...tube.points].reverse() : tube.points;
      const [a, b] = [pts[0]!, pts[1]!];
      const f = TUBE_LEAD_METRES / metresBetween({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });
      if (f < 0.5) {
        const lead: Pt = [round6(a[0] + (b[0] - a[0]) * f), round6(a[1] + (b[1] - a[1]) * f)];
        const withLead = [a, lead, ...pts.slice(1)];
        tube.points = tubeFirst ? withLead.reverse() : withLead;
      }
    }
    const parts = tubeFirst ? [tube, ...land] : [...land, tube];
    // Two GTFS routes can share a colour and direction (none do today); keep the first.
    if (!bartSeen.has(`${line}:${direction}`)) {
      bartSeen.add(`${line}:${direction}`);
      parts.forEach((p, seq) => {
        const id = `bart:${line}:${direction}${p.tube ? TUBE_ID_SUFFIX : `:${seq}`}`;
        (p.tube ? tubeShapes : shapes).push({ id, agency: "bart", line, direction, level: "bart", seq, points: p.points });
      });
    }
    lineInfo.set(`bart:${line}`, {
      agency: "bart",
      line,
      name: `${line} Line`,
      mode: "bart",
      color: route.route_color ? `#${route.route_color.toLowerCase()}` : colorFor("bart", line),
      textColor: route.route_text_color ? `#${route.route_text_color.toLowerCase()}` : "#000000",
      cars: carsFor("bart", line),
    });
  }
  // The stretches under the bay go last, after every other shape. Their `seq` says where they come
  // in travel order; the list's order says nothing, but the page and the iPhone app both take the
  // first shape of a level to hang a station's platforms on, and that has to stay the Market St subway.
  shapes.push(...tubeShapes);
  for (const t of bTrips.values()) {
    const ri = bartRouteIdx.get(t.route_id!);
    if (ri !== undefined) bartTripsIndex[t.trip_id!] = [ri, hs(bartHeadsign(t.trip_headsign!))];
  }
  for (const p of places) {
    for (const s of p.stops) {
      if (s.agency !== "bart") continue;
      const st = s.id.slice(5);
      s.lines = [...new Set(bartRoutes.filter((r) => r.stations.includes(st)).map((r) => r.line))].sort();
    }
  }

  if (opts.match) smoothSurfaceRails(shapes);
  const agencyOrder: Record<Agency, number> = { bart: 0, muni: 1 };
  const lines = [...lineInfo.values()].sort(
    (a, b) => agencyOrder[a.agency] - agencyOrder[b.agency] || a.line.localeCompare(b.line, "en", { numeric: true }),
  );
  const generatedFrom = { muni: feedVersion(muni), bart: feedVersion(bart) };
  return {
    staticData: { generatedFrom, bounds, places, shapes, lines },
    tripIndex: {
      generatedFrom,
      headsigns,
      muni: { trips: muniTripsIndex, routes: muniRoutesIndex },
      bart: { routes: bartRoutes, trips: bartTripsIndex, platforms },
    },
  };
}

// ---------- CLI ----------

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** The street matcher over the cached OSM roads and rails: rails first for rail lines, then roads. */
export function osmMatcher(osm: OverpassResponse): StreetMatcher {
  const road = buildGraph(osm, "road");
  const rail = buildGraph(osm, "rail");
  return (run, mode) => matchLine(mode === "bus" ? [road] : [rail, road], run).points;
}

/** Where a line parts from one drawn before it, its course is averaged over this length. */
const JUNCTION_WINDOW_METRES = 16;

/**
 * The underground matcher over the cached OSM subway tracks and streets: route along the tracks
 * (routeAlong; the sampled matcher where no route is found), move
 * to the tunnel's centreline, then under the middle of the street it runs under, average out the
 * small kinks, round the corners, and share the course of lines already drawn where they meet.
 */
export function osmUnderground(osm: OverpassResponse): UndergroundMatcher {
  const graphs = { metro: buildGraph(osm, "metro-tunnel"), bart: buildGraph(osm, "bart-tunnel") };
  const streets = buildGraph(osm, "street");
  const surface = buildGraph(osm, "rail");
  const toPt = (p: { e: number; n: number }): Pt => {
    const q = fromMetres(ORIGIN, p.e, p.n);
    return [q.lat, q.lon];
  };
  // Every line drawn so far (both subways), in build order: later lines share their course.
  const drawn: EN[][] = [];
  return (run, level) => {
    const g = graphs[level];
    let routed = routeAlong(g, run);
    if (!routed) {
      const [a, b] = [run[0]!, run.at(-1)!];
      console.warn(`no ${level} tunnel route from ${a.join(",")} to ${b.join(",")}: falling back to the sampled matcher`);
      routed = matchLine(g, run).points;
    }
    const matched = routed.map((p) => toMetres(ORIGIN, { lat: p[0], lon: p[1] }));
    const middle = underStreetMiddle(centreTwinTracks(matched, g), surface, streets);
    // BART curves are wide; Muni Metro turns tighter (the Duboce and 4th St curves).
    const own = roundCorners(smoothCourse(middle), { maxRadius: level === "bart" ? 800 : 400 });
    // A short average after sharing eases the junctions where lines part; on a shared stretch it
    // moves every line the same few millimetres, so they still coincide.
    const line = simplifyEN(smoothCourse(shareCourse(own, drawn), JUNCTION_WINDOW_METRES), 0.03);
    drawn.push(line);
    return line.map(toPt);
  };
}

async function main() {
  const muniZip = arg("muni");
  const bartZip = arg("bart");
  if (!muniZip || !bartZip) {
    console.error("usage: npm run build:static -- --muni <muni_gtfs.zip> --bart <bart_gtfs.zip> [--fetch-osm] [--only bart]");
    process.exit(2);
  }
  const only = arg("only");
  if (only !== undefined) {
    if (only !== "bart") throw new Error("--only takes bart");
    const file = new URL("../../shared/data/trip-index.json", import.meta.url);
    const staticFile = new URL("../../shared/data/static.json", import.meta.url);
    const { tripIndex: fresh } = await buildStatic({ muniZip, bartZip });
    const staticData = JSON.parse(readFileSync(staticFile, "utf8")) as StaticData;
    staticData.generatedFrom.bart = fresh.generatedFrom.bart;
    writeFileSync(staticFile, JSON.stringify(staticData));
    writeFileSync(file, JSON.stringify(replaceBart(JSON.parse(readFileSync(file, "utf8")) as TripIndex, fresh)));
    console.log(`BART trips ${Object.keys(fresh.bart.trips).length}, ${fresh.generatedFrom.bart}`);
    return;
  }
  if (process.argv.includes("--fetch-osm")) {
    const collect: Pt[][] = [];
    await buildStatic({ muniZip, bartZip, collect });
    const r = await fetchRoutesOnce(routesQuery(collect));
    console.log(`fetched ${r.elements.length} OSM elements (${r.osm3s?.timestamp_osm_base}) into tools/osm/cache/routes.json`);
  }
  const osm = readRoutesCache();
  if (!osm) throw new Error("tools/osm/cache/routes.json is missing: run with --fetch-osm once");
  const tunnelsOsm = readTunnelsCache();
  if (!tunnelsOsm) throw new Error("tools/osm/cache/tunnels.json is missing: run npx tsx tools/osm/tunnels.ts --fetch once");
  const { staticData, tripIndex } = await buildStatic({
    muniZip,
    bartZip,
    match: osmMatcher(osm),
    underground: osmUnderground(tunnelsOsm),
    portals: portals(tunnelsOsm),
  });
  const dataDir = new URL("../../shared/data/", import.meta.url);
  writeFileSync(new URL("static.json", dataDir), JSON.stringify(staticData));
  writeFileSync(new URL("trip-index.json", dataDir), JSON.stringify(tripIndex));
  console.log(`places ${staticData.places.length}, shapes ${staticData.shapes.length}, lines ${staticData.lines.length}`);
  for (const p of staticData.places) {
    const byLevel = (l: Level) => p.stops.filter((s) => s.level === l).length;
    console.log(
      `${p.station ? "*" : " "} ${p.id.padEnd(22)} ${p.name.padEnd(30)} bart ${byLevel("bart")} metro ${byLevel("metro")} street ${byLevel("street")}  ${[...new Set(p.stops.flatMap((s) => s.lines))].join(",")}`,
    );
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
