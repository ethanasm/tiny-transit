// What the rider has to do next on an All SF trip they have started, and how long they have. The
// iPhone's TripStage has the same steps (ios/TinyTransit/Logic/CityTrip.swift). Pure, no DOM.
import type { Boarding, Leg, Trip } from "@tms/shared/city-planner";
import { minutesUntil } from "./describe";
import { clockTime, isLive } from "./format";

/** Seconds after a train is due before it counts as gone. */
const GRACE = 20;
/** Seconds that a train can slip and still be the one the rider waits for, not back on its next trip. */
const SLIP = 600;

/** Where the rider is along their trip. Buttons change the leg. Trains leave with them by the clock. */
export type Progress = {
  step: number;
  /** On the vehicle of leg `step`, as far as anyone can tell: it was due to leave by now. */
  aboard: boolean;
  /** They said so themselves, so no late report takes them off it again. */
  on?: boolean;
  /** Minutes this walk took when the page first knew where the rider was on it. */
  walkFrom?: number;
};

export type Guide = {
  /** Over the number: "Leave in 3 min". */
  kicker: string;
  tone: "" | "good" | "hurry";
  /** "8 min", "Now", or "3 stops" on a train that is late. */
  number: string;
  title: string;
  detail: string;
};

type Call = NonNullable<Leg["calls"]>[number];
const passed = (c: Call) => Math.max(c.at, c.by ?? 0);
const left = (at: number, now: number) => {
  const n = minutesUntil(at, now);
  return n ? `${n} min` : "Now";
};
/** Seconds of a walk still to go. It runs on the clock from when it began. */
const walkLeft = (leg: Leg, now: number) =>
  leg.startAt !== undefined && leg.endAt !== undefined && leg.startAt <= now ? Math.max(0, leg.endAt - now) : leg.minutes * 60;

/** A line's name in a sentence. */
export const named = ({ line, mode }: Pick<Leg, "line" | "mode">) =>
  mode === "bart" ? `${line} Line` : mode === "train" ? "Caltrain" : line;

/** The ride that the rider is on, waits for or walks to. */
export const rideOf = (trip: Trip, step: number): Leg | undefined =>
  [trip.legs[step], trip.legs[step + 1]].find(l => l?.kind === "ride");

/** Where a ride's train is, for the rider who waits for it or is on it, and how far that is and how old. */
export function trainNow(ride: Leg | undefined, aboard: boolean, now: number): { where: string; detail: string } | undefined {
  const train = ride?.vehicleId ? ride.train : undefined;
  if (!ride || !train) return;
  const minutes = Math.floor((now - train.time) / 60);
  const age = train.waiting && !train.finishing ? "" : `${train.estimated ? "estimated" : "seen"} ${minutes < 1 ? "just now" : `${minutes} min ago`}`;
  const n = train.away;
  const is = aboard ? `You’re on the ${named(ride)}` : train.finishing ? `${named(ride)} is on another trip first` : train.waiting || n === undefined ? `Where the ${named(ride)} is` :
    n ? `${named(ride)} is ${n} stop${n === 1 ? "" : "s"} away` : `${named(ride)} is at your stop`;
  return { where: train.where, detail: age ? `${is} · ${age}` : is };
}

/** The stops still ahead on a ride. */
export const ahead = (ride: Leg, now: number) => (ride.calls ?? []).filter(c => passed(c) > now);

/** When a ride's train leaves: when it is due, or once it can have got there from where it was last seen. */
const departs = (ride: Leg) => ride.vehicleId && ride.startAt !== undefined ? Math.max(ride.startAt, ride.boardBy ?? 0) : undefined;

/** Whether the rider's train has left with them by now. */
export function boarded(trip: Trip, step: number, now: number): boolean {
  const leg = trip.legs[step];
  return leg?.kind === "ride" && now > (departs(leg) ?? Infinity) + GRACE;
}

/** Whether a train that was thought to have left, as in `before`, is still on its way to the rider by the `latest` report. */
export function slipped(before: Trip, latest: Trip, step: number, now: number): boolean {
  const was = before.legs[step], is = latest.legs[step];
  return is?.kind === "ride" && !boarded(latest, step, now) && (is.startAt ?? 0) - (was?.startAt ?? 0) < SLIP;
}

/** The next train that a rider can take whose own may have left without them. */
export function nextRide(trip: Trip, progress: Progress, now: number): Boarding | undefined {
  const ride = rideOf(trip, progress.step);
  if (!ride || now <= (departs(ride) ?? Infinity)) return;
  // On foot there is still the rest of the walk to do first.
  const walk = trip.legs[progress.step]!;
  const ready = now + (walk.kind === "walk" ? walkLeft(walk, now) + (ride.platform ?? 0) * 60 : 0);
  const coming = (ride.later ?? []).filter(b => b.startAt > now);
  return coming.find(b => b.startAt >= ready) ?? coming[0];
}

/** The trip with its ride on that train. */
export const onNext = (trip: Trip, step: number, next: Boarding): Trip => {
  const ride = rideOf(trip, step);
  return { ...trip, legs: trip.legs.map(l => l === ride ? { ...l, ...next, boardBy: undefined, later: ride.later!.filter(b => b.startAt > next.startAt) } : l) };
};

/** `fresh` is false while the reports are old. */
export function guide(trip: Trip, progress: Progress, now: number, fresh: boolean): Guide | null {
  const { step, aboard } = progress;
  const leg = trip.legs[step];
  if (!leg) return null;
  const ride = rideOf(trip, step);

  if (!ride) {
    return { kicker: trip.legs.length === 1 ? "Walk" : "Last part", tone: "", number: left(now + walkLeft(leg, now), now),
      title: `Walk to ${leg.to}`, detail: `Arrive ${clockTime(now + walkLeft(leg, now))}` };
  }

  const name = named(ride);
  const live = isLive(ride), certainty = !fresh ? "Updating…" : live ? "Live" : "Estimated";
  /** Minutes until then, with a "~" where that is an estimate. */
  const until = (at: number) => left(at, now).replace(/^(?=\d)/, live ? "" : "~");
  if (aboard) {
    const end = ride.endAt ?? now, stops = ahead(ride, now), title = `Get off at ${ride.to}`;
    // Past its time and still short of the stop, by its last report.
    const late = end <= now && stops.length > 0;
    const n = stops.length, count = `${n} stop${n === 1 ? "" : "s"}`;
    return { kicker: n > 1 ? `On ${ride.mode === "train" ? "" : "the "}${name}` : n ? "Get off next" : "Get off now", tone: n > 1 ? "good" : "hurry",
      number: late ? count : until(end), title, detail: `${late ? "Was due at" : "At"} ${clockTime(end)}${n > 1 && !late ? ` · ${count}` : ""} · ${certainty}` };
  }

  if (!ride.vehicleId || ride.startAt === undefined) {
    const detail = `No ${name} in sight yet, so this is a guess`;
    return leg.kind === "walk"
      ? { kicker: "Leave now", tone: "", number: left(now + walkLeft(leg, now), now), title: `Walk to ${ride.from}`, detail }
      : { kicker: "Waiting", tone: "", number: `~${ride.wait} min`, title: `${name} toward ${ride.destination}`, detail };
  }
  const board = ride.startAt, leaves = departs(ride)!;
  if (leg.kind === "walk" && now > leaves + GRACE) {
    const next = nextRide(trip, progress, now);
    return { kicker: `That ${name} has left`, tone: "hurry", number: next ? `${isLive({ ...ride, ...next }) || next.startAt - now < 60 ? "" : "~"}${left(next.startAt, now)}` : "",
      title: next ? `The next is the ${named({ ...ride, ...next })} at ${clockTime(next.startAt)}` : "No other is in sight yet",
      detail: progress.walkFrom !== undefined && leg.minutes ? `${leg.minutes} min walk left to ${ride.from}` : `From ${ride.from}` };
  }
  // Due by now, and still short of the stop. Until then the agency's time is the one to be there for.
  const held = board <= now && leaves > now;
  if (leg.kind === "ride") {
    return { kicker: certainty, tone: fresh && live ? "good" : "", number: held ? "Late" : until(board), title: `${name} toward ${ride.destination}`,
      detail: held ? `Was due at ${ride.from} at ${clockTime(board)}` : `Leaves ${ride.from} at ${clockTime(board)}` };
  }

  // In time to go down to the platform.
  const there = board - (ride.platform ?? 0) * 60;
  const spare = there - now - walkLeft(leg, now), whole = Math.floor(spare / 60);
  const underway = step > 0 || (progress.walkFrom !== undefined && leg.minutes < progress.walkFrom);
  // Time to have set off, with no word of where they are.
  const assumed = progress.walkFrom === undefined && leg.startAt !== undefined && now >= leg.startAt + 60;
  const [kicker, tone]: [string, Guide["tone"]] =
    held ? ["It’s late, so keep going", "hurry"] :
    spare < -120 ? ["You’ll probably miss it", "hurry"] :
    spare < 0 ? ["Hurry", "hurry"] :
    underway ? [whole ? `On time, ${whole} min to spare` : "On time, just", "good"] :
    assumed ? ["You should be on your way", "good"] :
    [whole ? `Leave in ${live ? "" : "~"}${whole} min` : "Leave now", live ? "good" : ""];
  return { kicker, tone, number: until(there), title: `Be at ${ride.from} by ${clockTime(there)}`,
    detail: `${leg.minutes} min walk · ${name} leaves at ${clockTime(board)}${fresh && live ? "" : ` · ${certainty}`}` };
}
