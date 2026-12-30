// Direct trip options between two corridor places, from a snapshot.
import type { LatLon, Place, Snapshot, StaticData, TripOption } from "./contract";
import { metresBetween } from "./project";

export class UnknownPlaceError extends Error {
  constructor(readonly placeId: string) {
    super(`unknown place ${placeId}`);
    this.name = "UnknownPlaceError";
  }
}

const MAX_OPTIONS = 10;

/**
 * Every trip that stops in the origin place, boarding at or after `now`, and later in the
 * destination place, soonest arrival first, at most 10.
 */
export function tripOptions(
  snapshot: Snapshot,
  staticData: StaticData,
  originPlaceId: string,
  destPlaceId: string,
  now: number,
): TripOption[] {
  for (const id of [originPlaceId, destPlaceId]) {
    if (!staticData.places.some((p) => p.id === id)) throw new UnknownPlaceError(id);
  }
  if (originPlaceId === destPlaceId) return [];

  const stopNames = new Map(staticData.places.flatMap((p) => p.stops.map((s) => [s.id, s.name] as const)));
  const vehicles = new Map(snapshot.vehicles.map((v) => [v.id, v]));
  const options: TripOption[] = [];
  for (const t of snapshot.trips) {
    const bi = t.stops.findIndex((s) => s.placeId === originPlaceId && s.depart >= now);
    if (bi < 0) continue;
    const board = t.stops[bi]!;
    const alight = t.stops.slice(bi + 1).find((s) => s.placeId === destPlaceId);
    if (!alight) continue;
    const onTrip = t.vehicleId !== null && t.vehicleOnTrip;
    const vehicle = t.vehicleId ? vehicles.get(t.vehicleId) : undefined;
    const label = vehicle?.label ?? (t.agency === "muni" && t.vehicleId ? t.vehicleId.replace(/^muni:/, "") : "");
    options.push({
      tripId: t.tripId,
      agency: t.agency,
      line: t.line,
      headsign: t.headsign,
      vehicleId: t.vehicleId,
      vehicleLabel: label,
      boardStopId: board.stopId,
      boardStopName: stopNames.get(board.stopId) ?? "",
      boardAt: board.depart,
      alightStopId: alight.stopId,
      arriveAt: alight.arrive,
      status: !onTrip ? "assigned" : t.agency === "bart" ? "estimated" : "live",
    });
  }
  options.sort((a, b) => a.arriveAt - b.arriveAt || a.boardAt - b.boardAt);
  return options.slice(0, MAX_OPTIONS);
}

/** The place with a stop nearest to p, or null when none is within maxMetres. */
export function nearestPlace(staticData: StaticData, p: LatLon, maxMetres: number): Place | null {
  let best: Place | null = null;
  let bestD = Infinity;
  for (const place of staticData.places) {
    const d = Math.min(metresBetween(p, place), ...place.stops.map((s) => metresBetween(p, s)));
    if (d < bestD) ((best = place), (bestD = d));
  }
  return bestD <= maxMetres ? best : null;
}
