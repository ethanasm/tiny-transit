// Muni's bus timetable, from tools/city/timetable.py. The trip planner uses it for a bus that is too far
// ahead for Muni to predict. Each app hands it over once with `setTimetable`, as it does the routes.
import { type CancelledBuses, stopsKey } from "./city-bus-times";
import { busRuns, type BusRun } from "./city-bus";

/** Way, sign, places of its stops in the line's list, seconds between them (packed), and the trips of each service (packed). */
type Packed = [number, string, number[], string[], string[]];
export type Timetable = { version: string;
  /** Each day that it covers: where its times count from, in Unix seconds, and the services that run. */
  days: [number, number[]][];
  lines: Record<string, { key: number; runs: Packed[] }> };
/** One trip with its stops, by their places in the line's list, and when it is due there. */
export type ScheduledTrip = { run: BusRun; destination: string; stops: number[]; at: number[] };

const STEP = 10;
const HALF = 45;
/** No trip lasts longer, in seconds. */
const LONGEST = 3 * 3600;

type Run = { run: BusRun; destination: string; stops: number[]; profiles: (string | number[])[];
  /** When each trip leaves, in steps, and the number of its profile, by service. Unpacked when first needed. */
  services: (string | { starts: number[]; profiles: number[] })[] };
let given: Timetable | null = null;
let runs: Run[] = [];
/** The routes that `runs` point to. */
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

/** The patterns on the current routes, which can come before the timetable, after it, or again. */
function match(): Run[] {
  if (matched === busRuns()) return runs;
  matched = busRuns();
  runs = [];
  const ways = new Map(matched.map(r => [`${r.line}:${r.direction}`, r]));
  for (const [line, { key, runs: packed }] of Object.entries(given?.lines ?? {})) {
    for (const [direction, destination, stops, profiles, services] of packed) {
      const run = ways.get(`${line}:${direction}`);
      if (run && stopsKey(run.route.stops ?? []) === key) runs.push({ run, destination, stops, profiles: profiles.slice(), services: services.slice() });
    }
  }
  return runs;
}

/** The trips that are on their way at some time between two others. None on a day that the timetable doesn't cover, and none that are cancelled. */
export function scheduledTrips(from: number, until: number, wanted: (run: BusRun) => boolean = () => true): ScheduledTrip[] {
  const out: ScheduledTrip[] = [];
  // A day's last trips run into the next morning.
  const gone = cancelled && from < cancelled.expires ? cancelled.trips : null;
  const near = (given?.days ?? []).filter(([base]) => base <= until && base + 36 * 3600 > from);
  for (const r of near.length ? match() : []) {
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
          if (at > from && !gone?.has(tripKey(r.run.line, r.run.direction, start, at))) out.push({ run: r.run, destination: r.destination, stops: r.stops, at: times });
        }
      }
    }
  }
  return out;
}
