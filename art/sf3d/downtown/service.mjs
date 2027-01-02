// Consume the existing Snapshot contract without fetching, enriching, or inferring car counts.
import { service } from "../pilot/trip.mjs";

export const HORIZON = 180;
export function recording(scene, source, now = source.generatedAt) {
  if (!Number.isFinite(now) || !Number.isFinite(source.generatedAt)) throw Error("Invalid feed time");
  const unique = new Map(),
    ambiguous = new Set();
  for (const v of source.vehicles) {
    if (
      typeof v.id !== "string" ||
      !v.id ||
      !v.id.startsWith(v.agency + ":") ||
      !Number.isFinite(v.fixTime) ||
      v.fixTime > source.generatedAt ||
      !["gps", "estimated"].includes(v.source) ||
      !["muni", "bart"].includes(v.agency) ||
      (v.agency === "bart") !== ["Yellow", "Red"].includes(v.line)
    )
      continue;
    if (unique.has(v.id)) ambiguous.add(v.id);
    unique.set(v.id, v);
  }
  const matches = new Map();
  for (const t of source.trips) {
    if (!t.vehicleOnTrip || !t.tripId) continue;
    matches.set(t.tripId, matches.has(t.tripId) ? null : t);
  }
  const vehicles = [...unique.values()].filter((v) => !ambiguous.has(v.id));
  const trips = [...matches.values()].filter(
    (t) =>
      t &&
      Array.isArray(t.stops) &&
      t.stops.every((stop) => Number.isFinite(stop.arrive) && Number.isFinite(stop.depart)),
  );
  const trip = service(scene, { ...source, vehicles, trips });
  trip.rejected.ambiguous = ambiguous.size;
  for (const item of trip.items) {
    item.stale ||= now - item.time > 90;
    const knots = [item.knots[0]];
    if (!item.stale)
      for (const next of item.knots.slice(1)) {
        if (!Number.isFinite(next.time) || next.time - item.time > HORIZON || next.time <= knots.at(-1).time)
          break;
        knots.push(next);
      }
    item.knots = knots;
  }
  if (!trip.items.length) trip.epoch = source.generatedAt;
  return trip;
}
export function provenance(v) {
  if (v.stale) return "Stale · last fix";
  if (v.held && v.knots.length > 1) return "Last estimate";
  if (v.held) return v.source === "gps" ? "Last GPS fix" : "Last estimate";
  if (v.distance !== v.knots[0].distance) return "Forecast estimate";
  return v.source === "gps" ? "Recorded GPS" : "Recorded estimate";
}
export function advance(t, elapsed) {
  return Math.min(155, t + Math.max(0, elapsed) * 2);
}
