// Trips that take Muni's buses as well as trains, with one change at most.
import type { Boarding, Leg, Place, Point, Trip, Vehicle } from "./city-planner";
import { choose, COST, type Option, platformWalks, railOptions, routeKey, transfer, type Working, withTrains, working } from "./city-planner";
import { busPath, type BusRoute, type BusRun, busRuns, busTrips } from "./city-bus";
import { stopsKey } from "./city-bus-times";
import { type ScheduledTrip, scheduledTrips } from "./city-timetable";
import { type Call, type Run, type Train, arrivesAt, fresh, runs, vehiclesOnLines } from "./city-lines";
import { doors } from "./city-doors";
import { distance } from "./city-places";
import { atStop, ridePath, timed } from "./city-trip";
import { apart, metres, PACE, snap, walksFrom } from "./city-walk";

/** Minutes on foot to or from a bus stop. */
export const WALK = 12;
/** Metres between two stops, in a straight line, for a change to be looked at. */
const NEAR = 350;
/** Metres on foot along the streets for a change. */
const CHANGE_WALK = 600;
/** Map units that such a walk can cover. */
const REACH = CHANGE_WALK / 11;
/** Seconds ahead to look for a departure. */
export const HORIZON = 4500;
/** Seconds to allow at a change for times that are a little off: both predicted, or not. */
export const ALLOWANCE = { predicted: 60, other: 120 };
/** Seconds: a bus due sooner than this that Muni doesn't predict isn't coming, or nobody can say so. */
export const EXPECTED = 900;
/** Seconds: a timetable's bus this close to a live one, or before it, is that one. */
export const SAME = 300;
/** As in `choose`. Slower than this is never offered, so there is no use in working it out. */
const FAR_SLOWER = 30;

/** A bus stop's pole, or a station's platform. */
export type Stop = { id: number; place: Place;
  /** The same point under a name of its own, as poles of one name can be across the street or 100 m apart. */
  spot: Place; rail?: { run: Run; call: Call }; near?: { stop: Stop; metres: number }[]; walks: Map<Stop, Leg | null>;
  /** The buses that call, by line and direction. */
  runs: Set<BusRun>;
  /** The streets around it, searched when first needed. */
  streets?: ReturnType<typeof walksFrom> };
/** One vehicle on one trip, with the stops that it still makes. Riders can get off at each. */
export type Sailing = {
  line: string; mode: string; destination: string; vehicleId: string; scheduled: boolean;
  stops: Stop[]; at: number[]; predicted: boolean[]; board: boolean[];
  /** A bus's line and direction, with the places of `stops` in the route's list. */
  run?: BusRun; indexes?: number[];
  /** A train's line and direction. */
  rail?: Run;
  /** A bus that sets everyone down at the last of `stops`. Without it, Muni may only not say yet how it goes on. */
  ends?: boolean;
  /** Where a bus's stops after the last of Muni's times begin, and all the stops of the timetable's trip that they come from, in order. */
  rest?: { from: number; trip: number[] };
  leg: (start: number, end: number, now: number) => Pick<Leg, "path" | "metres" | "stops"> & Required<Pick<Leg, "startAt" | "endAt" | "predicted" | "calls">>;
};
/** The first ride of a trip, as far as one stop. */
type Reached = { sailing: Sailing; start: number; end: number; at: number; walk: Leg };
export type Ride = { sailing: Sailing; start: number; end: number };

let poles = new Map<BusRoute, Stop[]>();
let platforms = new Map<Call, Stop>();
let tiles = new Map<string, Stop[]>();
let count = 0;
let built: readonly BusRun[] | undefined;
const TILE = 32;
const tile = (p: Point, dx = 0, dy = 0) => `${Math.floor(p.x / TILE) + dx}:${Math.floor(p.y / TILE) + dy}`;

/** The stops of the routes that `setBuses` was last given, and the trains' platforms. */
export function build() {
  if (built === busRuns()) return;
  built = busRuns();
  poles = new Map();
  listed = new WeakMap();
  platforms = new Map();
  tiles = new Map();
  count = 0;
  const known = new Map<string, Stop>();
  for (const { route } of built) {
    if (poles.has(route)) continue;
    poles.set(route, (route.stops ?? []).map(({ name, x, y }) => {
      const key = `${x},${y}`;
      if (!known.has(key)) known.set(key, added({ name, detail: "bus", x, y }));
      return known.get(key)!;
    }));
  }
  for (const run of built) {
    poles.get(run.route)!.forEach((stop, i) => {
      if (run.route.stops![i]!.direction === run.direction) stop.runs.add(run);
    });
  }
  for (const run of runs) {
    for (const call of run.calls) {
      // Several lines share a platform.
      const key = `${call.x},${call.y},${call.name},${atStop(run, call)}`;
      if (!known.has(key)) known.set(key, added(call, { run, call }));
      platforms.set(call, known.get(key)!);
    }
  }
}

function added(place: Place, rail?: Stop["rail"]): Stop {
  const stop: Stop = { id: count, place, spot: { ...place, name: `stop ${count}` }, rail, walks: new Map(), runs: new Set() };
  count++;
  const key = tile(place);
  tiles.set(key, [...tiles.get(key) ?? [], stop]);
  return stop;
}

export const entrances = ({ rail }: Stop) => rail ? doors(rail.run, rail.call) : [];
/** Seconds between the street and where the vehicle stops. */
export const stairs = ({ rail }: Stop) => rail ? atStop(rail.run, rail.call) * 60 : 0;

/** The stops close enough to change at, by the nearest way in. */
export function near(stop: Stop): { stop: Stop; metres: number }[] {
  if (stop.near) return stop.near;
  const own = [stop.place, ...entrances(stop)];
  const out: { stop: Stop; metres: number }[] = [];
  for (let dx = -2; dx <= 2; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      for (const other of tiles.get(tile(stop.place, dx, dy)) ?? []) {
        // The planner for trains has the changes between them.
        if (stop.rail && other.rail) continue;
        let gap = Infinity;
        for (const a of own) {
          gap = Math.min(gap, apart(a, other.place));
          for (const b of entrances(other)) gap = Math.min(gap, apart(a, b));
        }
        if (gap <= NEAR) out.push({ stop: other, metres: gap });
      }
    }
  }
  return stop.near = out;
}

/** The way between two stops along the streets, and through a station's entrances. */
export function change(from: Stop, to: Stop): Leg | null {
  let walk = from.walks.get(to);
  if (walk === undefined && from.rail && to.rail) {
    from.walks.set(to, walk = transfer(from.rail.call, to.rail.call) ?? null);
  } else if (walk === undefined) {
    const around = (stop: Stop) => stop.streets ??= walksFrom(stop.spot, REACH);
    walk = from.rail ? around(to)(from.spot, true, entrances(from)) : around(from)(to.spot, false, entrances(to));
    // Kept for good, so it is drawn when a trip takes it.
    if (walk && walk.metres > CHANGE_WALK) walk = null;
    else if (walk) [walk.from, walk.to] = [from.place.name, to.place.name];
    from.walks.set(to, walk);
  }
  return walk!;
}

let listed = new WeakMap<number[], Stop[]>();
/** A trip's stops. The timetable's trips share their lists of them. */
function polesAt(run: BusRun, indexes: number[]): Stop[] {
  let list = listed.get(indexes);
  if (!list) {
    const own = poles.get(run.route)!;
    listed.set(indexes, list = indexes.map(i => own[i]!));
  }
  return list;
}

/** The platform of each of a line's stops. */
export const platformsOf = (run: Run) => run.calls.map(call => platforms.get(call)!);
/** How many stops there are, whose `id`s count up from 0. */
export const stopCount = () => count;

/** The buses that call at a stop with one of these names. */
export const calling = (names: Set<string>) =>
  new Set([...poles.values()].flatMap(stops => stops.flatMap(stop => names.has(stop.place.name) ? [...stop.runs] : [])));

/** The buses with a stop that can be walked to from a place, or from there to it. */
export function passing(place: Place, walk: (stop: Stop) => Leg | null): Set<BusRun> {
  const found = new Set<BusRun>(), reach = Math.ceil(WALK * PACE / 11 / TILE);
  for (let dx = -reach; dx <= reach; dx++) {
    for (let dy = -reach; dy <= reach; dy++) {
      for (const stop of tiles.get(tile(place, dx, dy)) ?? []) {
        if (stop.runs.size && walk(stop)) for (const run of stop.runs) found.add(run);
      }
    }
  }
  return found;
}

const plain = (name: string) => name.replace(/[`’]/g, "'");
/**
 * Muni's times stop 45 minutes ahead, and a trip can go on for longer. The stops after them, at the pace of the
 * timetable's nearest trip to the same place. Nothing where that has no such trip.
 */
function onwards(destination: string, { indexes, at }: { indexes: number[]; at: number[] }, trips: ScheduledTrip[]): { indexes: number[]; at: number[]; trip: number[] } | undefined {
  const last = indexes.at(-1)!, time = at.at(-1)!;
  let best: { trip: ScheduledTrip; i: number } | undefined, least = EXPECTED;
  for (const trip of trips) {
    if (plain(trip.destination) !== plain(destination)) continue;
    const i = trip.stops.indexOf(last);
    if (i < 0 || i === trip.stops.length - 1) continue;
    const off = Math.abs(trip.at[i]! - time);
    if (off < least) [best, least] = [{ trip, i }, off];
  }
  if (!best) return;
  const { trip, i } = best, late = time - trip.at[i]!;
  return { indexes: trip.stops.slice(i + 1), at: trip.at.slice(i + 1).map(t => t + late), trip: trip.stops };
}

/** All ways to go, those without a change, or those by bus and by rail. */
export type Kind = "all" | "direct" | "mixed";

/** Everything to board in the hour and a quarter after `from`, or to change to, by train and on the `wanted` buses. Trains that call at no `useful` stop are left out. */
export function sailings(vehicles: Vehicle[], fleet: Map<Run, Train[]>, now: number, excluded: readonly string[], known: Working, wanted: (run: BusRun) => boolean,
  useful: (stop: Stop) => boolean = () => true, from = now, span = { from: now, until: from + HORIZON }): Sailing[] {
  const out: Sailing[] = [];
  for (const [run, trains] of fleet) {
    if (excluded.includes(run.mode)) continue;
    const own = platformsOf(run);
    if (!own.some(useful)) continue;
    for (const train of trains) {
      const calls: { call: Call; index: number }[] = [], stops: Stop[] = [], at: number[] = [], predicted: boolean[] = [], board: boolean[] = [];
      for (let index = 0; index < own.length; index++) {
        const call = run.calls[index]!, time = arrivesAt(run, train, call, now);
        if (!time) continue;
        calls.push({ call, index });
        stops.push(own[index]!);
        at.push(time.at);
        predicted.push(time.predicted);
        board.push(true);
      }
      if (at.length < 2) continue;
      out.push({
        line: run.line, mode: run.mode, destination: train.fix.destination || run.destination, vehicleId: train.fix.id, scheduled: false, rail: run,
        stops, at, predicted, board,
        leg: (start, end) => {
          const a = calls[start]!, b = calls[end]!;
          return { ...timed(run, train, a.index, b.index, now), path: ridePath({ run, start: a.index, end: b.index }),
            metres: Math.round((b.call.s - a.call.s) * 12), stops: end - start };
        },
      });
    }
  }
  if (excluded.includes("bus")) return out;
  const add = (run: BusRun, destination: string, vehicleId: string, indexes: number[], at: number[], predicted: boolean[], board: boolean[], scheduled: boolean, ends: boolean, rest?: Sailing["rest"]) => {
    const { route, line, direction } = run, list = polesAt(run, indexes);
    out.push({
      line, mode: "bus", destination, vehicleId, scheduled, stops: list, at, predicted, board, run, indexes, ends, rest,
      leg: (start, end) => {
        const path = busPath(route, direction, indexes.slice(start, end + 1));
        return {
          startAt: Math.round(at[start]!), endAt: Math.round(at[end]!), predicted: predicted[start]! && predicted[end]!,
          calls: list.slice(start + 1, end + 1).map((s, i) => ({ name: s.place.name, at: Math.round(at[start + 1 + i]!) })),
          path, metres: Math.round(metres(path)), stops: end - start,
        };
      },
    });
  };
  /** The ways on which a bus is out that Muni doesn't predict. Its sign can name a stop short of the line's end, so nobody can say how far it goes. */
  const untold = new Set<BusRun>();
  // From every bus in the city: one line that has gone quiet doesn't mean that Muni has.
  const keys = new Map(busRuns().map(({ line, route }) => [line, stopsKey(route.stops ?? [])]));
  const told = vehicles.some(v => v.due?.length && v.due[0] === keys.get(v.line) && fresh(v, now));
  /** When the last live bus of each line calls at each stop. */
  const last = new Map<BusRun, number[]>();
  const timetable = scheduledTrips(span.from, span.until, wanted, now);
  const byRun = new Map<BusRun, ScheduledTrip[]>();
  for (const trip of timetable) {
    const same = byRun.get(trip.run);
    if (same) same.push(trip);
    else byRun.set(trip.run, [trip]);
  }
  for (const { run, fix, destination, predicted, ends, ...ahead } of busTrips(vehicles, now, wanted)) {
    if (!predicted) {
      untold.add(run);
      continue;
    }
    const rest = ends ? undefined : onwards(destination, ahead, byRun.get(run) ?? []);
    const indexes = rest ? [...ahead.indexes, ...rest.indexes] : ahead.indexes, at = rest ? [...ahead.at, ...rest.at] : ahead.at;
    let latest = last.get(run);
    if (!latest) last.set(run, latest = []);
    for (let i = 0; i < at.length; i++) latest[indexes[i]!] = Math.max(at[i]!, latest[indexes[i]!] ?? 0);
    const board: boolean[] = new Array(at.length).fill(true);
    if (ends || rest) board[at.length - 1] = false;
    add(run, destination, fix.id, indexes, at, at.map((_, i) => i < ahead.at.length), board, false, ends, rest && { from: ahead.at.length, trip: rest.trip });
  }
  for (const { run, destination, stops: indexes, at } of timetable) {
    const latest = last.get(run), quiet = !known.muni || !told || untold.has(run), stops = run.route.stops!;
    const board: boolean[] = new Array(at.length).fill(false);
    let any = false;
    for (let i = 0; i < at.length - 1; i++) {
      const index = indexes[i]!, due = at[i]!;
      // Muni gives no times at the stops of a branch, so there nothing says that one isn't coming. Anywhere else a
      // bus that should be out by now, or here soon, would have them.
      const silent = quiet || !!stops[index]!.variant;
      if (due >= now && (silent || (at[0]! >= now && due >= now + EXPECTED)) && due > (latest?.[index] ?? -Infinity) + SAME) any = board[i] = true;
    }
    if (any) add(run, destination, "", indexes, at, new Array(at.length).fill(false), board, true, true);
  }
  return out;
}

/** Seconds from getting off one vehicle to when the next one can be boarded. */
export function needs(walk: number, off: Stop, on: Stop, both: boolean) {
  return walk / PACE * 60 + (off === on ? 0 : stairs(off) + stairs(on)) + (both ? ALLOWANCE.predicted : ALLOWANCE.other);
}

const bus = (s: Sailing) => s.mode === "bus";
/** Whether both times of a change are predicted. A bus whose exit isn't counts as not, as it does for `follow`. */
export const sure = (one: Pick<Ride, "sailing" | "end">, { sailing, start, end }: Ride) =>
  one.sailing.predicted[one.end]! && sailing.predicted[start]! && (!bus(sailing) || sailing.predicted[end]!);

/** The way between an end of the trip and each stop, none where it is too far. `found` keeps them. */
export const walksAt = (place: Place, walk: ReturnType<typeof walksFrom>, reverse: boolean, found: (Leg | null | undefined)[]) =>
  (stop: Stop) => {
    const known = found[stop.id];
    if (known !== undefined) return known;
    const leg = stop.rail ? walk(stop.place, reverse, entrances(stop))
      : apart(place, stop.place) > WALK * PACE ? null : walk(stop.spot, reverse, [], stop.place.name);
    return found[stop.id] = leg && !stop.rail && leg.minutes > WALK ? null : leg;
  };

/**
 * Up to ten trips, best first, by train and by bus, with one change at most. The trips by train alone are
 * those of `trips`. A bus counts at the stops that Muni predicts for it, and where the trip goes on after the last of
 * them, at the rest in the timetable. One without predictions, or too far ahead for them, comes from the timetable.
 * `keep` is as for `trips`. The rider sets off at `after`, if it is later than now, and the minutes count from there.
 * Of another `kind`, those are all that count, so there can be some where none of them is among the best of all.
 */
export function journeys(from: Place, to: Place, vehicles: Vehicle[], now: number, excludedModes: readonly string[] = [],
  known: Working = working(vehicles, now), keep?: Pick<Trip, "legs">, after = now, kind: Kind = "all"): Trip[] {
  const setOff = Math.max(now, after);
  if (distance(from, to) < 0.1) return [];
  build();
  const access = walksFrom(from), egress = walksFrom(to);
  const fleet = vehiclesOnLines(vehicles, now, true);
  const byTrain = railOptions(from, to, access, egress, fleet, vehicles, now, excludedModes, known, keep, setOff);
  if (kind !== "all") {
    byTrain.options = byTrain.options.filter(o => kind === "direct" && !o.changes);
    if (kind === "mixed" || byTrain.kept?.changes) byTrain.kept = undefined;
  }
  // Read from the lists where it is done for every stop of every bus, as calls add up on an iPhone.
  const ins: (Leg | null | undefined)[] = new Array(count), outs: typeof ins = new Array(count);
  const walkIn = walksAt(from, access, false, ins), walkOut = walksAt(to, egress, true, outs);
  // Most buses in the city pass neither end, and most of the rest only one.
  const fromHere = passing(from, walkIn), toThere = passing(to, walkOut);
  const all = sailings(vehicles, fleet, now, excludedModes, known, run => fromHere.has(run) || toThere.has(run),
    stop => !!walkIn(stop) || !!walkOut(stop), setOff);

  const onFoot = byTrain.options.find(o => !o.key)?.minutes ?? Infinity;
  let quickest = Math.min(onFoot, ...byTrain.options.map(o => o.minutes));
  const worth = (minutes: number) => minutes < onFoot && minutes <= Math.max(quickest * 2, quickest + FAR_SLOWER);
  const best = new Map<string, Option>();
  const consider = (key: string, minutes: number, walking: number, live: boolean, changes: number, parts: () => (Leg | Ride)[]) => {
    const score = minutes + walking * COST.walking + changes * COST.change + (live ? 0 : COST.unseen);
    if (!worth(minutes) || score >= (best.get(key)?.score ?? Infinity)) return;
    quickest = Math.min(quickest, minutes);
    best.set(key, { key, score, minutes: Math.round(minutes), walking: Math.round(walking), changes, trip: () => assemble(parts(), all, now, setOff) });
  };

  // The first ride: for each vehicle, the stop to board it that is the shortest walk.
  const reached: Reached[][] = [];
  const cost = (at: number, walk: Leg) => at + walk.minutes * 60 * COST.walking;
  for (const sailing of all) {
    if (sailing.run && !fromHere.has(sailing.run)) continue;
    let on: { start: number; walk: Leg } | undefined;
    const { stops, line } = sailing, byBus = bus(sailing), live = !!sailing.vehicleId;
    for (let i = 0; i < stops.length; i++) {
      const stop = stops[i]!, at = sailing.at[i]!;
      if (on) {
        const { start, walk } = on;
        let out = byBus ? outs[stop.id] : null;
        if (out === undefined) out = walkOut(stop);
        if (out && kind !== "mixed") {
          const off = out;
          consider(line, (at - setOff) / 60 + off.minutes, walk.minutes + off.minutes, live, 0, () => [walk, { sailing, start, end: i }, off]);
        }
        if (kind === "direct") continue;
        const here = reached[stop.id] ??= [];
        let same = 0;
        while (same < here.length && here[same]!.sailing.line !== line) same++;
        if (same === here.length || cost(at, walk) < cost(here[same]!.at, here[same]!.walk)) here[same] = { sailing, start, end: i, at, walk };
      }
      if (!sailing.board[i] || at > setOff + HORIZON) continue;
      let walk = ins[stop.id];
      if (walk === undefined) walk = walkIn(stop);
      if (walk && (!on || walk.minutes < on.walk.minutes) && at >= setOff + walk.minutes * 60 + (walk.metres < 12 ? 0 : stairs(stop))) on = { start: i, walk };
    }
  }

  // The second: from where the first one stops, to the stop that is the best way on to the end.
  const feeders: { first: Reached; off: Stop; metres: number }[][] = [];
  const feeding = (on: Stop) => {
    let list = feeders[on.id];
    if (list) return list;
    list = feeders[on.id] = [];
    for (const { stop: off, metres } of near(on)) for (const first of reached[off.id] ?? []) list.push({ first, off, metres });
    return list.sort((a, b) => a.first.at - b.first.at);
  };
  const changes: { least: number; minutes: number; before: number; first: Reached; off: Stop; on: Ride; out: Leg; both: boolean }[] = [];
  for (const sailing of all) {
    if (sailing.run && !toThere.has(sailing.run)) continue;
    let last: { end: number; out: Leg; cost: number } | undefined;
    for (let i = sailing.stops.length - 1; i >= 0; i--) {
      const stop = sailing.stops[i]!, at = sailing.at[i]!;
      if (last && sailing.board[i] && at <= setOff + HORIZON) {
        const { end, out } = last, minutes = (sailing.at[end]! - setOff) / 60 + out.minutes;
        for (const { first, off, metres } of worth(minutes) ? feeding(stop) : []) {
          if (first.at > at) break;
          const one = first.sailing;
          if (one.line === sailing.line || (!bus(one) && !bus(sailing)) || (kind === "mixed" && bus(one) && bus(sailing))) continue;
          const both = sure(first, { sailing, start: i, end });
          // The straight line is the least that the walk can be.
          if (first.at + needs(metres, off, stop, both) > at) continue;
          const before = first.walk.minutes + out.minutes;
          changes.push({ least: minutes + (before + metres / PACE) * COST.walking, minutes, before, first, off, on: { sailing, start: i, end }, out, both });
        }
      }
      let out = outs[stop.id];
      if (out === undefined) out = walkOut(stop);
      if (out) {
        const cost = at / 60 + out.minutes * (1 + COST.walking);
        if (!last || cost < last.cost) last = { end: i, out, cost };
      }
    }
  }

  // The streets between two stops take longer to search than all the rest, so the likeliest go first.
  for (const { least, minutes, before, first, off, on, out, both } of changes.sort((a, b) => a.least - b.least)) {
    const key = `${first.sailing.line}/${on.sailing.line}`, stop = on.sailing.stops[on.start]!;
    if (least + COST.change >= (best.get(key)?.score ?? Infinity) || !worth(minutes)) continue;
    const walk = change(off, stop);
    if (!walk || first.at + needs(walk.metres, off, stop, both) > on.sailing.at[on.start]!) continue;
    const one = { sailing: first.sailing, start: first.start, end: first.end };
    consider(key, minutes, before + walk.minutes, !!(one.sailing.vehicleId || on.sailing.vehicleId), 1, () => [first.walk, one, walk, on, out]);
  }

  const again = keep && keep.legs.some(l => l.mode === "bus") ? repeat(keep, all, walkIn, walkOut, now, setOff) : undefined;
  return choose([...byTrain.options, ...best.values()], again ?? byTrain.kept).map(o => withTrains(o.trip(), fleet, now));
}

/** The same lines between the same stops as a trip that has a bus, on the next vehicles that can be caught. */
function repeat(keep: Pick<Trip, "legs">, all: Sailing[], walkIn: (stop: Stop) => Leg | null, walkOut: (stop: Stop) => Leg | null, now: number, setOff: number): Option | undefined {
  const wanted = keep.legs.filter(l => l.kind === "ride"), parts: (Leg | Ride)[] = [], rides: Ride[] = [];
  let walking = 0;
  for (const { line, from, to } of wanted) {
    const before = rides.at(-1);
    let next: { ride: Ride; walk: Leg } | undefined;
    for (const sailing of all) {
      if (sailing.line !== line) continue;
      const start = sailing.stops.findIndex((s, i) => s.place.name === from && sailing.board[i]);
      const end = sailing.stops.findIndex((s, i) => i > start && s.place.name === to);
      if (start < 0 || end < 0 || (next && sailing.at[start]! >= next.ride.sailing.at[next.ride.start]!)) continue;
      const stop = sailing.stops[start]!, off = before?.sailing.stops[before.end];
      const walk = off ? change(off, stop) : walkIn(stop);
      if (!walk) continue;
      const ready = before ? before.sailing.at[before.end]! + needs(walk.metres, off!, stop, sure(before, { sailing, start, end }))
        : setOff + walk.minutes * 60 + (walk.metres < 12 ? 0 : stairs(stop));
      if (sailing.at[start]! >= ready) next = { ride: { sailing, start, end }, walk };
    }
    if (!next) return;
    parts.push(next.walk, next.ride);
    rides.push(next.ride);
    walking += next.walk.minutes;
  }
  const last = rides.at(-1)!, out = walkOut(last.sailing.stops[last.end]!);
  if (!out) return;
  const minutes = Math.round((last.sailing.at[last.end]! - setOff) / 60) + out.minutes;
  const trip = () => assemble([...parts, out], all, now, setOff);
  return routeKey(trip()) !== routeKey(keep) ? undefined :
    { key: wanted.map(l => l.line).join("/"), score: 0, minutes, walking: walking + out.minutes, changes: rides.length - 1, trip };
}

/** Seconds from getting off to the end of the trip's last walk. Where that leaves a station, the way up comes first. */
export const walkedOut = (stop: Stop, { metres }: Leg) => metres < 12 ? 0 : stairs(stop) + metres / PACE * 60;

/**
 * A trip with the clock times of every leg. The rider sets off in time for the first vehicle and no sooner. `exits`
 * counts the way up from the last platform, as `walkedOut` does.
 */
export function assemble(parts: (Leg | Ride)[], all: Sailing[], now: number, setOff: number, exits = false): Trip {
  const legs: Leg[] = [];
  let clock = setOff, before: Ride | undefined, walked: Leg | undefined;
  for (const part of parts) {
    if ("kind" in part) {
      walked = part;
      // On the corner already.
      if (part.metres < 12) continue;
      // To the second after a ride, as its margin is.
      const from = exits && part === parts.at(-1) ? before?.sailing.stops[before.end] : undefined, platform = from ? stairs(from) / 60 : 0;
      const seconds = from ? walkedOut(from, part) : before ? part.metres / PACE * 60 : part.minutes * 60;
      legs.push({ ...part, ...(platform && { platform }), startAt: Math.round(clock), endAt: Math.round(clock + seconds) });
      clock += seconds;
      continue;
    }
    const { sailing, start, end } = part, on = sailing.stops[start]!;
    const ride = sailing.leg(start, end, now), first = legs[0];
    const platform = stairs(on) / 60;
    if (!before && first) {
      first.startAt = Math.max(setOff, ride.startAt - (first.minutes + platform) * 60);
      first.endAt = first.startAt + first.minutes * 60;
    }
    const off = before?.sailing.stops[before.end];
    const margin = before && off && Math.floor(sailing.at[start]! - before.sailing.at[before.end]!
      - needs(walked?.metres ?? 0, off, on, sure(before, { sailing, start, end })));
    legs.push({
      kind: "ride", line: sailing.line, mode: sailing.mode, destination: sailing.destination, vehicleId: sailing.vehicleId,
      from: on.place.name, to: sailing.stops[end]!.place.name, wait: Math.max(0, Math.floor((ride.startAt - clock) / 60)),
      minutes: Math.max(1, Math.round((ride.endAt - ride.startAt) / 60)), ...ride,
      ...(margin !== undefined && { margin }), ...(sailing.scheduled && { scheduled: true }),
      ...(!before && first && { platform }),
      ...((bus(sailing) || sailing.scheduled) && { later: after(part, all, now) }),
    });
    clock = ride.endAt;
    before = part;
  }
  return {
    legs, live: legs.some(l => l.vehicleId !== ""), minutes: Math.max(1, Math.round((clock - setOff) / 60)),
    walking: legs.reduce((sum, l) => sum + (l.kind === "walk" ? l.minutes : 0), 0),
  };
}

/** The next two vehicles between the same two stops, of any line. */
function after({ sailing, start, end }: Ride, all: Sailing[], now: number): Boarding[] {
  const from = sailing.stops[start]!, to = sailing.stops[end]!;
  return all.flatMap(other => {
    if (other === sailing || (other.run && (!from.runs.has(other.run) || !to.runs.has(other.run))) || !other.stops.includes(from) || !other.stops.includes(to)) return [];
    const a = other.stops.findIndex((s, i) => s === from && other.board[i] && other.at[i]! > sailing.at[start]!);
    const b = other.stops.findIndex((s, i) => i > a && s === to);
    return a < 0 || b < 0 ? [] : [{ other, a, b }];
  }).sort((x, y) => x.other.at[x.a]! - y.other.at[y.a]!).slice(0, 2).map(({ other, a, b }) => {
    const ride = other.leg(a, b, now);
    return { ...ride, vehicleId: other.vehicleId, line: other.line, destination: other.destination,
      minutes: Math.max(1, Math.round((ride.endAt - ride.startAt) / 60)) };
  });
}

/**
 * Works out beforehand what every search needs and keeps: the walks between platforms and, for `journeys`, the stops,
 * the street that each is on and those near it. It takes as long as several searches, so it stops after each stop to
 * let the page go on. Searches work without it, and meanwhile. Call it again after other routes are set.
 */
export function* prepare(buses = false): Generator<void> {
  yield* platformWalks();
  if (!buses) return;
  build();
  yield;
  for (const stop of [...tiles.values()].flat()) {
    snap(stop.spot);
    near(stop);
    yield;
  }
}
