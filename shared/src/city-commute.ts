// A saved commute as it stands now: which vehicle to take, when to leave for it and what comes after it. Planned
// afresh from the latest reports each time, so that nothing of an earlier day is ever shown.
import { type Leg, type Place, type Trip, type Vehicle, type Working, trips } from "./city-planner";
import { journeys } from "./city-journeys";
import { follow } from "./city-trip";
import { project, unproject } from "./city-places";
import { metres } from "./city-walk";
import { APART, type Commute, type CommuteEnd, leaveAfter } from "./commutes";

/** `live` is the agency's own prediction, `estimated` is worked out or from the timetable, and a `guess` has no vehicle in sight. */
export type Confidence = "live" | "estimated" | "guess";
export type Way = {
  trip: Trip;
  /** Unix seconds: when to set off, or to board where the trip starts at the stop. Not on foot all the way, or without a vehicle. */
  leaveAt?: number;
  arriveAt: number;
  /** How sure `leaveAt` is, and `arriveAt`, which every ride has a part in. Not for a trip that is all on foot. */
  confidence?: { leave: Confidence; arrive: Confidence };
  /** Unix seconds of the oldest report among the vehicles that the trip takes. */
  updated?: number;
};
export type CommuteNow =
  /** Where the rider is isn't known, or isn't on the map. */
  | { state: "locate" }
  /** The rider is there already. */
  | { state: "there" }
  | { state: "none" }
  | Way & { state: "trip"; commute: Commute;
    /** What to take instead for a later start: of the ways that leave after this one, the first to get there. */
    next?: Way };

/** Seconds later that the next option has to leave, to be of use to someone who can't make the first. */
const LATER = 60;
/** The services that call at a station change with the map's filters, so they aren't kept. */
const SERVICES = /^(Muni|BART|Caltrain)( · (Muni|BART|Caltrain))*$/;

/** One end of a commute, from a place on the map. */
export function commuteEnd({ name, detail, x, y }: Place): CommuteEnd | "here" {
  return name === "My location" ? "here" : { name, detail: SERVICES.test(detail) ? "Station" : detail, ...unproject({ x, y }) };
}

/** Back from `commuteEnd`, for the planner. */
export const commutePlace = ({ name, detail, lat, lon }: CommuteEnd): Place => ({ name, detail, ...project(lat, lon) });
const rides = (trip: Trip) => trip.legs.filter(l => l.kind === "ride");
const direct = (trip: Trip) => rides(trip).length <= 1;
const seen = (ride: Leg) => !!ride.vehicleId || !!ride.scheduled;
// BART's times are estimates on every screen.
const sure = (ride: Leg): Confidence => !seen(ride) ? "guess" : ride.vehicleId && ride.predicted && !ride.scheduled && ride.mode !== "bart" ? "live" : "estimated";

function way(trip: Trip, updated?: number): Way {
  const all = rides(trip).map(sure), arriveAt = trip.legs.at(-1)!.endAt!;
  if (!all.length) return { trip, arriveAt };
  const arrive = (["guess", "estimated", "live"] as const).find(c => all.includes(c))!;
  return {
    trip, ...(all[0] !== "guess" && { leaveAt: trip.legs[0]!.startAt! }), arriveAt, confidence: { leave: all[0]!, arrive },
    ...(updated !== undefined && { updated }),
  };
}

/** Before the rider sets off, the first walk has no times of its own. Left on, they say that it has begun. */
const waiting = (trip: Trip): Trip => ({
  ...trip, legs: trip.legs.map((l, i) => i === 0 && l.kind === "walk" ? { ...l, startAt: undefined, endAt: undefined } : l),
});

/** With no reports coming in, nothing that was predicted still is. */
const unconfirmed = (trip: Trip): Trip => ({ ...trip, legs: trip.legs.map(l => l.kind === "ride" ? { ...l, predicted: false } : l) });

/**
 * The same way on a later vehicle, with the rest of the trip after it. Not with a wait for a BART train that its feed
 * would list: `follow` doesn't know which feeds work, so its guess at the wait can beat what `trips` knows.
 */
function onLater(trip: Trip, vehicles: Vehicle[], now: number, known?: Working): Trip[] {
  const [ride] = rides(trip);
  return (ride?.later ?? []).flatMap((boarding, i, all) => {
    if (!boarding.vehicleId) return [];
    const next = follow(waiting({
      ...trip, legs: trip.legs.map(l => l === ride ? { ...l, ...boarding, scheduled: undefined, later: all.slice(i + 1) } : l),
    }), 0, false, vehicles, now);
    return rides(next).every(l => seen(l) || !(l.mode === "bart" && known?.bart)) && rides(next)[0]!.vehicleId === boarding.vehicleId ? [next] : [];
  });
}

/** An earlier answer's trip with the walk to it as it is now, or null once its first vehicle can't be caught. */
function held(trip: Trip, here: Place | null, now: number): Trip | null {
  const [ride] = rides(trip), first = trip.legs[0]!;
  if (!ride || !seen(ride)) return null;
  const minutes = Math.max(0, Math.round((trip.legs.at(-1)!.endAt! - now) / 60));
  if (first === ride) return ride.startAt! >= now ? { ...trip, minutes } : null;
  const walk = here ? follow(waiting(trip), 0, false, [], now, here).legs[0]! : first;
  const startAt = ride.startAt! - (walk.minutes + (ride.platform ?? 0)) * 60;
  return startAt < now ? null : {
    ...trip, minutes, walking: trip.walking - first.minutes + walk.minutes,
    legs: trip.legs.map((l, i) => i ? l : { ...walk, startAt, endAt: startAt + walk.minutes * 60 }),
  };
}

/**
 * `here` is where the rider is, if that is known. `down` says that the reports can't be had any more, and then `before`,
 * the last answer, stands for as long as its vehicle can be caught. `buses` plans with Muni's buses too.
 * Only then does the commute's time to leave after count.
 */
export function commuteNow(commute: Commute, here: Place | null, vehicles: Vehicle[], now: number,
  { known, down = false, before, buses = false }: { known?: Working; down?: boolean; before?: CommuteNow; buses?: boolean } = {}): CommuteNow {
  const from = commute.from === "here" ? here : commutePlace(commute.from), to = commutePlace(commute.to);
  // Two saved places are never this close, but on a steep slope the map can draw them so.
  if (commute.from === "here" && from && metres([from, to]) <= APART) return { state: "there" };
  const answer = (ways: Way[]): CommuteNow => {
    const [first, ...others] = ways;
    if (!first) return { state: "none" };
    const own = rides(first.trip)[0]?.vehicleId, after = first.leaveAt === undefined ? now : first.leaveAt + LATER;
    const next = others.filter(w => w.leaveAt !== undefined && w.leaveAt >= after && (!own || rides(w.trip)[0]!.vehicleId !== own))
      .sort((a, b) => (commute.direct ? Number(direct(b.trip)) - Number(direct(a.trip)) : 0) || a.arriveAt - b.arriveAt)[0];
    return { state: "trip", commute, ...first, ...(next && { next }) };
  };

  if (down && before?.state === "trip" && JSON.stringify(before.commute) === JSON.stringify(commute)) {
    const still = [before, ...(before.next ? [before.next] : [])].flatMap(({ trip, updated }) => {
      const kept = held(trip, commute.from === "here" ? here : null, now);
      return kept ? [way(unconfirmed(kept), updated)] : [];
    });
    if (still.length) return answer(still);
  }
  if (!from) return { state: "locate" };

  const all = buses ? journeys(from, to, vehicles, now, commute.avoid, known, undefined, leaveAfter(commute, now)) : trips(from, to, vehicles, now, commute.avoid, known);
  // The best stay first within each.
  const found = commute.direct ? [...all.filter(direct), ...all.filter(t => !direct(t))] : all;
  const reported = new Map<string, number>();
  for (const v of vehicles) reported.set(v.id, Math.max(v.time, reported.get(v.id) ?? 0));
  return answer([...found, ...(found[0] ? onLater(found[0], vehicles, now, known) : [])].map(trip => {
    const times = rides(trip).flatMap(l => reported.get(l.vehicleId) ?? []);
    return way(down ? unconfirmed(trip) : trip, times.length ? Math.min(...times) : undefined);
  }));
}
