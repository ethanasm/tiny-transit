// What leaves near the rider, and when they have to set off for it.
import type { Arrival, Place, Point, Vehicle } from "./city-planner";
import { type Call, forward, HORIZON, listedAt, minutesTo, runs, vehiclesOnLines } from "./city-lines";
import { doors } from "./city-doors";
import { atStop } from "./city-trip";
import { walksFrom } from "./city-walk";

/** Minutes: a stop further than this on foot is not nearby. */
export const NEARBY = 15;
/** How far to look along the streets, in map units: a little over what that walk can cover. */
const REACH = 110;
/** Stops listed, nearest first. */
const STOPS = 4;
/** Departures listed on one row. */
const TIMES = 3;

/** One line to one destination, at the stop nearest the rider. */
export type NearbyLine = {
  /** Whole minutes until the rider has to set off for the first of `times`, rounded down. */
  leave: number;
  /** The next departures that the rider can still walk to, soonest first. */
  times: Arrival[];
};
export type NearbyStop = Point & { name: string; walk: number; lines: NearbyLine[] };

/**
 * The stops around the rider with what leaves them, nearest first. Each line is listed once each way,
 * at the stop nearest on foot, and only with departures that the rider can still get to.
 */
export function nearby(here: Place, vehicles: Vehicle[], now: number, excludedModes: readonly string[] = []): NearbyStop[] {
  const walk = walksFrom(here, REACH);
  const fleet = vehiclesOnLines(vehicles, now, true);
  const stops = new Map<string, NearbyStop>();
  for (const run of runs) {
    if (excludedModes.includes(run.mode)) continue;
    let nearest: { call: Call; metres: number; minutes: number } | undefined;
    for (const call of run.calls) {
      const way = walk(call, false, doors(run, call));
      if (way && way.minutes <= NEARBY && way.metres < (nearest?.metres ?? Infinity)) nearest = { call, ...way };
    }
    // At the end of the line there is nothing to board, and no reason to walk back a stop for it.
    if (!nearest || nearest.call === run.calls.at(-1)) continue;
    const { call, minutes } = nearest;
    const ready = (minutes + atStop(run, call)) * 60;
    const coming: { arrival: Arrival; whole: boolean }[] = [];
    for (const train of fleet.get(run) ?? []) {
      // A short trip can end here.
      if (train.end <= call.s + 0.35) continue;
      const time = listedAt(run, train, call, now);
      if (!time || time.at - now > HORIZON || time.at - now < ready) continue;
      const { id, line } = train.fix;
      const destination = train.fix.destination || run.destination;
      coming.push({
        arrival: { id, line, mode: run.mode, destination, direction: forward(run) ? 0 : 1, minutes: minutesTo(time, now), ...time },
        whole: run.mode !== "bart" && train.end >= run.calls.at(-1)!.s,
      });
    }
    // Signs name one terminus in several ways, and only a short trip, or a BART train, goes elsewhere.
    const terminus = new Set(coming.filter(c => c.whole).map(c => c.arrival.destination));
    const byDestination = new Map<string, Arrival[]>();
    for (const { arrival } of coming.sort((a, b) => a.arrival.at - b.arrival.at)) {
      const key = terminus.has(arrival.destination) ? "" : arrival.destination;
      byDestination.set(key, [...byDestination.get(key) ?? [], arrival].slice(0, TIMES));
    }
    for (const times of byDestination.values()) {
      const stop = stops.get(call.name) ?? { name: call.name, x: call.x, y: call.y, walk: minutes, lines: [] };
      stop.walk = Math.min(stop.walk, minutes);
      stop.lines.push({ leave: Math.floor((times[0]!.at - ready - now) / 60), times });
      stops.set(call.name, stop);
    }
  }
  const listed = [...stops.values()].sort((a, b) => a.walk - b.walk).slice(0, STOPS);
  for (const stop of listed) stop.lines.sort((a, b) => a.leave - b.leave || a.times[0]!.at - b.times[0]!.at);
  return listed;
}
