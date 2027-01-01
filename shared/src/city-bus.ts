// Muni's buses at their stops. The routes come from web/public/sf/bus.json, which each app hands over
// once with `setBuses`, because it is too big to send with every question.
import { type BusTimes, goesOn, type StopTime, stopsKey, unpackTimes } from "./city-bus-times";
import { locate } from "./city-followers";
import { fresh, type Time } from "./city-lines";
import { distance } from "./city-places";
import type { Place, Point, Vehicle } from "./city-planner";

type Platform = Point & { name: string; direction: number; variant?: boolean };
export type BusRoute = { line: string; pace?: number; stops?: Platform[];
  /** The streets it is drawn along, in pieces, with the direction of each. */
  paths?: number[][][]; directions?: number[] };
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

/** Where a route's buses go on the map from one of its stops to a later one, along its drawn streets. */
export function busPath(route: BusRoute, direction: number, indexes: readonly number[]): Point[] {
  const out: Point[] = [];
  indexes.forEach((index, i) => {
    const b = route.stops![index]!;
    if (i) {
      const a = route.stops![indexes[i - 1]!]!;
      out.push(...streetsBetween(route, direction, a, b));
    }
    out.push({ x: b.x, y: b.y });
  });
  return out;
}

/** Map units a stop may be from the line that is drawn past it. */
const ROADSIDE = 6;

/** The bends of the drawn line between two stops, or none where its pieces don't join them. */
function streetsBetween(route: BusRoute, direction: number, a: Point, b: Point): Point[] {
  if (!streets.has(a)) streets.set(a, new Map());
  const saved = streets.get(a)!;
  if (!saved.has(b)) saved.set(b, traced(route, direction, a, b));
  return saved.get(b)!;
}
const streets = new WeakMap<Point, Map<Point, Point[]>>();

function traced({ paths = [], directions = [] }: BusRoute, direction: number, a: Point, b: Point): Point[] {
  let best: Point[] = [], shortest = distance(a, b) * 2 + ROADSIDE;
  paths.forEach((path, n) => {
    if (directions[n] !== direction) return;
    const from = nearest(path, a);
    if (!from) return;
    const to = nearest(path, b, from);
    if (!to) return;
    const between = path.slice(from.i, to.i).map(([x, y]) => ({ x: x!, y: y! }));
    const way = [from.p, ...between, to.p];
    const length = way.reduce((sum, p, i) => i ? sum + distance(way[i - 1]!, p) : 0, 0);
    if (length < shortest) [best, shortest] = [way, length];
  });
  return best;
}

/** The point of a line closest to a stop, no earlier on it than `after`. */
function nearest(path: readonly number[][], stop: Point, after?: { i: number; t: number }) {
  let best: { i: number; t: number; p: Point } | undefined, gap = ROADSIDE;
  for (let i = after?.i ?? 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1]! as [number, number], [bx, by] = path[i]! as [number, number];
    const dx = bx - ax, dy = by - ay, d = dx * dx + dy * dy;
    if (!d) continue;
    const t = Math.max(i === after?.i ? after.t : 0, Math.min(1, ((stop.x - ax) * dx + (stop.y - ay) * dy) / d));
    const p = { x: ax + dx * t, y: ay + dy * t }, off = distance(p, stop);
    if (off < gap) [best, gap] = [{ i, t, p }, off];
  }
  return best;
}

/** A trip's stops by their places in the route's list, and when the bus is there. */
type Ahead = { indexes: number[]; at: number[]; predicted: boolean };
const unpacked = new WeakMap<BusTimes, { key: number; times?: StopTime[] }>();

function predicted(route: BusRoute, due: BusTimes | undefined, now: number): Ahead | undefined {
  if (!due) return;
  const key = stopsKey(route.stops ?? []);
  let known = unpacked.get(due);
  if (known?.key !== key) unpacked.set(due, known = { key, times: unpackTimes(key, due) });
  if (!known.times) return;
  const indexes: number[] = [], ahead: number[] = [];
  for (const { index, at } of known.times) {
    // As at a station: a short wait at the stop, then it has gone.
    if (at - now < -30) continue;
    indexes.push(index);
    ahead.push(at);
  }
  return { indexes, at: ahead, predicted: true };
}

/** Where a bus will be and when: Muni's predictions, or its route's usual pace from where it was last seen. */
export function busTimes(route: BusRoute, fix: Vehicle, now: number): { index: number; time: Time }[] {
  const { indexes, at, predicted } = timesAhead(route, fix, now);
  return indexes.map((index, i) => ({ index, time: { at: at[i]!, predicted } }));
}

function timesAhead(route: BusRoute, fix: Vehicle, now: number): Ahead {
  const out: Ahead = { indexes: [], at: [], predicted: false };
  if (!fresh(fix, now) || (fix.direction !== 0 && fix.direction !== 1)) return out;
  const due = predicted(route, fix.due, now);
  if (due) return due;
  const calls = (route.stops ?? []).flatMap((s, index) => s.direction === fix.direction && !s.variant ? [{ ...s, index }] : []);
  const where = locate(calls, fix, fix.angle);
  if (!where || where.score > REACH) return out;
  let along = 0;
  calls.forEach((call, i) => {
    if (i) along += distance(call, calls[i - 1]!);
    const at = fix.time + (along - where.distance) / (route.pace ?? PACE) * 60;
    if (along < where.distance - 0.35 || at - now < -30) return;
    out.indexes.push(call.index);
    out.at.push(at);
  });
  return out;
}

/** A bus on one trip: the one that it is on, or the one it makes next. */
export type BusTrip = Ahead & { run: BusRun; fix: Vehicle; destination: string;
  /** It sets everyone down at the last of its stops. */
  ends: boolean };

/** Every bus's trips with the stops ahead of it, in order. One that Muni gives no time for is left out, as it may be skipped. */
export function busTrips(vehicles: readonly Vehicle[], now: number, wanted: (run: BusRun) => boolean = () => true): BusTrip[] {
  const byKey = new Map(runs.filter(wanted).map(r => [`${r.line}:${r.direction}`, r]));
  const out: BusTrip[] = [];
  const add = (run: BusRun | undefined, fix: Vehicle, destination: string | undefined, ahead: Ahead | undefined, due?: BusTimes) => {
    if (!run || !ahead?.at.length) return;
    out.push({ run, fix, destination: destination ?? "", ...ahead, ends: !!due && ahead.predicted && !goesOn(due) });
  };
  for (const fix of vehicles) {
    const run = byKey.get(`${fix.line}:${fix.direction}`);
    if (run) add(run, fix, fix.destination, timesAhead(run.route, fix, now), fix.due);
    const next = fix.later && byKey.get(`${fix.line}:${fix.later.direction}`);
    if (next && fresh(fix, now)) add(next, fix, fix.later!.destination, predicted(next.route, fix.later!.due, now), fix.later!.due);
  }
  return out;
}

/**
 * The buses that can be boarded on each run, now or on the trip they make next. A bus that turns
 * back early sets everyone down at its last stop, so that one is left out.
 */
export function busesOnRuns(vehicles: readonly Vehicle[], now: number): Map<BusRun, Bus[]> {
  const out = new Map<BusRun, Bus[]>();
  for (const { run, fix, destination, indexes, at, predicted, ends } of busTrips(vehicles, now)) {
    const board = new Map((ends ? indexes.slice(0, -1) : indexes).map((index, i) => [index, { at: at[i]!, predicted }]));
    if (board.size) out.set(run, [...out.get(run) ?? [], { fix, destination, times: board }]);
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
