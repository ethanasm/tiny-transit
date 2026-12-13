// The page reaches trip logic only through this file. Workstream A is writing the real
// tripOptions and nearestPlace in @tms/shared (plan task A4); until that lands this is a small
// stand-in with the same signatures. At integration this file becomes:
//   export { tripOptions, nearestPlace, UnknownPlaceError } from "@tms/shared";
import type { LatLon, Place, Snapshot, StaticData, TripOption } from "@tms/shared";
import { metresBetween } from "@tms/shared";

export class UnknownPlaceError extends Error {
  constructor(id: string) {
    super(`unknown place: ${id}`);
    this.name = "UnknownPlaceError";
  }
}

const MAX_OPTIONS = 8;

export function tripOptions(snapshot: Snapshot, staticData: StaticData, originPlaceId: string, destPlaceId: string, now: number): TripOption[] {
  const origin = staticData.places.find((p) => p.id === originPlaceId);
  const dest = staticData.places.find((p) => p.id === destPlaceId);
  if (!origin) throw new UnknownPlaceError(originPlaceId);
  if (!dest) throw new UnknownPlaceError(destPlaceId);
  if (origin.id === dest.id) return [];
  const stopName = new Map(staticData.places.flatMap((p) => p.stops.map((s) => [s.id, s.name] as const)));
  const vehicles = new Map(snapshot.vehicles.map((v) => [v.id, v]));
  const out: TripOption[] = [];
  for (const trip of snapshot.trips) {
    const bi = trip.stops.findIndex((s) => s.placeId === origin.id && s.depart >= now);
    if (bi < 0) continue;
    const alight = trip.stops.slice(bi + 1).find((s) => s.placeId === dest.id);
    if (!alight) continue;
    const board = trip.stops[bi]!;
    const vehicle = trip.vehicleId ? vehicles.get(trip.vehicleId) : undefined;
    const reporting = trip.vehicleId !== null && trip.vehicleOnTrip && vehicle !== undefined;
    out.push({
      tripId: trip.tripId,
      agency: trip.agency,
      line: trip.line,
      headsign: trip.headsign,
      vehicleId: trip.vehicleId,
      vehicleLabel: vehicle?.label ?? (trip.vehicleId?.split(":")[1] ?? ""),
      boardStopId: board.stopId,
      boardStopName: stopName.get(board.stopId) ?? origin.name,
      boardAt: board.arrive,
      alightStopId: alight.stopId,
      arriveAt: alight.arrive,
      status: !reporting ? "assigned" : trip.agency === "bart" ? "estimated" : "live",
    });
  }
  return out.sort((a, b) => a.arriveAt - b.arriveAt).slice(0, MAX_OPTIONS);
}

export function nearestPlace(staticData: StaticData, p: LatLon, maxMetres: number): Place | null {
  let best: Place | null = null;
  let bestD = maxMetres;
  for (const place of staticData.places) {
    const d = metresBetween(p, place);
    if (d <= bestD) {
      best = place;
      bestD = d;
    }
  }
  return best;
}
