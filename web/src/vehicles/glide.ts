import type { LatLon, MapManifest, StaticData, Stop, TripPrediction, Vehicle } from "@tms/shared";
import { fromEN, leftOf, nearestOnLine, pointAt, shapeLine, toEN } from "../map/geom";
import { matchShape } from "./place";

/** A stop farther than this from the vehicle's shape is not used to time its movement. */
const STOP_SNAP_METRES = 120;
/** Speed assumed when a predicted arrival is already due at the fix time. */
const FALLBACK_SPEED = 10; // m/s

const stopIndex = new WeakMap<StaticData, Map<string, Stop>>();

export function findStop(staticData: StaticData, id: string): Stop | undefined {
  let idx = stopIndex.get(staticData);
  if (!idx) {
    idx = new Map();
    for (const p of staticData.places) for (const s of p.stops) idx.set(s.id, s);
    stopIndex.set(staticData, idx);
  }
  return idx.get(id);
}

/**
 * Where a vehicle is at time `now`, moving along its shape from its last fix through the trip's
 * predicted stop times: it reaches each stop at its predicted arrival, waits until departure,
 * and never runs past the last stop it has a time for. Street vehicles keep their sideways
 * offset from the shape, which is the lane their GPS put them in.
 */
export function glide(v: Vehicle, trip: TripPrediction | null, staticData: StaticData, m: MapManifest, now: number): LatLon {
  const here = { lat: v.lat, lon: v.lon };
  if (!trip || now <= v.fixTime) return here;
  const match = matchShape(v, staticData, m);
  if (!match) return here;
  const line = shapeLine(m, match.shape);

  // Knots of (arc length, time): the fix, then each stop ahead of it, arrival and departure.
  const knots: { s: number; t: number }[] = [{ s: match.on.s, t: v.fixTime }];
  for (const ts of trip.stops) {
    const stop = findStop(staticData, ts.stopId);
    if (!stop) continue;
    const on = nearestOnLine(line, toEN(m, stop));
    if (!on || on.dist > STOP_SNAP_METRES) continue;
    const last = knots[knots.length - 1]!;
    if (on.s <= last.s) continue; // already passed
    const arrive = ts.arrive > last.t + 1 ? ts.arrive : last.t + (on.s - last.s) / FALLBACK_SPEED;
    knots.push({ s: on.s, t: arrive }, { s: on.s, t: Math.max(arrive, ts.depart) });
  }
  if (knots.length === 1) return here;

  let s = knots[knots.length - 1]!.s;
  for (let i = 1; i < knots.length; i++) {
    const a = knots[i - 1]!;
    const b = knots[i]!;
    if (now <= b.t) {
      s = b.t > a.t ? a.s + ((b.s - a.s) * (now - a.t)) / (b.t - a.t) : b.s;
      break;
    }
  }
  const p = pointAt(line, s);
  const keep = match.shape.level === "street" ? match.on.left : 0;
  const l = leftOf(p.t);
  return fromEN(m, { e: p.e + l.e * keep, n: p.n + l.n * keep });
}
