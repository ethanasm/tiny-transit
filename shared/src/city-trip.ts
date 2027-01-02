// The clock times of a trip, and the same trip a little later: what the iPhone app counts down to
// and keeps up to date from Start until the rider gets there.
import type { Boarding, Leg, Place, Point, Sighting, Trip, Vehicle } from "./city-planner";
import { type Call, type Run, type Train, arrivesAt, callNamed, callsAt, duration, fresh, runs, vehiclesOnLines } from "./city-lines";
import { ALLOWANCE } from "./city-journeys";
import { busesOf, SHIFT, type Times } from "./city-bus-trip";
import { doors } from "./city-doors";
import { interpolate } from "./city-places";
import { metres, PACE, PLATFORM, walksFrom } from "./city-walk";

export type Segment = { run: Run; start: number; end: number };

export function ridePath({ run, start, end }: Segment) {
  const a = run.calls[start]!, b = run.calls[end]!;
  return [a, a.p, ...run.path.filter((_, i) => run.lengths[i]! > a.s && run.lengths[i]! < b.s), b.p, b];
}

/** Minutes to change trains. */
export const TRANSFER = 2;
/** Minutes to allow for a train nobody can see yet. */
export const ESTIMATED_WAIT: Record<string, number> = { train: 20, bart: 8 };
/** Seconds ahead to look for a train, as the station boards do. */
const HORIZON = 3600;
const SUBWAY = new Set(["Embarcadero", "Montgomery", "Powell", "Civic Center", "Van Ness", "Church", "Castro", "Forest Hill",
  "Chinatown – Rose Pak", "Union Square/Market", "Yerba Buena/Moscone"]);

/** Minutes from the street to where the vehicle stops: the stairs and fare gates of a station. */
export function atStop(run: Run, call: Call): number {
  // The J stops on the street outside Church.
  const street = run.line === "J" && call.name === "Church";
  return run.mode === "bart" || (run.mode === "metro" && SUBWAY.has(call.name) && !street) ? 1 : 0;
}

/** Map units, about 50 m: closer than this to a stop is at it. */
const AT_STOP = 4;

/** The point `s` along a run. */
function along({ path, lengths }: Run, s: number): Point {
  const i = Math.max(1, lengths.findIndex(l => l >= s));
  const a = lengths[i - 1]!, b = lengths[i]!;
  return interpolate(path[i - 1]!, path[i]!, b > a ? Math.max(0, Math.min(1, (s - a) / (b - a))) : 0);
}

/** The M's stops off the street are "Right Of Way/Eucalyptus Dr" in Muni's list. */
const short = (name: string) => name.replace(/^Right Of Way\//i, "");

/** "Between Castro and Church", or "On Judah St, between 22nd Ave and 19th Ave" for two corners of one street. */
function between(from: string, to: string) {
  const a = short(from), b = short(to);
  const [street, first] = a.split(" & "), [same, second] = b.split(" & ");
  return first && second && street === same ? `On ${street}, between ${first} and ${second}` : `Between ${a} and ${b}`;
}

/** Where a train is, for a rider who boards it at `board`. */
export function sighting(run: Run, { fix, s, stops }: Train, board: Call): Sighting {
  const path = (from: number) => from >= board.s ? [] :
    [along(run, from), ...run.path.filter((_, i) => run.lengths[i]! > from && run.lengths[i]! < board.s), board.p, board];
  if (s === -Infinity) {
    const first = run.calls.find(c => stops?.[c.name] !== undefined) ?? run.calls[0]!;
    return { where: run.mode === "bart" ? "Not on the map yet" : "Hasn’t started this trip yet", time: fix.time, waiting: true, path: path(first.s) };
  }
  const calls = run.calls.filter(c => callsAt({ stops }, c));
  const at = calls.reduce((a, b) => Math.abs(b.s - s) < Math.abs(a.s - s) ? b : a);
  const near = Math.abs(at.s - s) <= AT_STOP;
  const before = calls.filter(c => c.s < s).at(-1), after = calls.find(c => c.s >= s);
  const where = near ? `At ${short(at.name)}` : before && after ? between(before.name, after.name) :
    after ? `On its way to ${short(after.name)}` : `Past ${short(before!.name)}`;
  const passed = near ? at.s : s;
  const away = calls.filter(c => c.s > passed && c.s <= board.s).length;
  return {
    where, time: fix.time, path: path(s), ...((away > 0 || at === board && near) && { away }),
    ...(run.mode === "bart" && { estimated: true }),
  };
}

/**
 * A ride's own train. A vehicle near the end of its trip is there twice, the second time for its next
 * one. On board it is on the first; until then it is the one that calls closest to when it was expected.
 */
function ownTrain({ run, start }: Segment, { vehicleId, startAt }: Pick<Leg, "vehicleId" | "startAt">, fleet: Map<Run, Train[]>, now: number, aboard = false) {
  const own = (fleet.get(run) ?? []).filter(t => t.fix.id === vehicleId);
  const off = (t: Train) => Math.abs((arrivesAt(run, t, run.calls[start]!, now)?.at ?? Infinity) - (startAt ?? now));
  return aboard ? own[0] : own.sort((a, b) => off(a) - off(b) || 0)[0];
}

/** Where a ride's train is, or was when it was last in the reports. */
export function trainOf(leg: Pick<Leg, "line" | "from" | "to" | "vehicleId" | "startAt" | "train">, fleet: Map<Run, Train[]>, now: number, aboard = false) {
  const on = onRun(leg), train = on && ownTrain(on, leg, fleet, now, aboard);
  if (!train) return leg.train;
  const seen = sighting(on.run, train, on.run.calls[on.start]!);
  if (!seen.waiting) return seen;
  // Still on the trip before, its place is known all the same.
  for (const [run, trains] of fleet) {
    const last = trains.find(t => t.fix.id === leg.vehicleId && t.s > -Infinity);
    if (last) return { ...seen, where: sighting(run, last, run.calls[0]!).where, finishing: true as const };
  }
  return seen;
}

/** One train's times for a ride between two of its calls, assuming it is still to come. */
export function timed(run: Run, train: Train, start: number, end: number, now: number) {
  const a = run.calls[start]!;
  const board = arrivesAt(run, train, a, now);
  return times(run, train, start, end, board?.at ?? now, board?.predicted ?? false, now);
}

function times(run: Run, train: Train, start: number, end: number, startAt: number, predicted: boolean, now: number) {
  const calls: { name: string; at: number }[] = [];
  return { ...summed(run, train, start, end, startAt, predicted, now, calls), calls };
}

/** When a ride begins and ends, and whether both are predicted. `calls` is given its stops. */
function summed(run: Run, train: Train, start: number, end: number, startAt: number, predicted: boolean, now: number, calls?: { name: string; at: number }[]) {
  const a = run.calls[start]!;
  let last = startAt;
  for (let i = start + 1; i <= end; i++) {
    const call = run.calls[i]!, next = arrivesAt(run, train, call, now);
    if (!callsAt(train, call)) continue;
    if (!next?.predicted) predicted = false;
    // A predicted stop can follow an estimated one: never let the times run backwards.
    last = Math.max(last + 1, next?.at ?? startAt + duration(run, a.s, call.s, i - start) * 60);
    calls?.push({ name: call.name, at: Math.round(last) });
  }
  return { startAt: Math.round(startAt), endAt: Math.round(last), predicted };
}

/** The first of `boardings`, with its times alone, for comparing many ways to go. */
export function firstBoarding(run: Run, trains: Train[], start: number, end: number, now: number, ready: number) {
  const a = run.calls[start]!, b = run.calls[end]!;
  let train: Train | undefined, board: ReturnType<typeof arrivesAt> = null;
  for (const one of trains) {
    if (one.end < b.s || !callsAt(one, b)) continue;
    const at = arrivesAt(run, one, a, now);
    if (at && at.at >= ready && at.at - now < HORIZON && (!board || at.at < board.at)) [train, board] = [one, at];
  }
  return train && board && { train, ...summed(run, train, start, end, board.at, board.predicted, now) };
}

/** The trains that stop at both ends of a ride and board at `ready` or later, soonest first. */
export function boardings(run: Run, trains: Train[], start: number, end: number, now: number, ready: number, most = 3) {
  const a = run.calls[start]!, b = run.calls[end]!;
  const coming: { train: Train; board: NonNullable<ReturnType<typeof arrivesAt>> }[] = [];
  for (const train of trains) {
    if (train.end < b.s || !callsAt(train, b)) continue;
    const board = arrivesAt(run, train, a, now);
    if (board && board.at >= ready && board.at - now < HORIZON) coming.push({ train, board });
  }
  return coming.sort((x, y) => x.board.at - y.board.at).slice(0, most).map(({ train, board }) => ({
    vehicleId: train.fix.id, destination: train.fix.destination || run.destination,
    ...times(run, train, start, end, board.at, board.predicted, now),
  }));
}

/**
 * Every run that makes a ride: its own, and other lines of the same kind that call at both of its
 * stops. A line that shares only a station's name, as the J on the street over Church, is not one.
 */
function alike(leg: Leg): Segment[] {
  const own = onRun(leg);
  if (!own) return [];
  const from = own.run.calls[own.start]!, to = own.run.calls[own.end]!;
  const same = (a: Call, b: Call) => a.name === b.name && metres([a, b]) <= PLATFORM;
  return runs.flatMap(run => {
    if (run.mode !== own.run.mode) return [];
    const start = run.calls.findIndex(c => same(c, from));
    const end = run.calls.findIndex((c, i) => i > start && same(c, to));
    return start < 0 || end < 0 || atStop(run, run.calls[start]!) !== atStop(own.run, from) ? [] : [{ run, start, end }];
  });
}

const BART = new Set(runs.filter(r => r.mode === "bart").map(r => r.line));

/**
 * Whether the reports have every BART train of the next hour, so that a ride with none can't be made:
 * its feed is `known` to work, and its reports aren't too old to go by. No reports at all are the
 * answer of a working feed when nothing runs.
 */
export function listed(vehicles: readonly Vehicle[], now: number, known: boolean) {
  const trains = known ? vehicles.filter(v => BART.has(v.line)) : [];
  return known && (!trains.length || trains.some(v => fresh(v, now)));
}

/** The next two vehicles that a rider can take instead of a ride's own, from `ready`. */
export function laterFor(leg: Leg, fleet: Map<Run, Train[]>, now: number, ready: number): Boarding[] {
  return alike(leg).flatMap(on => {
    const { run, start, end } = on;
    const a = run.calls[start]!, b = run.calls[end]!;
    // Its own vehicle can come back later, on its next trip.
    const others = (fleet.get(run) ?? []).filter(t =>
      t.fix.id !== leg.vehicleId || Math.abs((arrivesAt(run, t, a, now)?.at ?? Infinity) - (leg.startAt ?? now)) > 300);
    return boardings(run, others, start, end, now, ready).map(boarding => ({
      ...boarding, line: run.line, path: ridePath(on), stops: boarding.calls.length, metres: Math.round((b.s - a.s) * 12),
      minutes: Math.max(1, Math.round((boarding.endAt - boarding.startAt) / 60)),
      ...(leg.platform !== undefined && { platform: leg.platform }),
    }));
  }).sort((x, y) => x.startAt - y.startAt).slice(0, 2)
    .map(next => ({ ...next, train: trainOf({ ...next, from: leg.from, to: leg.to }, fleet, now) }));
}

/** Map units, about 35 m: a train that moved less than this between two reports is standing. */
const STANDING = 3;

/** A train making good time takes half as long as the line's usual run. */
const GOOD_RUN = 0.5;

/**
 * When a train that takes `pace` of the line's usual time gets to a stop from where it was last
 * seen. A late train's prediction can pass while it is still short of the stop. BART's positions
 * are made from its predictions, so they say nothing more.
 */
function reaches(run: Run, { fix, s, stops: named }: Train, call: Call, now: number, pace: number): number | undefined {
  if (run.mode === "bart" || s === -Infinity || call.s <= s + 0.35) return;
  const { previous } = fix;
  const standing = previous && fix.time - previous.time >= 60 && Math.hypot(fix.x - previous.x, fix.y - previous.y) < STANDING;
  const stops = run.calls.filter(c => c.s > s + 0.35 && c.s <= call.s && callsAt({ stops: named }, c)).length;
  return Math.round((standing ? Math.max(now, fix.time) : fix.time) + duration(run, s, call.s, stops) * 60 * pace);
}

/**
 * When to count a stop of the rider's as passed, at the earliest. It takes the usual speed, except
 * for the stop before theirs (`before`) and their own: "get off next" is worse late than early, so
 * nothing holds it back that a train making good time wouldn't.
 */
function soonest(run: Run, train: Train, call: Call, before: Call, now: number): number | undefined {
  if (call.s >= before.s) return reaches(run, train, call, now, GOOD_RUN);
  const usual = reaches(run, train, call, now, 1);
  const latest = reaches(run, train, before, now, GOOD_RUN);
  return usual !== undefined && latest !== undefined ? Math.min(usual, latest) : undefined;
}

/** The run a ride goes on, and its two calls. */
function onRun(leg: Pick<Leg, "line" | "from" | "to">): Segment | undefined {
  for (const run of runs) {
    if (run.line !== leg.line) continue;
    const start = callNamed(run, leg.from), end = callNamed(run, leg.to);
    if (start >= 0 && end > start) return { run, start, end };
  }
}

/**
 * Seconds that a walk takes, with the way up to the street that it begins with. After a ride on a trip with a bus they
 * are exact, as the seconds to spare at a change are, and so are they on a timed trip, which has to be there by then.
 */
const onFoot = (legs: Leg[], i: number) => {
  const { metres, minutes, platform } = legs[i]!;
  return (platform ?? 0) * 60 + ((platform !== undefined || legs.some(l => l.mode === "bus")) && legs.slice(0, i).some(l => l.kind === "ride")
    ? Math.round(metres / PACE * 60) : minutes * 60);
};

/**
 * Give every leg its start and end. The first walk starts at the last moment that still makes the
 * train, or now if that has passed; everything after the first train follows straight on. A walk
 * that has begun (`walking`, the first leg here) keeps its times.
 */
export function schedule(legs: Leg[], now: number, from = 0, walking = false): Leg[] {
  const out = legs.slice(0, from);
  let clock = now;
  for (let i = from; i < legs.length; i++) {
    const leg = legs[i]!;
    if (leg.kind === "ride") {
      const startAt = leg.startAt ?? clock + leg.wait * 60;
      out.push({ ...leg, startAt, endAt: leg.endAt ?? startAt + leg.minutes * 60 });
    } else if (walking && i === from) {
      out.push(leg);
    } else {
      const next = legs[i + 1];
      let startAt = clock;
      if (i === 0 && next?.vehicleId && next.startAt !== undefined) {
        startAt = Math.max(now, next.startAt - (leg.minutes + (next.platform ?? 0)) * 60);
      }
      const length = onFoot(legs, i);
      out.push({ ...leg, startAt, endAt: startAt + length });
    }
    clock = Math.max(clock, out[i]!.endAt!);
  }
  return out;
}

/**
 * What is left of a walk from where the phone is, measured as the trip was planned: through the
 * entrances of the station it starts or ends at, and from platform to platform for a transfer.
 */
function remaining(here: Place, to: Place, before?: Leg, after?: Leg): Leg | null {
  const last = before && onRun(before), next = after && onRun(after);
  const walk = walksFrom(here);
  if (next && !last) {
    const entrances = doors(next.run, next.run.calls[next.start]!);
    const left = walk(to, false, entrances);
    // This close, the rider may be inside already, with no stairs left to walk to.
    const gap = metres([here, to]);
    return left && entrances.length && gap <= PLATFORM && gap < left.metres
      ? { ...left, metres: Math.round(gap), minutes: Math.ceil(gap / PACE), path: [here, to] } : left;
  }
  const left = walk(to);
  if (last && !next) {
    const stop = last.run.calls[last.end]!;
    // Still in the station: out by the entrance nearest to where the walk goes.
    if (metres([here, stop]) <= PLATFORM) {
      const out = walksFrom(to)(stop, true, doors(last.run, stop));
      if (out && (!left || out.metres < left.metres)) return out;
    }
  }
  return left;
}

/**
 * The trip as it stands now: the rider is on leg `step`, and on its train if `aboard`. Trains keep
 * their last times while they are missing from the reports. The train to board first never changes
 * here, even once it can't be caught: that is for the rider to hear about. A connection does.
 * `here` is where the phone is, if known, for what is left of a walk.
 */
export function follow(trip: Trip, step: number, aboard: boolean, vehicles: Vehicle[], now: number, here?: Place | null): Trip {
  const lines = new Set(trip.legs.flatMap(l => l.kind === "ride" ? alike(l).map(on => on.run.line) : []));
  const fleet = vehiclesOnLines(vehicles.filter(v => lines.has(v.line) || (v.next && lines.has(v.next.line))), now, true);
  const legs = trip.legs.slice();
  // When the rider is free to take the next leg.
  let clock = now;
  let boarded = false, walking = false;
  const buses = trip.legs.some(l => l.mode === "bus") ? busesOf(trip, vehicles, now) : undefined;
  /** The ride that the rider changes from, while it is still to come or under way. */
  let before: Leg | undefined;
  const stairs = (leg: Leg, call: "start" | "end") => {
    const on = onRun(leg);
    return on ? atStop(on.run, on.run.calls[on[call]]!) * 60 : 0;
  };
  /** Seconds from the end of the walk to when the rider can board, and what to allow for the times of both rides. */
  const needs = (leg: Leg) => (before ? stairs(before, "end") : 0) + stairs(leg, "start");
  const allowance = (predicted?: boolean) => !before ? 0 : before.predicted && predicted ? ALLOWANCE.predicted : ALLOWANCE.other;
  const spare = (leg: Leg, at: number) => leg.startAt === undefined || before?.short ? undefined : Math.floor(leg.startAt - at - needs(leg) - allowance(leg.predicted));

  /**
   * A ride on a bus, or the second ride of a trip with one. The rider keeps the vehicle they have for as long as it
   * can be caught, and once they are at its stop (`theirs`, as is the trip's first) until they say otherwise.
   */
  function withBus(leg: Leg, on: boolean, at: number, theirs: boolean): Leg {
    const bus = leg.mode === "bus" ? buses! : undefined;
    const later = (ride: Leg, from: number) => ({ ...ride, later: bus ? bus.later(ride, from) : laterFor(ride, fleet, now, from) });
    // One that nobody predicts any more keeps its last times, but they are no longer predictions.
    const last = { ...leg, predicted: false };
    if (on) return later({ ...last, ...bus!.aboard(leg) }, now);
    const own = bus ? bus.own(leg) : trainTimes(leg);
    const mine: Leg = { ...last, ...own };
    const ready = at + needs(leg);
    // Out of the reports, a live one keeps its last times. One from the timetable has to be there still.
    const coming = own ? !own.short : !!leg.vehicleId;
    if ((theirs && leg.vehicleId) || (coming && mine.startAt! >= ready)) return later(mine, Math.max(now, mine.startAt! + 1));
    const next = (bus ? bus.next(leg, ready) : trainsFrom(leg, ready)).find(t => t.startAt >= ready + allowance(t.predicted));
    // A time that was only an estimate can't be missed.
    const was = leg.vehicleId || leg.scheduled ? leg.startAt : undefined;
    const missed = was !== undefined && (!next || next.startAt > was + 60) ? was : leg.missed;
    if (next) {
      const taken: Leg = { ...leg, ...next, missed, short: undefined, wait: Math.max(0, Math.floor((next.startAt - at) / 60)), minutes: Math.max(1, Math.round((next.endAt - next.startAt) / 60)) };
      return later(taken, next.startAt + 1);
    }
    const { startAt: _a, endAt: _b, calls: _c, later: _d, train: _e, scheduled: _f, short: _g, ...rest } = leg;
    return { ...rest, vehicleId: "", predicted: false, missed, wait: Math.ceil(needs(leg) / 60) + (ESTIMATED_WAIT[leg.mode] ?? 6) };
  }
  /** The ride's own train. One that is past the stop, or that turns back before the rider's, counts as just gone. */
  function trainTimes(leg: Leg): Partial<Leg> | undefined {
    const { run, start, end } = onRun(leg)!, a = run.calls[start]!, b = run.calls[end]!;
    const own = leg.vehicleId ? (fleet.get(run) ?? []).filter(t => t.fix.id === leg.vehicleId) : [];
    const [mine] = own.flatMap(train => {
      const at = train.end < b.s ? undefined : arrivesAt(run, train, a, now)?.at;
      const off = Math.abs((at ?? Infinity) - (leg.startAt ?? now));
      return off < SHIFT ? [{ train, off }] : [];
    }).sort((x, y) => x.off - y.off);
    if (mine) return callsAt(mine.train, b) ? timed(run, mine.train, start, end, now) : undefined;
    return own.some(t => !callsAt(t, a) ? t.s > a.s + 0.35 : t.s > a.s + 0.35 || t.end < b.s || (!arrivesAt(run, t, a, now) && arrivesAt(run, t, b, now))) ? { startAt: Math.min(leg.startAt!, Math.round(now) - 1) } : undefined;
  }
  function trainsFrom(leg: Leg, ready: number): Times[] {
    const { run, start, end } = onRun(leg)!;
    return boardings(run, fleet.get(run) ?? [], start, end, now, ready);
  }

  for (let i = step; i < legs.length; i++) {
    const leg = legs[i]!;
    if (leg.kind === "walk") {
      const end = leg.path.at(-1);
      const left = i === step && here && end
        ? remaining(here, { name: leg.to, detail: "", ...end }, legs[i - 1], legs[i + 1]) : null;
      // Once under way a walk runs on the clock, set right by where the phone is when that is known.
      if (i === step) walking = leg.startAt !== undefined && leg.endAt !== undefined && leg.startAt <= now;
      const off = i === step ? legs.slice(0, i).filter(l => l.kind === "ride").at(-1) : undefined;
      const outside = !!off && !!here && metres([here, off.path.at(-1)!]) > PLATFORM;
      if (left) {
        legs[i] = { ...leg, ...(outside && leg.platform && { platform: 0 }), minutes: left.minutes, metres: left.metres, path: left.path };
        if (walking) legs[i] = { ...legs[i]!, endAt: Math.round(now) + onFoot(legs, i) };
      }
      // Off a train, the way up to the street comes first, if the walk doesn't count it. Out there already, it is behind the rider.
      const up = buses && off && !outside && leg.platform === undefined ? stairs(off, "end") : 0;
      // On a trip with a bus, the times of a later walk are from before this report.
      clock = walking && (!buses || i === step) ? Math.max(clock, legs[i]!.endAt! + up) : clock + onFoot(legs, i) + up;
      continue;
    }
    const on = onRun(leg);
    const change = buses && legs.slice(0, i).some(l => l.kind === "ride");
    if (buses && (leg.mode === "bus" || (change && on && i > step))) {
      legs[i] = withBus(leg, i === step && aboard, clock, i === step || !change);
    } else if (on) {
      const { run, start, end } = on;
      const trains = fleet.get(run) ?? [];
      const mine = ownTrain(on, leg, fleet, now, i === step && aboard);
      if (i === step && aboard) {
        if (mine && leg.calls) {
          const calls = leg.calls.map(c => {
            const call = run.calls[callNamed(run, c.name)];
            const next = call && arrivesAt(run, mine, call, now);
            // A stop it has passed keeps the time it was last expected there. So does one still ahead that few
            // trains make, when a report leaves out that this one does.
            const ahead = call && !callsAt(mine, call) && mine.s <= call.s + 0.35;
            const at = next ? Math.round(next.at) : ahead ? Math.max(c.at, Math.round(now)) : Math.min(c.at, Math.round(now) - 1);
            // The times stay the agency's. Only counting the stops left waits for the train.
            const by = call && soonest(run, mine, call, run.calls[end - 1]!, now);
            return { name: c.name, at, ...(by !== undefined && by > at && { by }) };
          });
          const last = run.calls[end]!;
          legs[i] = { ...leg, calls, endAt: calls.at(-1)!.at, predicted: arrivesAt(run, mine, last, now)?.predicted ?? leg.predicted };
        }
        // For a rider who was left behind after all.
        if (leg.vehicleId) legs[i] = { ...legs[i]!, later: laterFor(leg, fleet, now, now) };
      } else if (!boarded && leg.vehicleId) {
        const coming = mine && arrivesAt(run, mine, run.calls[start]!, now);
        const later = laterFor(leg, fleet, now, Math.max(now, (coming?.at ?? leg.startAt ?? now) + 1));
        const { boardBy: _, ...rest } = { ...leg, ...(coming && callsAt(mine, run.calls[end]!) && times(run, mine, start, end, coming.at, coming.predicted, now)), later };
        const by = mine && reaches(run, mine, run.calls[start]!, now, GOOD_RUN);
        legs[i] = { ...rest, ...(by !== undefined && by > (rest.startAt ?? now) && { boardBy: by }) };
      } else {
        const buffer = boarded ? TRANSFER : leg.platform ?? 0;
        const ready = clock + buffer * 60;
        const [next] = boardings(run, trains, start, end, now, ready);
        if (next) {
          const caught = { ...leg, ...next, minutes: Math.max(1, Math.round((next.endAt - next.startAt) / 60)) };
          legs[i] = { ...caught, later: laterFor(caught, fleet, now, next.startAt + 1) };
        } else if (!leg.vehicleId || (leg.startAt ?? 0) < ready) {
          const { startAt: _a, endAt: _b, calls: _c, later: _d, train: _e, ...rest } = leg;
          legs[i] = { ...rest, vehicleId: "", predicted: false, wait: buffer + (ESTIMATED_WAIT[leg.mode] ?? 6) };
        }
      }
    }
    if (change) legs[i] = { ...legs[i]!, margin: i === step ? undefined : spare(legs[i]!, clock) };
    if (legs[i]!.vehicleId && leg.mode !== "bus") legs[i] = { ...legs[i]!, train: trainOf(legs[i]!, fleet, now, i === step && aboard) };
    boarded = true;
    before = legs[i];
    const at = legs[i]!;
    clock = at.endAt ?? clock + (at.wait + at.minutes) * 60;
    // Nobody gets off in the past, whatever the last report said.
    if (buses) clock = Math.max(clock, now);
    // On a late train, a connection has to leave after the rider can be there.
    if (i === step && aboard) clock = Math.max(clock, at.calls?.at(-1)?.by ?? clock);
  }
  const scheduled = schedule(legs, now, step, walking);
  return {
    legs: scheduled, live: scheduled.some(l => l.vehicleId !== ""),
    minutes: Math.max(0, Math.round((scheduled.at(-1)!.endAt! - now) / 60)),
    walking: scheduled.reduce((sum, l) => sum + (l.kind === "walk" ? l.minutes : 0), 0),
  };
}

