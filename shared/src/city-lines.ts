// Project each platform onto the directed service path. A station's two
// platforms can be separated by several map units on a one-way street.
import raw from "../data/city-network.json";
const rail = raw.rail as Omit<typeof raw.rail, "stops"> & { stops: RailStop[] };
import { liveSeconds } from "./city-fresh";
import { busesAt, busesOnRuns } from "./city-bus";
import { distance, point } from "./city-places";
import { type RailStop, serves } from "./rail-stops";
import type { Arrival, Board, Place, Point, Vehicle } from "./city-planner";

type Position = { s: number; angle: number; p: Point; error: number };
/** `rare` is a stop that the run's trains go past, but for a few. Only a train predicted there calls. */
export type Call = Place & Position & { rare?: true };
export type Run = {
  line: string; mode: string; direction: number; destination: string;
  path: Point[]; lengths: number[]; calls: Call[];
};
/** `s` is where it is along the run, or -Infinity on a trip it has yet to begin. */
export type Train = { fix: Vehicle; s: number; end: number; stops?: Record<string, number> };
/** `scheduled` is from a timetable, for a Caltrain that has yet to leave. */
export type Time = { at: number; predicted: boolean; scheduled?: true };
const eastBay: Record<string, string> = { Yellow: "Antioch", Green: "Berryessa", Blue: "Dublin/Pleasanton", Red: "Richmond" };
const termini: Record<string, string[]> = {
  J: ["Balboa Park", "Embarcadero"], K: ["Balboa Park", "Embarcadero"],
  L: ["SF Zoo", "Embarcadero"], M: ["Balboa Park", "Embarcadero"],
  N: ["Ocean Beach", "4th & King"], T: ["Chinatown", "Sunnydale"],
  F: ["Castro", "Fisherman’s Wharf"], CA: ["Van Ness", "Market"],
  PM: ["Bay & Taylor", "Powell"], PH: ["Beach & Hyde", "Powell"],
  Caltrain: ["San Francisco", "San Jose"],
};

/** How many pieces of a line to pass over at once where it is nowhere near. */
const STRETCH = 16;
const boxed = new WeakMap<Point[], { x0: number; x1: number; y0: number; y1: number }[]>();
function stretches(path: Point[]) {
  let boxes = boxed.get(path);
  if (!boxes) {
    boxed.set(path, boxes = []);
    for (let i = 0; i < path.length - 1; i += STRETCH) {
      const box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
      for (const { x, y } of path.slice(i, i + STRETCH + 1)) {
        box.x0 = Math.min(box.x0, x);
        box.x1 = Math.max(box.x1, x);
        box.y0 = Math.min(box.y0, y);
        box.y1 = Math.max(box.y1, y);
      }
      boxes.push(box);
    }
  }
  return boxes;
}

/** Where on a line a point is, or nothing where the line is nowhere near. */
export function project(run: Run, q: Point, heading?: number): Position | undefined {
  let best: Position | undefined;
  const boxes = stretches(run.path);
  for (let i = 1; i < run.path.length; i++) {
    if (i % STRETCH === 1) {
      const box = boxes[(i - 1) / STRETCH]!;
      if (box.x0 - q.x > 10 || q.x - box.x1 > 10 || box.y0 - q.y > 10 || q.y - box.y1 > 10) {
        i += STRETCH - 1;
        continue;
      }
    }
    const a = run.path[i - 1]!, b = run.path[i]!;
    // Most of the line is nowhere near.
    if (Math.min(a.x, b.x) - q.x > 10 || q.x - Math.max(a.x, b.x) > 10 || Math.min(a.y, b.y) - q.y > 10 || q.y - Math.max(a.y, b.y) > 10) continue;
    const dx = b.x - a.x, dy = b.y - a.y;
    const d = Math.hypot(dx, dy);
    if (!d) continue;
    const t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / (d * d)));
    const x = a.x + dx * t, y = a.y + dy * t;
    const gap = Math.hypot(q.x - x, q.y - y);
    if (gap > 10) continue;
    const angle = (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;
    const alignment = heading === undefined ? 1 : Math.cos((heading - angle) * Math.PI / 180);
    if (alignment < 0.2) continue;
    const error = gap + 1 - alignment;
    if (error < (best?.error ?? Infinity)) best = { s: run.lengths[i - 1]! + d * t, angle, p: { x, y }, error };
  }
  return best;
}

export const runs: Run[] = [];
for (const route of rail.routes) {
  const { line, mode } = route;
  // First shape in each direction is the primary service. The artwork also
  // includes clipped fragments, short turns and moves to the yard.
  for (const direction of [0, 1]) {
    const raw = route.paths[route.directions.indexOf(direction)];
    if (!raw) continue;
    const path = raw.map(point);
    const lengths = [0];
    for (let i = 1; i < path.length; i++) lengths.push(lengths[i - 1]! + distance(path[i - 1]!, path[i]!));
    const destination = mode === "bart" ?
      (direction === 0 ? eastBay[line]! : line === "Yellow" ? "SFO" : line === "Red" ? "Millbrae" : "Daly City")
      : termini[line]![direction]!;
    const run: Run = { line, mode, direction, destination, path, lengths, calls: [] };
    const stops = new Map<string, Call>();
    for (const stop of rail.stops) {
      if (stop.name === "Bayshore" || !stop.lines.includes(line) || (stop.oneWay?.[line] ?? direction) !== direction) continue;
      const at = project(run, stop);
      if (!at || at.error > 5 || at.error >= (stops.get(stop.name)?.error ?? Infinity)) continue;
      stops.set(stop.name, { ...at, name: stop.name, detail: mode, x: stop.x, y: stop.y, ...(!serves(stop, line, direction) && { rare: true }) });
    }
    // The M unloads on San Jose south of the BART entrance. Keep the
    // actual end of the line for the walk to a connecting service.
    if (line === "M" && direction === 0 && !stops.has("Balboa Park")) {
      const terminal = path[path.length - 1]!;
      stops.set("Balboa Park", { ...project(run, terminal)!, ...terminal, name: "Balboa Park", detail: mode });
    }
    run.calls = [...stops.values()].sort((a, b) => a.s - b.s);
    runs.push(run);
  }
}

/** Whether a train calls there, unless it has left it behind. */
export const callsAt = ({ stops }: Pick<Train, "stops">, { rare, name }: Call) => !rare || stops?.[name] !== undefined;

/** How many stops a ride has, its last one included. Without a train, the line's usual ones. */
export const stopsOn = (run: Run, start: number, end: number, train: Pick<Train, "stops"> = {}) =>
  run.calls.slice(start + 1, end + 1).filter(c => callsAt(train, c)).length;

/** Map units, about two blocks. */
const NEXT_CORNER = 20;
/**
 * Where a run calls at a stop, by its name, or -1. A trip planned by an older app can name a stop that the run's
 * trains go past. Theirs is at the next corner then.
 */
export function callNamed({ line, calls }: Run, name: string): number {
  const own = calls.findIndex(c => c.name === name);
  if (own >= 0) return own;
  let best = -1, least = NEXT_CORNER;
  for (const stop of rail.stops) {
    if (stop.name !== name || !stop.lines.includes(line)) continue;
    calls.forEach((call, i) => {
      const gap = distance(stop, call);
      if (gap < least) [best, least] = [i, gap];
    });
  }
  return best;
}

// For a train without predictions, and between stops on a trip: minutes from along-track distance
// and intermediate dwell, never advertised as scheduled departures.
export function duration(run: Run, a: number, b: number, stops: number): number {
  const speed = run.mode === "bart" || run.mode === "train" ? 65 :
    run.mode === "metro" ? 25 : run.mode === "cable" ? 10 : 15;
  return Math.max(0, b - a) / speed + Math.max(0, stops - 1) * 0.4;
}

const cleaned = new Map<string, string>();
function clean(name: string) {
  let plain = cleaned.get(name);
  if (plain === undefined) cleaned.set(name, plain = name.toLowerCase().replace(/station|[^a-z0-9]/g, ""));
  return plain;
}
// A stopped train can report a reversed bearing. Match the scheduled
// terminus first, retaining heading-based matching for unknown short turns.
export function metroDirection(fix: Vehicle) {
  if (!fix.destination) return;
  const name = clean(fix.destination.split(/ via /i)[0]!);
  if (fix.line === "N" && name === "caltrainballpark") return 1;
  return runs.find(r => r.mode === "metro" && r.line === fix.line && clean(r.destination) === name)?.direction;
}

/** Map units, about 100 m: past this a train has left the platform. */
const PLATFORM = 8;
/** Map units, about 300 m: the length of the platforms at 4th & King, where Caltrain waits to leave. */
const TERMINAL = 25;
/** Seconds: no train starts its trip this far ahead of its prediction. */
const EARLY = 300;

/**
 * Whether a train has yet to begin the trip it reports. Muni's take their next trip while still
 * finishing the last or turning round, so their position is ahead of where the trip starts. One that
 * points along the trip well past its first stop has left a little early.
 */
function waiting(run: Run, { stops, time, angle, idle }: Vehicle, at: Position) {
  // Caltrain sends no predictions. One still at the platforms where its run starts has yet to leave,
  // often by half an hour. One caught pulling out counts as waiting too, until its next report.
  if (run.mode === "train") return run.calls[0]!.s < 1 && at.s < TERMINAL;
  if (!stops) return false;
  let first: Call | undefined;
  for (const c of run.calls) if (stops[c.name]! < (first ? stops[first.name]! : Infinity)) first = c;
  if (!first || stops[first.name]! <= time) return false;
  const past = at.s - first.s, aligned = !idle && Math.cos((angle - at.angle) * Math.PI / 180) > 0.2;
  if (aligned && past > PLATFORM && stops[first.name]! - time < EARLY) return false;
  // Predictions can be minutes older than the position, which may be just past a stop on the way.
  return past > (first === run.calls[0] ? 0.35 : 50);
}

/**
 * How far along the run the train goes. A sign that names a stop or the line's own terminus says so.
 * Any other sign is a short trip, which ends at its last prediction. Agencies leave out some
 * termini, so a trip predicted to the stop before the run's last one goes on to it.
 */
function endOf(run: Run, destination = "", stops?: Record<string, number>) {
  const sign = clean(destination);
  const named = run.calls.find(c => clean(c.name) === sign);
  if (named) return named.s;
  if (!stops || run.mode === "bart" || sign === clean(run.destination)) return Infinity;
  const last = run.calls.reduce((last, c, i) => stops[c.name] === undefined ? last : i, -1);
  return last < 0 || last >= run.calls.length - 2 ? Infinity : run.calls[last]!.s;
}

/**
 * Whether a train goes on past the last stop drawn here, so that riders can board it there. BART and
 * southbound Caltrain leave the map. Some L and N trains carry on along the T, under a sign that
 * names neither the line's own terminus nor a stop on it.
 */
export function goesOn(run: Run, { fix, end, stops }: Train) {
  const last = run.calls.at(-1)!;
  if (end <= last.s + 0.35) return false;
  if (run.mode === "bart") return true;
  if (run.mode === "train") return run.direction === 1;
  // Without a sign from the agency the server gives only a compass direction, which says nothing here.
  const signed = fix.destination && !/^(North|South|East|West)bound$/.test(fix.destination);
  return run.mode === "metro" && !!signed && stops?.[last.name] !== undefined && metroDirection(fix) === undefined;
}

/** Whether a position is recent enough to estimate from. */
export function fresh({ line, time }: Pick<Vehicle, "line" | "time">, now: number) {
  const age = now - time;
  return age >= -30 && age < liveSeconds(line);
}

const onRails = new Set(runs.map(r => r.line));

/** `upcoming` adds each vehicle's next trip, for lists of who is coming. */
export function vehiclesOnLines(vehicles: Vehicle[], now: number, upcoming = false) {
  const result = new Map<Run, Train[]>();
  const add = (run: Run, train: Train) => {
    if (!result.has(run)) result.set(run, []);
    result.get(run)!.push(train);
  };
  for (const fix of vehicles) {
    const { next } = fix;
    // Most are buses.
    if ((!next && !onRails.has(fix.line)) || !fresh(fix, now) || !Number.isFinite(fix.angle)) continue;
    const after = upcoming && next && runs.find(r => r.line === next.line && r.direction === next.direction);
    if (after) {
      const { line, destination, stops } = next;
      add(after, { fix: { ...fix, line, destination }, s: -Infinity, end: endOf(after, destination, stops), stops });
    }
    // Predictions belong to a trip, so its direction is known however the vehicle points. Caltrain
    // has none, but its trip's direction holds too, and a parked train's heading may not.
    const direction = metroDirection(fix) ?? (fix.stops || fix.line === "Caltrain" ? fix.direction : undefined);
    let match: { run: Run; at: Position } | undefined;
    for (const run of runs) {
      if (run.line !== fix.line || (direction !== undefined && run.direction !== direction)) continue;
      const at = project(run, fix, direction === undefined ? fix.angle : undefined);
      if (at && at.error < (match?.at.error ?? 4)) match = { run, at };
    }
    if (!match) {
      // Turning round off the drawn track, a train still has its trip's predictions.
      const run = fix.stops && runs.find(r => r.line === fix.line && r.direction === direction);
      if (run) add(run, { fix, s: -Infinity, end: endOf(run, fix.destination, fix.stops), stops: fix.stops });
      continue;
    }
    const { run, at } = match;
    add(run, { fix, s: waiting(run, fix, at) ? -Infinity : at.s, end: endOf(run, fix.destination, fix.stops), stops: fix.stops });
  }
  return result;
}

// Predictions by the distance along the run, for the stops the train has not reached.
function predictions(run: Run, { fix, s, stops }: Train) {
  const out: { s: number; at: number }[] = [];
  if (!stops) return out;
  for (const call of run.calls) {
    const at = stops[call.name];
    // One already due when the train was last seen short of the stop is out of date.
    if (at === undefined || call.s < s - 0.35 || (s > -Infinity && at < fix.time - 30)) continue;
    if (at >= (out[out.length - 1]?.at ?? -Infinity)) out.push({ s: call.s, at });
  }
  return out;
}

/**
 * When a train reaches a stop, or null once it has left or if it doesn't go there. The agency's
 * prediction where there is one. Agencies skip some stops, so one between two known times is placed
 * by its distance from them. Past the last prediction the time comes from the line's usual speed,
 * as it does for the whole run of a train with none.
 */
export function arrivesAt(run: Run, train: Train, call: Call, now: number): Time | null {
  // A search for trips asks for the same time over and over.
  let saved = asked.get(train);
  if (saved?.run !== run || saved.now !== now) asked.set(train, saved = { run, now, known: predictions(run, train), times: new Map() });
  let time = saved.times.get(call);
  if (time === undefined) saved.times.set(call, time = reckon(run, train, call, now, saved.known));
  return time;
}
const asked = new WeakMap<Train, { run: Run; now: number; known: { s: number; at: number }[]; times: Map<Call, Time | null> }>();

function reckon(run: Run, train: Train, call: Call, now: number, known: { s: number; at: number }[]): Time | null {
  if (train.s > call.s + 0.35 || train.end < call.s || !callsAt(train, call)) return null;
  const next = known.find(k => k.s >= call.s);
  let time: Time;
  if (next?.s === call.s) time = { at: next.at, predicted: true };
  else {
    const last = known.filter(k => k.s < call.s).pop();
    const from = last ?? (train.s > -Infinity ? { s: train.s, at: train.fix.time } : undefined);
    if (!from) return null;
    if (next) time = { at: from.at + (next.at - from.at) * Math.max(0, call.s - from.s) / (next.s - from.s), predicted: true };
    else {
      const count = run.calls.filter(c => c.s > from.s && c.s <= call.s && callsAt(train, c)).length;
      time = { at: from.at + duration(run, from.s, call.s, count) * 60, predicted: false };
    }
  }
  // Allow a short dwell at the platform, but never hold a missed
  // departure at "now" for the full lifetime of a stale fix.
  return time.at - now < -30 ? null : time;
}

/**
 * What a board or a card says: `arrivesAt`, or the timetable's time for a train that has yet to leave.
 * Trips leave the timetable out. They follow a train, and it can't say that one is late.
 */
export function listedAt(run: Run, train: Train, call: Call, now: number): Time | null {
  const time = arrivesAt(run, train, call, now);
  if (time || run.mode !== "train" || train.s > -Infinity) return time;
  const at = train.fix.timetable?.[call.name];
  return at === undefined || at - now < -30 ? null : { at, predicted: false, scheduled: true };
}

/** Whole minutes to a time: rounded down for a prediction or a timetable, as Market Street does, so nobody is told to come late. */
export function minutesTo({ at, predicted, scheduled }: Time, now: number): number {
  const minutes = (at - now) / 60;
  return Math.max(0, predicted || scheduled ? Math.floor(minutes) : Math.round(minutes));
}

export function eta(run: Run, train: Train, call: Call, now: number): number | null {
  const time = arrivesAt(run, train, call, now);
  return time && minutesTo(time, now);
}

export function forward(run: Run) {
  return run.mode === "bart" || run.mode === "train" || run.line === "T" ? run.direction === 0 : run.direction === 1;
}

/** Seconds ahead that a board looks, as Market Street's does. */
export const HORIZON = 3600;

export function board(stop: Point & {name: string}, vehicles: Vehicle[], now: number, excludedModes: readonly string[] = []): Board {
  const serving = runs.flatMap(run => {
    if (excludedModes.includes(run.mode)) return [];
    const call = run.calls.find(c => c.name === stop.name && distance(stop, c) <= 20);
    return call ? [{ run, call }] : [];
  });
  const first = serving.find(s => s.run.line === "M") ?? serving.find(s => s.run.mode === "metro") ?? serving[0];
  const buses = excludedModes.includes("bus") ? [] : busesAt(stop);
  if (!first) return busBoard(buses, vehicles, now);
  const { run, call } = first;
  const angle = forward(run) ? call.angle : (call.angle + 180) % 360;
  const names = run.mode === "bart" ? ["East Bay", "Daly City"] :
    run.mode === "train" ? ["Northbound", "Southbound"] :
    stop.name === "Church" ? ["Downtown", "Outbound"] :
    ["Castro", "Forest Hill"].includes(stop.name) ? ["Downtown", "West Portal"] :
    // Buses at the T's stops go elsewhere.
    run.line === "T" && !buses.length ? ["Chinatown", "Sunnydale"] : ["Inbound", "Outbound"];
  const directions = names.map((name, i) => ({ name, angle: (angle + i * 180) % 360 }));
  const byRun = vehiclesOnLines(vehicles, now, true);
  const arrivals: Arrival[] = [];
  for (const { run, call } of serving) {
    for (const train of byRun.get(run) ?? []) {
      const time = listedAt(run, train, call, now);
      if (!time || time.at - now > HORIZON) continue;
      const { id, destination, line } = train.fix;
      arrivals.push({ id, line, mode: run.mode, destination: destination || run.destination, minutes: minutesTo(time, now), direction: forward(run) ? 0 : 1, ...time });
    }
  }
  return { directions, arrivals: [...arrivals, ...busArrivals(buses, vehicles, now)].sort((a, b) => a.at - b.at) };
}

type BusStop = ReturnType<typeof busesAt>[number];

function busArrivals(stops: BusStop[], vehicles: Vehicle[], now: number): Arrival[] {
  if (!stops.length) return [];
  const byRun = busesOnRuns(vehicles.filter(v => stops.some(s => s.run.line === v.line)), now);
  return stops.flatMap(({ run, call }) => (byRun.get(run) ?? []).flatMap(({ fix, destination, times }) => {
    const time = times.get(call.index);
    // As for trains, inbound comes first.
    return time && time.at - now <= HORIZON ? [{
      id: fix.id, line: run.line, mode: "bus", destination, minutes: minutesTo(time, now), direction: 1 - run.direction, ...time,
    }] : [];
  }));
}

/** A corner where only buses call. Both ways are offered when both call there. */
function busBoard(stops: BusStop[], vehicles: Vehicle[], now: number): Board {
  const ways = [1, 0].map(direction => stops.find(s => s.run.direction === direction)?.call);
  const directions = ways.every(Boolean) ? ["Inbound", "Outbound"].map((name, i) => ({ name, angle: ways[i]!.angle })) : [];
  return { directions, arrivals: busArrivals(stops, vehicles, now).sort((a, b) => a.at - b.at) };
}
