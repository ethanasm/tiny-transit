// The corridor strip: a trip's line drawn as a straight rail of its stations, Embarcadero end on
// the left, with each option's vehicle placed along it. It keeps a vehicle in view when it is off
// the drawn map. Pure, no DOM; sheet.ts draws it.
import type { LatLon, MapManifest, Place, StaticData } from "@tms/shared";
import { type EN, type Line, makeLine, nearestOnLine, shapeLine, toEN } from "../map/geom";

/** A place this close to the line is a stop on the strip. */
const STOP_SNAP_METRES = 150;
/** A vehicle farther than this from the line is not placed on the strip. */
const VEHICLE_SNAP_METRES = 300;
/** Stops closer together than this along the line are one stop on the strip. */
const MERGE_METRES = 60;
/** With more stops than this, only the ends, the origin and the destination are labelled. */
export const MAX_LABELS = 7;

export type StopRole = "origin" | "dest" | "inside" | "outside";

export interface StripStop {
  id: string;
  name: string;
  /** Short enough to sit under a pip: "Embarc.", "Civic Ctr". */
  short: string;
  /** 0 at the left end, 1 at the right. */
  x: number;
  role: StopRole;
  labelled: boolean;
}

export interface Strip {
  /** Same key, same strip: lets callers skip rebuilding. */
  key: string;
  stops: StripStop[];
  /** The ridden stretch, origin to destination, as [left, right]. */
  span: [number, number];
  line: Line;
  /** Distance along the line of each stop, in step with `stops`. */
  at: number[];
}

const SHORT: Record<string, string> = {
  Embarcadero: "Embarc.",
  Montgomery: "Montg.",
  "Civic Center": "Civic Ctr",
  "16th St Mission": "16th St",
  "Church & 16th": "Church/16th",
  "Duboce & Church": "Duboce",
  "Duboce Park": "Duboce Pk",
};

/** "Market & 3rd / Kearny" is "3rd"; stations have fixed short names. */
export function shortName(name: string): string {
  if (SHORT[name]) return SHORT[name];
  return name.split(" / ")[0]!.replace(/^Market & /, "");
}

/**
 * The line in ground metres, outbound (away from Embarcadero), joined from its shapes. Falls back
 * to its inbound shapes reversed when it has no outbound ones.
 */
function outboundLine(staticData: StaticData, m: MapManifest, agency: string, line: string): Line | null {
  const mine = staticData.shapes.filter((s) => s.agency === agency && s.line === line && s.points.length >= 2);
  let shapes = mine.filter((s) => s.direction === "outbound").sort((a, b) => a.seq - b.seq);
  let reverse = false;
  if (shapes.length === 0) {
    shapes = mine.filter((s) => s.direction === "inbound").sort((a, b) => b.seq - a.seq);
    reverse = true;
  }
  const pts: EN[] = [];
  for (const shape of shapes) {
    const sp = shapeLine(m, shape).pts;
    for (const p of reverse ? [...sp].reverse() : sp) {
      const prev = pts[pts.length - 1];
      if (!prev || Math.hypot(prev.e - p.e, prev.n - p.n) > 0.5) pts.push(p);
    }
  }
  return pts.length >= 2 ? makeLine(pts) : null;
}

/**
 * The strip for a trip on `ref`'s line from origin to destination: every station the line calls
 * at, plus the origin and destination when they are street stops, evenly spaced in line order.
 * Null when either end is not on the line.
 */
export function buildStrip(
  staticData: StaticData,
  m: MapManifest,
  ref: { agency: string; line: string },
  originId: string,
  destId: string,
): Strip | null {
  const line = outboundLine(staticData, m, ref.agency, ref.line);
  if (!line) return null;
  const found: { place: Place; s: number; first: number; last: number }[] = [];
  for (const place of staticData.places) {
    if (!place.station && place.id !== originId && place.id !== destId) continue;
    // Only where this line calls: its own stops in the place, not every stop nearby.
    const served = place.stops.filter((st) => st.agency === ref.agency && st.lines.includes(ref.line));
    if (served.length === 0) continue;
    const near = served.map((p) => nearestOnLine(line, toEN(m, p))).filter((o) => o !== null);
    const on = near.sort((a, b) => a.dist - b.dist)[0];
    if (on && on.dist <= STOP_SNAP_METRES) {
      const all = near.filter((o) => o.dist <= STOP_SNAP_METRES).map((o) => o.s);
      found.push({ place, s: on.s, first: Math.min(...all), last: Math.max(...all) });
    }
  }
  found.sort((a, b) => a.s - b.s);
  // Two places at one spot (a station and a street stop beside it): keep the one the trip uses.
  const kept: typeof found = [];
  for (const f of found) {
    const prev = kept[kept.length - 1];
    if (prev && f.s - prev.s < MERGE_METRES) {
      const keepNew = f.place.id === originId || f.place.id === destId;
      if (keepNew) kept[kept.length - 1] = f;
      continue;
    }
    kept.push(f);
  }
  const oi = kept.findIndex((f) => f.place.id === originId);
  const di = kept.findIndex((f) => f.place.id === destId);
  if (oi < 0 || di < 0 || oi === di) return null;
  const lo = Math.min(oi, di);
  const hi = Math.max(oi, di);
  const n = kept.length;
  const x = (i: number) => (n === 1 ? 0.5 : i / (n - 1));
  const stops = kept.map((f, i): StripStop => {
    const role: StopRole = i === oi ? "origin" : i === di ? "dest" : i > lo && i < hi ? "inside" : "outside";
    const labelled = n <= MAX_LABELS || i === 0 || i === n - 1 || role === "origin" || role === "dest";
    return { id: f.place.id, name: f.place.name, short: shortName(f.place.name), x: x(i), role, labelled };
  });
  return {
    key: `${ref.agency}:${ref.line}:${originId}:${destId}`,
    stops,
    span: [x(lo), x(hi)],
    line,
    // The two ends are measured from the outermost stop of the end place, so a vehicle is beyond the
    // strip only when it is past every stop there (the F's terminal at Castro is two stops 170 m apart).
    at: kept.map((f, i) => (i === 0 ? f.first : i === n - 1 ? f.last : f.s)),
  };
}

/**
 * Where a position falls on the strip, 0 to 1, between the two stops either side of it. Past an
 * end it is pinned there with `beyond` set. Null when it is not near the line.
 */
export function stripX(strip: Strip, p: LatLon, m: MapManifest): { x: number; beyond: boolean } | null {
  const on = nearestOnLine(strip.line, toEN(m, p));
  if (!on || on.dist > VEHICLE_SNAP_METRES) return null;
  const { at, stops } = strip;
  if (on.s <= at[0]!) return { x: stops[0]!.x, beyond: at[0]! - on.s > MERGE_METRES };
  const last = at.length - 1;
  if (on.s >= at[last]!) return { x: stops[last]!.x, beyond: on.s - at[last]! > MERGE_METRES };
  let i = 0;
  while (at[i + 1]! < on.s) i++;
  const u = (on.s - at[i]!) / (at[i + 1]! - at[i]!);
  return { x: stops[i]!.x + (stops[i + 1]!.x - stops[i]!.x) * u, beyond: false };
}
