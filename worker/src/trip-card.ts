// What a started All SF trip says on a locked iPhone, worked out here from the latest reports. The iPhone
// makes the same card by itself (ios/TinyTransit/LiveActivity/CityActivity.swift): the golden file that both
// are tested against is shared/fixtures/golden/trip-cards.json. Loads the walking map, 20 MB, so only trip-push.ts
// imports it, and only when somebody has a trip under way.
import type { Leg, Trip, Vehicle } from "../../shared/src/city-planner";
import { ahead, boarded, departs, GRACE, passed, slipped } from "../../shared/src/city-progress";
import { follow } from "../../shared/src/city-trip";

/** How far along the trip the rider is. `on`: they said themselves that they are on the train. */
export interface Progress {
  step: number;
  aboard: boolean;
  on?: boolean;
  /** Seen to have set off on the first walk. */
  underway?: boolean;
}

interface RGB { r: number; g: number; b: number }
/** How the app draws a line's badge, by its name on the map. */
export type Badges = Record<string, { text: string; background: RGB; foreground: RGB }>;

/** `TripActivityAttributes.CityStage`, with `until` in Unix seconds. */
export interface Stage {
  badge: string;
  background: RGB;
  foreground: RGB;
  kicker: string;
  title: string;
  detail: string;
  until: number;
  unit: string;
  leg: number;
  /** For a ride with a train in sight: what the train says on its front, and the two lines under that. */
  sign?: string;
  first?: string;
  second?: string;
}

/** The changing half of the card, in server time. */
export interface Card {
  now: Stage;
  /** The phone turns to this by itself at `turn`, with no signal. */
  next?: Stage;
  turn: number;
  legs: number[];
  later: string;
  arrive: number;
  /** A ride still to come has no train in sight, so the arrival moves on with the clock. Not sent. */
  guess?: boolean;
}

const NEUTRAL: RGB = { r: 0x5b / 255, g: 0x62 / 255, b: 0x72 / 255 };
const WHITE: RGB = { r: 1, g: 1, b: 1 };
/** Seconds that a trip stays up after its arrival: once its train is known to be there, and when nobody knows. */
const ARRIVED = 60;
const LATE = 600;
/** Seconds after which a report no longer says where a train is. */
const FRESH = 300;

const clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" });
/** "9:41", in San Francisco time, as `clockTime` has it on the iPhone. */
const clockTime = (t: number) => clock.formatToParts(t * 1000).filter((p) => p.type === "hour" || p.type === "minute").map((p) => p.value).join(":");
const miles = (metres: number) => `${(metres / 1609.344).toFixed(2)} mi`;
const tracked = (leg: Leg) => leg.kind === "ride" && leg.vehicleId !== "" && leg.startAt !== undefined && leg.endAt !== undefined;

/** The trip by the latest reports, and how far along it the rider is by the clock. Nobody knows here where the phone is. */
export function advance(trip: Trip, progress: Progress, vehicles: Vehicle[], now: number): { trip: Trip; progress: Progress } {
  const { step } = progress;
  let { aboard } = progress;
  let latest = follow(trip, step, aboard, vehicles, now);
  // A train that was due is still on its way, so nobody is on it yet.
  if (aboard && !progress.on) {
    const waiting = follow(trip, step, false, vehicles, now);
    if (slipped(trip, waiting, step, now)) [latest, aboard] = [waiting, false];
  }
  const next: Progress = { ...progress, aboard };
  for (;;) {
    const leg = latest.legs[next.step]!, last = next.step + 1 === latest.legs.length;
    if (leg.kind === "walk") {
      if (last || !boarded(latest, next.step + 1, now)) break;
    } else if (!next.aboard) {
      if (!boarded(latest, next.step, now)) break;
      next.aboard = true;
      continue;
    } else if (last || leg.endAt === undefined || now <= over(leg) + GRACE) break;
    next.step++;
    next.aboard = leg.kind === "walk";
    delete next.on;
  }
  return { trip: latest, progress: next };
}

/** When a ride is over. One whose train runs late is not, even past its time. */
const over = (leg: Leg) => Math.max(leg.endAt ?? 0, ...(leg.calls ?? []).slice(-1).map(passed));

/** Whether there is no train in sight for the ride that the rider waits for now. */
export const waitsBlind = (card: Card) => !!card.guess && card.now.unit === "to arrive";

/** When to give up on a trip whose next train never came into sight, from the first arrival guessed. */
export const giveUp = (card: Card) => card.arrive + LATE;

/** Whether the trip has been over for long enough to take it off the phone. */
export function finished(trip: Trip, { step, aboard }: Progress, vehicles: Vehicle[], now: number): boolean {
  const last = trip.legs.at(-1)!;
  if (last.endAt === undefined) return false;
  const seen = last.kind === "ride" && vehicles.some((v) => v.id === last.vehicleId && now - v.time < FRESH);
  const known = step + 1 === trip.legs.length && aboard && seen;
  return now >= over(last) + (known ? ARRIVED : LATE);
}

/** Null when there is nothing to show. Where the trip ends is left out, as it can be somebody's home: the phone fills it in. */
export function cardOf(trip: Trip, { step, aboard, underway }: Progress, badges: Badges, now: number): Card | null {
  const { legs } = trip, leg = legs[step], arrive = legs.at(-1)?.endAt;
  if (!leg || arrive === undefined) return null;
  const badgeOf = (line: string) => badges[line] ?? { text: line, background: NEUTRAL, foreground: WHITE };

  function stage(i: number, on: boolean, from: number): Stage | undefined {
    const leg = legs[i];
    if (!leg) return;
    const walking = leg.kind === "walk", ride = walking ? legs[i + 1] : leg;
    const badge = badgeOf(ride?.line ?? "");
    const verb = legs.slice(0, i).some((l) => l.kind === "ride") ? "Transfer at" : "Board at";
    const lines = ride && tracked(ride) ? on
      ? { sign: ride.destination, first: `On board · ${ride.destination}`, second: `Off at ${ride.to} · ${clockTime(ride.endAt!)}` }
      : { sign: ride.destination, first: `${verb} ${ride.from} · ${clockTime(ride.startAt!)}`, second: `Get off at ${ride.to} · ${clockTime(ride.endAt!)}` } : {};
    const make = (walk: boolean, kicker: string, title: string, detail: string, until: number, unit: string): Stage => ({
      badge: walk ? "" : badge.text, background: walk ? NEUTRAL : badge.background, foreground: walk ? WHITE : badge.foreground,
      kicker, title, detail, until: Math.round(until), unit, leg: i, ...lines,
    });
    if (!ride) return make(true, "Last part", "", `${leg.minutes} min · ${miles(leg.metres)}`, leg.endAt ?? arrive!, "to arrive");
    if (on) {
      const end = ride.endAt ?? arrive!, stops = ride.calls ? ahead(ride, from).length : ride.stops;
      const late = end <= from && passed(ride.calls?.at(-1) ?? { name: "", at: 0 }) > from;
      return make(false, `On the ${badge.text}`, `Get off at ${ride.to}`, `${late ? "Was due at" : "At"} ${clockTime(end)} · ${Math.max(1, stops)} stop${stops > 1 ? "s" : ""}`, end, "to get off");
    }
    if (!tracked(ride)) {
      return make(walking, `No ${badge.text} in sight yet`, walking ? `Walk to ${ride.from}` : `${badge.text} toward ${ride.destination}`,
        walking ? `${leg.minutes} min walk` : `At ${ride.from}`, arrive!, "to arrive");
    }
    const board = ride.startAt!;
    if (walking) {
      const there = board - (ride.platform ?? 0) * 60, leave = there - leg.minutes * 60;
      const kicker = i > 0 || underway ? `${badge.text} toward ${ride.destination}` : leave < now + 60 ? "Leave now" : `Leave by ${clockTime(leave)}`;
      return make(true, kicker, `Be at ${ride.from} by ${clockTime(there)}`, `${leg.minutes} min walk · leaves at ${clockTime(board)}`, there, "to be there");
    }
    return make(false, `Leaves at ${clockTime(board)}`, `${badge.text} toward ${ride.destination}`, `At ${ride.from}`, board, "until it leaves");
  }

  const current = stage(step, aboard, now);
  if (!current) return null;
  const at = leg.kind === "walk" ? step + 1 : step, ride = legs[at];
  const coming = !aboard && ride && tracked(ride) ? ride : undefined;
  const next = aboard ? stage(step + 1, false, leg.endAt ?? now) : coming && stage(at, true, coming.startAt!);
  const later = aboard ? undefined : ride?.later?.[0];
  return {
    now: current, ...(next && { next }),
    // Not as the iPhone has it, which goes by `startAt`: a train that can't be there yet keeps the phone from turning to the ride too soon.
    turn: Math.round(coming ? departs(coming)! : current.until),
    legs: legs.map((l) => Math.max(1, l.minutes)),
    later: later ? `Next ${badgeOf(later.line ?? ride!.line).text} ${clockTime(later.startAt)}` : "",
    arrive: Math.round(arrive),
    ...(legs.slice(step).some((l, i) => l.kind === "ride" && !(i === 0 && aboard) && !tracked(l)) && { guess: true }),
  };
}

/** Seconds that a time has to move by before the phone is told. */
const WORTH = 60;
/** The same for an arrival that is only a guess. */
const WORTH_GUESS = 600;
/** A change this close to what it is about is sent at once. */
const SOON = 900;

/**
 * Whether the phone should hear of `card`, given the card that it has: "now" for something the rider acts
 * on, "soon" for what can wait until the phone is awake, which Apple doesn't ration.
 */
export function worthTelling(has: Card, card: Card, now: number): "now" | "soon" | null {
  const shown = (c: Card) => now >= c.turn && c.next ? c.next : c.now;
  const a = shown(has), b = shown(card), turned = a === has.next;
  if (a.leg !== b.leg || a.unit !== b.unit || a.badge !== b.badge) return "now";
  const moved = (x: number, y: number, worth = WORTH) => Math.abs(x - y) >= worth;
  const arrival = has.guess && card.guess ? WORTH_GUESS : WORTH;
  // Nothing to be on time for: it counts to a guess.
  if (card.guess && b.unit === "to arrive") return moved(a.until, b.until, arrival) ? "soon" : null;
  if (moved(a.until, b.until) || (!turned && moved(has.turn, card.turn))) return b.until - now <= SOON ? "now" : "soon";
  if (moved(has.arrive, card.arrive, arrival)) return "soon";
  if (b === card.next) return null;
  // It turned over by itself and has nothing after this, so give it that before the signal goes.
  if (turned) return card.next ? "soon" : null;
  const [c, d] = [has.next, card.next];
  return c?.unit !== d?.unit || c?.badge !== d?.badge || (c && d && moved(c.until, d.until, d.unit === "to arrive" ? arrival : WORTH)) ? "soon" : null;
}

/** Seconds from 1970 to 2001, where Swift counts from. */
const SWIFT_EPOCH = 978_307_200;

/** The card as `TripActivityAttributes.ContentState` in Swift's own JSON. `skew` is how far the phone's clock is ahead of ours. */
export function contentState(card: Card, skew: number): object {
  const date = (t: number) => t + skew - SWIFT_EPOCH;
  const stage = (s: Stage) => ({ ...s, until: date(s.until) });
  return {
    boardAt: date(card.now.until), arriveAt: date(card.arrive), vehicleLabel: "", status: "estimated", whereText: "",
    city: { now: stage(card.now), ...(card.next && { next: stage(card.next) }), turn: date(card.turn), legs: card.legs, later: card.later, destination: "" },
  };
}
