// Trips at a time that the rider picks: to leave by then, or to be there by then. They come from the timetables, and
// from live times where those already reach.
import { choose, COST, type Option, routeKey, type Trip, type Leg, type Place, type Vehicle, type Working, withTrains, working } from "./city-planner";
import { type BusRun, busRuns } from "./city-bus";
import { assemble, build, change, EXPECTED, HORIZON, type Kind, near, needs, passing, platformsOf, type Ride, type Sailing, sailings, SAME, stairs, type Stop, stopCount, sure, walkedOut, walksAt } from "./city-journeys";
import { type Run, runs, vehiclesOnLines } from "./city-lines";
import { distance } from "./city-places";
import { type Agency, agencyOf, covers, scheduledTrains } from "./city-timetable";
import { listed, ridePath } from "./city-trip";
import { PACE, walksFrom } from "./city-walk";

/** `at` is in Unix seconds, and both count from door to door. */
export type When = { mode: "leave" | "arrive"; at: number };
export type { Kind };
/** Calls that an agency says won't be made: all of a trip's when it is cancelled, which is then `whole`, or the stops that it skips. */
export type CalledOff = { line: string; direction: number | null; whole: boolean; calls: { name: string; at: number }[]; /** The one that skips them, if it is on its way. */ vehicle?: string };
/** `missing` are the agencies near either end that have no timetable for then. */
export type Timed = { trips: Trip[]; missing: (Agency | "bus")[] };

/** Seconds before the chosen time to look for a trip to leave. */
const LOOKBACK = 4500;
/** Seconds that the longest trip to be there in time can take, and the time that is left after the latest start. */
const LONGEST = 3 * 3600;
/** Seconds ahead in which the live times can say something. */
const LIVE = 2 * 3600;
/** Seconds that a safer trip gets there, or an earlier one leaves, before the first. */
const SAFER = 300;
/** Map units between platforms where a change may be worth it, as in city-planner.ts. */
const CLOSE = 23;
/** As in `choose`. */
const FAR_SLOWER = 30;
/** BART names all its trains for this many seconds ahead. */
const LISTED = 3600;

/** A first ride as far as one stop, with when the rider has to set off for it. */
type Reached = { ride: Ride; walk: Leg; leave: number; at: number };
type Found = Option & { leave: number; arrive: number };
type Search = { all: Sailing[]; walkIn: (stop: Stop) => Leg | null; walkOut: (stop: Stop) => Leg | null; onFoot: Leg | null; now: number; kind: Kind; skipped?: WeakMap<Sailing, Set<number>> };

/** Every train that the timetables have, but those that the live times already speak for. */
function trains(vehicles: Vehicle[], live: Sailing[], now: number, from: number, until: number, known: Working, wanted: (run: Run) => boolean): Sailing[] {
  /** When the last one with live times calls at each stop. */
  const last = new Map<Run, Map<Stop, number>>();
  const told = new Set<Agency>();
  for (const { rail, stops, at, predicted } of live) {
    if (!rail) continue;
    const calls = last.get(rail) ?? last.set(rail, new Map()).get(rail)!;
    stops.forEach((stop, i) => {
      if (!predicted[i]) return;
      told.add(agencyOf(rail));
      calls.set(stop, Math.max(at[i]!, calls.get(stop) ?? 0));
    });
  }
  const near = from < now + LIVE, bart = near && listed(vehicles, now, known.bart);
  return scheduledTrains(from, until, wanted).map(({ run, destination, stops: indexes, at }): Sailing => {
    const own = platformsOf(run), latest = last.get(run), agency = agencyOf(run);
    // Caltrain's reports only begin at the edge of the city.
    const quiet = !near || agency === "caltrain" || (agency === "bart" ? !bart : !known.muni || !told.has("muni"));
    const ahead = agency === "bart" ? LISTED : EXPECTED;
    return {
      line: run.line, mode: run.mode, destination, vehicleId: "", scheduled: true, rail: run, at,
      stops: indexes.map(i => own[i]!), predicted: new Array(at.length).fill(false),
      board: at.map((due, i) => i < at.length - 1 && due >= now && (quiet || (at[0]! >= now && due >= now + ahead)) &&
        due > (latest?.get(own[indexes[i]!]!) ?? -Infinity) + SAME),
      leg: (start, end) => ({
        startAt: at[start]!, endAt: at[end]!, predicted: false, path: ridePath({ run, start: indexes[start]!, end: indexes[end]! }),
        calls: indexes.slice(start + 1, end + 1).map((index, i) => ({ name: run.calls[index]!.name, at: at[start + 1 + i]! })),
        metres: Math.round((run.calls[indexes[end]!]!.s - run.calls[indexes[start]!]!.s) * 12), stops: end - start,
      }),
    };
  }).filter(s => s.board.includes(true));
}

/** Seconds between two times of one trip that are both from a timetable, and that a live one can be off its own. */
const SAME_TRIP = 90, LATE = 1200;
/** What is left of them without what is called off. Those that skip a stop are marked there. */
const without = (all: Sailing[], off: readonly CalledOff[], skipped: WeakMap<Sailing, Set<number>>) => {
  const gone = new Set<Sailing>();
  for (const one of off) {
    const own = new Set(one.calls.map(c => c.name));
    // A short trip runs beside the whole one. The cancelled one is the one whose stops are most like its own.
    let like: Sailing[] = [], least = Infinity;
    for (const sailing of all) {
      const { line, run, rail, scheduled, vehicleId, stops, at, board } = sailing;
      if (one.line !== line || (one.direction !== null && one.direction !== (run ?? rail)!.direction) || (!scheduled && one.vehicle !== vehicleId)) continue;
      const near = at.flatMap((due, i) => one.calls.some(c => c.name === stops[i]!.place.name && Math.abs(c.at - due) <= (scheduled ? SAME_TRIP : LATE)) ? [i] : []);
      if (one.whole) {
        // Another train can be this close to it at one stop, and the other way's trains call at the same names. Only its own is at all of them.
        const names = new Set(stops.map(s => s.place.name)), shared = [...own].filter(name => names.has(name)).length;
        if (near.length <= (one.direction === null ? 1 : 0) || new Set(near.map(i => stops[i]!.place.name)).size !== shared) continue;
        // One stop says nothing of the rest.
        const unlike = own.size > 1 ? own.size + names.size - 2 * shared : 0;
        if (unlike > least) continue;
        if (unlike < least) like = [];
        least = unlike;
        like.push(sailing);
        continue;
      }
      const here = skipped.get(sailing) ?? new Set();
      for (const i of near) {
        here.add(i);
        board[i] = false;
      }
      if (here.size) skipped.set(sailing, here);
    }
    for (const sailing of like) gone.add(sailing);
  }
  return gone.size ? all.filter(s => !gone.has(s)) : all;
};

/** A train's times that are only worked out from where it is say nothing sure. */
const sureOf = ({ rail, scheduled, predicted }: Sailing, i: number) => !rail || scheduled || predicted[i]!;

/** The best trip of each set of lines that keeps to the time, and the one that leaves last. */
function look({ all, walkIn, walkOut, onFoot, now, kind, skipped }: Search, { mode, at: target }: When): { options: Found[]; latest?: Found } {
  const told = (sailing: Sailing, i: number) => sureOf(sailing, i) && !skipped?.get(sailing)?.has(i);
  const byLeaving = mode === "leave", earliest = byLeaving ? Math.max(now, target - LOOKBACK) : now;
  const best = new Map<string, Found>();
  let latest: Found | undefined, quickest = Infinity;
  /** Minutes that a trip takes out of the rider's day: early to leave counts once more, and early to get there doesn't matter. */
  const cost = (leave: number, arrive: number) => (byLeaving ? target - leave + arrive - leave : target - leave) / 60;
  const worth = (minutes: number) => minutes <= Math.max(quickest * 2, quickest + FAR_SLOWER);
  const consider = (key: string, leave: number, arrive: number, walking: number, changes: number, parts: () => (Leg | Ride)[]) => {
    const minutes = cost(leave, arrive), score = minutes + walking * COST.walking + changes * COST.change;
    const found = { key, score, minutes, walking: Math.round(walking), changes, leave, arrive, trip: () => assemble(parts(), all, now, leave, true) };
    quickest = Math.min(quickest, minutes);
    if (score < (best.get(key)?.score ?? Infinity)) best.set(key, found);
    if (key && (!latest || leave > latest.leave || (leave === latest.leave && score < latest.score))) latest = found;
  };
  if (onFoot && kind !== "mixed") {
    const leave = byLeaving ? target : target - onFoot.minutes * 60;
    if (leave >= earliest) consider("", leave, leave + onFoot.minutes * 60, onFoot.minutes, 0, () => [onFoot]);
  }

  // The first ride. To each stop from the one that is the best to board at, and from the one that leaves the latest.
  const reached: Map<BusRun | Run, Reached[]>[] = [];
  for (const sailing of all) {
    const { stops, line } = sailing;
    let on: { start: number; walk: Leg; leave: number } | undefined, late: typeof on;
    for (let i = 0; i < stops.length; i++) {
      const stop = stops[i]!, at = sailing.at[i]!;
      if (!byLeaving && at > target) break;
      for (const from of !on || !told(sailing, i) ? [] : on === late ? [on] : [on, late!]) {
        const { walk, leave, start } = from, ride = { sailing, start, end: i }, out = kind === "mixed" ? null : walkOut(stop);
        if (out) {
          const arrive = at + walkedOut(stop, out);
          if (byLeaving || arrive <= target) consider(line, leave, arrive, walk.minutes + out.minutes, 0, () => [walk, ride, out]);
        }
        if (kind === "direct") continue;
        const here = reached[stop.id] ??= new Map(), run = (sailing.run ?? sailing.rail)!, list = here.get(run);
        if (list) list.push({ ride, walk, leave, at });
        else here.set(run, [{ ride, walk, leave, at }]);
      }
      const walk = sailing.board[i] && told(sailing, i) ? walkIn(stop) : null;
      if (!walk) continue;
      const leave = at - (walk.metres < 12 ? 0 : walk.minutes * 60 + stairs(stop));
      if (leave < earliest || (byLeaving && leave > target)) continue;
      const here = { start: i, walk, leave }, own = (o: typeof here) => o.leave - o.walk.minutes * 60 * COST.walking;
      if (!on || own(here) > own(on)) on = here;
      if (!late || here.leave > late.leave) late = here;
    }
  }
  if (kind === "direct") return { options: [...best.values()], latest };
  for (const here of reached) for (const list of here?.values() ?? []) {
    list.sort((a, b) => a.at - b.at || a.leave - b.leave);
    // One that overtakes another is the one to take.
    for (let i = 1; i < list.length; i++) if (list[i]!.leave < list[i - 1]!.leave) list[i] = list[i - 1]!;
  }

  // The second, from each stop that the first ones get to.
  const numbers = new Map<string, number>();
  const numberOf = (line: string) => numbers.get(line) ?? numbers.set(line, numbers.size).get(line)!;
  /** The last of `list` leaves the latest. */
  const feeders = reached.map(here => [...here.values()].map(list => {
    const { line, run } = list[0]!.ride.sailing;
    return { list, line, number: numberOf(line), bus: !!run, leave: list.at(-1)!.leave };
  }));
  type Feeder = { off: Stop; metres: number; from: (typeof feeders)[number][number] };
  const feeding: Feeder[][] = [];
  const feedersOf = (on: Stop) => {
    const found: Feeder[] = feeding[on.id] = [];
    for (const { stop: off, metres } of beside(on)) for (const from of feeders[off.id] ?? []) found.push({ off, metres, from });
    return found;
  };
  /** The last of them that is there in time for a ride. */
  const catching = (list: Reached[], metres: number, off: Stop, on: Ride) => {
    const stop = on.sailing.stops[on.start]!, at = on.sailing.at[on.start]!;
    let low = 0, high = list.length;
    const limit = at - needs(metres, off, stop, true);
    while (low < high) {
      const middle = (low + high) >> 1;
      if (list[middle]!.at <= limit) low = middle + 1;
      else high = middle;
    }
    for (let i = low - 1; i >= 0; i--) {
      const first = list[i]!;
      if (first.at + needs(metres, off, stop, sure(first.ride, on)) <= at) return first;
    }
  };
  /** The soonest to leave that can still be worth it. */
  const since = () => target - Math.max(quickest * 2, quickest + FAR_SLOWER) * 60;
  /** The best score by the first line's number, for each second line. Most changes are no better, and this tells them quickly. */
  const scores = new Map<string, number[]>();
  for (const sailing of all) {
    const own = scores.get(sailing.line) ?? scores.set(sailing.line, []).get(sailing.line)!;
    let last: { end: number; out: Leg; arrive: number; total: number } | undefined;
    for (let i = sailing.stops.length - 1; i >= 0; i--) {
      const stop = sailing.stops[i]!, at = sailing.at[i]!;
      if (at <= earliest || at < since()) break;
      if (last && sailing.board[i] && told(sailing, i)) {
        const { end, out, arrive } = last, on = { sailing, start: i, end };
        /** The least that it can come to when the rider leaves then. */
        const hopeless = (leave: number, walked: number, metres: number, number: number) => {
          if (!byLeaving && leave > (latest?.leave ?? 0)) return false;
          const minutes = cost(leave, arrive);
          // The straight line is the least that the walk can be.
          return !worth(minutes) || minutes + (walked + out.minutes + metres / PACE) * COST.walking + COST.change >= (own[number] ?? Infinity);
        };
        if (!byLeaving || worth(cost(Math.min(target, at), arrive))) for (const { off, metres, from } of feeding[stop.id] ?? feedersOf(stop)) {
          const { list, line, number } = from;
          if (line === sailing.line || (kind === "mixed" && from.bus === !!sailing.run) || hopeless(Math.min(from.leave, at), 0, metres, number)) continue;
          const soonest = catching(list, metres, off, on);
          if (!soonest || hopeless(soonest.leave, soonest.walk.minutes, metres, number)) continue;
          const walk = change(off, stop), first = walk && catching(list, walk.metres, off, on);
          if (!first) continue;
          const key = `${line}/${sailing.line}`;
          consider(key, first.leave, arrive, first.walk.minutes + walk.minutes + out.minutes, 1, () => [first.walk, first.ride, walk, on, out]);
          own[number] = best.get(key)!.score;
        }
      }
      const out = told(sailing, i) ? walkOut(stop) : null;
      if (!out) continue;
      const arrive = at + walkedOut(stop, out), total = arrive + out.minutes * 60 * COST.walking;
      if ((byLeaving || arrive <= target) && (!last || total < last.total)) last = { end: i, out, arrive, total };
    }
  }
  return { options: [...best.values()], latest };
}

const around = new WeakMap<Stop, { stop: Stop; metres: number }[]>();
/** Where to change from to a ride at this stop: the stops near it, and the platforms, its own among them. */
function beside(on: Stop) {
  let found = around.get(on);
  if (!found) {
    const platforms = on.rail ? runs.flatMap(r => platformsOf(r).filter(s => distance(s.place, on.place) <= CLOSE)) : [];
    around.set(on, found = [...near(on), ...[...new Set(platforms)].map(stop => ({ stop, metres: 0 }))]);
  }
  return found;
}

const startOf = (trip: Trip) => trip.legs[0]!.startAt!;
const endOf = (trip: Trip) => trip.legs.at(-1)!.endAt!;
/** Tells two trips apart, by their rides and when the first one leaves. */
const same = (a: Trip, b: Trip) => routeKey(a) === routeKey(b) && Math.abs(startOf(a) - startOf(b)) < 60;

/**
 * Up to ten trips that keep to a time. To leave by it, the best comes first: near that time, and quick. To be there by
 * it, the one that leaves the latest does, unless walking all the way is better. One that is earlier by a few minutes
 * is always among them if there is any. Changes are as in `journeys`, one at most. Unlike there, the way up
 * from the last platform to the street counts. Nothing that is in `off` is used.
 */
export function timed(from: Place, to: Place, when: When, vehicles: Vehicle[], now: number, kind: Kind = "all",
  excludedModes: readonly string[] = [], known: Working = working(vehicles, now), off: readonly CalledOff[] = []): Timed {
  if (when.at < now || distance(from, to) < 0.1) return { trips: [], missing: [] };
  build();
  const access = walksFrom(from), egress = walksFrom(to);
  const ins: (Leg | null | undefined)[] = new Array(stopCount()), outs: typeof ins = new Array(stopCount());
  const walkIn = walksAt(from, access, false, ins), walkOut = walksAt(to, egress, true, outs);
  const fromHere = passing(from, walkIn), toThere = passing(to, walkOut);
  const byRail = new Set(runs.filter(r => !excludedModes.includes(r.mode) && platformsOf(r).some(s => walkIn(s) || walkOut(s))));
  const begin = when.mode === "leave" ? Math.max(now, when.at - LOOKBACK) : Math.max(now, when.at - LONGEST);
  const until = when.mode === "leave" ? when.at + HORIZON + LOOKBACK : when.at;
  // What is out now has nothing to do with a trip tomorrow.
  const reports = begin < now + LIVE ? vehicles : [];
  const fleet = vehiclesOnLines(reports, now, true);
  for (const run of [...fleet.keys()]) if (!byRail.has(run)) fleet.delete(run);
  const live = sailings(reports, fleet, now, excludedModes, known, run => fromHere.has(run) || toThere.has(run), () => true, begin, { from: begin, until });
  const skipped = new WeakMap<Sailing, Set<number>>();
  const all = without([...live, ...trains(reports, live, now, begin, until, known, run => byRail.has(run))], off, skipped);
  const search = { all, walkIn, walkOut, onFoot: access(to), now, kind, skipped: off.length ? skipped : undefined };

  const list = (when: When) => {
    const { options, latest } = look(search, when), chosen = choose(options) as Found[];
    if (when.mode === "leave" || !latest || (chosen[0] && !chosen[0].key)) return chosen;
    return [latest, ...chosen.filter(o => o !== latest)];
  };
  const trips = list(when).map(o => o.trip()), [first] = trips;
  if (first) {
    const earlier = (when.mode === "leave" ? startOf(first) : endOf(first)) - SAFER;
    if (earlier >= now) for (const o of list({ ...when, at: earlier }).slice(0, 2)) trips.splice(Math.min(trips.length, 9), 0, o.trip());
  }
  const missing: Timed["missing"] = [];
  const gap = (what: Agency | "bus") => !covers(what, when.at) || !covers(what, begin);
  // BART's own list has all that is to come, and Muni's times what is near.
  const spoken = (what: Agency | "bus") => when.at < now + (what === "bart" ? LISTED : EXPECTED) && what !== "caltrain" && all.some(s => !s.scheduled && (s.rail ? agencyOf(s.rail) : "bus") === what);
  if (!excludedModes.includes("bus") && busRuns().some(r => fromHere.has(r) || toThere.has(r)) && gap("bus") && !spoken("bus")) missing.push("bus");
  for (const agency of new Set([...byRail].map(agencyOf))) if (gap(agency) && !spoken(agency)) missing.push(agency);
  return { trips: trips.filter((t, i) => trips.findIndex(o => same(o, t)) === i).slice(0, 10).map(t => withTrains(t, fleet, now)), missing };
}
