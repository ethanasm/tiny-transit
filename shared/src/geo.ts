// Polyline helpers in local metres. Flat-earth maths, fine across the corridor.
import type { LatLon } from "./contract";
import { fromMetres, toMetres } from "./project";

export type Pt = [lat: number, lon: number];

const ORIGIN: LatLon = { lat: 37.778, lon: -122.415 };

interface XY {
  x: number;
  y: number;
}

function xy(p: Pt): XY {
  const m = toMetres(ORIGIN, { lat: p[0], lon: p[1] });
  return { x: m.e, y: m.n };
}

function ll(q: XY): Pt {
  const p = fromMetres(ORIGIN, q.x, q.y);
  return [p.lat, p.lon];
}

/** Cumulative distance in metres at each vertex. */
export function cumulative(points: Pt[]): number[] {
  const out = [0];
  for (let i = 1; i < points.length; i++) {
    const a = xy(points[i - 1]!);
    const b = xy(points[i]!);
    out.push(out[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
  }
  return out;
}

export interface Projection {
  along: number; // metres from the first vertex
  dist: number; // metres from the polyline
  point: Pt;
}

/** Nearest point of a polyline to p. `cum` is cumulative(points), passed in when reused. */
export function projectOnLine(points: Pt[], p: LatLon, cum: number[] = cumulative(points)): Projection {
  const q = xy([p.lat, p.lon]);
  let best: Projection = { along: 0, dist: Infinity, point: points[0]! };
  if (points.length === 1) {
    const a = xy(points[0]!);
    return { along: 0, dist: Math.hypot(q.x - a.x, q.y - a.y), point: points[0]! };
  }
  for (let i = 1; i < points.length; i++) {
    const a = xy(points[i - 1]!);
    const b = xy(points[i]!);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / len2));
    const c = { x: a.x + t * dx, y: a.y + t * dy };
    const d = Math.hypot(q.x - c.x, q.y - c.y);
    if (d < best.dist) best = { along: cum[i - 1]! + t * Math.sqrt(len2), dist: d, point: ll(c) };
  }
  return best;
}

/** The point `along` metres from the start of a polyline, clamped to its ends. */
export function pointAlong(points: Pt[], along: number, cum: number[] = cumulative(points)): Pt {
  if (along <= 0) return points[0]!;
  const total = cum[cum.length - 1]!;
  if (along >= total) return points[points.length - 1]!;
  let i = 1;
  while (cum[i]! < along) i++;
  const seg = cum[i]! - cum[i - 1]!;
  const t = seg === 0 ? 0 : (along - cum[i - 1]!) / seg;
  const a = xy(points[i - 1]!);
  const b = xy(points[i]!);
  return ll({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
}

/** The part of a polyline between two distances along it, with interpolated end points. */
export function slice(points: Pt[], from: number, to: number, cum: number[] = cumulative(points)): Pt[] {
  if (to <= from) return [];
  const out: Pt[] = [pointAlong(points, from, cum)];
  for (let i = 0; i < points.length; i++) if (cum[i]! > from && cum[i]! < to) out.push(points[i]!);
  out.push(pointAlong(points, to, cum));
  return out;
}

export interface Bounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

export function inBounds(b: Bounds, p: LatLon): boolean {
  return p.lat >= b.south && p.lat <= b.north && p.lon >= b.west && p.lon <= b.east;
}

/** Splits a polyline into the runs that lie inside a box, adding the points where it crosses the edge. */
export function clipToBounds(points: Pt[], b: Bounds): Pt[][] {
  const runs: Pt[][] = [];
  let cur: Pt[] = [];
  const isIn = (p: Pt) => inBounds(b, { lat: p[0], lon: p[1] });
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const prev = points[i - 1];
    if (prev && isIn(prev) !== isIn(p)) {
      const e = edgeCrossing(prev, p, b);
      if (e) cur.push(e);
      if (!isIn(p)) {
        if (cur.length > 1) runs.push(cur);
        cur = [];
      }
    }
    if (isIn(p)) cur.push(p);
  }
  if (cur.length > 1) runs.push(cur);
  return runs;
}

function edgeCrossing(a: Pt, c: Pt, b: Bounds): Pt | null {
  // One end is inside and one outside, so the segment meets the box edge once:
  // try each edge line and keep the crossing that lies on the box.
  const dLat = c[0] - a[0];
  const dLon = c[1] - a[1];
  const ts: number[] = [];
  if (dLat !== 0) ts.push((b.south - a[0]) / dLat, (b.north - a[0]) / dLat);
  if (dLon !== 0) ts.push((b.west - a[1]) / dLon, (b.east - a[1]) / dLon);
  const eps = 1e-9;
  for (const t of ts) {
    if (t < 0 || t > 1) continue;
    const p: Pt = [a[0] + t * dLat, a[1] + t * dLon];
    if (p[0] >= b.south - eps && p[0] <= b.north + eps && p[1] >= b.west - eps && p[1] <= b.east + eps) {
      return clampPt(p, b);
    }
  }
  return null;
}

export function clampPt(p: Pt, b: Bounds): Pt {
  return [Math.min(b.north, Math.max(b.south, p[0])), Math.min(b.east, Math.max(b.west, p[1]))];
}

/** Douglas-Peucker simplification with a tolerance in metres. */
export function simplify(points: Pt[], tol: number): Pt[] {
  if (points.length < 3) return points;
  const q = points.map(xy);
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const a = q[i]!;
    const b = q[j]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    let far = -1;
    let farD = tol;
    for (let k = i + 1; k < j; k++) {
      const p = q[k]!;
      const d = len === 0 ? Math.hypot(p.x - a.x, p.y - a.y) : Math.abs(dy * (p.x - a.x) - dx * (p.y - a.y)) / len;
      if (d > farD) ((farD = d), (far = k));
    }
    if (far > 0) {
      keep[far] = 1;
      stack.push([i, far], [far, j]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** Bearing in degrees clockwise from north, from a to b. */
export function bearing(a: Pt, b: Pt): number {
  const p = xy(a);
  const c = xy(b);
  return ((Math.atan2(c.x - p.x, c.y - p.y) * 180) / Math.PI + 360) % 360;
}
