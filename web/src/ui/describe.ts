import type { MapManifest, StaticData, TripOption, Vehicle } from "@tms/shared";
import { metresBetween, project } from "@tms/shared";
import { nearestOnLine, shapeLine, toEN } from "../map/geom";
import { findStop } from "../vehicles/glide";
import { matchShape } from "../vehicles/place";

/** Whole minutes until t, rounded down, never negative. */
export function minutesUntil(t: number, now: number): number {
  return Math.max(0, Math.floor((t - now) / 60));
}

export function formatDistance(m: number): string {
  return m < 500 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
}

/**
 * Where an option's vehicle is now, in a few words for the trip list. `vehicle` is the vehicle as
 * drawn (already moved along its shape), or undefined when the snapshot has no position for it.
 */
export function describeWhere(option: TripOption, vehicle: Vehicle | undefined, staticData: StaticData, m: MapManifest): string {
  if (option.vehicleId === null) return "No vehicle assigned yet";
  if (option.status === "assigned") return "Finishing another run first";
  if (!vehicle) return "Not reporting a position";

  const board = findStop(staticData, option.boardStopId);
  const match = matchShape(vehicle, staticData, m);

  if (vehicle.source === "estimated" && match) {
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
    if (behind && ahead) return `Between ${behind.name} and ${ahead.name}`;
    if (ahead) return `On the way to ${ahead.name}`;
  }

  let dist = board ? metresBetween(vehicle, board) : NaN;
  if (board && match) {
    const on = nearestOnLine(shapeLine(m, match.shape), toEN(m, board));
    if (on && on.dist < 150) dist = Math.abs(on.s - match.on.s);
  }

  const p = project(m, vehicle);
  const off = p.y < 0 ? "Off the top of the map" : p.y > m.height ? "Off the bottom of the map" : p.x < 0 || p.x > m.width ? "Off the map" : null;
  if (off) return Number.isFinite(dist) ? `${off}, ${formatDistance(dist)}` : off;

  const underground = match ? match.shape.level !== "street" : false;
  if (Number.isFinite(dist) && dist < 30) return underground ? "At the platform" : "At the stop";
  const where = underground ? "In the tunnel" : "On the street";
  return Number.isFinite(dist) ? `${where}, ${formatDistance(dist)} away` : where;
}
