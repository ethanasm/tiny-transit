// Muni (511.org GTFS-Realtime) vehicle positions and trip updates to contract vehicles and trips.
import type { Direction, StaticData, TripPrediction, TripStop, Vehicle } from "./contract";
import { inBounds, type Bounds } from "./geo";
import { decodeFeed, type RtFeed, type RtStopTimeUpdate, type RtTrip } from "./gtfsrt";
import { carsFor, type TripIndex } from "./lines";

/** Maps agency-prefixed stop id to the corridor place that holds it. */
export function placeIndex(staticData: StaticData): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of staticData.places) for (const s of p.stops) m.set(s.id, p.id);
  return m;
}

function muniDirection(trip: RtTrip, index: TripIndex | undefined): Direction | null {
  const inbound = index?.muni.routes[trip.routeId]?.inboundDirectionId;
  if (inbound === undefined || inbound === null || trip.directionId === null) return null;
  return trip.directionId === inbound ? "inbound" : "outbound";
}

function muniHeadsign(trip: RtTrip, index: TripIndex | undefined): string {
  if (!index) return "";
  const byTrip = index.muni.trips[trip.tripId];
  if (byTrip !== undefined) return index.headsigns[byTrip] ?? "";
  const usual = trip.directionId === null ? null : index.muni.routes[trip.routeId]?.headsigns[trip.directionId];
  return usual === null || usual === undefined ? "" : (index.headsigns[usual] ?? "");
}

/** The future corridor stops of one trip update, in travel order. */
export function corridorStops(
  updates: RtStopTimeUpdate[],
  prefix: string,
  places: Map<string, string>,
  now: number,
  stationOf: (stopId: string) => string = (s) => s,
): TripStop[] {
  const out: TripStop[] = [];
  for (const u of updates) {
    if (u.scheduleRelationship === 1) continue; // skipped
    const arrive = u.arrival ?? u.departure;
    const depart = u.departure ?? u.arrival;
    if (arrive === null || depart === null) continue;
    const stopId = `${prefix}${stationOf(u.stopId)}`;
    const placeId = places.get(stopId);
    if (!placeId || Math.max(arrive, depart) < now) continue;
    out.push({ stopId, placeId, arrive: Math.min(arrive, depart), depart: Math.max(arrive, depart) });
  }
  return out;
}

/** Every vehicle in service, wherever it is, and each reporting vehicle's current trip (for vehicleOnTrip). */
export function muniVehicles(
  vp: RtFeed,
  now: number,
  index?: TripIndex,
): { vehicles: Vehicle[]; tripOfVehicle: Record<string, string> } {
  const tripOfVehicle: Record<string, string> = {};
  const vehicles: Vehicle[] = [];
  for (const e of vp.entities) {
    const v = e.vehicle;
    if (!v || !v.vehicleId) continue;
    if (v.trip?.tripId) tripOfVehicle[`muni:${v.vehicleId}`] = v.trip.tripId;
    const p = v.position;
    if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    if (!v.trip?.routeId) continue;
    const line = v.trip.routeId;
    vehicles.push({
      id: `muni:${v.vehicleId}`,
      agency: "muni",
      line,
      headsign: muniHeadsign(v.trip, index),
      label: v.vehicleLabel || v.vehicleId,
      direction: muniDirection(v.trip, index),
      bearing: p.bearing,
      cars: carsFor("muni", line),
      source: "gps",
      fixTime: Math.min(v.timestamp ?? vp.timestamp, now),
      tripId: v.trip.tripId || null,
      lat: Math.round(p.lat * 1e6) / 1e6,
      lon: Math.round(p.lon * 1e6) / 1e6,
    });
  }
  return { vehicles, tripOfVehicle };
}

/** Trips with a remaining corridor stop. vehicleOnTrip is false until markOnTrip sets it. */
export function muniTrips(tu: RtFeed, staticData: StaticData, now: number, index?: TripIndex): TripPrediction[] {
  const places = placeIndex(staticData);
  const trips: TripPrediction[] = [];
  for (const e of tu.entities) {
    const t = e.tripUpdate;
    if (!t || !t.trip.tripId || t.trip.scheduleRelationship === 3) continue; // 3: canceled
    const stops = corridorStops(t.stopTimeUpdates, "muni:", places, now);
    if (!stops.length) continue;
    stops.sort((a, b) => a.arrive - b.arrive);
    trips.push({
      tripId: t.trip.tripId,
      agency: "muni",
      line: t.trip.routeId,
      headsign: muniHeadsign(t.trip, index),
      direction: muniDirection(t.trip, index),
      vehicleId: t.vehicleId ? `muni:${t.vehicleId}` : null,
      vehicleOnTrip: false,
      stops,
    });
  }
  return trips;
}

/** Sets vehicleOnTrip from the positions feed: true only when that vehicle reports this trip id. */
export function markOnTrip(trips: TripPrediction[], tripOfVehicle: Record<string, string>): TripPrediction[] {
  return trips.map((t) => ({ ...t, vehicleOnTrip: t.vehicleId !== null && tripOfVehicle[t.vehicleId] === t.tripId }));
}

/**
 * The vehicles a corridor rider needs: those inside the box, and those still outside it on a trip
 * that has yet to reach a corridor stop, so a trip's train has a position before it is on the map.
 */
export function corridorVehicles(vehicles: Vehicle[], trips: TripPrediction[], bounds: Bounds): Vehicle[] {
  const coming = new Set(trips.filter((t) => t.vehicleOnTrip).map((t) => t.vehicleId));
  return vehicles.filter((v) => inBounds(bounds, v) || coming.has(v.id));
}

/**
 * Vehicles in or on their way to the corridor (corridorVehicles) and trips with a remaining corridor stop.
 * Vehicles that report no trip (not in service) are left out: their line is unknown.
 * Throws FeedDecodeError if either feed does not decode.
 */
export function normaliseMuni(
  positions: Uint8Array,
  tripUpdates: Uint8Array,
  staticData: StaticData,
  now: number,
  index?: TripIndex,
): { vehicles: Vehicle[]; trips: TripPrediction[] } {
  const vp = decodeFeed(positions);
  const tu = decodeFeed(tripUpdates);
  const { vehicles, tripOfVehicle } = muniVehicles(vp, now, index);
  const trips = markOnTrip(muniTrips(tu, staticData, now, index), tripOfVehicle);
  return { vehicles: corridorVehicles(vehicles, trips, staticData.bounds), trips };
}
