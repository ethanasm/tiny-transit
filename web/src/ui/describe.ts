import type { MapManifest, StaticData, TripOption, Vehicle } from "@tms/shared";
import { metresBetween, project } from "@tms/shared";
import { nearestOnLine, shapeLine, toEN } from "../map/geom";
import { findStop, matchShape } from "../vehicles/place";

/** Whole minutes until t, rounded down, never negative. */
export function minutesUntil(t: number, now: number): number {
  return Math.max(0, Math.floor((t - now) / 60));
}

export function formatDistance(m: number): string {
  return m < 500 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
}

type Match = NonNullable<ReturnType<typeof matchShape>>;

/** The named stations either side of a vehicle along its line, within 150 m of the line. */
function stationsAround(match: Match, staticData: StaticData, m: MapManifest): { behind: string | null; ahead: string | null } {
  const line = shapeLine(m, match.shape);
  let behind: { s: number; name: string } | null = null;
  let ahead: { s: number; name: string } | null = null;
  for (const place of staticData.places) {
    if (!place.station) continue;
    const on = nearestOnLine(line, toEN(m, place));
    if (!on || on.dist > 150) continue;
    if (on.s <= match.on.s && (!behind || on.s > behind.s)) behind = { s: on.s, name: place.name };
    if (on.s > match.on.s && (!ahead || on.s < ahead.s)) ahead = { s: on.s, name: place.name };
  }
  return { behind: behind?.name ?? null, ahead: ahead?.name ?? null };
}

/** Metres from a vehicle to a stop, along its line when the stop sits on it, else straight. */
function distanceTo(vehicle: Vehicle, stopId: string | null, match: Match | null, staticData: StaticData, m: MapManifest): number {
  const stop = stopId ? findStop(staticData, stopId) : undefined;
  if (!stop) return NaN;
  let dist = metresBetween(vehicle, stop);
  if (match) {
    const on = nearestOnLine(shapeLine(m, match.shape), toEN(m, stop));
    if (on && on.dist < 150) dist = Math.abs(on.s - match.on.s);
  }
  return dist;
}

function offMap(vehicle: Vehicle, m: MapManifest): string | null {
  const p = project(m, vehicle);
  return p.y < 0 ? "Off the top of the map" : p.y > m.height ? "Off the bottom of the map" : p.x < 0 || p.x > m.width ? "Off the map" : null;
}

/**
 * Where an option's vehicle is now, in a few words for the trip list. `vehicle` is the vehicle as
 * drawn (already moved along its shape), or undefined when the snapshot has no position for it.
 */
export function describeWhere(option: TripOption, vehicle: Vehicle | undefined, staticData: StaticData, m: MapManifest): string {
  if (option.vehicleId === null) return "No vehicle assigned yet";
  if (option.status === "assigned") return "Finishing another run first";
  if (!vehicle) return "Not reporting a position";

  const match = matchShape(vehicle, staticData, m);
  if (vehicle.source === "estimated" && match) {
    const { behind, ahead } = stationsAround(match, staticData, m);
    if (behind && ahead) return `Between ${behind} and ${ahead}`;
    if (ahead) return `On the way to ${ahead}`;
  }

  const dist = distanceTo(vehicle, option.boardStopId, match, staticData, m);
  const off = offMap(vehicle, m);
  if (off) return Number.isFinite(dist) ? `${off}, ${formatDistance(dist)}` : off;

  const underground = match ? match.shape.level !== "street" : false;
  if (Number.isFinite(dist) && dist < 30) return underground ? "At the platform" : "At the stop";
  const where = underground ? "In the tunnel" : "On the street";
  return Number.isFinite(dist) ? `${where}, ${formatDistance(dist)} away` : where;
}

/**
 * Where any vehicle is, for the vehicle card: "In the tunnel, between Montgomery and Powell",
 * "On the street, 120 m from Market & 4th", "At the platform at Powell". `next` is its next stop.
 */
export function describeVehicle(vehicle: Vehicle, next: { stopId: string; placeName: string } | null, staticData: StaticData, m: MapManifest): string {
  const off = offMap(vehicle, m);
  if (off) return off;
  const match = matchShape(vehicle, staticData, m);
  const underground = match ? match.shape.level !== "street" : vehicle.agency === "bart";
  const dist = next ? distanceTo(vehicle, next.stopId, match, staticData, m) : NaN;
  if (next && Number.isFinite(dist) && dist < 30) return `${underground ? "At the platform" : "At the stop"} at ${next.placeName}`;
  const where = underground ? "In the tunnel" : "On the street";
  if (match) {
    const { behind, ahead } = stationsAround(match, staticData, m);
    if (behind && ahead) return `${where}, between ${behind} and ${ahead}`;
  }
  if (next && Number.isFinite(dist)) return `${where}, ${formatDistance(dist)} from ${next.placeName}`;
  return where;
}
