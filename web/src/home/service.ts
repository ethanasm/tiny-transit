// What the agencies say about service: notices, trips that won't run, elevators. The answer is PublicService in
// worker/src/public-data.ts. All of it is public, so the free map can use it too.
import { type BusTimes, type StopTime, stopsKey, unpackTimes } from "@tms/shared/city-bus-times";
import type { CalledOff, Leg, Point, Vehicle } from "@tms/shared/city-planner";
import type { BusRoute, Network } from "../map/sf";
import { busCalls, wayBetween } from "./routes";
import { HERE, feedOf } from "./times";

export interface Notice {
  id: string;
  header: string;
  description?: string;
  url?: string;
  about: { line?: string; direction?: number; stopId?: string; stop?: string }[];
}
interface Notices { time?: number | null; known: boolean; items: Notice[] }
interface Run { tripId: string; line: string; direction: number | null; serviceDay: string }
export interface Elevators { time?: number | null; known: boolean; text: string; stations: string[] }
export interface Service {
  generatedAt: number;
  notices: { muni: Notices; bart: Notices };
  elevators: Elevators;
  /** Muni's. With `known` false there may be others, and even with it true Muni leaves some trips out without a word. */
  trips?: {
    time?: number | null; known?: boolean;
    cancelled?: (Run & { stops?: Record<string, number>; due?: BusTimes; branch?: StopTime[] })[];
    skipping?: (Run & { vehicle?: string; stops: { stop?: string; index?: number; at?: number }[] })[];
  };
  trains?: { time: number | null; known: boolean; cancelled: { station: string; sign: string; line: string; direction: 0 | 1 | null; time: number }[] };
}
type Named = Point & { name: string };
/** When a cancelled bus was due at each of its stops, by their places in the line's list. Undefined when nothing says. */
function dueAt({ due, branch = [] }: { due?: BusTimes; branch?: StopTime[] }, stops: BusRoute["stops"]): StopTime[] | undefined {
  const main = due && stops && unpackTimes(stopsKey(stops), due);
  // Those off the usual way go by the same list, so they count only when it is ours.
  if (!stops || (due && !main) || !(main?.length || branch.length)) return;
  return [...(main ?? []), ...branch.filter(({ index }) => stops[index]?.variant)].sort((a, b) => a.at - b.at);
}

// ---------- trips that won't come ----------
/**
 * For the free map. A trip that is called off is told by when it was due, which is a departure time, so it isn't told at
 * all. Its line stays on record as one with more to say, and nothing calls it clear.
 */
export function withoutTimes({ trips, trains, ...service }: Service): Service {
  const held = [...(trips?.cancelled ?? []), ...(trips?.skipping ?? [])];
  return {
    ...service,
    ...(trips && { trips: { ...trips, cancelled: held.map(({ tripId, line, direction, serviceDay }) => ({ tripId, line, direction, serviceDay })), skipping: [] } }),
    ...(trains && { trains: { ...trains, known: trains.known && !trains.cancelled.length, cancelled: [] } }),
  };
}

/** A departure from a stop that an agency has called off. */
export interface Change {
  id: string;
  agency: "Muni" | "BART";
  line: string;
  /** The route's: see routeDirection. */
  direction: number | null;
  /** When it was due here, in Unix seconds. */
  at: number;
  /** It runs, but not to this stop. */
  skips: boolean;
  /** Where it goes, if that is known. */
  toward?: string;
  /** When the agency said so. */
  time?: number;
  stop: string;
}
/** Seconds past its time that a trip is still told of, and seconds ahead from which it is. */
const PAST = 120, AHEAD = 3600;
const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) <= HERE;

/** BART's code for a stop on the map. */
export const stationOf = (network: Network, stop: Named): string | undefined =>
  network.stops.find((s) => s.bart && s.name === stop.name && near(s, stop))?.bart;

/** Seconds after which an answer no longer says that all is well. What it says is wrong still holds. */
const LASTS = 300;
/** The server's last answer as it counts now: once it is old, whatever it doesn't say is unknown. */
export function current(service: Service | undefined, now: number): Service | undefined {
  if (!service || now - service.generatedAt < LASTS) return service;
  const { notices: { muni, bart }, elevators } = service;
  return { ...service, notices: { muni: { ...muni, known: false }, bart: { ...bart, known: false } }, elevators: { ...elevators, known: false } };
}

/** What is called off at a stop in the next hour, soonest first. */
export function changesAt(service: Service | undefined, stop: Named, network: Network, buses: readonly BusRoute[], now: number): Change[] {
  const { trips, trains } = service ?? {}, code = stationOf(network, stop), out: Omit<Change, "stop">[] = [];
  const told = (time: number | null | undefined) => (time ? { time } : {});
  const routes = new Map(buses.map((b) => [b.line, b]));
  const calls = (line: string, index: number | undefined) => {
    const call = index === undefined ? undefined : routes.get(line)?.stops?.[index];
    return call?.name === stop.name && near(call, stop);
  };
  for (const { tripId, serviceDay, line, direction, stops, ...c } of trips?.cancelled ?? []) {
    const own = routes.get(line)?.stops, placed = dueAt(c, own);
    const at = placed ? placed.find((p) => calls(line, p.index))?.at : stops && Object.hasOwn(stops, stop.name) ? stops[stop.name] : undefined;
    const toward = placed ? own![placed.at(-1)!.index]?.name : stops && Object.entries(stops).reduce((a, b) => (b[1] > a[1] ? b : a), ["", 0])[0];
    if (at !== undefined) out.push({ id: `${tripId}:${serviceDay}`, agency: "Muni", line, direction, at, skips: false, ...(toward && toward !== stop.name && { toward }), ...told(trips!.time) });
  }
  for (const { tripId, serviceDay, line, direction, stops } of trips?.skipping ?? []) {
    const here = stops.find((s) => s.at !== undefined && (s.index === undefined ? s.stop === stop.name : calls(line, s.index)));
    const last = direction === null ? undefined : busCalls(routes.get(line), direction).at(-1)?.name;
    // At the end of the line there is nothing that it goes on to.
    if (here) out.push({ id: `${tripId}:${serviceDay}:skips`, agency: "Muni", line, direction, at: here.at!, skips: true, ...(last && last !== stop.name && { toward: last }), ...told(trips!.time) });
  }
  for (const { station, sign, line, direction, time } of trains?.cancelled ?? []) {
    if (code && station === code) out.push({ id: `bart:${line}:${sign}:${time}`, agency: "BART", line, direction, at: time, skips: false, ...(sign && { toward: sign }), ...told(trains!.time) });
  }
  return out.map((c) => ({ ...c, stop: stop.name })).filter((c) => c.at > now - PAST && c.at < now + AHEAD).sort((a, b) => a.at - b.at);
}

/** Whether it is the stop of that name nearest to the rider's, as the two sides of a street can have one name. */
function isNearest(call: Named, name: string, p: Point, stops: readonly Named[] | undefined): boolean {
  const far = (s: Point) => Math.hypot(s.x - p.x, s.y - p.y), gap = far(call);
  return call.name === name && !stops?.some((s) => s.name === name && far(s) < gap);
}

/** Seconds between a train's time in BART's two feeds, one of which has whole minutes. The worker's APART. */
const SAME_TRAIN = 90;
/** Seconds between two times of one trip that are both from Muni's timetable. */
const SAME_TRIP = 60;
/** Seconds that a live bus can be off its timetable and still be the one that skips a stop. Its next trip there is later than that. */
const SAME_LAP = 1200;
/** What an agency says of one ride: that it won't run, or not to one of the rider's stops, or by a recent and whole answer nothing of the kind. */
export type Said = "off" | { skips: string[] } | "runs" | undefined;
/**
 * Muni says which trips it has called off but not which vehicle each was for. So that is told only of a ride from the
 * timetable, by its time: a bus that is on the map runs whatever else doesn't. Which bus skips a stop it does say.
 */
export function saidOf(service: Service | undefined, { line, from, to, path, destination, startAt, endAt, vehicleId, scheduled }: Leg, network: Network, buses: readonly BusRoute[], now: number): Said {
  const feed = feedOf(line), { trips, trains } = service ?? {}, at = path[0];
  if (!service || !at || startAt === undefined) return;
  let off: boolean | undefined, all: boolean | undefined;
  if (feed === "bart" && vehicleId) {
    const way = wayBetween(network, { line, path });
    off = changesAt(service, { name: from, x: at.x, y: at.y }, network, buses, now).some((c) => c.line === line && Math.abs(c.at - startAt) <= SAME_TRAIN &&
      (c.direction === null ? c.toward === destination : c.direction === way));
    all = trains?.known;
  } else if (feed === "muni" && (vehicleId || scheduled)) {
    const stops = buses.find((b) => b.line === line)?.stops;
    const isAt = (call: Named, name: string, p: Point) => isNearest(call, name, p, stops);
    const ends = [{ name: from, at: startAt, p: at }, { name: to, at: endAt, p: path.at(-1)! }];
    const skips = new Set<string>(), way = stops ? undefined : wayBetween(network, { line, path });
    let unsure = false;
    for (const s of trips?.skipping ?? []) {
      if (s.line !== line || (vehicleId && s.vehicle && s.vehicle !== vehicleId)) continue;
      if (!stops && way === undefined) {
        // A bus whose line's stops haven't loaded: it may skip the rider's, so this is no word that it doesn't.
        unsure = true;
        continue;
      }
      // A train's two platforms have one name, so there only its way tells them apart.
      if (!stops && s.direction !== null && s.direction !== way) continue;
      for (const stop of s.stops) for (const e of ends) {
        const call = stop.index === undefined ? undefined : stops?.[stop.index];
        if (call ? !isAt(call, e.name, e.p) : stop.stop !== e.name) continue;
        const off = stop.at === undefined || e.at === undefined ? NaN : Math.abs(stop.at - e.at);
        // It may still be theirs when it lacks something, or when a live one is this far from its timetable.
        if (stops ? call : s.direction !== null) {
          if (off <= (vehicleId ? SAME_LAP : SAME_TRIP) && (!vehicleId || s.vehicle)) {
            skips.add(e.name);
            continue;
          }
          if (!(vehicleId && s.vehicle) && off > (vehicleId ? SAME_LAP : SAME_TRIP)) continue;
        }
        unsure = true;
      }
    }
    if (skips.size) return { skips: [...skips] };
    const own = vehicleId ? [] : trips?.cancelled?.filter((c) => c.line === line) ?? [];
    off = own.some((c) => {
      // Where it was to call and when tell it from the other way's, whose stops can have the same names across the street.
      const calls = stops && (c.due || c.branch) ? (dueAt(c, stops) ?? []).map(({ index, at }) => ({ ...stops[index]!, at })) : Object.entries(c.stops ?? {}).map(([name, at]) => ({ name, at, x: NaN, y: NaN }));
      return calls.some((a) => Math.abs(a.at - startAt) <= SAME_TRIP && isAt(a, from, at) && calls.some((b) => b.at > a.at && isAt(b, to, path.at(-1)!)));
    });
    all = trips?.known && !unsure && !own.some((c) => c.due || c.branch ? !dueAt(c, stops) : !c.stops);
  }
  return off ? "off" : all && now - service.generatedAt < LASTS ? "runs" : undefined;
}

/** When a live bus will be where the rider gets on, by its own times. Muni has none for stops off the usual way, so there it is what the trip had last. */
export function busDue({ line, from, path, vehicleId, startAt }: Leg, vehicles: readonly Pick<Vehicle, "id" | "due" | "later">[], buses: readonly BusRoute[]): number | undefined {
  const stops = buses.find((b) => b.line === line)?.stops, bus = vehicles.find((v) => v.id === vehicleId), at = path[0];
  if (!stops || !bus || !at || startAt === undefined) return;
  const here = (s: Named) => isNearest(s, from, at, stops);
  if (stops.find(here)?.variant) return startAt;
  // It may still be on the trip before the rider's.
  const times = [bus.due, bus.later?.due].flatMap((due) => due && unpackTimes(stopsKey(stops), due)?.find(({ index }) => here(stops[index]!))?.at || []);
  return times.sort((a, b) => Math.abs(a - startAt) - Math.abs(b - startAt))[0];
}

/** Seconds after which what was called off may be back. */
const HOLDS = 600;
/** What the trip search has to leave out. A cancelled bus isn't here, as the search has those with the vehicles. */
export function calledOff(service: Service | undefined, network: Network, now: number): CalledOff[] {
  const { trips, trains } = service ?? {}, holds = (time: number | null | undefined) => !!time && now - time < HOLDS;
  return [
    ...(holds(trips?.time) ? trips!.cancelled ?? [] : []).flatMap(({ line, direction, stops }) => stops ? [{ line, direction, whole: true, calls: Object.entries(stops).map(([name, at]) => ({ name, at })) }] : []),
    ...(holds(trips?.time) ? trips!.skipping ?? [] : []).map(({ line, direction, vehicle, stops }) =>
      ({ line, direction, whole: false, calls: stops.flatMap(({ stop, at }) => stop !== undefined && at !== undefined ? [{ name: stop, at }] : []), ...(vehicle && { vehicle }) })),
    ...(holds(trains?.time) ? trains!.cancelled : []).flatMap(({ station, line, direction, time }) => {
      const name = network.stops.find((s) => s.bart === station)?.name;
      return name ? [{ line, direction, whole: true, calls: [{ name, at: time }] }] : [];
    }),
  ];
}

// ---------- elevators ----------
/** `last` is when BART last said that it was out. "Clear" is only ever BART's word, never a guess. */
export type Lift = { is: "out"; where: string } | { is: "clear" } | { is: "unknown"; last?: number; silent: boolean };
/**
 * A station's elevators. BART sends one text for all of them, such as "There is 1 elevator out of service at this
 * time: MCAR: Station - Richmond/Bay Point". A station that it doesn't name is clear only if all that it counts were read.
 */
export function liftAt({ known, text, stations, time }: Elevators, code: string): Lift {
  const named = [...text.matchAll(/\b([A-Z0-9]{4}):\s*([^;\n]+)/g)];
  const own = stations.includes(code) ? named.filter((m) => m[1] === code).map((m) => m[2]!.trim()) : undefined;
  if (own) return known ? { is: "out", where: own.join(", ") } : { is: "unknown", silent: true, ...(time && { last: time }) };
  const count = /\b(\d+) elevators?\b/i.exec(text)?.[1];
  const sure = named.length ? Number(count) === named.length : /(^|[.:] *)all elevators are (in service|working|operational)/i.test(text);
  return known && sure ? { is: "clear" } : { is: "unknown", silent: !known };
}

// ---------- all of it ----------
export interface Summary {
  notices: Notice[];
  /** By BART's code. */
  lifts: Map<string, Lift>;
  changes: readonly Change[];
  /** Without it, nothing here doesn't mean that all is well. */
  known: boolean;
}

/** Without a line it is about a kind of service or a place, so it may be about these too. */
const concerns = ({ about }: Notice, lines: ReadonlySet<string>) =>
  !about.length || about.some(({ line }) => line === undefined || lines.has(line));
/**
 * Whether it is about this line this way here, and not only about another stop of it. The two sides of a street have one
 * name, so one about a stop that doesn't say which way is only "maybe" about this one.
 */
export function aboutRow({ about }: Notice, line: string, direction: number, stop: string): boolean | "maybe" {
  const own = about.filter((a) => a.line === line && (a.direction === undefined || a.direction === direction) && (a.stopId === undefined || a.stop === stop));
  return own.some((a) => a.stopId === undefined || a.direction !== undefined) || (own.length ? "maybe" : false);
}

/** The stops that it is about, if it is for some alone. */
export function stopsOf({ about }: Notice): string | undefined {
  const [first, second, ...rest] = new Set(about.map((a) => a.stop));
  if (!first || about.some((a) => !a.stop)) return;
  return rest.length ? `${first} and ${rest.length + 1} more stops` : second ? `${first} and ${second}` : first;
}
/** Map units: as far from it as a stop's board takes platforms with its name. */
const PLATFORMS = 20;
/** The lines that call at a stop by the map, also when none is coming. */
export const linesAt = (stop: Named, network: Network, buses: readonly BusRoute[]): string[] => [...new Set([
  ...network.stops.filter((s) => s.name === stop.name && Math.hypot(s.x - stop.x, s.y - stop.y) <= PLATFORMS).flatMap((s) => s.lines),
  // Nothing tells us of other agencies' buses.
  ...buses.filter((b) => !b.line.includes(":") && b.stops?.some((s) => !s.variant && s.name === stop.name && near(s, stop))).map((b) => b.line),
])];
/**
 * Whether an agency has told all that it knows for these lines: its notices, and which trips it has called off. A Muni
 * trip that is called off without a time may be about to leave, or one from tonight.
 */
export function toldAll({ notices, trips, trains }: Service, agency: "muni" | "bart", lines: ReadonlySet<string>): boolean {
  if (!notices[agency].known) return false;
  if (agency === "bart") return trains?.known !== false;
  return trips?.known !== false && !trips?.cancelled?.some((c) => lines.has(c.line) && !c.stops && !c.due && !c.branch);
}

/** What is known for these lines and BART stations. It is only clear when every agency that they belong to has said so. */
export function summary(service: Service | undefined, lines: ReadonlySet<string>, stations: readonly string[] = [], changes: readonly Change[] = []): Summary {
  const feeds = new Set([...lines].map(feedOf));
  if (!service) return { notices: [], lifts: new Map(), changes, known: false };
  const { notices: { muni, bart }, elevators } = service;
  // Without a line there are still those about no line, or about all.
  if (!feeds.size) return { notices: [...muni.items, ...bart.items].filter((n) => concerns(n, lines)), lifts: new Map(), changes, known: false };
  // Nothing tells us of Caltrain's.
  let known = !feeds.has("caltrain");
  const notices: Notice[] = [];
  if (feeds.has("muni")) {
    notices.push(...muni.items.filter((n) => concerns(n, lines)));
    known &&= toldAll(service, "muni", lines);
  }
  if (feeds.has("bart")) {
    notices.push(...bart.items);
    known &&= toldAll(service, "bart", lines);
  }
  const lifts = new Map(stations.map((code) => [code, liftAt(elevators, code)]));
  return { notices, lifts, changes, known: known && [...lifts.values()].every((l) => l.is !== "unknown") };
}

export const countOf = (s: Summary) => s.notices.length + s.changes.length + [...s.lifts.values()].filter((l) => l.is === "out").length;
export function summaryText(s: Summary): string {
  const count = countOf(s);
  if (count) return `${count} active notice${count === 1 ? "" : "s"}`;
  return s.known ? "No active notices" : "Notices unavailable";
}
