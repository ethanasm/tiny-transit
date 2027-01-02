// One vehicle on one trip, for a shared ride link (share.ts): where it is, and whether it has come to the
// rider's stop. Made from what the map fetches anyway.
import { stopsKey, unpackTimes } from "../../shared/src/city-bus-times";
import bus from "../../web/public/sf/bus.json";
import type { Along, Stop } from "./muni-place";
import type { PublicCityVehicle } from "./public-data";
import type { CityTrip } from "./sf-predictions";

/** A stop that the trip has yet to make, by its name on the map. `index` is its place in a bus line's list of stops. */
export interface Call {
  name: string;
  at: number;
  index?: number;
}

export interface Sighting {
  /** The trip asked about, or else the one that the vehicle is on. Null when that isn't known. */
  trip: string | null;
  line: string | null;
  /** Muni's only. A BART train's id is its trip's, which goes one way. */
  direction: number | null;
  /** In the order of the trip, and empty once it has none left in the city. Null when there is no recent word of this vehicle on this trip. */
  calls: Call[] | null;
  /** The predictions are recent, so a trip that isn't in them has ended or been dropped. */
  known: boolean;
  /** By the vehicle's own recent word, which goes before the predictions. Null when it gives none for this trip, and for BART. */
  along: Along | null;
  /** The vehicle was heard from last without saying which trip it is on, however long ago if Muni's positions are down. It may have ended this one, or say so again in some minutes. */
  unnamed: boolean;
  /** Null unless the vehicle was last seen on this very trip. It has no times of arrival in it. */
  vehicle: PublicCityVehicle | null;
  /** The agency's positions are behind. */
  stale: boolean;
}

/** What a link is for. */
export interface Ride {
  vehicle: string;
  trip: string;
  line: string;
  stop: string;
  stopIndex: number | null;
  /** When it was last expected at the stop. */
  arrives: number;
}

/** Seconds after the expected time at which it counts as there with no word of the trip, as after its last stop, or is no longer shown. */
const SURELY_THERE = 300;
/** Seconds by which a stop's time can be off and still be told from the one before it. */
const SLACK = 120;

type BusStop = { name: string; direction: number; variant?: boolean };
const busStops = new Map<string, BusStop[]>((bus.routes as { line: string; stops?: BusStop[] }[]).map((r) => [r.line, r.stops ?? []]));

/** Null for a bus whose times were kept by a version with another list of stops. */
export function callsOf({ line, stops, due }: CityTrip): Call[] | null {
  if (!due) return namedCalls(stops);
  const list = busStops.get(line) ?? [];
  return unpackTimes(stopsKey(list), due)?.map(({ index, at }) => ({ name: list[index]!.name, at, index })) ?? null;
}

export const namedCalls = (stops: Record<string, number>): Call[] => Object.entries(stops).map(([name, at]) => ({ name, at })).sort((a, b) => a.at - b.at);

/** The stop that the rider means. `index` tells two of one name apart, and without it the first is meant. */
export const callAt = (calls: readonly Call[], name: string, index?: number | null): Call | undefined =>
  calls.find((c) => c.name === name && (index == null || c.index === index));

/**
 * Whether the ride is over, and if not, when the vehicle is expected now. A vehicle that says where it is on the
 * trip is believed. Otherwise it goes by the predictions: a stop that is still listed hasn't been made, even when its time has passed: in recorded feeds, one link in 40 ended too soon when that was
 * enough. Muni's list is four minutes old at most while anyone is watching, and then the stop is gone from it.
 * `arrived`: it is over because the vehicle came, and not for want of any word of it.
 * `due`: it should be there by now, but the predictions are too old to say so.
 */
export function progress(ride: Ride, { calls, known, along, unnamed }: Pick<Sighting, "calls" | "known" | "along" | "unnamed">, now: number): { over: boolean; arrived: boolean; due: boolean; arrives: number } {
  const call = calls && callAt(calls, ride.stop, ride.stopIndex);
  if (along) {
    const here = (s: Stop) => s.name === ride.stop && (ride.stopIndex === null || s.index === ride.stopIndex);
    // First those behind it: two platforms of one name in a row are one stop.
    const made = along.made.some(here);
    if (made || along.left.some(here)) return { over: made, arrived: made, due: false, arrives: call?.at ?? ride.arrives };
  }
  if (call) return { over: false, arrived: false, due: now >= call.at + SURELY_THERE, arrives: call.at };
  const next = calls?.[0];
  // The stop is gone, and the next is past it. One that is skipped is gone while stops before it are still to come.
  const past = next ? (ride.stopIndex !== null && next.index !== undefined ? next.index > ride.stopIndex : next.at >= ride.arrives - SLACK) : calls !== null;
  const due = now >= ride.arrives + SURELY_THERE;
  // A vehicle that has dropped its trip can take it up again, in recorded feeds up to 40 minutes later, and meanwhile Muni also takes stops
  // off the list that it hasn't made. So nothing says that it came, until it is on a trip again or the link's time is up.
  return { over: !unnamed && (past || (due && known)), arrived: !unnamed && past, due, arrives: ride.arrives };
}

/** BART's stations in the city from north to south, by their names on the map. Every train makes them all. */
const BART = ["Embarcadero", "Montgomery", "Powell", "Civic Center", "16th Street / Mission", "24th Street / Mission", "Glen Park", "Balboa Park"];

/**
 * How far the vehicle has come, as a share of the way in stops from the first one that its trip makes in the city.
 * That one is the same for every rider of the trip, so it doesn't say where this one got on. Null when it isn't known.
 */
export function headway(ride: Pick<Ride, "vehicle" | "stop" | "stopIndex">, { calls, along }: Pick<Sighting, "calls" | "along">): { from: string; done: number } | null {
  let names: string[], next: number, to: number;
  if (ride.vehicle.startsWith("bart:")) {
    const first = calls?.[0];
    if (!first) return null;
    const south = BART.indexOf(calls.at(-1)!.name) > BART.indexOf(first.name) || (calls.length === 1 && first.name === BART.at(-1));
    names = south ? BART : BART.toReversed();
    [next, to] = [names.indexOf(first.name), names.indexOf(ride.stop)];
  } else {
    if (!along) return null;
    const stops = [...along.made, ...along.left];
    names = stops.map((s) => s.name);
    next = along.made.length;
    to = stops.findIndex((s, i) => i >= next && s.name === ride.stop && (ride.stopIndex === null || s.index === ride.stopIndex));
  }
  // On its way to `next`, so halfway there from the one before.
  return to > 0 && next >= 0 && next <= to ? { from: names[0]!, done: Math.max(0, next - 0.5) / to } : null;
}
