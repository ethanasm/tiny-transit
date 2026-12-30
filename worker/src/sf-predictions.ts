// The agencies' own arrival predictions, for the trains on All SF.
import type { RtFeed } from "../../shared/src/gtfsrt";
import rail from "../../web/public/sf/rail.json";
import type { CityVehicle } from "./sf-vehicles";
import stopNames from "./sf-muni-stops.json";

/** Predicted arrival in Unix seconds at each stop ahead, by the stop's name on the city map. */
export type StopTimes = Record<string, number>;

/** One Muni rail trip's predictions. */
export interface CityTrip {
  tripId: string;
  line: string;
  direction: number | null;
  vehicleId: string;
  stops: StopTimes;
}

/** Seconds a stop is still sent after its predicted time, for a train that is running late. */
const GRACE = 60;
/** Seconds after which a set of predictions is too old to use. */
export const PREDICTIONS_LAST = 600;
/** Seconds ahead within which a vehicle's next trip is worth sending. */
const NEXT_WITHIN = 3600;

const lines = new Set(rail.routes.filter((r) => r.agency === "muni").map((r) => r.line));
const names = new Map(Object.entries(stopNames));

export function cityTrips(feed: RtFeed): CityTrip[] {
  const out: CityTrip[] = [];
  for (const { tripUpdate } of feed.entities) {
    if (!tripUpdate?.vehicleId || !tripUpdate.trip.tripId) continue;
    const { trip, stopTimeUpdates, vehicleId } = tripUpdate;
    if (trip.scheduleRelationship === 3 || !lines.has(trip.routeId)) continue;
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

const first = (stops: StopTimes) => Math.min(...Object.values(stops));

/** Always with the last stop, even when overdue, because it says where a short trip ends. */
function ahead(stops: StopTimes, now: number): StopTimes {
  const last = Math.max(...Object.values(stops));
  return Object.fromEntries(Object.entries(stops).filter(([, at]) => at >= now - GRACE || at === last));
}

/**
 * The trains with their predictions, and those of the trip each makes next. A prediction counts only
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
      .filter((t) => t !== current && first(t.stops) >= first(current.stops) && first(t.stops) - now < NEXT_WITHIN)
      .sort((a, b) => first(a.stops) - first(b.stops))[0];
    const later = next && (next.direction === 0 || next.direction === 1) ? ahead(next.stops, now) : undefined;
    return {
      ...v,
      stops: ahead(current.stops, now),
      ...(later && { next: { line: next!.line, direction: next!.direction as 0 | 1, destination: signOf(next!.line, next!.direction, next!.tripId), stops: later } }),
    };
  });
}
