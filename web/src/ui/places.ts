// The place picker's data: places in corridor order, the lines each one serves, search across the
// corridor and the city, ride times from the origin and recent places. Pure, no DOM; picker.ts draws it.
import { isAway, RECENTS_KEY } from "./account-key";
import { badgeLabel, BART_BADGES } from "./format";
import type { LineInfo, MapManifest, Place, Snapshot, StaticData } from "@tms/shared";
import type { Place as CityPlace, Point } from "@tms/shared/city-planner";
import type { CityPlanner } from "../data/city";
import { type EN, makeLine, nearestOnLine, shapeLine, toEN } from "../map/geom";

/**
 * A place this close to Market (the F's route) is listed along it; farther ones are off Market.
 * Every place on the F's route is within 35 m of it; the nearest station off it is Union Square,
 * a block away at 150 m (tools/gtfs/extent.test.ts holds that gap).
 */
const ON_MARKET_METRES = 75;
/**
 * Stations off Market this close along it count as one cross street and list nearest Market
 * first: 4th St's three (Yerba Buena, 4th & Brannan, 4th & King) all meet Market at 4th, within a
 * metre of each other, and The Embarcadero's two at its foot.
 */
const CROSS_STREET_METRES = 100;

/** Off-Market places in order: along Market, a cross street at a time, nearest Market first within one. */
function offOrder<T extends { place: Place; s: number; d: number }>(off: T[]): T[] {
  const byS = [...off].sort((a, b) => a.s - b.s || a.place.name.localeCompare(b.place.name));
  const out: T[] = [];
  for (let i = 0; i < byS.length; ) {
    let j = i + 1;
    while (j < byS.length && byS[j]!.s - byS[i]!.s <= CROSS_STREET_METRES) j++;
    out.push(...byS.slice(i, j).sort((a, b) => a.d - b.d || a.place.name.localeCompare(b.place.name)));
    i = j;
  }
  return out;
}

export interface Listed {
  place: Place;
  /** Metres along Market from the Embarcadero end, for places on Market. */
  s: number;
}

export interface PlaceList {
  /** Stations and street stops along Market: Embarcadero first, then the F's waterfront stops walking away from it, then out along Market. */
  market: Listed[];
  /** Stations off Market (16th St Mission, the J and N stops), nearest to Embarcadero first. */
  off: Listed[];
}

function marketLine(staticData: StaticData, m: MapManifest) {
  const shapes = staticData.shapes
    .filter((s) => s.agency === "muni" && s.line === "F" && s.direction === "outbound" && s.points.length >= 2)
    .sort((a, b) => a.seq - b.seq);
  const pts: EN[] = [];
  for (const shape of shapes) for (const p of shapeLine(m, shape).pts) pts.push(p);
  return pts.length >= 2 ? makeLine(pts) : null;
}

/** Every place: along Market from Embarcadero outward (the F's waterfront stops right after Embarcadero), then the stations off it. */
export function placeList(staticData: StaticData, m: MapManifest): PlaceList {
  const line = marketLine(staticData, m);
  const market: Listed[] = [];
  const off: (Listed & { d: number })[] = [];
  for (const place of staticData.places) {
    const on = line ? nearestOnLine(line, toEN(m, place)) : null;
    if (on && on.dist <= ON_MARKET_METRES) market.push({ place, s: on.s });
    else if (place.station) off.push({ place, s: on?.s ?? Infinity, d: on?.dist ?? Infinity });
  }
  market.sort((a, b) => a.s - b.s);

  // The F starts on the waterfront, before Market's first station. The list still opens with that
  // station; the stops before it follow, walking away from it up the waterfront, then Market.
  const first = market.findIndex((x) => x.place.station);
  const along = first > 0 ? [market[first]!, ...market.slice(0, first).reverse(), ...market.slice(first + 1)] : market;
  return { market: along, off: offOrder(off).map(({ place, s }) => ({ place, s })) };
}

export interface Badge {
  text: string;
  name: string;
  color: string;
  textColor: string;
}

/** Shuttle and owl buses that stand in for rail lines; not worth a badge of their own. */
const STAND_INS = /^(?:[A-Z]+BUS|[A-Z]OWL|KLM)$/;
const METRO_ORDER = ["J", "K", "L", "M", "N", "T"];
const CALTRAIN_BADGE: Badge = { text: "Caltrain", name: "Caltrain", color: "#c21e2d", textColor: "#fff" };

/** The badges a place gets: each BART line, each Metro line, the F, and "Bus" when ordinary buses stop there. */
export function placeBadges(place: Place, lines: LineInfo[], hidden?: ReadonlySet<string>): Badge[] {
  const info = new Map(lines.map((l) => [`${l.agency}:${l.line}`, l]));
  const served = new Set(place.stops.flatMap((s) => s.lines.map((l) => `${s.agency}:${l}`)));
  // Filter the served lines, not the index. A missing BART line in the
  // index intentionally falls back to a generic BART badge.
  if (hidden?.size) for (const key of served) {
    if (hidden.has(info.get(key)?.mode ?? (key.startsWith("bart:") ? "bart" : "bus"))) served.delete(key);
  }
  const out: Badge[] = [];
  const add = (l: LineInfo) => out.push({
    text: badgeLabel(l), name: l.agency === "bart" ? `BART ${l.name}` : l.name, color: l.color, textColor: l.textColor,
  });
  for (const line of BART_BADGES.keys()) {
    const k = `bart:${line}`;
    const l = info.get(k);
    if (served.has(k) && l) add(l);
  }
  if ([...served].some((k) => k.startsWith("bart:") && (!info.has(k) || !BART_BADGES.has(k.slice(5))))) {
    out.push({ text: "BART", name: "BART", color: "#ffd200", textColor: "#10131b" });
  }
  const metro = [...served]
    .map((k) => info.get(k))
    .filter((l): l is LineInfo => l !== undefined && l.mode === "metro")
    .sort((a, b) => METRO_ORDER.indexOf(a.line) - METRO_ORDER.indexOf(b.line));
  for (const l of metro) add(l);
  for (const k of served) {
    const l = info.get(k);
    if (l && (l.mode === "streetcar" || l.mode === "cablecar")) add(l);
  }
  const bus = [...served].some((k) => {
    const l = info.get(k);
    return l?.mode === "bus" && !STAND_INS.test(l.line);
  });
  if (bus) out.push({ text: "Bus", name: "Bus", color: "#e6e8ed", textColor: "#3a4050" });
  return out;
}

const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Places whose name has a word starting with each word of the query, so "16" finds 16th St
 * Mission and Church & 16th, and "van" finds Van Ness. Stations first, then by name.
 */
export function searchPlaces(query: string, places: Place[]): Place[] {
  const words = fold(query).split(" ").filter(Boolean);
  if (words.length === 0) return [];
  return places
    .filter((p) => {
      const name = fold(p.name).split(" ");
      return words.every((w) => name.some((n) => n.startsWith(w)));
    })
    .sort((a, b) => Number(b.station) - Number(a.station) || a.name.localeCompare(b.name));
}

// ---------- either end of a trip, on either map ----------

/** Where a trip can start or end: a place on the Market Street map, anywhere in the city, or a station known to both. */
export interface Endpoint {
  name: string;
  /** What it is, when there are no line badges to say so: "1 Ferry Building", "Muni · BART". */
  detail: string;
  corridor?: Place;
  /** On All SF's own coordinates. */
  city?: CityPlace;
  /** Where the rider is, which is never kept as a recent place. */
  me?: boolean;
}

export const onCorridor = (corridor: Place): Endpoint => ({ name: corridor.name, detail: "", corridor });
export const inCity = (city: CityPlace): Endpoint => ({ name: city.name, detail: city.detail, city });

/** Line badges for a picker row, adding Caltrain where the corridor data only carries Muni/BART. */
export function endpointBadges(end: Endpoint, lines: LineInfo[], hidden?: ReadonlySet<string>): Badge[] {
  if (!end.corridor) return [];
  const badges = placeBadges(end.corridor, lines, hidden);
  if (!hidden?.has("caltrain") && (/\bCaltrain\b/.test(end.detail) || end.corridor.id === "4th-king")) {
    const bus = badges.findIndex((b) => b.text === "Bus");
    if (bus < 0) badges.push(CALTRAIN_BADGE);
    else badges.splice(bus, 0, CALTRAIN_BADGE);
  }
  return badges;
}

export function sameEnd(a: Endpoint | null, b: Endpoint | null): boolean {
  if (!a || !b) return false;
  return a.corridor && b.corridor ? a.corridor.id === b.corridor.id : a.name === b.name;
}

/** The city planner's name for a rail station is the services that call there. */
const STATION = /^(Muni|BART|Caltrain|Station)( · (Muni|BART|Caltrain))*$/;
/** A station has a departure board. */
export const isStation = (e: Endpoint) => e.corridor?.station || STATION.test(e.city?.detail ?? "");

/** The same place for the city planner. Null outside San Francisco. */
export function toCity(planner: CityPlanner, e: Endpoint): CityPlace | null {
  if (e.city) return e.city;
  const at = e.corridor && planner.locate(e.corridor.lat, e.corridor.lon);
  return at ? { ...at, name: e.name, detail: "Station" } : null;
}

const near = (a: Point, b: Point, reach: number) => Math.hypot(a.x - b.x, a.y - b.y) < reach;

/** Finds the Market Street map's own place for one of the city's, which may go by a longer name ("16th Street / Mission"). */
export function corridorTwin(places: Place[], planner: CityPlanner): (city: CityPlace) => Place | undefined {
  // About 12 m to a unit. Names tell apart the stops that crowd a station's entrances.
  const spots = places.flatMap((place) => {
    const at = planner.locate(place.lat, place.lon);
    if (!at) return [];
    const named = planner.search(place.name).some((c) => c.name === place.name && STATION.test(c.detail) && near(c, at, 20));
    return [{ place, at, named }];
  });
  return (city) => {
    // A street corner is the stop on it, but an address or a landmark next to a stop is its own place.
    const reach = STATION.test(city.detail) ? 6 : city.name.includes(" & ") ? 3 : 0;
    return (spots.find((s) => s.place.name === city.name && near(s.at, city, 20)) ?? spots.find((s) => !s.named && near(s.at, city, reach)))?.place;
  };
}

/** On Market Street its own places come first, then the rest of the city; a place both know is one row. */
export function searchFromMarket(query: string, places: Place[], city: CityPlace[], twin: (city: CityPlace) => Place | undefined): Endpoint[] {
  const own = new Set(searchPlaces(query, places));
  const rest: Endpoint[] = [];
  for (const c of city) {
    const place = twin(c);
    if (place) own.add(place);
    else rest.push(inCity(c));
  }
  return [...[...own].map(onCorridor), ...rest];
}

/** Shortest ride from the origin to each place, in whole minutes, from the trips in the snapshot. */
export function rideMinutes(snapshot: Snapshot, originId: string, now: number): Map<string, number> {
  const best = new Map<string, number>();
  for (const t of snapshot.trips) {
    const i = t.stops.findIndex((s) => s.placeId === originId && s.depart >= now);
    if (i < 0) continue;
    const from = t.stops[i]!.depart;
    for (const s of t.stops.slice(i + 1)) {
      if (s.placeId === originId) continue;
      const min = Math.max(1, Math.round((s.arrive - from) / 60));
      if (min < (best.get(s.placeId) ?? Infinity)) best.set(s.placeId, min);
    }
  }
  return best;
}

// ---------- recent places ----------

export interface KeyValue {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const MAX_RECENTS = 8;

/**
 * Recently chosen places, newest first, shared by both maps. A Market Street place is stored as its
 * id, as it always was, and one elsewhere in the city as itself.
 */
export function loadRecents(store: KeyValue | null, places: Place[]): Endpoint[] {
  try {
    const raw = JSON.parse(store?.getItem(RECENTS_KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.flatMap((x) => readRecent(x, places)).slice(0, MAX_RECENTS) : [];
  } catch {
    return [];
  }
}

function readRecent(raw: unknown, places: Place[]): Endpoint[] {
  if (typeof raw === "string") return places.filter((p) => p.id === raw).map(onCorridor);
  const { name, detail, x, y } = (raw ?? {}) as Partial<CityPlace>;
  return name && typeof name === "string" && typeof detail === "string" && Number.isFinite(x) && Number.isFinite(y)
    ? [inCity({ name, detail, x: x!, y: y! })] : [];
}

/** Put places at the front of the recents, newest first, without repeats. */
export function saveRecents(store: KeyValue | null, recents: Endpoint[], used: Endpoint[]): Endpoint[] {
  const next = [...used.filter((e) => !e.me), ...recents]
    .filter((e, i, a) => a.findIndex((x) => sameEnd(x, e)) === i).slice(0, MAX_RECENTS);
  try {
    // A station's services can change with the filters, so they aren't kept.
    if (!isAway()) store?.setItem(RECENTS_KEY, JSON.stringify(next.map((e) => e.corridor?.id ?? (isStation(e) ? { ...e.city!, detail: "Station" } : e.city))));
  } catch {
    // private mode or full: recents just don't stick
  }
  return next;
}
