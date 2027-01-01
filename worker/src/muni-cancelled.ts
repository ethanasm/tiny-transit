// The buses that Muni says it has cancelled, as the trip planner's timetable has them. That one has no trip ids, so
// each is found in the Worker's copy of the schedule, which is made from the same file.
import type { CancelledBuses } from "../../shared/src/city-bus-times";
import bus from "../../web/public/sf/bus.json";
import type { MuniSchedule } from "./muni-schedule";
import type { Cancelled, Changes } from "./service-facts";

/** Seconds ahead that a cancelled bus is sent. The planner looks an hour and a quarter ahead. */
const AHEAD = 2 * 3600;
const buses = new Set(bus.routes.filter((r) => r.stops).map((r) => r.line));

export interface Matched { trips: CancelledBuses["trips"]; /** Trips, of trains too, that the schedule doesn't have on that day. */ unknown: number }

export function matchCancelled(cancelled: readonly Cancelled[], schedule: MuniSchedule): Matched {
  const trips: Matched["trips"] = [];
  let unknown = 0;
  for (const { line, tripId, serviceDay } of cancelled) {
    const run = schedule.on(line, tripId, serviceDay);
    if (!run) unknown++;
    else if (buses.has(line)) trips.push({ line, direction: run.trip.pattern.direction, start: run.start, end: run.start + run.trip.offsets.at(-1)! });
  }
  return { trips, unknown };
}

/** Those that would be out now or soon. Undefined when there are none, or nothing recent says. */
export function cancelledNow({ time }: Changes, { trips }: Matched, now: number, lasts: number): CancelledBuses | undefined {
  if (time === null || now - time >= lasts) return undefined;
  const near = trips.filter(({ start, end }) => end > now && start <= now + AHEAD);
  return near.length ? { expires: time + lasts, trips: near } : undefined;
}

/** The most at once on a day that starts with the day's log line, for whoever looks after the app. */
export interface MostChanges { cancelled: number; skipping: number; unknown: number }
export const noChanges = (): MostChanges => ({ cancelled: 0, skipping: 0, unknown: 0 });
export const mostChanges = (a: MostChanges, b: MostChanges): MostChanges => ({
  cancelled: Math.max(a.cancelled, b.cancelled), skipping: Math.max(a.skipping, b.skipping), unknown: Math.max(a.unknown, b.unknown),
});
