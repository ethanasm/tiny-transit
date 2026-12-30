// The stops still ahead of a vehicle on the All SF map, with estimated minutes.
import { type BusRoute, busTimes } from "./city-bus";
import { listedAt, minutesTo, vehiclesOnLines } from "./city-lines";
import type { Point, Vehicle } from "./city-planner";

export type NextStop = Point & {
  name: string; minutes: number;
  /** Unix seconds. */
  at: number;
  /** Whether the agency predicted it. */
  predicted: boolean;
  /** Whether it is from the timetable. */
  scheduled?: true;
};

/**
 * Soonest first, and empty when the vehicle is not on a known run. Trains use the station board's
 * own times, and buses their stop's, so the two never disagree.
 */
export function nextStops(route: BusRoute, fix: Vehicle, now: number): NextStop[] {
  for (const [run, [train]] of vehiclesOnLines([fix], now)) {
    return run.calls.flatMap(call => {
      const time = listedAt(run, train!, call, now);
      return time ? [{ name: call.name, x: call.x, y: call.y, minutes: minutesTo(time, now), ...time }] : [];
    });
  }
  return busTimes(route, fix, now).flatMap(({ index, time }) => {
    const stop = route.stops?.[index];
    return stop ? [{ name: stop.name, x: stop.x, y: stop.y, minutes: minutesTo(time, now), ...time }] : [];
  });
}
