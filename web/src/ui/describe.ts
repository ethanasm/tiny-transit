import type { MapManifest, Shape, StaticData, TripOption, Vehicle } from "@tms/shared";
import { inBounds, isTransbayTube, joinStretches, metresBetween, project } from "@tms/shared";
import { nearestOnLine, shapeLine, toEN } from "../map/geom";
import { findStop, matchShape } from "../vehicles/place";

/** Whole minutes until t, rounded down, never negative. */
export function minutesUntil(t: number, now: number): number {
  return Math.max(0, Math.floor((t - now) / 60));
}

export function formatDistance(m: number): string {
  return m < 500 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
}

/** Whether a vehicle reports a position outside the corridor: on its way there, and not on the map yet. */
export function beyondCorridor(v: Vehicle, staticData: StaticData): boolean {
  return v.source === "gps" && !inBounds(staticData.bounds, v);
}

type Match = NonNullable<ReturnType<typeof matchShape>>;

/** A line's joined tracks one way, kept per static data so their lines are built once. */
const joined = new WeakMap<StaticData, Map<string, Shape[]>>();
function joinedTracks(staticData: StaticData, key: string, stretches: Shape[]): Shape[] {
  let byKey = joined.get(staticData);
  if (!byKey) joined.set(staticData, (byKey = new Map()));
  let tracks = byKey.get(key);
  if (!tracks) byKey.set(key, (tracks = joinStretches(stretches)));
  return tracks;
}

/**
 * The vehicle's track and where it is along it. For a line that runs through the Transbay Tube that
 * is its stretches that way joined end to end: the tube and the Market St subway are separate
 * shapes, and a train in the tube still has Embarcadero ahead of it. For any other line it is the
 * stretch the vehicle is on, as before.
 */
function trackOf(match: Match, vehicle: Vehicle, staticData: StaticData, m: MapManifest): { line: ReturnType<typeof shapeLine>; on: Match["on"] } {
  const { agency, line, direction } = match.shape;
  const stretches = staticData.shapes.filter((s) => s.agency === agency && s.line === line && s.direction === direction);
  let best = { line: shapeLine(m, match.shape), on: match.on };
  if (!stretches.some(isTransbayTube)) return best;
  let nearest = Infinity;
  for (const track of joinedTracks(staticData, `${agency}:${line}:${direction}`, stretches)) {
    const trackLine = shapeLine(m, track);
    const on = nearestOnLine(trackLine, toEN(m, vehicle));
    if (on && on.dist < nearest) {
      nearest = on.dist;
      best = { line: trackLine, on };
    }
  }
  return best;
}

/**
 * The named stations either side of a vehicle along its track: those its line calls at, within
 * 150 m of the track. Only its own stations, so a train under Market is not "between Union Square
 * and Montgomery" (Union Square is the T's, 148 m off Market).
 */
function stationsAround(match: Match, vehicle: Vehicle, staticData: StaticData, m: MapManifest): { behind: string | null; ahead: string | null } {
  const { line, on: at } = trackOf(match, vehicle, staticData, m);
  let behind: { s: number; name: string } | null = null;
  let ahead: { s: number; name: string } | null = null;
  for (const place of staticData.places) {
    if (!place.station) continue;
    if (!place.stops.some((st) => st.agency === match.shape.agency && st.lines.includes(match.shape.line))) continue;
    const on = nearestOnLine(line, toEN(m, place));
    if (!on || on.dist > 150) continue;
    if (on.s <= at.s && (!behind || on.s > behind.s)) behind = { s: on.s, name: place.name };
    if (on.s > at.s && (!ahead || on.s < ahead.s)) ahead = { s: on.s, name: place.name };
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
    const { behind, ahead } = stationsAround(match, vehicle, staticData, m);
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
  const match = matchShape(vehicle, staticData, m);
  const dist = next ? distanceTo(vehicle, next.stopId, match, staticData, m) : NaN;
  if (off) return next && Number.isFinite(dist) ? `${off}, ${formatDistance(dist)} from ${next.placeName}` : off;
  const underground = match ? match.shape.level !== "street" : vehicle.agency === "bart";
  if (next && Number.isFinite(dist) && dist < 30) return `${underground ? "At the platform" : "At the stop"} at ${next.placeName}`;
  const where = underground ? "In the tunnel" : "On the street";
  if (match) {
    const { behind, ahead } = stationsAround(match, vehicle, staticData, m);
    if (behind && ahead) return `${where}, between ${behind} and ${ahead}`;
  }
  if (next && Number.isFinite(dist)) return `${where}, ${formatDistance(dist)} from ${next.placeName}`;
  return where;
}
