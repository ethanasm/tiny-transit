// What the vehicle card says about one vehicle, from a snapshot: its run, its next corridor stops.
import type { Agency, Direction, Snapshot, StaticData, TripPrediction, Vehicle } from "./contract";

export interface NextStop {
  placeId: string;
  placeName: string;
  stopId: string;
  /** When it is predicted to reach the stop; its departure if the arrival is already past. */
  at: number;
}

export interface VehicleInfo {
  vehicleId: string;
  agency: Agency;
  line: string;
  /** The vehicle's headsign, else its run's, else "". */
  headsign: string;
  direction: Direction | null;
  label: string;
  cars: number;
  source: Vehicle["source"];
  fixTime: number;
  /** The run it is on now, or null when the snapshot has none for it. */
  tripId: string | null;
  /** Its upcoming corridor stops, soonest first, one per place, at most `max`. */
  nextStops: NextStop[];
  /** How many more corridor stops it has after `nextStops`. */
  moreStops: number;
  /** The last corridor place on its run: predictions stop there. Null with no run. */
  lastOnMap: string | null;
}

export const MAX_NEXT_STOPS = 5;

/**
 * The run a vehicle is on now. A run counts only when the feed says the vehicle is reporting
 * itself on it (vehicleOnTrip): a run that only names the vehicle is its next one.
 */
export function tripForVehicle(v: Vehicle, snapshot: Snapshot): TripPrediction | null {
  const on = snapshot.trips.filter((t) => t.vehicleOnTrip && t.vehicleId === v.id);
  return on.find((t) => t.tripId === v.tripId) ?? on[0] ?? null;
}

export function vehicleInfo(v: Vehicle, snapshot: Snapshot, staticData: StaticData, now: number, max = MAX_NEXT_STOPS): VehicleInfo {
  const trip = tripForVehicle(v, snapshot);
  const names = new Map(staticData.places.map((p) => [p.id, p.name]));
  const upcoming: NextStop[] = [];
  const seen = new Set<string>();
  for (const s of trip?.stops ?? []) {
    if (s.depart < now || seen.has(s.placeId)) continue;
    seen.add(s.placeId);
    upcoming.push({ placeId: s.placeId, placeName: names.get(s.placeId) ?? s.placeId, stopId: s.stopId, at: s.arrive >= now ? s.arrive : s.depart });
  }
  const last = trip?.stops[trip.stops.length - 1];
  return {
    vehicleId: v.id,
    agency: v.agency,
    line: v.line,
    headsign: v.headsign || trip?.headsign || "",
    direction: v.direction ?? trip?.direction ?? null,
    label: v.label,
    cars: v.cars,
    source: v.source,
    fixTime: v.fixTime,
    tripId: trip?.tripId ?? null,
    nextStops: upcoming.slice(0, max),
    moreStops: Math.max(0, upcoming.length - max),
    lastOnMap: last ? (names.get(last.placeId) ?? last.placeId) : null,
  };
}
