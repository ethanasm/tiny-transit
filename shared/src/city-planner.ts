// The north-up All SF map uses its own coordinate system and line names.
import type { BusTimes } from "./city-bus-times";
export type Point = { x: number; y: number };
export type Place = Point & { name: string; detail: string };
export type Vehicle = Point & { id: string; line: string; angle: number; time: number; destination?: string;
  /** GTFS direction, when the feed gives it. */
  direction?: number;
  /** It reported no heading, so `angle` is only the way its trip goes. */
  idle?: boolean;
  /** Its report before this one. */
  previous?: Point & { time: number };
  /** Predicted arrival in Unix seconds at each stop ahead, by the stop's name. */
  stops?: Record<string, number>;
  /** Predicted times of a Muni bus at the stops ahead, packed (city-bus-times.ts), and on the trip it makes next. */
  due?: BusTimes;
  later?: { direction: number; destination?: string; due: BusTimes };
  /** When a Caltrain that has yet to leave is due at each stop, by the timetable. Unix seconds. */
  timetable?: Record<string, number>;
  /** The trip it makes after this one. */
  next?: { line: string; direction: number; destination?: string; stops: Record<string, number> };
};
export type Arrival = { id: string; line: string; mode: string; destination: string; minutes: number; direction: number;
  /** Unix seconds. */
  at: number;
  /** Whether the agency predicted it. Otherwise it is worked out from the distance left. */
  predicted: boolean;
  /** Whether it is from the timetable, for a Caltrain that has yet to leave. */
  scheduled?: true;
};
export type Direction = { name: string; angle: number };
export type Board = { directions: Direction[]; arrivals: Arrival[] };
export type Leg = {
  kind: "walk" | "ride";
  from: string;
  to: string;
  path: Point[];
  minutes: number;
  metres: number;
  line: string;
  mode: string;
  destination: string;
  stops: number;
  wait: number;
  vehicleId: string;
  /**
   * Unix seconds. A walk to the first train starts when the rider has to leave, not now. On a ride
   * these are when it boards and when it gets there.
   */
  startAt?: number;
  endAt?: number;
  /**
   * On a ride after a change: seconds to spare once the rider is at the stop, with an allowance for times that
   * are a little off. Below zero it eats into the allowance and can still be made. Once the rider is off the
   * first ride, there is no allowance.
   */
  margin?: number;
  /** On a ride after a change, or from the timetable: when the one that it takes the place of was to leave, which can't be made or isn't coming. */
  missed?: number;
  /**
   * Once started, for the rider's own bus: it no longer stops at `to`, and this is the last stop of its trip before
   * there. Its times after that are the last ones known, and the rest of the trip needs planning again.
   */
  short?: string;
  /** The times come from the timetable, as its bus is too far ahead to be predicted. */
  scheduled?: true;
  /** Where its train was last seen, a ride can't board before this. Only while waiting for it, and only when later than `startAt`. */
  boardBy?: number;
  /**
   * Minutes from the street to the platform, on the first ride after a walk. On the last walk of a timed trip, those
   * from the platform up to the street: its times count them, and its `minutes` are only the walk. None, off the street, still marks that its times are exact.
   */
  platform?: number;
  /** Both times of a ride come from the agency's predictions. */
  predicted?: boolean;
  /** The stops still ahead on a ride, the last being where to get off. */
  calls?: { name: string; at: number;
    /** Where the train was last seen, it can't have got there before this. Only on board, and only when later than `at`. */
    by?: number }[];
  /** The next vehicles from there to the same stop, of any line, for a rider who misses this one. */
  later?: Boarding[];
  /** Where its train was last seen. */
  train?: Sighting;
};
/** Where a train is, by its last report. */
export type Sighting = {
  /** "At Castro" or "Between Castro and Church". */
  where: string;
  /** Its stops from there to where the rider boards, that one included. Only while it is on its way there. */
  away?: number;
  /** Unix seconds of the report. */
  time: number;
  /** Worked out from predictions, as BART gives no positions. */
  estimated?: true;
  /** It has yet to begin the trip that the rider takes, or to come onto the map. */
  waiting?: true;
  /** While `waiting`: `where` is on the trip that it finishes first. */
  finishing?: true;
  /** Its line from there to where the rider boards, or from the start of the trip while `waiting`. */
  path: Point[];
};
/** A ride on another vehicle, with what differs from the ride that it stands in for. */
export type Boarding = { vehicleId: string; startAt: number; endAt: number } &
  Required<Pick<Leg, "line" | "destination" | "path" | "stops" | "minutes" | "metres" | "predicted" | "calls">> & Pick<Leg, "platform" | "train">;
export type Trip = { legs: Leg[]; minutes: number; walking: number; live: boolean };

export { type BusRoute, setBuses } from "./city-bus";
export type { CancelledBuses } from "./city-bus-times";
export { type Agency, type RailTimetable, setCancelled, setRailTimetable, type Timetable, setTimetable } from "./city-timetable";
export { journeys, prepare } from "./city-journeys";
export { type Kind, type CalledOff, timed as timedJourneys, type Timed, type When } from "./city-timed";
export { timetabled } from "./stop-timetable";
export { calling, type Calling } from "./stop-lines";
export { locate, placeAt, search } from "./city-places";
export { board } from "./city-lines";
export { followers } from "./city-followers";
export { marketLine } from "./market-line";
export { nextStops, type NextStop } from "./city-next";
export { follow } from "./city-trip";
export { nearby, NEARBY, type NearbyLine, type NearbyStop } from "./city-nearby";
export { reach, type Reach } from "./city-reach";
export { commuteEnd, commuteNow, type CommuteNow, commutePlace, type Confidence, type Way } from "./city-commute";
export { commuteStop } from "./commute-stop";
export { type Commute, type CommuteEnd, type CommuteProblem, leaveAfter, minuteOf, nearestFirst, putCommute, readCommutes, removeCommute, reverseCommute, type Saved } from "./commutes";
import { type Call, type Run, type Train, arrivesAt, duration, eta, metroDirection, runs, stopsOn, vehiclesOnLines } from "./city-lines";
import { doors } from "./city-doors";
import { distance } from "./city-places";
import { atStop, ESTIMATED_WAIT, laterFor, listed, ridePath, sighting, type Segment, firstBoarding, schedule, timed, trainOf, TRANSFER } from "./city-trip";
import { walksFrom } from "./city-walk";

type Part = Leg | Segment;
const transfers = new Map<Call, Map<Call, Leg | null>>();

// Share the walking graph across trips. Only look up transfers between
// platforms within a few blocks. Don't route across a barrier by air.
export function transfer(from: Call, to: Call) {
  let walks = transfers.get(from);
  if (!walks) {
    // One search of the streets has the way to all of them.
    const walk = walksFrom(from, 36);
    transfers.set(from, walks = new Map(platformsNear(from).map(call => [call, walk(call)])));
  }
  return walks.get(to);
}
/** Works out the walks between the platforms of trains, a stop at a time. The first one asked for from a stop has all of its. */
export function* platformWalks() {
  for (const { calls } of runs) for (const call of calls) yield void transfer(call, call);
}

/** Minutes that `ESTIMATED_WAIT` has at the least. */
const LEAST_WAIT = 6;

/** The platforms within a few blocks of each, where a change may be worth it. */
const around = new Map<Call, Call[]>();
function platformsNear(from: Call) {
  let near = around.get(from);
  if (!near) around.set(from, near = runs.flatMap(r => r.calls.filter(c => distance(from, c) <= 23)));
  return near;
}

export type Ride = { trip: Trip | null; next: string | null; direction: number | null };

/**
 * A trip on one train, from the next stop it calls at to a later one: the same minutes as its card.
 * No trip when `to` isn't after its next stop. Then `next` is set only if the train reported itself
 * there: its next stop, or "" at the end of its line or going back. It is null when that is only an estimate from
 * an ageing report, or the report is old or can't be placed, as the next report may still allow the
 * ride. So may one placed the other way along its line from `direction`, the last ride's: a stopped
 * vehicle can report a reversed bearing.
 */
export function ride(train: Vehicle, to: Point & { name: string }, now: number, direction?: number | null): Ride {
  for (const [run, [on]] of vehiclesOnLines([train], now)) {
    if (run.direction !== (direction ?? run.direction)) {
      // A new destination, unlike a bearing, means that it has turned round.
      return { trip: null, next: metroDirection(train) === undefined ? null : "", direction: null };
    }
    // Yet to leave the start of its line, with no word of when.
    if (on!.s === -Infinity && !on!.stops) return { trip: null, next: null, direction: run.direction };
    const ends = (at: number) => {
      const ahead = run.calls.flatMap((call, index) => {
        const minutes = eta(run, on!, call, at);
        return minutes === null ? [] : [{ call, index, minutes }];
      });
      return { first: ahead[0], last: ahead.find(a => a.call.name === to.name && distance(a.call, to) < 1) };
    };
    const { first, last } = ends(now);
    if (!first || !last || first === last) {
      const reported = ends(train.time);
      const possible = reported.last && reported.first !== reported.last;
      return { trip: null, next: possible ? null : reported.first?.call.name ?? "", direction: run.direction };
    }
    const minutes = Math.max(1, last.minutes - first.minutes);
    const leg: Leg = {
      kind: "ride", line: run.line, mode: run.mode, destination: train.destination || run.destination, vehicleId: train.id,
      wait: first.minutes, stops: stopsOn(run, first.index, last.index, on!), from: first.call.name, to: last.call.name,
      path: ridePath({ run, start: first.index, end: last.index }), minutes, metres: Math.round((last.call.s - first.call.s) * 12),
      ...timed(run, on!, first.index, last.index, now), train: sighting(run, on!, first.call),
    };
    return { trip: { minutes: leg.wait + minutes, walking: 0, live: true, legs: [leg] }, next: first.call.name, direction: run.direction };
  }
  return { trip: null, next: null, direction: null };
}

/** Seconds since a line's last report after which it counts as not running. Feeds are up to three minutes behind. */
const RUNNING = 600;

/** The agencies whose feeds are known to be working, so that a line with no train in them isn't running. */
export type Working = { muni: boolean; bart: boolean };

/**
 * Muni runs buses all night, so a recent report from any Muni vehicle shows that its feed works.
 * BART's can rightly be empty, so only the server knows: `stale` is its word, and none means unknown.
 */
export function working(vehicles: readonly Pick<Vehicle, "line" | "time">[], now: number, stale?: { muni: boolean; bart: boolean }): Working {
  const other = new Set(runs.filter(r => r.mode === "bart" || r.mode === "train").map(r => r.line));
  return {
    // In an outage every report ages, and trains can pass the limit before the newest bus does.
    // Regional buses have their own feeds, and an agency before a colon in their line.
    muni: stale?.muni !== true && vehicles.some(v => now - v.time < RUNNING && !other.has(v.line) && !v.line.includes(":")),
    bart: stale?.bart === false,
  };
}

/** The lines a trip takes and where it boards and leaves each: the same for every train on that route. */
export const routeKey = (trip: Pick<Trip, "legs">) =>
  JSON.stringify(trip.legs.filter(l => l.kind === "ride").map(l => [l.line, l.from, l.to]));

/** The most trips to offer. */
const MOST = 10;
/** Past the first three, one that takes this many minutes longer than the quickest, and twice as long, is no real choice. */
const FAR_SLOWER = 30;
/** Minutes of walking that make it worth changing from a line that goes all the way. */
const WORTH_A_CHANGE = 5;

/** A way to go, with what decides its place among the others. `key` names its lines. */
export type Option = { key: string; score: number; minutes: number; walking: number; changes: number; trip: () => Trip };
/** Minutes that a change and a trip without a live vehicle are worth, and what a minute of walking adds to its own time. */
export const COST = { change: 5, unseen: 3, walking: 0.45 };

/**
 * Up to ten trips, best first. Lines with no train reporting anywhere are left out, as at night, if
 * their agency's feed is `known` to work. Otherwise nothing says that they have stopped.
 * `keep` is a trip between the same places that the rider is looking at. Its route stays in the list
 * while it runs, in place of the same line from a better stop, or last if ten others are better.
 */
export function trips(from: Place, to: Place, vehicles: Vehicle[], now: number, excludedModes: readonly string[] = [],
  known: Working = working(vehicles, now), keep?: Pick<Trip, "legs">): Trip[] {
  if (distance(from, to) < 0.1) return [];
  const fleet = vehiclesOnLines(vehicles, now, true);
  const { options, kept } = railOptions(from, to, walksFrom(from), walksFrom(to), fleet, vehicles, now, excludedModes, known, keep);
  return choose(options, kept).map(o => withTrains(o.trip(), fleet, now));
}

/**
 * Every way to go on foot and by train, the best of each set of lines. `kept` is the one on `keep`'s route.
 * The rider sets off at `setOff` or later, and the minutes count from there.
 */
export function railOptions(from: Place, to: Place, access: ReturnType<typeof walksFrom>, egress: ReturnType<typeof walksFrom>,
  fleet: Map<Run, Train[]>, vehicles: Vehicle[], now: number, excludedModes: readonly string[], known: Working, keep?: Pick<Trip, "legs">, setOff = now): { options: Option[]; kept?: Option } {
  const active = new Set(vehicles.filter(v => now - v.time < RUNNING).flatMap(v => v.next ? [v.line, v.next.line] : [v.line]));
  const anyTrain = runs.some(r => active.has(r.line));
  // Caltrain's reports stop at the edge of the city, so there can be none here between two trains.
  // It has stopped for the night only when Muni's trains and BART have too.
  const bartListed = listed(vehicles, now, known.bart);
  const running = (run: Run) => active.has(run.line) ||
    (run.mode === "train" ? anyTrain || !known.muni || !known.bart : run.mode === "bart" ? !known.bart : !known.muni);
  const options = new Map<string, Option>();
  const keepKey = keep && routeKey(keep), keepLines = keep?.legs.filter(l => l.kind === "ride").map(l => l.line).join("/");
  let kept: Option | undefined;
  function consider(parts: Part[]) {
    // The legs of most ways are never needed.
    const taken: (() => Leg)[] = [];
    let minutes = 0, walking = 0, live = false, changes = 0;
    // When the rider is free for the next leg, to the second, as `follow` will have it.
    let clock = setOff;
    const services: string[] = [];
    for (const part of parts) {
      if ("kind" in part) {
        if (part.metres < 12) continue;
        taken.push(() => part);
        walking += part.minutes;
        minutes += part.minutes;
        clock += part.minutes * 60;
        continue;
      }
      const { run, start, end } = part;
      const a = run.calls[start]!, b = run.calls[end]!;
      const stops = stopsOn(run, start, end);
      const ride = Math.max(1, Math.round(duration(run, a.s, b.s, stops)));
      const change = services.length > 0;
      if (change) changes++;
      services.push(run.line);
      // On arriving at a station the platform is still a walk away. Changing trains takes longer.
      const buffer = change ? TRANSFER : walking ? atStop(run, a) : 0;
      const boarding = firstBoarding(run, fleet.get(run) ?? [], start, end, now, clock + buffer * 60);
      // Few of the line's trains call there, so one has to be in sight.
      if (!boarding && (a.rare || b.rare)) return;
      // BART's feed has all its trains for the next hour, so with none there is nothing to board. A
      // rider who gets there late in that hour can take one from after it, but none sooner.
      if (!boarding && run.mode === "bart" && bartListed && clock - now < 1800) return;
      // Whole minutes, for the summary. The times themselves are in seconds.
      const wait = boarding ? Math.max(0, Math.floor((boarding.startAt - setOff) / 60) - minutes)
        : Math.max(buffer + (ESTIMATED_WAIT[run.mode] ?? 6), run.mode === "bart" && bartListed ? Math.ceil((now + 3600 - clock) / 60) : 0);
      const riding = boarding ? Math.max(1, Math.round((boarding.endAt - boarding.startAt) / 60)) : ride;
      if (boarding) live = true;
      minutes += riding + wait;
      clock = boarding?.endAt ?? clock + (wait + ride) * 60;
      const platform = !change && walking > 0;
      taken.push(() => ({
        kind: "ride", line: run.line, mode: run.mode, destination: boarding?.train.fix.destination || run.destination,
        vehicleId: boarding?.train.fix.id ?? "", wait, stops: stopsOn(run, start, end, boarding?.train),
        from: a.name, to: b.name, path: [], minutes: riding, metres: Math.round((b.s - a.s) * 12),
        ...(platform && { platform: buffer }), ...(boarding && timed(run, boarding.train, start, end, now)),
      }));
    }
    if (!taken.length) return;
    const score = minutes + walking * COST.walking + changes * COST.change + (services.length && !live ? COST.unseen : 0);
    const key = services.join("/");
    const best = score < (options.get(key)?.score ?? Infinity);
    if (!best && key !== keepLines) return;
    const legs = taken.map(leg => leg());
    const keeping = key === keepLines && score < (kept?.score ?? Infinity) && routeKey({ legs }) === keepKey;
    if (!best && !keeping) return;
    const rides = parts.filter((p): p is Segment => !("kind" in p));
    const drawn = () => {
      let i = 0;
      return legs.map(l => l.kind === "ride" ? { ...l, path: ridePath(rides[i++]!) } : l);
    };
    const option = { key, score, minutes, walking, changes, trip: () => ({ minutes, walking, live, legs: schedule(drawn(), setOff) }) };
    if (best) options.set(key, option);
    if (keeping) kept = option;
  }
  const firsts = new Map<Call, number>();
  /** When the first of the trains in sight gets to a stop. */
  function firstAt(run: Run, call: Call) {
    let at = firsts.get(call);
    if (at === undefined) firsts.set(call, at = Math.min(Infinity, ...(fleet.get(run) ?? []).map(t => arrivesAt(run, t, call, now)?.at ?? Infinity)));
    return at;
  }
  /**
   * Whether a way can't be the best for its lines, by its walks and the soonest that any train, seen or not, can
   * get to where its last ride ends. Then there is no need to time it. Each ride is rounded, hence the two minutes.
   */
  function hopeless(key: string, { run, end }: Segment, walking: number, out: number, changes: number) {
    const best = key !== keepLines && options.get(key)?.score;
    if (!best) return false;
    const seen = (firstAt(run, run.calls[end]!) - setOff) / 60 - 2 + out, unseen = walking + LEAST_WAIT;
    return Math.max(walking, Math.min(seen, unseen)) + walking * COST.walking + changes * COST.change >= best;
  }
  const directWalk = access(to);
  if (directWalk) consider([directWalk]);
  // Scan directed stop sequences. Keep the best entry and exit for each
  // platform so a transfer needs only one comparison per pair of platforms.
  const starts = new Map<Call, [Leg, Segment]>();
  const ends = new Map<Call, [Segment, Leg]>();
  for (const run of runs) {
    // Exclude services before generating transfers, ranking and the cap on results.
    if (excludedModes.includes(run.mode) || !running(run)) continue;
    const first = run.calls.map(c => access(c, false, doors(run, c)));
    const last = run.calls.map(c => egress(c, true, doors(run, c)));
    const most = run.calls.length - 1;
    for (let start = 0; start < most; start++) {
      const walkIn = first[start];
      for (let end = start + 1; walkIn && end <= most; end++) {
        const walkOut = last[end];
        if (!walkOut) continue;
        const leg = { run, start, end };
        if (!hopeless(run.line, leg, walkIn.minutes + walkOut.minutes, walkOut.minutes, 0)) consider([walkIn, leg, walkOut]);
      }
    }
    // The shortest walk to a stop before each one, the first of them if several are, and from one after it.
    for (let end = 1, start = -1; end <= most; end++) {
      const walkIn = run.calls[end - 1]!.rare ? undefined : first[end - 1];
      if (walkIn && (start < 0 || walkIn.minutes < first[start]!.minutes)) start = end - 1;
      if (start >= 0) starts.set(run.calls[end]!, [first[start]!, { run, start, end }]);
    }
    for (let start = most - 1, end = -1; start >= 0; start--) {
      const walkOut = run.calls[start + 1]!.rare ? undefined : last[start + 1];
      if (walkOut && (end < 0 || walkOut.minutes <= last[end]!.minutes)) end = start + 1;
      if (end >= 0) ends.set(run.calls[start]!, [{ run, start, end }, last[end]!]);
    }
  }
  for (const [a, first] of starts) {
    for (const b of platformsNear(a)) {
      const last = ends.get(b);
      if (!last || first[1].run.line === last[0].run.line) continue;
      if (a.name === from.name || b.name === to.name) continue;
      if (hopeless(`${first[1].run.line}/${last[0].run.line}`, last[0], first[0].minutes + last[1].minutes, last[1].minutes, 1)) continue;
      const walk = transfer(a, b);
      if (walk) consider([...first, walk, ...last]);
    }
  }
  return { options: [...options.values()], kept };
}

/** The ways worth offering, best first. */
export function choose(all: Option[], kept?: Option): Option[] {
  // Don't recommend a detour that adds a transfer without saving time or walking. Leaving a line that
  // goes there anyway has to save a real walk.
  const direct = all.filter(o => !o.changes);
  const quickest = Math.min(...all.map(o => o.minutes));
  const found = all.filter(o => !o.changes || !direct.some(d => d.minutes <= o.minutes &&
    d.walking <= o.walking + (o.key.split("/").includes(d.key) ? WORTH_A_CHANGE - 1 : 0)))
    .sort((a, b) => a.score - b.score)
    .filter((o, i) => i < 3 || o.minutes <= Math.max(quickest * 2, quickest + FAR_SLOWER)).slice(0, MOST);
  if (kept) {
    const same = found.findIndex(o => o.key === kept.key);
    found[same < 0 ? found.length : same] = kept;
  }
  return found;
}

/** With where each train is and the ones after it. */
export function withTrains(trip: Trip, fleet: Map<Run, Train[]>, now: number): Trip {
  return {
    ...trip,
    legs: trip.legs.map(l => l.kind === "ride" && l.mode !== "bus" && l.vehicleId ? { ...l, train: trainOf(l, fleet, now), later: laterFor(l, fleet, now, l.startAt! + 1) } : l),
  };
}
