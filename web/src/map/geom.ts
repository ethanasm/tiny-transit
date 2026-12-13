// Polyline maths in local ground metres (east, north of the map origin).
import type { LatLon, MapManifest, Shape } from "@tms/shared";
import { fromMetres, toMetres } from "@tms/shared";

export interface EN {
  e: number;
  n: number;
}

export interface Line {
  pts: EN[];
  /** Arc length at each point, from 0. */
  cum: number[];
  length: number;
}

export interface OnLine extends EN {
  /** Distance from the query point to the line. */
  dist: number;
  /** Arc length of the nearest point. */
  s: number;
  /** Unit tangent in the line's direction of travel. */
  t: EN;
  /** Signed distance to the left of the direction of travel. */
  left: number;
}

export function toEN(m: MapManifest, p: LatLon): EN {
  return toMetres(m.origin, p);
}

export function fromEN(m: MapManifest, p: EN): LatLon {
  return fromMetres(m.origin, p.e, p.n);
}

export function makeLine(pts: EN[]): Line {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]!.e - pts[i - 1]!.e, pts[i]!.n - pts[i - 1]!.n));
  return { pts, cum, length: cum[cum.length - 1] ?? 0 };
}

const lineCache = new WeakMap<Shape, { origin: LatLon; line: Line }>();

/** A shape as a line in ground metres from the map's origin, cached per shape object for that origin. */
export function shapeLine(m: MapManifest, shape: Shape): Line {
  const hit = lineCache.get(shape);
  if (hit && hit.origin.lat === m.origin.lat && hit.origin.lon === m.origin.lon) return hit.line;
  const line = makeLine(shape.points.map(([lat, lon]) => toEN(m, { lat, lon })));
  lineCache.set(shape, { origin: m.origin, line });
  return line;
}

function segTangent(line: Line, i: number): EN {
  const a = line.pts[i]!;
  const b = line.pts[Math.min(i + 1, line.pts.length - 1)]!;
  const len = Math.hypot(b.e - a.e, b.n - a.n) || 1;
  return { e: (b.e - a.e) / len, n: (b.n - a.n) / len };
}

/** The nearest point of the line to p, optionally only between arc lengths `from` and `to`. */
export function nearestOnLine(line: Line, p: EN, from = 0, to = Infinity): OnLine | null {
  if (line.pts.length < 2) return null;
  let best: OnLine | null = null;
  for (let i = 0; i < line.pts.length - 1; i++) {
    const a = line.pts[i]!;
    const b = line.pts[i + 1]!;
    const c0 = line.cum[i]!;
    const c1 = line.cum[i + 1]!;
    if (c1 < from || c0 > to) continue;
    const de = b.e - a.e;
    const dn = b.n - a.n;
    const len2 = de * de + dn * dn;
    if (len2 === 0) continue;
    const len = Math.sqrt(len2);
    const lo = Math.max(0, (from - c0) / len);
    const hi = Math.min(1, (to - c0) / len);
    const u = Math.max(lo, Math.min(hi, ((p.e - a.e) * de + (p.n - a.n) * dn) / len2));
    const q = { e: a.e + u * de, n: a.n + u * dn };
    const dist = Math.hypot(p.e - q.e, p.n - q.n);
    if (!best || dist < best.dist) {
      const t = { e: de / len, n: dn / len };
      best = { ...q, dist, s: c0 + u * len, t, left: -t.n * (p.e - q.e) + t.e * (p.n - q.n) };
    }
  }
  return best;
}

/**
 * Every place along the line that is locally nearest to p (one per approach, so a line that
 * doubles back past p gives two), in order along the line.
 */
export function nearestPlacesOnLine(line: Line, p: EN, from = 0, to = Infinity): OnLine[] {
  const perSeg: OnLine[] = [];
  for (let i = 0; i < line.pts.length - 1; i++) {
    if (line.cum[i + 1]! < from || line.cum[i]! > to) continue;
    const on = nearestOnLine({ pts: [line.pts[i]!, line.pts[i + 1]!], cum: [line.cum[i]!, line.cum[i + 1]!], length: line.cum[i + 1]! }, p, from, to);
    if (on) perSeg.push(on);
  }
  const out: OnLine[] = [];
  perSeg.forEach((on, i) => {
    const prev = perSeg[i - 1];
    const next = perSeg[i + 1];
    if ((prev && prev.dist < on.dist) || (next && next.dist < on.dist)) return;
    const last = out[out.length - 1];
    if (last && Math.abs(last.s - on.s) < 1) return; // the same corner reached from both sides
    out.push(on);
  });
  return out;
}

/** Ground metres to full-resolution image px. */
export function enToPx(m: MapManifest, p: EN): { x: number; y: number } {
  const g = m.georef;
  return { x: g[0] * p.e + g[1] * p.n + g[2], y: g[3] * p.e + g[4] * p.n + g[5] };
}

/** The point at arc length s (clamped to the line), with its tangent. */
export function pointAt(line: Line, s: number): EN & { t: EN } {
  const c = Math.max(0, Math.min(line.length, s));
  let i = 0;
  while (i < line.cum.length - 2 && line.cum[i + 1]! < c) i++;
  const t = segTangent(line, i);
  const a = line.pts[i]!;
  const d = c - line.cum[i]!;
  return { e: a.e + t.e * d, n: a.n + t.n * d, t };
}

/** Left of a direction of travel, in ground metres. */
export function leftOf(t: EN): EN {
  return { e: -t.n, n: t.e };
}

/** A copy of the line moved sideways, `off` metres to the left of its direction of travel. */
export function offsetLine(line: Line, off: number): EN[] {
  const n = line.pts.length;
  return line.pts.map((p, i) => {
    const t0 = segTangent(line, Math.max(0, i - 1));
    const t1 = segTangent(line, Math.min(n - 2, i));
    const avg = { e: t0.e + t1.e, n: t0.n + t1.n };
    const len = Math.hypot(avg.e, avg.n) || 1;
    const cos = (t0.e * t1.e + t0.n * t1.n + 1) / 2; // keep the band width at bends
    const k = off / Math.max(0.5, Math.sqrt(Math.max(0, cos)));
    const l = leftOf({ e: avg.e / len, n: avg.n / len });
    return { e: p.e + l.e * k, n: p.n + l.n * k };
  });
}
