// The agencies' own arrival predictions, for the trains and Muni buses on All SF.
import { type BusTimes, goesOn, packTimes, type StopTime, stopsKey, unpackTimes } from "../../shared/src/city-bus-times";
import type { RtFeed } from "../../shared/src/gtfsrt";
import bus from "../../web/public/sf/bus.json";
import rail from "../../web/public/sf/rail.json";
import type { CityVehicle } from "./sf-vehicles";
import busStops from "./sf-bus-stops.json";
import stopNames from "./sf-muni-stops.json";

/** Predicted arrival in Unix seconds at each stop ahead, by the stop's name on the city map. */
export type StopTimes = Record<string, number>;

/** One Muni trip's predictions: by name for a train, packed for a bus. */
export interface CityTrip {
  tripId: string;
  line: string;
  direction: number | null;
  vehicleId: string;
  stops: StopTimes;
  due?: BusTimes;
}

/** Seconds a stop is still sent after its predicted time, for a train that is running late. */
const GRACE = 60;
/** Seconds after which a set of predictions is too old to use. */
export const PREDICTIONS_LAST = 600;
/** Seconds ahead within which a vehicle's next trip is worth sending. */
const NEXT_WITHIN = 3600;
/** The same for each stop of a bus. There are far more of them. */
const BUS_WITHIN = 2700;

const lines = new Set(rail.routes.filter((r) => r.agency === "muni").map((r) => r.line));
const names = new Map(Object.entries(stopNames));

const busNames = new Map<string, string>();
for (const { line, stops } of bus.routes as { line: string; stops?: { name: string }[] }[]) stops?.forEach(({ name }, i) => {
  const code = busStops[line as keyof typeof busStops]?.[i];
  if (code && !busNames.has(code)) busNames.set(code, name);
});
/** What the city map calls a Muni stop, by 511's code. */
export const stopNameOf = (code: string): string | undefined => names.get(code) ?? busNames.get(code);

/** Where each code is in a bus line's list of stops, by line and direction. A loop can call at one twice. */
const places = new Map<string, Map<string, number[]>>();
const codes: Record<string, string[]> = busStops;
/** The stops off a line's usual way, by line, direction and code. They are listed after it, so they say nothing of the order. */
const branches = new Map<string, number>();
const keys = new Map<string, number>();
const routes: { line: string; stops?: { name: string; direction: number; variant?: boolean }[] }[] = bus.routes;
for (const { line, stops } of routes) {
  if (stops) keys.set(line, stopsKey(stops));
  stops?.forEach(({ direction, variant }, index) => {
    const code = codes[line]?.[index];
    const key = `${line}:${direction}`;
    if (code && variant) branches.set(`${key}:${code}`, index);
    if (!code || variant) return;
    if (!places.has(key)) places.set(key, new Map());
    const at = places.get(key)!;
    at.set(code, [...(at.get(code) ?? []), index]);
  });
}

/** The one way that a bus line calls at a stop, which Muni's notices leave out. Null for both, or when it isn't known. */
export function wayAt(line: string, code: string): 0 | 1 | null {
  const [out, back] = [0, 1].map((way) => places.get(`${line}:${way}`)?.has(code));
  return out === back ? null : out ? 0 : 1;
}

/** A bus trip's times in the order of its line's stops, leaving out any that go back on the way or in time. */
function busTimes(line: string, direction: number | null, updates: NonNullable<RtFeed["entities"][number]["tripUpdate"]>["stopTimeUpdates"]): { times: StopTime[]; goesOn: boolean } {
  const at = places.get(`${line}:${direction}`);
  const out: StopTime[] = [];
  let goesOn = false;
  for (const u of at ? updates : []) {
    // With nothing but skipped stops left, the trip ends at the last that it makes.
    if (u.scheduleRelationship === 1) continue;
    const time = u.arrival ?? u.departure;
    const last = out.at(-1);
    const index = at!.get(u.stopId)?.find((i) => i > (last?.index ?? -1));
    // One that can't be placed still says that the trip goes past the last that can.
    goesOn = time === null || index === undefined || time < (last?.at ?? 0);
    if (!goesOn) out.push({ index: index!, at: time! });
  }
  return { times: out, goesOn };
}

/** A trip's stops as the map has them, with null for one that it doesn't. They have to be all of them, in order. */
export function namedStops(line: string, direction: number | null, stopIds: readonly string[]): ({ name: string; index?: number } | null)[] {
  if (lines.has(line)) return stopIds.map((id) => (names.has(id) ? { name: names.get(id)! } : null));
  const at = places.get(`${line}:${direction}`), stops = routes.find((r) => r.line === line)?.stops ?? [];
  let last = -1;
  return stopIds.map((id) => {
    const index = at?.get(id)?.find((i) => i > last);
    if (index === undefined) return null;
    last = index;
    return { name: stops[index]!.name, index };
  });
}

/** A stop off the line's usual way, which `namedStops` leaves out. */
export function branchStop(line: string, direction: number | null, stopId: string): { name: string; index: number } | null {
  const index = branches.get(`${line}:${direction}:${stopId}`);
  return index === undefined ? null : { name: routes.find((r) => r.line === line)!.stops![index]!.name, index };
}

export function cityTrips(feed: RtFeed): CityTrip[] {
  const out: CityTrip[] = [];
  for (const { tripUpdate } of feed.entities) {
    if (!tripUpdate?.vehicleId || !tripUpdate.trip.tripId) continue;
    const { trip, stopTimeUpdates, vehicleId } = tripUpdate;
    if (trip.scheduleRelationship === 3) continue;
    if (!lines.has(trip.routeId)) {
      const { times, goesOn } = busTimes(trip.routeId, trip.directionId, stopTimeUpdates);
      if (times.length) {
        out.push({ tripId: trip.tripId, line: trip.routeId, direction: trip.directionId, vehicleId: `muni:${vehicleId}`, stops: {}, due: packTimes(keys.get(trip.routeId)!, times, goesOn) });
      }
      continue;
    }
    const stops: StopTimes = {};
    for (const u of stopTimeUpdates) {
      const at = u.arrival ?? u.departure;
      const name = names.get(u.stopId);
      if (u.scheduleRelationship === 1 || at === null || !name) continue;
      // Two platforms of one name in a row: the first is where to board.
      stops[name] = Math.min(at, stops[name] ?? Infinity);
    }
    if (Object.keys(stops).length) {
      out.push({ tripId: trip.tripId, line: trip.routeId, direction: trip.directionId, vehicleId: `muni:${vehicleId}`, stops });
    }
  }
  return out;
}

const first = ({ stops, due }: CityTrip) => due ? due[2]! : Math.min(...Object.values(stops));

/** Always with the last stop, even when overdue, because it says where a short trip ends. */
function ahead(stops: StopTimes, now: number): StopTimes {
  const last = Math.max(...Object.values(stops));
  return Object.fromEntries(Object.entries(stops).filter(([, at]) => at >= now - GRACE || at === last));
}

function busAhead(due: BusTimes, now: number): BusTimes {
  const times = unpackTimes(due[0]!, due)!, last = times.at(-1)!;
  return packTimes(due[0]!, times.filter(({ at }) => at >= now - GRACE && at - now < BUS_WITHIN), goesOn(due) || last.at - now >= BUS_WITHIN);
}

/**
 * The vehicles with their predictions, and those of the trip each makes next. A prediction counts only
 * for the trip that the vehicle itself reports.
 */
export function withPredictions(
  vehicles: CityVehicle[],
  trips: CityTrip[],
  tripOfVehicle: Record<string, string>,
  signOf: (line: string, direction: number | null, tripId: string) => string | undefined,
  now: number,
): CityVehicle[] {
  const byVehicle = new Map<string, CityTrip[]>();
  for (const t of trips) byVehicle.set(t.vehicleId, [...(byVehicle.get(t.vehicleId) ?? []), t]);
  return vehicles.map((v) => {
    const own = byVehicle.get(v.id);
    const current = own?.find((t) => t.tripId === tripOfVehicle[v.id] && t.line === v.line);
    if (!own || !current) return v;
    const next = own
      .filter((t) => t !== current && first(t) >= first(current) && first(t) - now < NEXT_WITHIN)
      .sort((a, b) => first(a) - first(b))[0];
    if (current.due) {
      const due = busAhead(current.due, now), after = next?.due ? busAhead(next.due, now) : [];
      const direction = next?.direction;
      return {
        ...v, ...(due.length && { due }),
        // A bus that changes line at the end of its trip is left for its own report to say so.
        ...(after.length && next!.line === v.line && (direction === 0 || direction === 1) && {
          later: { direction, destination: signOf(v.line, direction, next!.tripId), due: after },
        }),
      };
    }
    const later = next && (next.direction === 0 || next.direction === 1) ? ahead(next.stops, now) : undefined;
    return {
      ...v,
      stops: ahead(current.stops, now),
      ...(later && { next: { line: next!.line, direction: next!.direction as 0 | 1, destination: signOf(next!.line, next!.direction, next!.tripId), stops: later } }),
    };
  });
}
