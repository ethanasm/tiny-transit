// A saved commute as it stands now: which vehicle to take, when to leave for it and what comes after it. Planned
// afresh from the latest reports each time, so that nothing of an earlier day is ever shown.
import { type Place, type Trip, type Vehicle, type Working, trips } from "./city-planner";
import { journeys } from "./city-journeys";
import { follow } from "./city-trip";
import { project, unproject } from "./city-places";
import { metres } from "./city-walk";
import type { Commute, CommuteEnd } from "./commutes";

/** `live` is the agency's own prediction, `estimated` is worked out or from the timetable, and a `guess` has no vehicle in sight. */
export type Confidence = "live" | "estimated" | "guess";
export type Way = {
  trip: Trip;
  /** Unix seconds: when to set off, or to board where the trip starts at the stop. Not on foot all the way, or without a vehicle. */
  leaveAt?: number;
  arriveAt: number;
  /** Not for a trip that is all on foot. */
  confidence?: Confidence;
};
export type CommuteNow =
  /** Where the rider is isn't known, or isn't on the map. */
  | { state: "locate" }
  /** The rider is there already. */
  | { state: "there" }
  | { state: "none" }
  | Way & { state: "trip"; commute: Commute;
    /** What to take instead for a later start: of the ways that leave after this one, the first to get there. */
    next?: Way;
    /** Unix seconds of the newest report that this is from. */
    updated?: number };

/** Metres from the end of a commute at which the rider is there. */
const THERE = 40;
/** The services that call at a station change with the map's filters, so they aren't kept. */
const SERVICES = /^(Muni|BART|Caltrain)( · (Muni|BART|Caltrain))*$/;

/** One end of a commute, from a place on the map. */
export function commuteEnd({ name, detail, x, y }: Place): CommuteEnd | "here" {
  return name === "My location" ? "here" : { name, detail: SERVICES.test(detail) ? "Station" : detail, ...unproject({ x, y }) };
}

const placeOf = ({ name, detail, lat, lon }: CommuteEnd): Place => ({ name, detail, ...project(lat, lon) });
const firstRide = (trip: Trip) => trip.legs.find(l => l.kind === "ride");

function way(trip: Trip, down: boolean): Way {
  const ride = firstRide(trip), last = trip.legs.at(-1)!;
  if (!ride) return { trip, arriveAt: last.endAt! };
  const seen = !!ride.vehicleId || !!ride.scheduled;
  // BART's times are estimates on every screen.
  const live = !down && !!ride.vehicleId && !!ride.predicted && ride.mode !== "bart" && !ride.scheduled;
  return { trip, ...(seen && { leaveAt: trip.legs[0]!.startAt! }), arriveAt: last.endAt!, confidence: live ? "live" : seen ? "estimated" : "guess" };
}

/** Before the rider sets off, the first walk has no times of its own. Left on, they say that it has begun. */
const waiting = (trip: Trip): Trip => ({
  ...trip, legs: trip.legs.map((l, i) => i === 0 && l.kind === "walk" ? { ...l, startAt: undefined, endAt: undefined } : l),
});

/** Whether the rider can still be there for the first vehicle. */
function catchable(trip: Trip, now: number) {
  const ride = firstRide(trip), walk = trip.legs[0]!;
  return !!ride && (!!ride.vehicleId || !!ride.scheduled) &&
    ride.startAt! >= now + (walk === ride ? 0 : walk.minutes + (ride.platform ?? 0)) * 60;
}

/**
 * `here` is where the rider is, if that is known. `down` says that the reports can't be had any more, and then `before`,
 * the last answer, stands for as long as its vehicle can be caught. `buses` plans with Muni's buses too.
 */
export function commuteNow(commute: Commute, here: Place | null, vehicles: Vehicle[], now: number,
  { known, down = false, before, buses = false }: { known?: Working; down?: boolean; before?: CommuteNow; buses?: boolean } = {}): CommuteNow {
  const from = commute.from === "here" ? here : placeOf(commute.from), to = placeOf(commute.to);
  if (!from) return { state: "locate" };
  if (metres([from, to]) <= THERE) return { state: "there" };
  const answer = (ways: Way[], updated: number | undefined): CommuteNow => {
    const [first, ...others] = ways;
    if (!first) return { state: "none" };
    const next = others.filter(w => w.leaveAt !== undefined && w.leaveAt > (first.leaveAt ?? now - 1)).sort((a, b) => a.arriveAt - b.arriveAt)[0];
    return { state: "trip", commute, ...first, ...(next && { next }), ...(updated !== undefined && { updated }) };
  };

  if (down && before?.state === "trip" && JSON.stringify(before.commute) === JSON.stringify(commute)) {
    const still = [before.trip, ...(before.next ? [before.next.trip] : [])]
      .map(trip => follow(waiting(trip), 0, false, [], now, commute.from === "here" ? here : null)).filter(trip => catchable(trip, now));
    if (still.length) return answer(still.map(trip => way(trip, true)), before.updated);
  }

  const found = (buses ? journeys : trips)(from, to, vehicles, now, commute.avoid, known);
  const ride = found[0] && firstRide(found[0]);
  // The same way on the next vehicles, with the rest of the trip after each.
  const later = (ride?.later ?? []).map((boarding, i, all) => follow(waiting({
    ...found[0]!, legs: found[0]!.legs.map(l => l === ride ? { ...l, ...boarding, scheduled: undefined, later: all.slice(i + 1) } : l),
  }), 0, false, vehicles, now));
  const reports = vehicles.map(v => v.time).filter(t => t <= now);
  return answer([...found, ...later].map(trip => way(trip, down)), reports.length ? reports.reduce((a, b) => Math.max(a, b)) : undefined);
}
