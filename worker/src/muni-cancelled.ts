// The buses that Muni says it has cancelled, as the trip planner's timetable has them. That one has no trip ids, so
// each is found in the Worker's copy of the schedule, which is made from the same file.
import { type BusTimes, type CancelledBuses, packTimes, type StopTime, stopsKey } from "../../shared/src/city-bus-times";
import bus from "../../web/public/sf/bus.json";
import type { MuniSchedule } from "./muni-schedule";
import type { Cancelled, Changes, Skipping } from "./service-facts";
import { branchStop, namedStops } from "./sf-predictions";

/** Seconds ahead that a cancelled bus is sent. The planner looks an hour and a quarter ahead. */
const AHEAD = 2 * 3600;
const buses = new Set(bus.routes.filter((r) => r.stops).map((r) => r.line));

export interface Matched { trips: CancelledBuses["trips"]; /** Trips, of trains too, that the schedule doesn't have on that day. */ unknown: number; /** Trips that were over when Muni made the list. */ over: number }

export function matchCancelled({ time, cancelled }: Pick<Changes, "time" | "cancelled">, schedule: MuniSchedule): Matched {
  const trips: Matched["trips"] = [];
  let unknown = 0, over = 0;
  for (const { line, tripId, serviceDay } of cancelled) {
    const run = schedule.on(line, tripId, serviceDay);
    if (!run) {
      unknown++;
      continue;
    }
    const end = run.start + run.trip.offsets.at(-1)!;
    if (time !== null && end <= time) over++;
    if (buses.has(line)) trips.push({ line, direction: run.trip.pattern.direction, start: run.start, end });
  }
  return { trips, unknown, over };
}

/** Those that would be out now or soon. Undefined when there are none, or nothing recent says. */
export function cancelledNow({ time }: Changes, { trips }: Matched, now: number, lasts: number): CancelledBuses | undefined {
  if (time === null || now - time >= lasts) return undefined;
  const near = trips.filter(({ start, end }) => end > now && start <= now + AHEAD);
  return near.length ? { expires: time + lasts, trips: near } : undefined;
}

/**
 * When a cancelled trip was due at each of its stops, for the notice there: by name for a train, packed for a bus, as a
 * vehicle's predictions are. Without them the schedule doesn't have it, or it isn't out soon.
 */
export type CancelledRun = Cancelled & { stops?: Record<string, number>; due?: BusTimes; /** The stops off a bus line's usual way, which can't be packed with the rest. */ branch?: StopTime[] };
/** Each skipped stop with its name and place as the map has them, and when the bus was due there by the schedule. */
export type SkippingRun = Omit<Skipping, "stops"> & { stops: (Skipping["stops"][number] & { index?: number; at?: number })[] };

const keys = new Map(bus.routes.flatMap((r) => (r.stops ? [[r.line, stopsKey(r.stops)] as const] : [])));

export function dated({ cancelled, skipping }: Pick<Changes, "cancelled" | "skipping">, schedule: MuniSchedule, now: number): { cancelled: CancelledRun[]; skipping: SkippingRun[] } {
  const near = (line: string, tripId: string, day: string) => {
    const run = schedule.on(line, tripId, day);
    return run && run.start + run.trip.offsets.at(-1)! > now - 600 && run.start <= now + AHEAD ? run : null;
  };
  return {
    cancelled: cancelled.map((c) => {
      const run = near(c.line, c.tripId, c.serviceDay);
      if (!run) return c;
      const { pattern, offsets } = run.trip, key = keys.get(c.line);
      const named = namedStops(c.line, pattern.direction, pattern.stops), calls = named.flatMap((stop, i) => (stop ? [{ ...stop, at: run.start + offsets[i]! }] : []));
      const placed = calls.flatMap(({ index, at }) => (index === undefined ? [] : [{ index, at }]));
      if (key !== undefined) {
        const branch = pattern.stops.flatMap((id, i) => {
          const stop = branchStop(c.line, pattern.direction, id), at = run.start + offsets[i]!;
          return stop && !named[i] ? [{ index: stop.index, at }] : [];
        });
        return { ...c, ...(placed.length && { due: packTimes(key, placed) }), ...(branch.length && { branch }) };
      }
      // A loop calls at one twice. The first counts.
      return calls.length ? { ...c, stops: Object.fromEntries(calls.reverse().map(({ name, at }) => [name, at])) } : c;
    }),
    skipping: skipping.map((s) => {
      const run = near(s.line, s.tripId, s.serviceDay);
      if (!run) return s;
      const { pattern, offsets } = run.trip, named = namedStops(s.line, pattern.direction, pattern.stops);
      return { ...s, stops: s.stops.map((stop) => {
        const own = stop.sequence !== undefined && pattern.stops[stop.sequence - 1] === stop.stopId ? stop.sequence - 1 : pattern.stops.indexOf(stop.stopId);
        const place = named[own] ?? branchStop(s.line, pattern.direction, stop.stopId);
        return own < 0 ? stop : { ...stop, ...(place && { stop: place.name, ...(place.index !== undefined && { index: place.index }) }), at: run.start + offsets[own]! };
      }) };
    }),
  };
}

/** The most at once on a day that starts with the day's log line, for whoever looks after the app. */
export interface MostChanges { cancelled: number; skipping: number; unknown: number;
  /** Many of these would mean that Muni dates a cancelled trip after midnight another way than we read it. */
  over: number;
  /** There were more than we keep, so more than the numbers say. */
  cut?: boolean }
export const noChanges = (): MostChanges => ({ cancelled: 0, skipping: 0, unknown: 0, over: 0 });
export const mostChanges = (a: MostChanges, b: MostChanges): MostChanges => ({
  cancelled: Math.max(a.cancelled, b.cancelled), skipping: Math.max(a.skipping, b.skipping), unknown: Math.max(a.unknown, b.unknown), over: Math.max(a.over, b.over),
  ...((a.cut || b.cut) && { cut: true }),
});
