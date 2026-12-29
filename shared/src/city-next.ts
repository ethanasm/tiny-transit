// The stops still ahead of a vehicle on the All SF map, with estimated minutes.
import { locate } from "./city-followers";
import { eta, vehiclesOnLines } from "./city-lines";
import type { Point, Vehicle } from "./city-planner";

type Platform = Point & { name: string; direction: number; variant?: boolean };
type BusRoute = { line: string; pace?: number; stops?: Platform[] };
type Fix = Vehicle & { direction?: number };
export type NextStop = Point & { name: string; minutes: number };

/** Scheduled speed of the middle Muni route in map units a minute, for a route without its own. */
const PACE = 20;
/** Map units a bus may be from the line between its stops. Streets bend between them. */
const REACH = 20;

/**
 * Soonest first, and empty when the vehicle is not on a known run. Trains use the station board's
 * own estimates, so the two never disagree. A bus moves at its route's scheduled pace, which
 * includes the time spent at stops.
 */
export function nextStops(route: BusRoute, fix: Fix, now: number): NextStop[] {
  for (const [run, [train]] of vehiclesOnLines([fix], now)) {
    return run.calls.flatMap(call => {
      const minutes = eta(run, train!, call, now);
      return minutes === null ? [] : [{ name: call.name, x: call.x, y: call.y, minutes }];
    });
  }
  const age = now - fix.time;
  if (!(age >= -30 && age < 180) || (fix.direction !== 0 && fix.direction !== 1)) return [];
  const calls = route.stops?.filter(s => s.direction === fix.direction && !s.variant) ?? [];
  const at = locate(calls, fix, fix.angle);
  if (!at || at.score > REACH) return [];
  const result: NextStop[] = [];
  let distance = 0;
  calls.forEach(({ name, x, y }, i) => {
    if (i) distance += Math.hypot(x - calls[i - 1]!.x, y - calls[i - 1]!.y);
    const remaining = (distance - at.distance) / (route.pace ?? PACE) - age / 60;
    // As at a station: a short wait at the stop, then it has gone.
    if (distance >= at.distance - 0.35 && remaining >= -0.5) result.push({ name, x, y, minutes: Math.max(0, Math.round(remaining)) });
  });
  return result;
}
