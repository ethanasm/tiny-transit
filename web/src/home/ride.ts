// A trip that the rider has started: where they are along it, what to do next, and keeping it on this device.
// Pure, no DOM; ride-screen.ts shows it. Trains leave with the rider by the clock, as on a locked iPhone, and the
// rest of the steps are the rider's to press.
import type { CityPlanner } from "../data/city";
import type { Leg, Place, Trip, Vehicle } from "@tms/shared/city-planner";
import { ahead, boarded, slipped } from "@tms/shared/city-progress";
import type { BusRoute, Fix } from "../map/sf";
import type { Ride } from "../data/ride-link";
import { ACTIVE_TRIP_KEY, isAway } from "../ui/account-key";
import { isLive } from "../ui/format";
import type { KeyValue } from "../ui/places";
import { nextRide, onNext, rideOf } from "../ui/sf-guide";
import type { Said } from "./service";
import { clockAndHalf } from "./times";

/** Where a trip was planned from and to. `after` is when the rider wanted to leave, in Unix seconds, if not at once. */
export interface Ask { from: Place; to: Place; after?: number }

export interface Active {
  /** Tells this trip from the next, in every tab. */
  id: string;
  ask: Ask;
  /** With the vehicles that the rider has agreed to. Only they change them. */
  trip: Trip;
  /** The leg that the rider is on, which is past the last one when they are off it with nowhere left to walk. */
  step: number;
  /** They said that they are on board, so no late report takes them off again. */
  on: boolean;
  /** The rides that an agency has called off. Kept, as an answer that is late or leaves one out doesn't bring it back. */
  off?: Off[];
}
/** One ride of a trip that won't run, or that skips a stop of the rider's, and when it was due. `riding` is for one that the rider was on already when it was heard to skip where they get off. */
interface Off { step: number; vehicleId: string; at: number; skips?: string; riding?: true }

/** Another vehicle for one of the rides, and the trip as it would be then. `missed` is only for what the agency's own times show, and `off` for what it has called off. */
export interface Change {
  /** The leg whose vehicle would be another. */
  step: number;
  /** When the rider can be at a connection's stop. */
  arrive?: number;
  why: "missed" | "unsure" | "off";
  trip?: Trip;
}
/** What the rider may want to change: their own ride, which may have gone without them, and the connection after it. */
export interface Changes { own?: Change; connection?: Change }

/** What is known by now. */
export interface Known {
  vehicles: Vehicle[];
  now: number;
  /** Whether the reports of a line are recent. */
  fresh: (line: string) => boolean;
  /** Where the rider is, if that is known. */
  here?: Place;
  /** What the agency says of a ride. */
  said?: (ride: Leg) => Said;
  /** When a live bus is at the stop where a ride on it starts, by its own times. */
  due?: (ride: Leg) => number | undefined;
}

type Follow = CityPlanner["follow"];
/** No use to the rider: it won't run, or not to where they get on or off. */
const isOff = (said: Said) => said === "off" || typeof said === "object";

export const begin = (trip: Trip, ask: Ask): Active => ({ id: crypto.randomUUID(), ask, trip, step: 0, on: false });

/** The ride that the rider is on, waits for or walks to. None once they are off the last. */
export const currentRide = ({ trip, step }: Pick<Active, "trip" | "step">) => step < trip.legs.length ? rideOf(trip, step) : undefined;
const indexOf = ({ trip, step }: Active) => trip.legs[step]?.kind === "ride" ? step : step + 1;
/** How leg `i` is called off, unless the rider says that they are on it. */
export const offAt = ({ trip, step, on, off }: Active, i: number): Off | undefined => {
  const leg = trip.legs[i];
  return leg && !(on && i === step) ? off?.find((o) => !o.riding && o.step === i && o.vehicleId === leg.vehicleId && (!!leg.vehicleId || Math.abs(o.at - (leg.startAt ?? Infinity)) <= 60)) : undefined;
};
/** The clock takes nobody along on a ride that doesn't come. */
export const aboard = (a: Active, now: number) => a.trip.legs[a.step]?.kind === "ride" && (a.on || (!offAt(a, a.step) && boarded(a.trip, a.step, now)));
/** Where the rider means to get off, when the one that they are on skips it. It is too late for another. */
export const skipsExit = (a: Active, now: number): string | undefined => aboard(a, now) ? a.off?.find((o) => o.riding && o.step === a.step && o.vehicleId === a.trip.legs[a.step]!.vehicleId)?.skips : undefined;

/** Minutes of a walk that are as good as being there. */
const THERE = 1;
/** Seconds after a ride was due to leave for which the rider may still be standing there. */
const LEFT_BEHIND = 600;
/** Seconds to change between two rides, at least. */
const CHANGE = 180;
/** Seconds between the timetable and the live bus that it turns out to be, as the planner has it. */
const SAME = 300;
/** The planner leaves out which of the later ones are from the timetable: those without a vehicle. */
const timetabled = (l: Leg): Leg => l.mode !== "bus" || l.startAt === undefined ? l : { ...l, scheduled: l.vehicleId ? undefined : true };
/** Whether a ride is still on the vehicle that the rider agreed to. One that nobody knew has none to keep to. */
function keeps(was: Leg, is: Leg): boolean {
  if (was.vehicleId) return is.vehicleId === was.vehicleId;
  if (!was.scheduled || was.startAt === undefined) return true;
  if (is.line !== was.line || is.startAt === undefined) return false;
  const off = (at: number) => Math.abs(is.startAt! - at), own = off(was.startAt);
  // On a frequent line the next one is as close as a live bus that runs late, so that has to be nearest to theirs.
  return is.vehicleId ? own <= SAME && !was.later?.some((b) => b.line === was.line && off(b.startAt) < own) : own <= 1;
}

/** Notes which of the rides ahead are called off. One is back only when its agency's answer is recent and whole, and it is seen to run. */
function marked(active: Active, { said, vehicles, fresh, now, due: dueOf }: Known): Active {
  const { off: _, ...rest } = active;
  // Their own one has left, with them as far as the clock knows, also when the trip hasn't moved on from the walk to it yet.
  const own = indexOf(active), left = active.on || (!!currentRide(active) && !offAt(active, own) && boarded(active.trip, own, now));
  const off = active.trip.legs.flatMap((leg, i): Off[] => {
    if (leg.kind !== "ride" || i < active.step) return [];
    if (left && i === own) {
      const is = said?.(leg), skips = typeof is === "object" ? is.skips : [];
      // The clock can't have taken them along from a stop that it skips.
      if (active.on || (is !== "off" && !skips.includes(leg.from))) {
        if (skips.includes(leg.to)) return [{ step: i, vehicleId: leg.vehicleId, at: leg.startAt!, skips: leg.to, riding: true }];
        const was = active.off?.find((o) => o.riding && o.step === i && o.vehicleId === leg.vehicleId);
        return was && is !== "runs" ? [was] : [];
      }
    }
    // By the time it has now, as a train that is called off can go on being late.
    const live = leg.vehicleId && fresh(leg.line) ? vehicles.find((v) => v.id === leg.vehicleId) : undefined;
    const due = live && (leg.mode === "bus" ? dueOf?.(leg) : live.stops?.[leg.from]);
    const is = said?.({ ...leg, startAt: due ?? leg.startAt }), was = offAt(active, i);
    if (isOff(is)) return [{ step: i, vehicleId: leg.vehicleId, at: leg.startAt!, ...(typeof is === "object" && { skips: is.skips[0]! }) }];
    // Once its time has passed the agency says no more of it, so then it has to be seen on its way to the stop.
    const seen = (leg.vehicleId ? due ?? 0 : leg.startAt!) > now;
    return was && !(is === "runs" && seen) ? [was] : [];
  });
  return off.length ? { ...rest, off } : rest;
}
const firstOff = (active: Active) => active.trip.legs.findIndex((_, i) => offAt(active, i));
/** A ride as the planner has one that it knows no vehicle for, so that it finds another. */
function open(leg: Leg): Leg {
  const { startAt: _a, endAt: _b, calls: _c, later: _d, train: _e, scheduled: _f, short: _g, boardBy: _h, missed: _i, ...rest } = leg;
  return { ...rest, vehicleId: "", predicted: false };
}

/** Brings a trip up to date on its own vehicles. `changes` are what the rider may want to change, which waits for them. */
export function keepUp(before: Active, known: Known, follow: Follow): { active: Active; changes: Changes } {
  const active = marked(before, known), own = new Set(active.trip.legs.map((l) => l.vehicleId));
  const out = new Set((active.off ?? []).flatMap((o) => o.riding ? [] : [o.vehicleId]));
  // Nor is another that is called off offered in its place. Each round leaves at least one more of them out.
  for (;;) {
    const latest = bringUp(active, out.size ? { ...known, vehicles: known.vehicles.filter((v) => !out.has(v.id)) } : known, follow), { changes } = latest;
    const more = [latest.active.trip, changes.own?.trip, changes.connection?.trip].flatMap((t) => t?.legs ?? [])
      .filter((l) => l.kind === "ride" && l.vehicleId && !own.has(l.vehicleId) && !out.has(l.vehicleId) && isOff(known.said?.(l)));
    if (!more.length) return latest;
    for (const l of more) out.add(l.vehicleId);
  }
}

/** Without reports there is nothing to offer, but what an agency has called off still is. */
export function heardOnly(before: Active, known: Known, changes: Changes): { active: Active; changes: Changes } {
  const active = marked(before, known), step = firstOff(active);
  const other = (c: Change | undefined) => c?.why === "off" ? undefined : c, now: Changes = { own: other(changes.own), connection: other(changes.connection) };
  if (step < 0) return { active, changes: now };
  // The rider may have got to it since.
  const trip = [changes.own, changes.connection].find((c) => c?.why === "off" && c.step === step)?.trip, off: Change = { step, why: "off", ...(trip && { trip }) };
  return { active, changes: step === indexOf(active) ? { own: off } : { ...now, connection: { ...off, arrive: active.trip.legs[step - 1]?.endAt } } };
}

function bringUp(active: Active, known: Known, follow: Follow): { active: Active; changes: Changes } {
  const { now, vehicles } = known, { legs } = active.trip;
  let { step } = active;
  const ride = currentRide(active);
  // Off the last one, or on foot all the way: only the clock is left.
  if (!ride) return { active, changes: {} };
  // A trip planned from somewhere else starts there, not where the phone is.
  const here = active.ask.from.name === "My location" || step ? known.here : undefined;
  const go = (trip: Trip, on: boolean) => follow(trip, step, on, vehicles, now, here);
  const before: Trip = active.off ? { ...active.trip, legs: legs.map((l, i) => offAt(active, i) ? open(l) : l) } : active.trip;
  let latest = go(before, false);
  if (legs[step]!.kind === "walk") {
    // At the stop, by where the phone is, or else by the clock.
    const walk = latest.legs[step]!;
    if (here ? walk.minutes <= THERE : (walk.endAt ?? Infinity) <= now) {
      step++;
      latest = go(before, false);
    }
  }
  const gone = boarded(before, step, now) && !(keeps(legs[step]!, latest.legs[step]!) && slipped(before, latest, step, now));
  if (legs[step]!.kind === "ride" && (active.on || gone)) latest = go(before, true);
  const { trip, change: connection } = keepOwn(active, latest, step, known, follow, (other) => go(other, active.on || gone));
  const next = { ...active, trip, step }, own = rideOf(trip, step)!;
  if (connection?.why === "off" && connection.step === indexOf(next)) {
    const { arrive: _, ...change } = connection;
    return { active: next, changes: { own: change } };
  }
  const missed = active.on || now - (own.startAt ?? now) > LEFT_BEHIND ? undefined : nextRide(trip, { step, aboard: aboard(next, now) }, now);
  if (!missed) return { active: next, changes: { connection } };
  const other = onNext(trip, step, missed);
  return { active: next, changes: { connection, own: {
    step: indexOf(next), why: isLive(own) && known.fresh(own.line) ? "missed" : "unsure",
    trip: follow({ ...other, legs: other.legs.map((l) => l === rideOf(other, step) ? timetabled(l) : l) }, step, false, vehicles, now, here),
  } } };
}

/** Without reports only the clock is left: a walk that is over by now leads to its ride. */
export function byTheClock(active: Active, now: number): Active {
  const walk = active.trip.legs[active.step];
  return walk?.kind === "walk" && currentRide(active) && (walk.endAt ?? Infinity) <= now ? { ...active, step: active.step + 1 } : active;
}

/**
 * The planner takes another vehicle as soon as a connection can't be made. Here the rider keeps the one they
 * agreed to, with its own latest times, and hears of the other.
 */
function keepOwn(active: Active, latest: Trip, step: number, { vehicles, now, fresh, said }: Known, follow: Follow, go: (trip: Trip) => Trip): { trip: Trip; change?: Change } {
  const before = active.trip, current = before.legs.findIndex((l, i) => i >= step && l.kind === "ride");
  const off = firstOff(active), at = latest.legs.findIndex((leg, i) => i >= current && leg.kind === "ride" && (i === off || !keeps(before.legs[i]!, leg)));
  if (at < 0) return { trip: latest };
  const legs = latest.legs.slice(0, at);
  const arrive = legs.at(-1)?.endAt ?? now;
  const whole = (legs: Leg[]): Trip => ({ ...latest, legs, minutes: Math.max(0, Math.round((legs.at(-1)!.endAt! - now) / 60)) });
  for (const [i, leg] of before.legs.entries()) {
    if (i < at) continue;
    // A live bus near its time is another.
    if (offAt(active, i)) legs.push(leg);
    else if (leg.kind === "ride") {
      const own = { ...leg, ...follow({ ...before, legs: [leg] }, 0, false, vehicles, now).legs[0]! };
      legs.push(keeps(leg, own) ? own : leg);
    } else legs.push({ ...leg, startAt: legs.at(-1)!.endAt!, endAt: legs.at(-1)!.endAt! + (leg.endAt ?? 0) - (leg.startAt ?? 0) });
  }
  if (off >= 0) {
    const own = before.legs[off]!, prior = legs[off - 1], waits = off === current;
    // One that nobody knows has only a guess for a time, and one from the timetable may be the same again.
    const leaves = (l: Leg | undefined) => l?.startAt !== undefined && (l.vehicleId || l.scheduled && !isOff(said?.(l)) && !(l.line === own.line && Math.abs(l.startAt - own.startAt!) <= 60)) ? l.startAt : Infinity;
    // The planner looks for a connection on the same line alone, and others may stop at both ends of it too.
    const ready = waits ? now + ((step < off ? prior!.minutes : 0) + (own.platform ?? 0)) * 60
      : prior!.endAt! + Math.max(CHANGE, own.margin === undefined ? 0 : own.startAt! - before.legs[off - 1]!.endAt! - own.margin);
    const { later = [] } = follow({ ...before, legs: [{ ...open(own), vehicleId: "none", startAt: ready - 1 }] }, 0, false, vehicles, now).legs[0]!;
    const first = later.map((b): Leg => timetabled({ ...open(own), ...b })).find((l) => l.startAt! >= ready && leaves(l) < leaves(latest.legs[off]));
    const other = first && go({ ...latest, legs: latest.legs.map((l, i) => i === off ? first : l) });
    const trip = other && leaves(other.legs[off]) < leaves(latest.legs[off]) ? other : latest;
    return { trip: whole(legs), change: { step: off, arrive: prior?.endAt ?? now, why: "off", ...(leaves(trip.legs[off]) < Infinity && { trip }) } };
  }
  const own = legs[at]!, other = latest.legs[at]!, known = other.startAt !== undefined && (other.vehicleId || other.scheduled);
  const trip = whole(legs);
  // A sooner one than theirs is no reason to change, and nor is one that is at the rider's stop just now.
  if ((at === step && own.startAt! <= now) || (known && other.startAt! <= own.startAt!)) return { trip };
  const seen = !!own.vehicleId && fresh(own.line) && vehicles.some((v) => v.id === own.vehicleId);
  return { trip, change: { step: at, arrive, why: seen && own.startAt! < arrive ? "missed" : "unsure", ...(known && { trip: latest }) } };
}

/** What the rider's button can say: that they are on the vehicle, off it, or there. */
export type Does = "board" | "exit" | "finish";

/** Moves on by what the button said when it was pressed, whatever the clock has done since. */
export function advance(active: Active, does: Does, now: number): Active | "finished" {
  if (does === "finish" || !currentRide(active)) return "finished";
  if (does === "board") return { ...active, step: indexOf(active), on: true };
  const step = active.step + 1;
  // A walk after a ride starts when they say that they are off it, whenever that was due. A timed trip's has its length to the second.
  const long = (l: Leg) => l.platform !== undefined && l.startAt !== undefined && l.endAt !== undefined ? l.endAt - l.startAt : l.minutes * 60;
  const legs = active.trip.legs.map((l, i) => i === step && l.kind === "walk" ? { ...l, startAt: now, endAt: now + long(l) } : l);
  return { ...active, trip: { ...active.trip, legs }, step, on: false };
}

/** Whether there is a press to take back. The walks move on by themselves. After it has left, this brings back the next one for who missed it. */
export const canUndo = ({ on, step, trip }: Active) => on || trip.legs[step - 1]?.kind === "ride";
/** Takes back the last press: not on board yet, or still on the one that the rider said they were off. */
export function undo(active: Active, now: number): Active {
  const { on, step, trip } = active, before = trip.legs[step - 1];
  if (!on) return before?.kind === "ride" ? { ...active, step: step - 1, on: true } : active;
  return { ...active, on: false, step: before?.kind === "walk" && (before.endAt ?? 0) > now ? step - 1 : step };
}

/** Another vehicle for a later ride leaves the rider on the one they are on. */
export const accept = (active: Active, { trip, step }: Change): Active => trip ? { ...active, trip, on: active.on && step !== indexOf(active) } : active;

/** The leg that a ride link is for, in the shape that `shareRide` takes. None while no vehicle is known for it. */
export function sharedLeg(active: Active, fixes: readonly Pick<Fix, "id" | "direction">[], buses: readonly BusRoute[]): Ride | undefined {
  const ride = currentRide(active), vehicle = ride?.vehicleId;
  if (!ride || !vehicle || ride.mode === "train") return;
  const leg = { vehicle, line: ride.line, stop: ride.to };
  if (ride.mode === "bart") return leg;
  const direction = fixes.find((f) => f.id === vehicle)?.direction;
  if (direction !== 0 && direction !== 1) return;
  if (ride.mode !== "bus") return { ...leg, direction };
  const end = ride.path.at(-1)!, far = (s: { x: number; y: number }) => Math.hypot(s.x - end.x, s.y - end.y);
  const [stop] = (buses.find((b) => b.line === ride.line)?.stops ?? []).flatMap((s, i) => s.name === ride.to && s.direction === direction ? [{ i, far: far(s) }] : []).sort((a, b) => a.far - b.far);
  return { ...leg, direction, ...(stop && { stopIndex: stop.i }) };
}

// ---------- in words ----------
export interface Words {
  stage: "depart" | "aboard" | "transfer" | "last" | "off";
  /** The ride that the line's badge and sign are for. */
  ride?: Leg;
  small: string;
  title: string;
  /** "Arrive 10:17 AM" */
  arrive: string;
  press: string;
  does: Does;
}

/** A time as the trip has it: BART's and those worked out from where a vehicle is are estimates. */
const timeOf = (at: number | undefined, leg: Leg | undefined) => at === undefined ? "" : leg?.kind === "ride" && !leg.scheduled && !isLive(leg) ? `about ${clockAndHalf(at)}` : clockAndHalf(at);
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** `signOf` shortens what is on the front of the vehicle. */
export function wordsOf(active: Active, now: number, signOf: (destination: string) => string): Words {
  const { trip, step, ask } = active, ride = currentRide(active);
  const rides = trip.legs.filter((l) => l.kind === "ride"), last = rides.at(-1);
  // A walk is as sure as the ride before it.
  const end = trip.legs.at(-1)!.endAt;
  const arrive = last && last.startAt === undefined ? "Arrival time not known yet" : `Arrive ${timeOf(end, last)}`;
  if (!ride) {
    const walk = trip.legs[step];
    return { stage: "off", ride: last, arrive: walk && walk.endAt! <= now ? "" : arrive, press: "Finish trip", does: "finish",
      title: last ? `Get off at ${last.to}` : `Walk to ${ask.to.name}`, small: !last ? count(trip.legs[0]!.minutes, "minute") : walk ? `Walk to ${ask.to.name}` : "Check for your belongings" };
  }
  if (aboard(active, now)) {
    const left = ahead(ride, now).length, next = rides[rides.indexOf(ride) + 1];
    if (next) return { stage: "aboard", ride, arrive, press: "At my stop", does: "exit", title: `Get off at ${ride.to}`, small: `Then transfer to ${signOf(next.destination)}` };
    return left > 1 ? { stage: "aboard", ride, arrive, press: "At my stop", does: "exit", title: `Ride toward ${ride.to}`, small: `${left} stops to go` }
      : { stage: "last", ride, arrive, press: "Getting off", does: "exit", title: `Next · ${ride.to}`, small: "Get ready to exit" };
  }
  const change = ride !== rides[0], walk = trip.legs[step]!;
  const when = ride.startAt === undefined ? "No departure confirmed yet" : `${change ? "Board at" : "Depart"} ${timeOf(ride.startAt, ride)}`;
  return { stage: change ? "transfer" : "depart", ride, arrive, press: "I’m on board", does: "board", title: `${change ? "Transfer" : "Board"} at ${ride.from}`,
    small: walk.kind === "walk" && walk.minutes ? `${when} · ${walk.minutes} min walk` : when };
}

// ---------- on this device ----------
/** Seconds after it was due to end for which a trip is still worth coming back to. */
const OVER = 2 * 3600;
const number = (x: unknown) => typeof x === "number" && Number.isFinite(x);
const isPlace = (x: unknown) => {
  const { name, x: px, y } = Object(x);
  return typeof name === "string" && number(px) && number(y);
};
const isLeg = (x: unknown) => {
  const { kind, from, to, path, minutes, line, mode, destination, vehicleId } = Object(x);
  return (kind === "walk" || kind === "ride") && number(minutes) && [from, to, line, mode, destination, vehicleId].every((s) => typeof s === "string") &&
    Array.isArray(path) && path.length > 0 && path.every((p) => number(p?.x) && number(p?.y));
};

/** The trip that this browser has under way. One that can't be read, or that ended long ago, is none. */
export function readActive(store: KeyValue | null, now: number): Active | undefined {
  try {
    const { id, ask, trip, step, on, off } = Object(JSON.parse(store?.getItem(ACTIVE_TRIP_KEY) ?? "null"));
    const legs: unknown = trip?.legs;
    if (typeof id !== "string" || typeof on !== "boolean" || !isPlace(ask?.from) || !isPlace(ask?.to) || !Array.isArray(legs) || !legs.length || !legs.every(isLeg)) return;
    const end = (legs as Leg[]).at(-1)!.endAt;
    if (!Number.isInteger(step) || step < 0 || step > legs.length || !number(end) || now - end! > OVER) return;
    const own = Array.isArray(off) ? off.filter((o): o is Off => number(o?.step) && number(o.at) && typeof o.vehicleId === "string" && (o.skips === undefined || typeof o.skips === "string") && (o.riding === undefined || o.riding === true)) : [];
    return { id, ask, trip, step, on, ...(own.length && { off: own }) };
  } catch {
    return;
  }
}

/** Whether the browser keeps it. Where it keeps nothing or is full, the trip lasts as long as the page does. */
export function keepActive(store: Pick<Storage, "setItem" | "removeItem"> | null, active: Active | undefined): boolean {
  // A page that is on its way out would leave the last rider's for the next.
  if (!store || isAway()) return false;
  try {
    if (active) store.setItem(ACTIVE_TRIP_KEY, JSON.stringify(active));
    else store.removeItem(ACTIVE_TRIP_KEY);
    return true;
  } catch {
    return false;
  }
}
