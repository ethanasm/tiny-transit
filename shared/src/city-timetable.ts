// Muni's bus timetable, from tools/city/timetable.py. The trip planner uses it for a bus that is too far
// ahead for Muni to predict. Each app hands it over once with `setTimetable`, as it does the routes.
import { type CancelledBuses, stopsKey } from "./city-bus-times";
import { busRuns, type BusRun } from "./city-bus";
import { type Run as RailRun, runs as railRuns } from "./city-lines";

/** Way, sign, places of its stops in the line's list, seconds between them (packed), and the trips of each service (packed). */
type Packed = [number, string, number[], string[], string[]];
export type Timetable = { version: string;
  /** Each day that it covers: where its times count from, in Unix seconds, and the services that run. */
  days: [number, number[]][];
  lines: Record<string, { key: number; runs: Packed[] }> };
/** The trains', streetcars' and cable cars', from tools/city/rail-timetable.ts. Their stops are places in a run's `calls`. */
export type Agency = "muni" | "bart" | "caltrain";
export type RailTimetable = Record<Agency, Timetable>;
/** One trip with its stops, by their places in the line's list, and when it is due there. */
export type TripOn<R> = { run: R; destination: string; stops: number[]; at: number[] };
export type ScheduledTrip = TripOn<BusRun>;

/** Tells one version of a rail line's stops from another. */
export function callsKey(line: string): number {
  let key = 5381;
  for (const run of railRuns) {
    if (run.line !== line) continue;
    for (const { name } of run.calls) for (const c of `${name}|${run.direction}`) key = (key * 33 + c.codePointAt(0)!) % 1_000_003;
  }
  return key;
}

const STEP = 10;
const HALF = 45;
/** No trip lasts longer, in seconds. */
const LONGEST = 3 * 3600;

/** A line's way, and the trips on it that stop at the same places. */
type Pattern<R> = { run: R; destination: string; stops: number[]; profiles: (string | number[])[];
  /** When each trip leaves, in steps, and the number of its profile, by service. Unpacked when first needed. */
  services: (string | { starts: number[]; profiles: number[] })[] };
let given: Timetable | null = null;
let patterns: Pattern<BusRun>[] = [];
/** The routes that `patterns` point to. */
let matched: readonly BusRun[] | undefined;

/** One number a character: the digits that `pack` writes in timetable.py. */
function unpack(text: string): number[] {
  const out: number[] = [];
  let value = 0, scale = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i), digit = c - (c > 92 ? 36 : 35);
    value += (digit % HALF) * scale;
    if (digit >= HALF) scale *= HALF;
    else {
      out.push(value);
      value = 0;
      scale = 1;
    }
  }
  return out;
}

/**
 * How many stopping patterns can be used with the routes that `setBuses` has now. A line whose stops are not the
 * ones that the timetable was made for is left out, as its times would land on the wrong ones.
 */
export function setTimetable(timetable: Timetable | null): number {
  given = timetable;
  matched = undefined;
  return match().length;
}

let cancelled: { expires: number; trips: Set<string> } | null = null;
const tripKey = (line: string, direction: number, start: number, end: number) => `${line}:${direction}:${start}:${end}`;

/** Leaves these out of `scheduledTrips` from now on. Each app hands over what came with the vehicles, and null when nothing did. */
export function setCancelled(buses: CancelledBuses | null | undefined) {
  cancelled = buses ? { expires: buses.expires, trips: new Set(buses.trips.map(t => tripKey(t.line, t.direction, t.start, t.end))) } : null;
}

/** A timetable's patterns on the ways that it was made for. */
function patternsOn<R extends { line: string; direction: number }>(timetable: Timetable, ways: readonly R[], key: (way: R) => number): Pattern<R>[] {
  const out: Pattern<R>[] = [];
  const known = new Map(ways.map(r => [`${r.line}:${r.direction}`, r]));
  for (const [line, packed] of Object.entries(timetable.lines)) {
    for (const [direction, destination, stops, profiles, services] of packed.runs) {
      const run = known.get(`${line}:${direction}`);
      // Muni's timetable writes "Fisherman`s Wharf", and its live times don't.
      if (run && key(run) === packed.key) out.push({ run, destination: destination.replaceAll("`", "'"), stops, profiles: profiles.slice(), services: services.slice() });
    }
  }
  return out;
}

/** The patterns on the current routes, which can come before the timetable, after it, or again. */
function match(): Pattern<BusRun>[] {
  if (matched !== busRuns()) {
    matched = busRuns();
    patterns = given ? patternsOn(given, matched, r => stopsKey(r.route.stops ?? [])) : [];
  }
  return patterns;
}

function between<R>(days: Timetable["days"], all: () => Pattern<R>[], from: number, until: number, wanted: (run: R) => boolean, gone: (run: R, start: number, end: number) => boolean): TripOn<R>[] {
  const out: TripOn<R>[] = [];
  // A day's last trips run into the next morning.
  const near = days.filter(([base]) => base <= until && base + 36 * 3600 > from);
  for (const r of near.length ? all() : []) {
    if (!wanted(r.run)) continue;
    for (const [base, services] of near) {
      for (const service of services) {
        let trips = r.services[service];
        if (!trips) continue;
        if (typeof trips === "string") {
          const numbers = unpack(trips), starts: number[] = [], profiles: number[] = [];
          for (let i = 0; i < numbers.length; i += 2) {
            starts.push((starts.at(-1) ?? 0) + numbers[i]!);
            profiles.push(numbers[i + 1]!);
          }
          trips = r.services[service] = { starts, profiles };
        }
        const { starts, profiles } = trips;
        for (let i = 0; i < starts.length; i++) {
          const start = base + starts[i]! * STEP;
          if (start < from - LONGEST) continue;
          if (start > until) break;
          const p = profiles[i]!;
          let steps = r.profiles[p]!;
          if (typeof steps === "string") steps = r.profiles[p] = unpack(steps);
          let at = start;
          const times = [at];
          for (const step of steps) times.push(at += step * STEP);
          if (at > from && !gone(r.run, start, at)) out.push({ run: r.run, destination: r.destination, stops: r.stops, at: times });
        }
      }
    }
  }
  return out;
}

/** The trips that are on their way at some time between two others. None on a day that the timetable doesn't cover, and none that are cancelled, by a list that still holds `now`. */
export function scheduledTrips(from: number, until: number, wanted: (run: BusRun) => boolean = () => true, now = from): ScheduledTrip[] {
  const trips = cancelled && now < cancelled.expires ? cancelled.trips : null;
  return between(given?.days ?? [], match, from, until, wanted, (run, start, end) => !!trips?.has(tripKey(run.line, run.direction, start, end)));
}

let rail: { agency: Agency; days: Timetable["days"]; patterns: Pattern<RailRun>[] }[] = [];
/** Whose timetable a rail line is in. */
export const agencyOf = ({ mode }: Pick<RailRun, "mode">): Agency => mode === "bart" ? "bart" : mode === "train" ? "caltrain" : "muni";

/** As `setTimetable`, for the trains, streetcars and cable cars. Only trips at a time that the rider picks use it. */
export function setRailTimetable(timetable: RailTimetable | null): number {
  const keys = new Map<string, number>();
  const key = ({ line }: RailRun) => keys.get(line) ?? keys.set(line, callsKey(line)).get(line)!;
  rail = Object.entries(timetable ?? {}).map(([agency, t]) => ({ agency: agency as Agency, days: t.days, patterns: patternsOn(t, railRuns, key) }));
  return rail.reduce((sum, r) => sum + r.patterns.length, 0);
}

/** As `scheduledTrips`, by rail. */
export const scheduledTrains = (from: number, until: number, wanted: (run: RailRun) => boolean = () => true): TripOn<RailRun>[] =>
  rail.flatMap(({ days, patterns }) => between(days, () => patterns, from, until, wanted, () => false));

/** Whether a timetable says what runs at a time, if anything does. */
export function covers(what: Agency | "bus", at: number): boolean {
  const days = what === "bus" ? match().length ? given!.days : [] : rail.find(r => r.agency === what && r.patterns.length)?.days ?? [];
  // A day of the clocks' change is an hour off, which is in the night.
  return !!days.length && at >= days[0]![0] && at < days.at(-1)![0] + 86400;
}
