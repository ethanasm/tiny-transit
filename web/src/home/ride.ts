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
}

/** What may have to change, and the trip as it would be then. `missed` is only for what the agency's own times show. */
export interface Change {
  /** The leg whose vehicle would be another. */
  step: number;
  /** When the rider can be at that stop. Nothing when it is their own ride that may have gone without them. */
  arrive?: number;
  why: "missed" | "unsure";
  trip?: Trip;
}

/** What is known by now. */
export interface Known {
  vehicles: Vehicle[];
  now: number;
  /** Whether the reports of a line are recent. */
  fresh: (line: string) => boolean;
  /** Where the rider is, if that is known. */
  here?: Place;
}

type Follow = CityPlanner["follow"];

export const begin = (trip: Trip, ask: Ask): Active => ({ id: crypto.randomUUID(), ask, trip, step: 0, on: false });

/** The ride that the rider is on, waits for or walks to. None once they are off the last. */
export const currentRide = ({ trip, step }: Pick<Active, "trip" | "step">) => step < trip.legs.length ? rideOf(trip, step) : undefined;
const indexOf = ({ trip, step }: Active) => trip.legs[step]?.kind === "ride" ? step : step + 1;
export const aboard = (a: Active, now: number) => a.trip.legs[a.step]?.kind === "ride" && (a.on || boarded(a.trip, a.step, now));

/** Minutes of a walk that are as good as being there. */
const THERE = 1;

/** Brings a trip up to date on its own vehicles. `change` is what the rider may want to change, which waits for them. */
export function keepUp(active: Active, known: Known, follow: Follow): { active: Active; change?: Change } {
  const { now, vehicles } = known, { legs } = active.trip;
  let { step } = active;
  const ride = currentRide(active);
  // Off the last one, or on foot all the way: only the clock is left.
  if (!ride) return { active };
  // A trip planned from somewhere else starts there, not where the phone is.
  const here = active.ask.from.name === "My location" || step ? known.here : undefined;
  const go = (trip: Trip, on: boolean) => follow(trip, step, on, vehicles, now, here);
  const before = active.trip;
  let latest = go(before, false);
  if (legs[step]!.kind === "walk") {
    const walk = latest.legs[step]!;
    // At the stop, by where the phone is, or else by the clock.
    if (here ? walk.minutes <= THERE : (walk.endAt ?? Infinity) <= now) {
      step++;
      latest = go(before, false);
    }
  }
  if (legs[step]!.kind === "ride" && (active.on || (boarded(before, step, now) && !slipped(before, latest, step, now)))) latest = go(before, true);
  const { trip, change } = keepOwn(before, latest, step, known, follow);
  const next = { ...active, trip, step };
  // Their own may have gone without them. That comes before what is after it.
  const missed = active.on ? undefined : nextRide(trip, { step, aboard: aboard(next, now) }, now);
  if (!missed) return { active: next, change };
  const own = rideOf(trip, step)!;
  return { active: next, change: {
    step: indexOf(next), why: isLive(own) && known.fresh(own.line) ? "missed" : "unsure",
    trip: follow(onNext(trip, step, missed), step, false, vehicles, now, here),
  } };
}

/**
 * The planner takes another vehicle as soon as a connection can't be made. Here the rider keeps the one they
 * agreed to, with its own latest times, and hears of the other.
 */
function keepOwn(before: Trip, latest: Trip, step: number, { vehicles, now, fresh }: Known, follow: Follow): { trip: Trip; change?: Change } {
  const current = before.legs.findIndex((l, i) => i >= step && l.kind === "ride");
  const at = latest.legs.findIndex((leg, i) => i >= current && leg.kind === "ride" && !!before.legs[i]!.vehicleId && leg.vehicleId !== before.legs[i]!.vehicleId);
  if (at < 0) return { trip: latest };
  const legs = latest.legs.slice(0, at);
  const arrive = legs.at(-1)!.endAt!;
  for (const leg of before.legs.slice(at)) {
    if (leg.kind === "ride") legs.push({ ...leg, ...follow({ ...before, legs: [leg] }, 0, false, vehicles, now).legs[0]! });
    else legs.push({ ...leg, startAt: legs.at(-1)!.endAt!, endAt: legs.at(-1)!.endAt! + (leg.endAt ?? 0) - (leg.startAt ?? 0) });
  }
  const own = legs[at]!, other = latest.legs[at]!;
  const trip: Trip = { ...latest, legs, minutes: Math.max(0, Math.round((legs.at(-1)!.endAt! - now) / 60)) };
  // A sooner one than theirs is no reason to change.
  if (other.vehicleId && other.startAt! <= own.startAt!) return { trip };
  const seen = fresh(own.line) && vehicles.some((v) => v.id === own.vehicleId);
  return { trip, change: { step: at, arrive, why: seen && own.startAt! < arrive ? "missed" : "unsure", ...(other.vehicleId && { trip: latest }) } };
}

/** What the rider's button does, by where they are. */
export function advance(active: Active, now: number): Active | "finished" {
  const ride = currentRide(active);
  if (!ride) return "finished";
  if (!aboard(active, now)) return { ...active, step: indexOf(active), on: true };
  const step = active.step + 1;
  // A walk after a ride starts when they say that they are off it, whenever that was due.
  const legs = active.trip.legs.map((l, i) => i === step && l.kind === "walk" ? { ...l, startAt: now, endAt: now + l.minutes * 60 } : l);
  return { ...active, trip: { ...active.trip, legs }, step, on: false };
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
    return { stage: "off", ride: last, arrive: walk && walk.endAt! <= now ? "" : arrive, press: "Finish trip",
      title: last ? `Get off at ${last.to}` : `Walk to ${ask.to.name}`, small: !last ? count(trip.legs[0]!.minutes, "minute") : walk ? `Walk to ${ask.to.name}` : "Check for your belongings" };
  }
  if (aboard(active, now)) {
    const left = ahead(ride, now).length, next = rides[rides.indexOf(ride) + 1];
    if (next) return { stage: "aboard", ride, arrive, press: "At my stop", title: `Get off at ${ride.to}`, small: `Then transfer to ${signOf(next.destination)}` };
    return left > 1 ? { stage: "aboard", ride, arrive, press: "At my stop", title: `Ride toward ${ride.to}`, small: `${left} stops to go` }
      : { stage: "last", ride, arrive, press: "Getting off", title: `Next · ${ride.to}`, small: "Get ready to exit" };
  }
  const change = ride !== rides[0], walk = trip.legs[step]!;
  const when = ride.startAt === undefined ? "No departure confirmed yet" : `${change ? "Board at" : "Depart"} ${timeOf(ride.startAt, ride)}`;
  return { stage: change ? "transfer" : "depart", ride, arrive, press: "I’m on board", title: `${change ? "Transfer" : "Board"} at ${ride.from}`,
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
    const { id, ask, trip, step, on } = Object(JSON.parse(store?.getItem(ACTIVE_TRIP_KEY) ?? "null"));
    const legs: unknown = trip?.legs;
    if (typeof id !== "string" || typeof on !== "boolean" || !isPlace(ask?.from) || !isPlace(ask?.to) || !Array.isArray(legs) || !legs.length || !legs.every(isLeg)) return;
    const end = (legs as Leg[]).at(-1)!.endAt;
    if (!Number.isInteger(step) || step < 0 || step > legs.length || !number(end) || now - end! > OVER) return;
    return { id, ask, trip, step, on };
  } catch {
    return;
  }
}

export function keepActive(store: Pick<Storage, "setItem" | "removeItem"> | null, active: Active | undefined): void {
  // A page that is on its way out would leave the last rider's for the next.
  if (isAway()) return;
  try {
    if (active) store?.setItem(ACTIVE_TRIP_KEY, JSON.stringify(active));
    else store?.removeItem(ACTIVE_TRIP_KEY);
  } catch {
    // Full, or the browser keeps nothing. The trip lasts as long as the page does.
  }
}
