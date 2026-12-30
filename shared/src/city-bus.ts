// Muni's buses at their stops. The routes come from web/public/sf/bus.json, which each app hands over
// once with `setBuses`, because it is too big to send with every question.
import { type BusTimes, goesOn, stopsKey, unpackTimes } from "./city-bus-times";
import { locate } from "./city-followers";
import { fresh, type Time } from "./city-lines";
import { distance } from "./city-places";
import type { Place, Point, Vehicle } from "./city-planner";

type Platform = Point & { name: string; direction: number; variant?: boolean };
export type BusRoute = { line: string; pace?: number; stops?: Platform[] };
/** One of a line's stops in one direction. `last` is where the trip ends, so nobody boards there. */
export type BusCall = Place & { index: number; last: boolean; angle: number };
/** A line's usual stops one way, in order. */
export type BusRun = { route: BusRoute; line: string; direction: number; calls: BusCall[] };
/** A bus, with when it leaves the stops ahead by their places in the route's list. */
export type Bus = { fix: Vehicle; destination: string; times: Map<number, Time> };

/** Scheduled speed of the middle Muni route in map units a minute, for a route without its own. */
const PACE = 20;
/** Map units a bus may be from the line between its stops. Streets bend between them. */
const REACH = 20;
/** Map units, about 100 m: poles of one name this close are one stop. */
export const CORNER = 8;

let runs: BusRun[] = [];

/** How many runs were found. Regional buses are left out: they have no predictions, and some may only set riders down in the city. */
export function setBuses(routes: readonly BusRoute[]): number {
  runs = [];
  for (const route of routes) {
    const { line, stops } = route;
    if (line.includes(":")) continue;
    for (const direction of [0, 1]) {
      const own = (stops ?? []).flatMap((s, index) => s.direction === direction && !s.variant ? [{ ...s, index }] : []);
      if (own.length < 2) continue;
      runs.push({ route, line, direction, calls: own.map(({ name, x, y, index }, i) => {
        const [a, b] = i + 1 < own.length ? [own[i]!, own[i + 1]!] : [own[i - 1]!, own[i]!];
        return { name, detail: "bus", x, y, index, last: i + 1 === own.length, angle: (Math.atan2(b.x - a.x, a.y - b.y) * 180 / Math.PI + 360) % 360 };
      }) });
    }
  }
  return runs.length;
}

export const busRuns = (): readonly BusRun[] => runs;

function predicted(route: BusRoute, due: BusTimes | undefined, now: number) {
  // As at a station: a short wait at the stop, then it has gone.
  return due && unpackTimes(stopsKey(route.stops ?? []), due)?.filter(t => t.at - now >= -30)
    .map(({ index, at }) => ({ index, time: { at, predicted: true } }));
}

/** Where a bus will be and when: Muni's predictions, or its route's usual pace from where it was last seen. */
export function busTimes(route: BusRoute, fix: Vehicle, now: number): { index: number; time: Time }[] {
  if (!fresh(fix, now) || (fix.direction !== 0 && fix.direction !== 1)) return [];
  const due = predicted(route, fix.due, now);
  if (due) return due;
  const calls = (route.stops ?? []).flatMap((s, index) => s.direction === fix.direction && !s.variant ? [{ ...s, index }] : []);
  const where = locate(calls, fix, fix.angle);
  if (!where || where.score > REACH) return [];
  const out: { index: number; time: Time }[] = [];
  let along = 0;
  calls.forEach((call, i) => {
    if (i) along += distance(call, calls[i - 1]!);
    const at = fix.time + (along - where.distance) / (route.pace ?? PACE) * 60;
    if (along >= where.distance - 0.35 && at - now >= -30) out.push({ index: call.index, time: { at, predicted: false } });
  });
  return out;
}

/**
 * The buses that can be boarded on each run, now or on the trip they make next. A bus that turns
 * back early sets everyone down at its last stop, so that one is left out.
 */
export function busesOnRuns(vehicles: readonly Vehicle[], now: number): Map<BusRun, Bus[]> {
  const byKey = new Map(runs.map(r => [`${r.line}:${r.direction}`, r]));
  const out = new Map<BusRun, Bus[]>();
  const add = (run: BusRun | undefined, fix: Vehicle, destination: string | undefined, times: { index: number; time: Time }[], due?: BusTimes) => {
    const ends = due && times.at(-1)?.time.predicted && !goesOn(due);
    const board = new Map((ends ? times.slice(0, -1) : times).map(t => [t.index, t.time]));
    if (run && board.size) out.set(run, [...out.get(run) ?? [], { fix, destination: destination ?? "", times: board }]);
  };
  for (const fix of vehicles) {
    const run = byKey.get(`${fix.line}:${fix.direction}`);
    if (!run) continue;
    add(run, fix, fix.destination, busTimes(run.route, fix, now), fix.due);
    if (fix.later && fresh(fix, now)) {
      const { direction, destination, due } = fix.later;
      add(byKey.get(`${fix.line}:${direction}`), fix, destination, predicted(run.route, due, now) ?? [], due);
    }
  }
  return out;
}

/** Where to board at a stop: each line and direction that calls there, except where its trip ends. */
export function busesAt(stop: Point & { name: string }): { run: BusRun; call: BusCall }[] {
  return runs.flatMap(run => {
    const call = run.calls.find(c => !c.last && c.name === stop.name && distance(c, stop) <= CORNER);
    return call ? [{ run, call }] : [];
  });
}
