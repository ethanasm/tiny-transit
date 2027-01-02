// Late, bunched and widely spaced Muni vehicles: Muni's own predictions held against its own schedule.
// Nothing is inferred from a vehicle that is missing. Where one that should be between two others isn't
// reported, the space between them is left unsaid, because it may well be running.
import type { RtFeed, RtTripUpdate } from "../../shared/src/gtfsrt";
import { at, type MuniSchedule, type Run } from "./muni-schedule";
import { namedStops } from "./sf-predictions";

/** Shares of the usual time between two vehicles. It starts at the first and ends only past the second, so that it doesn't flicker. */
const BUNCH = { start: 0.35, end: 0.5 };
const GAP = { start: 1.75, end: 1.5 };
/** Seconds behind schedule. Muni calls up to four minutes on time. */
const LATE = { start: 300, end: 240 };
/** A gap must also be this much longer than usual, in seconds, or a busy line's every wobble would be one. */
const GAP_OVER = 240;
/** Seconds before the first of two vehicles from which one that isn't reported may be running late behind it. */
const BEHIND = 900;
/** Seconds between vehicles that count as usual. Closer ones are scheduled as a pair, and further ones are two separate trips. */
const USUAL = { least: 180, most: 5400 };
/** Seconds ahead within which the first of two vehicles has to come. Further off, predictions are mostly the schedule. */
const SOON = 1800;
/** The same for the further stops that they share, which have to agree with it. */
const LOOK = 2700;
/** Seconds without news of a vehicle after which its predictions say nothing. */
const SILENT = 600;
/** Seconds that a vehicle's own time can be ahead of the feed's. Further ahead, it is no time to go by. */
const AHEAD = 30;
/** A vehicle has to be heard from this many seconds apart for two observations, and at most this many to follow on. */
const APART = { least: 60, most: 900 };
/** Less than this share of the scheduled vehicles in the feed is a fault in the feed, not in the service. */
const ENOUGH = 0.5;
/**
 * How many are kept of each kind, as they share a row with the rest of the poller's state, which can't pass 2 MB. At
 * most about 310 KB with `heard`. The fullest feed so far had 244 late and 66 bunched.
 */
const MOST: Record<Kind, number> = { late: 600, bunches: 300, gaps: 300 };

/** A trip and its vehicle, by the ids that the live maps use. */
interface Who { tripId: string; vehicleId: string }
interface Base {
  line: string;
  direction: 0 | 1;
  /** The stop that it was measured at: the next that the vehicle, or both of them, come to. */
  stopId: string;
  /** Since when, by Muni's clock. */
  since: number;
}
/** Predicted to be this many seconds behind schedule at its next stop, or in leaving its first. */
export interface Late extends Base, Who { seconds: number; /** When it is predicted at the stop. */ at: number }
/** Two vehicles in a row, `seconds` apart instead of `usual`. `second` is the one behind. */
export interface Spacing extends Base { first: Who; second: Who; /** When the first is predicted at the stop. */ at: number; seconds: number; usual: number }

type Seen<T> = T & {
  /** Seen twice, with news of every vehicle in it between the two, so it can be told. */
  sure: boolean;
  /** When Muni last heard from each vehicle in it. It is only as new as the oldest. */
  heard: number[];
};
export interface Observed {
  /** When Muni made the predictions, or null before the first. */
  time: number | null;
  /** False when too little of the service is in the feed, the schedule has ended, or there were more than we keep. */
  known: boolean;
  late: Seen<Late>[];
  bunches: Seen<Spacing>[];
  gaps: Seen<Spacing>[];
  /** Lines with two vehicles in a row whose spacing could be judged in the last feed. */
  judged?: string[];
  /** When each trip's vehicle was last heard from, in the last few feeds. */
  heard: Record<string, number>;
  /** The most told at once on a day that starts with the day's log line, for whoever looks after the app. */
  most: Record<Kind, number>;
}
export type Kind = "late" | "bunches" | "gaps";

/** When Muni last heard from the vehicle, or from the one of the two that it heard from longer ago, and when this is no longer to be shown. */
type Told<T> = T & { time: number; expires: number; /** The stop's name on the city map. */ stop?: string };

/** What the app gets. */
export interface MuniSpacing {
  generatedAt: number;
  time: number | null;
  /** When `known` no longer holds, unless there is a newer one. Everything in the lists has its own. */
  expires: number | null;
  /**
   * With this false, empty lists don't mean that all is well. Even with it true, something that is no longer in a list
   * may only have gone without news for too long, so it can't be shown as over.
   */
  known: boolean;
  /** The lines whose spacing could be judged. Of any other, nothing in the lists says nothing. */
  judged: string[];
  late: Told<Late>[];
  bunches: Told<Spacing>[];
  gaps: Told<Spacing>[];
}

export const nothingObserved = (): Observed => ({ time: null, known: false, late: [], bunches: [], gaps: [], heard: {}, most: { late: 0, bunches: 0, gaps: 0 } });

interface Live {
  who: Who;
  run: ReturnType<MuniSchedule["find"]>;
  /** Predicted times at the stops ahead, in order. Of a stop that it calls at twice, the next. */
  times: Map<string, number>;
  /** Stops that Muni says it will skip. */
  skips: Set<string>;
  next: string;
  underway: boolean;
  /** When Muni last heard from it, or 0 if nobody can say. */
  heard: number;
  /** Not heard from lately. */
  silent: boolean;
  /** This is older than what we had of it. It shows that it is out there, and nothing else. */
  older: boolean;
}
type Cancelled = { tripId: string; date: string };
type Passage = { live: Live; time: number };
type Found<T> = Omit<T, "since"> & { starts: boolean; heard: number[] };

const runKey = ({ trip, start }: Run) => `${start}:${trip.pattern.stops[0]}:${trip.pattern.stops.length}:${trip.offsets.at(-1)}`;

function liveTrip(t: RtTripUpdate, made: number, schedule: MuniSchedule, had: number): Live | null {
  const times = new Map<string, number>(), skips = new Set<string>();
  let next: RtTripUpdate["stopTimeUpdates"][number] | undefined, last = -Infinity;
  for (const u of t.stopTimeUpdates) {
    const time = u.arrival ?? u.departure;
    if (u.scheduleRelationship === 1) skips.add(u.stopId);
    // Times that go back are no prediction. Those just past are for a stop that it is at.
    else if (time !== null && time >= last && time >= made - 60) {
      next ??= u;
      last = time;
      if (!times.has(u.stopId)) times.set(u.stopId, time);
    }
  }
  if (!next) return null;
  const run = schedule.find(t.trip.routeId, t.trip.tripId, next.stopId, next.stopSequence, times.get(next.stopId)!);
  const heard = t.timestamp === null || t.timestamp > made + AHEAD ? 0 : Math.min(t.timestamp, made);
  return {
    who: { tripId: t.trip.tripId, vehicleId: `muni:${t.vehicleId}` }, run, times, skips, next: next.stopId,
    underway: next.stopSequence !== null ? next.stopSequence > 1 : !!run && run.trip.pattern.stops[0] !== next.stopId,
    heard, silent: made - heard >= SILENT, older: heard < had,
  };
}

/** What one feed shows, by itself, leaving out what is older than the times in `had`. Null when too little of the service is in it. */
export function observe(feed: RtFeed, made: number, schedule: MuniSchedule, had: Record<string, number> = {}): { heard: Map<string, number>; late: Found<Late>[]; bunches: Found<Spacing>[]; gaps: Found<Spacing>[]; judged: Set<string> } | null {
  const ways = new Map<string, { line: string; direction: 0 | 1; live: Live[]; cancelled: Cancelled[] }>(), listed = new Set<string>();
  for (const { tripUpdate: t } of feed.entities) {
    const direction = t?.trip.directionId;
    if (!t?.trip.tripId || (direction !== 0 && direction !== 1)) continue;
    const key = `${t.trip.routeId}:${direction}`;
    let way = ways.get(key);
    if (!way) ways.set(key, (way = { line: t.trip.routeId, direction, live: [], cancelled: [] }));
    if (t.trip.scheduleRelationship === 3) way.cancelled.push({ tripId: t.trip.tripId, date: t.trip.startDate });
    // One that is in the feed twice, even under both directions, counts once.
    else if (t.vehicleId && !listed.has(t.trip.tripId)) {
      const live = liveTrip(t, made, schedule, had[t.trip.tripId] ?? 0);
      if (!live) continue;
      listed.add(t.trip.tripId);
      way.live.push(live);
    }
  }

  const heard = new Map([...ways.values()].flatMap((w) => w.live.map((l) => [l.who.tripId, l.heard] as const)));
  const out = { heard, late: [] as Found<Late>[], bunches: [] as Found<Spacing>[], gaps: [] as Found<Spacing>[], judged: new Set<string>() };
  let due = 0, reported = 0;
  const planned = new Map<string, Run[]>();
  for (const line of schedule.names()) {
    const runs = schedule.runs(line, made - 3600, made + 2 * 3600);
    for (const run of runs) {
      const key = `${line}:${run.trip.pattern.direction}`, same = planned.get(key);
      if (same) same.push(run);
      else planned.set(key, [run]);
    }
  }
  for (const [key, runs] of planned) {
    const seen = new Set(ways.get(key)?.live.flatMap((l) => (l.run && !l.silent ? [runKey(l.run)] : [])));
    for (const run of runs) {
      // Those well into their trips by the schedule.
      if (run.start + 300 > made || run.start + run.trip.offsets.at(-1)! - 300 < made) continue;
      due++;
      if (seen.has(runKey(run))) reported++;
    }
  }
  if (!due || reported < due * ENOUGH) return null;

  for (const [key, { line, direction, live, cancelled }] of ways) {
    const runs = planned.get(key) ?? [];
    for (const l of live) {
      const time = l.times.get(l.next)!, scheduled = l.run?.due;
      if (scheduled == null || l.silent || l.older || time > made + SOON) continue;
      const seconds = time - scheduled;
      if (seconds >= LATE.end) out.late.push({ ...l.who, line, direction, stopId: l.next, seconds, at: time, starts: seconds >= LATE.start, heard: [l.heard] });
    }
    spacings(line, direction, live, runs, cancelled, made, schedule, out);
  }
  return out;
}

function spacings(line: string, direction: 0 | 1, live: Live[], runs: Run[], cancelled: Cancelled[], made: number, schedule: MuniSchedule, out: { bunches: Found<Spacing>[]; gaps: Found<Spacing>[]; judged: Set<string> }): void {
  const stops = new Map<string, Passage[]>();
  for (const l of live) for (const [stop, time] of l.times) {
    const same = stops.get(stop);
    if (same) same.push({ live: l, time });
    else stops.set(stop, [{ live: l, time }]);
  }
  // On a loop nobody can say which of its two calls a time is for, so nothing is said there.
  for (const { run } of live) for (const stop of run?.trip.pattern.twice ?? []) stops.delete(stop);
  // Each two that follow each other, with the time between them at every stop where they do.
  const pairs = new Map<Live, Map<Live, { stop: string; time: number; apart: number }[]>>();
  for (const [stop, passages] of stops) {
    passages.sort((a, b) => a.time - b.time);
    for (let i = 1; i < passages.length; i++) {
      const a = passages[i - 1]!, b = passages[i]!;
      if (a.time > made + LOOK) break;
      let after = pairs.get(a.live);
      if (!after) pairs.set(a.live, (after = new Map()));
      const place = { stop, time: a.time, apart: b.time - a.time }, places = after.get(b.live);
      if (places) places.push(place);
      else after.set(b.live, [place]);
    }
  }
  const seen = new Map(live.flatMap((l) => (l.run ? [[runKey(l.run), l] as const] : [])));
  for (const [a, after] of pairs) for (const [b, places] of after) {
    // At one stop alone they may be about to part.
    if (places.length < 2 || !b.run || a.silent || b.silent || a.older || b.older || a.who.vehicleId === b.who.vehicleId) continue;
    const { stop, time, apart } = places.reduce((x, y) => (y.time < x.time ? y : x));
    if (time > made + SOON) continue;
    const due = at(b.run, stop);
    if (due === null) continue;
    let before = -Infinity;
    for (const run of runs) {
      const t = runKey(run) === runKey(b.run) ? null : at(run, stop);
      if (t !== null && t <= due && t > before) before = t;
    }
    const usual = due - before;
    if (usual < USUAL.least || usual > USUAL.most) continue;
    out.judged.add(line);
    /** At the first stop that they share, and at most of the others. */
    const holds = (test: (apart: number) => boolean) => test(apart) && places.filter((p) => test(p.apart)).length * 2 >= places.length;
    const found = (starts: boolean, normal = usual): Found<Spacing> => ({ line, direction, stopId: stop, first: a.who, second: b.who, at: time, seconds: apart, usual: normal, starts, heard: [a.heard, b.heard] });
    // Two that are scheduled close together haven't bunched, whichever of them comes first.
    const due0 = a.run && at(a.run, stop), together = due0 === null ? usual : Math.min(usual, Math.abs(due - due0));
    const close = (share: number) => together >= USUAL.least && holds((s) => s < share * together);
    const wide = (share: number) => holds((s) => s > share * usual && s >= usual + GAP_OVER);
    // Vehicles that wait at the end of a line together haven't bunched.
    if (a.underway && b.underway && close(BUNCH.end)) out.bunches.push(found(close(BUNCH.start), together));
    else if (wide(GAP.end) && a.run && accounted(a.run, b.run, stop, time, time + apart)) out.gaps.push(found(wide(GAP.start)));
  }

  /**
   * Whether every other vehicle that may come between two is known not to: those due between them by the schedule
   * or by the predictions, as either of the two can be far off its own schedule, or a little before, and running late.
   */
  function accounted(a: Run, b: Run, stop: string, first: number, second: number): boolean {
    const due = [at(a, stop)!, at(b, stop)!], from = Math.min(...due, first) - BEHIND, until = Math.max(...due, second);
    return runs.every((run) => {
      const t = at(run, stop);
      if (t === null || t < from || t > until || [a, b].some((x) => runKey(x) === runKey(run))) return true;
      const l = seen.get(runKey(run));
      if (!l) return cancelled.some(({ tripId, date }) => schedule.is(line, tripId, date, run));
      // Reported, but without a time there: it has gone by, or it skips the stop.
      const { stops: all } = run.trip.pattern;
      if (l.silent) return l.skips.has(stop);
      return l.times.has(stop) || l.skips.has(stop) || all.indexOf(stop) < all.indexOf(l.next);
    });
  }
}

/** What a version from before `heard` or a late one's `at` stored can't say that, so it has to be seen twice again. */
export function restored(stored: Observed): Observed {
  const dated = <T extends Base>(list: Seen<T>[]) => list.filter((x) => Array.isArray(x.heard));
  return { ...stored, late: dated(stored.late).filter((l) => l.at !== undefined), bunches: dated(stored.bunches), gaps: dated(stored.gaps), heard: stored.heard ?? {} };
}

/** The log line goes out at 16:17 UTC (upkeep.ts). */
export const logDay = (time: number) => Math.floor((time - 16.3 * 3600) / 86_400);

/**
 * Adds a feed to what the last ones showed. Something is told once it has been seen twice, with news of each of its
 * vehicles in between. News of any other vehicle doesn't make it surer or newer.
 */
export function follow(before: Observed, feed: RtFeed, made: number, schedule: MuniSchedule): Observed {
  // An agency's server can put a new time on old predictions, so the newest of them says how old they are.
  const newest = feed.entities.reduce((t, e) => Math.max(t, e.tripUpdate?.timestamp ?? 0), 0);
  if (newest) made = Math.min(made, newest);
  // A feed whose newest news is older shows nothing new, though it may have some of a few vehicles. The same one again can still have lost a trip or cancelled it.
  if (before.time !== null && made < before.time) return before;
  const now = observe(feed, made, schedule, before.heard);
  const most = before.time !== null && logDay(before.time) === logDay(made) ? before.most : nothingObserved().most;
  const heard = Object.fromEntries(Object.entries(before.heard).filter(([, t]) => made - t <= APART.most));
  if (!now) return { ...nothingObserved(), time: made, heard, most };
  for (const [trip, t] of now.heard) if (made - t <= APART.most) heard[trip] = Math.max(t, heard[trip] ?? 0);
  /** `who`: the trips and vehicles in it. */
  function next<T extends Base>(found: Found<T>[], past: Seen<T>[], who: (x: Found<T> | T) => Who[]): Seen<T>[] {
    const key = (x: Found<T> | T) => who(x).map((w) => `${w.tripId} ${w.vehicleId}`).join("|");
    const known = new Map(past.map((p) => [key(p), p]));
    // What is older than what we had of a vehicle can't end anything. Cancelled trips have no time here.
    const kept = past.filter((p) => {
      const times = who(p).map((w) => now!.heard.get(w.tripId) ?? Infinity);
      return made - Math.min(...p.heard) < SILENT && times.every((t, i) => t <= p.heard[i]!) && times.some((t, i) => t < p.heard[i]!);
    });
    return kept.concat(found.flatMap(({ starts, ...rest }) => {
      const was = known.get(key(rest as unknown as T)), since = rest.heard.map((t, i) => t - (was?.heard[i] ?? -Infinity));
      const follows = was && since.every((s) => s <= APART.most);
      if (!starts && !(follows && was.sure)) return [];
      // Without news of its vehicles it stays as it was, and as old.
      if (follows && (was.sure ? since.every((s) => s === 0) : since.some((s) => s < APART.least))) return [was];
      return [{ ...rest, since: follows ? was.since : Math.min(...rest.heard), sure: !!follows } as unknown as Seen<T>];
    }));
  }
  const pair = (x: Found<Spacing> | Spacing) => [x.first, x.second];
  const late = next(now.late, before.late, (x) => [x as Who]), bunches = next(now.bunches, before.bunches, pair), gaps = next(now.gaps, before.gaps, pair);
  const count = (kind: Kind, list: { sure: boolean }[]) => Math.max(most[kind], list.filter((x) => x.sure).length);
  const known = late.length <= MOST.late && bunches.length <= MOST.bunches && gaps.length <= MOST.gaps;
  return { time: made, known, late: late.slice(0, MOST.late), bunches: bunches.slice(0, MOST.bunches), gaps: gaps.slice(0, MOST.gaps), judged: [...now.judged], heard, most: { late: count("late", late), bunches: count("bunches", bunches), gaps: count("gaps", gaps) } };
}

/** What can be told now. `lasts`: seconds that a prediction can be used after Muni heard from its vehicle. */
export function told({ time, known, late, bunches, gaps, judged = [] }: Observed, now: number, lasts: number): MuniSpacing {
  const sure = <T extends Base>(list: Seen<T>[]): Told<T>[] => list.flatMap(({ sure, heard, ...rest }) => {
    const time = Math.min(...heard);
    const { line, direction, stopId } = rest, stop = namedStops(line, direction, [stopId])[0]?.name;
    return sure && now - time < lasts ? [{ ...(rest as unknown as T), time, expires: time + lasts, ...(stop && { stop }) }] : [];
  });
  return { generatedAt: now, time, expires: time === null ? null : time + lasts, known: known && time !== null && now - time < lasts, judged, late: sure(late), bunches: sure(bunches), gaps: sure(gaps) };
}
