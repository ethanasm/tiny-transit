// What leaves near the rider, and when they have to set off for it.
import type { Arrival, Place, Point, Vehicle } from "./city-planner";
import { type Call, forward, goesOn, HORIZON, listedAt, minutesTo, runs, vehiclesOnLines } from "./city-lines";
import { type BusCall, busesOnRuns, busRuns, CORNER } from "./city-bus";
import { distance } from "./city-places";
import { doors } from "./city-doors";
import { atStop } from "./city-trip";
import { walksFrom } from "./city-walk";

/** Minutes: a stop further than this on foot is not nearby. */
export const NEARBY = 15;
/** How far to look along the streets, in map units: a little over what that walk can cover. */
const REACH = 110;
/** Map units: further than this in a straight line is more than BUS_WALK on foot. */
const BUS_REACH = 60;
/** Corners listed of each kind, nearest first: trains', then those where only buses call. */
const CORNERS = 4;
/** Minutes on foot to a bus stop. There are many more of them, so they needn't be far. */
const BUS_WALK = 8;
/** Departures listed on one row. */
const TIMES = 3;

/** One line to one destination, at the stop nearest the rider. */
export type NearbyLine = {
  /** Whole minutes until the rider has to set off for the first of `times`, rounded down. For a place they only look at, until it goes. */
  leave: number;
  /** Minutes on foot to where it stops, down to the platform for a train. Also for a place they only look at. */
  ready?: number;
  /** The next departures, soonest first: those that the rider can still walk to, or all for a place they only look at. */
  times: Arrival[];
};
export type NearbyStop = Point & { name: string; walk: number; lines: NearbyLine[] };

/**
 * The stops around the rider with what leaves them, nearest first. Each line is listed once each way,
 * at the stop nearest on foot, and only with departures that the rider can still get to. `looking` is for
 * a place on the map where the rider isn't: nobody walks from there, so everything that leaves is listed.
 */
export function nearby(here: Place, vehicles: Vehicle[], now: number, excludedModes: readonly string[] = [], looking = false): NearbyStop[] {
  const walk = walksFrom(here, REACH);
  const fleet = vehiclesOnLines(vehicles, now, true);
  const stops = new Map<string, NearbyStop>();
  for (const run of runs) {
    if (excludedModes.includes(run.mode)) continue;
    let nearest: { call: Call; metres: number; minutes: number } | undefined;
    for (const call of run.calls) {
      if (call.rare) continue;
      const way = walk(call, false, doors(run, call));
      if (way && way.minutes <= NEARBY && way.metres < (nearest?.metres ?? Infinity)) nearest = { call, ...way };
    }
    if (!nearest) continue;
    const { call, minutes } = nearest;
    const walked = minutes + atStop(run, call), ready = looking ? 0 : walked * 60;
    const coming: { arrival: Arrival; whole: boolean }[] = [];
    for (const train of fleet.get(run) ?? []) {
      // A short trip can end here. At the last stop drawn there are only trains that go on past it
      // to board, and no reason to walk back a stop for the rest.
      if (train.end <= call.s + 0.35 || (call === run.calls.at(-1) && !goesOn(run, train))) continue;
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
      stop.lines.push({ leave: Math.floor((times[0]!.at - ready - now) / 60), ready: walked, times });
      stops.set(call.name, stop);
    }
  }
  const trains = nearest([...stops.values()]);
  const corners = excludedModes.includes("bus") ? [] : nearest(nearbyBuses(here, walk, vehicles, now, trains, looking));
  const listed = [...trains, ...corners].sort((a, b) => a.walk - b.walk);
  for (const stop of listed) stop.lines.sort((a, b) => a.leave - b.leave || a.times[0]!.at - b.times[0]!.at);
  return listed;
}

/** The stops at the nearest corners. The poles of one corner can have a name for each street, and count once. */
function nearest(stops: NearbyStop[]): NearbyStop[] {
  const corners: NearbyStop[] = [];
  return stops.sort((a, b) => a.walk - b.walk).filter(stop => {
    if (corners.some(c => distance(c, stop) <= CORNER)) return true;
    return corners.length < CORNERS && corners.push(stop);
  });
}

/** Each bus line once each way, at the stop nearest on foot. One that calls where a listed train does joins its stop. */
function nearbyBuses(here: Place, walk: ReturnType<typeof walksFrom>, vehicles: Vehicle[], now: number, trains: NearbyStop[], looking: boolean): NearbyStop[] {
  const out: NearbyStop[] = [];
  const fleet = busesOnRuns(vehicles, now);
  const walks = new Map<string, number | undefined>();
  const minutesAway = (call: BusCall) => {
    const key = `${call.x},${call.y}`;
    if (!walks.has(key)) walks.set(key, distance(here, call) > BUS_REACH ? undefined : walk(call)?.minutes);
    return walks.get(key);
  };
  for (const run of busRuns()) {
    const buses = fleet.get(run);
    if (!buses) continue;
    let nearest: { call: BusCall; minutes: number; gap: number } | undefined;
    for (const call of run.calls) {
      const minutes = minutesAway(call), gap = distance(here, call);
      if (minutes === undefined || minutes > BUS_WALK) continue;
      if (!nearest || minutes < nearest.minutes || (minutes === nearest.minutes && gap < nearest.gap)) nearest = { call, minutes, gap };
    }
    // As for a train, there is no reason to walk back from the end of the line.
    if (!nearest || nearest.call.last) continue;
    const { call, minutes } = nearest;
    const ready = looking ? 0 : minutes;
    const times = buses.flatMap(({ fix, destination, times }): Arrival[] => {
      const time = times.get(call.index);
      return time && time.at - now <= HORIZON && time.at - now >= ready * 60 ? [{
        id: fix.id, line: run.line, mode: "bus", destination, direction: 1 - run.direction, minutes: minutesTo(time, now), ...time,
      }] : [];
    }).sort((a, b) => a.at - b.at).slice(0, TIMES);
    if (!times.length) continue;
    // As far as the stop's own board looks for them, so that a row's line is on the board it opens.
    const shared = (s: NearbyStop) => s.name === call.name && distance(s, call) <= CORNER;
    let stop = trains.find(shared) ?? out.find(shared);
    if (!stop) out.push(stop = { name: call.name, x: call.x, y: call.y, walk: minutes, lines: [] });
    stop.lines.push({ leave: Math.floor((times[0]!.at - now) / 60 - ready), ready: minutes, times });
  }
  return out;
}
