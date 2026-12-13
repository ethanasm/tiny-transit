// Turns a subway route matched to OpenStreetMap tracks into the alignment the page draws its
// tunnel band along: the middle of the tunnel, with smooth corners.
//
// The matched route runs on one track, and OSM corners are a few vertices each. The page draws
// both directions of a line, and every line sharing a tunnel, from one centreline (the band holds
// all the tracks), so:
//   1. centreTwinTracks moves the route halfway to the other running track of its tunnel, where
//      there is one close by and parallel. Inbound and outbound then give the same line.
//   2. roundCorners simplifies the line to its straights and turns, then replaces each corner with
//      a circular arc tangent to both straights, as large as the straights allow up to a cap.
// Both work in local metres (EN), as match.ts does.
import { candidates, type Graph } from "./match";

export interface EN {
  e: number;
  n: number;
}

const dist = (a: EN, b: EN) => Math.hypot(a.e - b.e, a.n - b.n);

/** Points every `step` metres along the line, keeping both ends. */
export function resample(pts: EN[], step: number): EN[] {
  if (pts.length < 2) return pts.slice();
  const out: EN[] = [pts[0]!];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d = dist(a, b);
    let s = step - carry;
    while (s < d) {
      out.push({ e: a.e + ((b.e - a.e) * s) / d, n: a.n + ((b.n - a.n) * s) / d });
      s += step;
    }
    carry = d - (s - step);
  }
  const last = pts[pts.length - 1]!;
  if (dist(last, out[out.length - 1]!) > step * 0.25) out.push(last);
  else out[out.length - 1] = last;
  return out;
}

/** Douglas-Peucker in metres. */
export function simplifyEN(pts: EN[], tol: number): EN[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const a = pts[i]!;
    const b = pts[j]!;
    const de = b.e - a.e;
    const dn = b.n - a.n;
    const len = Math.hypot(de, dn);
    let far = -1;
    let farD = tol;
    for (let k = i + 1; k < j; k++) {
      const p = pts[k]!;
      const d = len === 0 ? dist(p, a) : Math.abs(dn * (p.e - a.e) - de * (p.n - a.n)) / len;
      if (d > farD) ((farD = d), (far = k));
    }
    if (far > 0) {
      keep[far] = 1;
      stack.push([i, far], [far, j]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/**
 * The other running track counts in full this close (metres between the tracks)... OSM draws the
 * two tracks of one subway up to 14 m apart (the Muni Metro and BART under Market), and the
 * Central Subway's two bores about 15 m apart.
 */
const TWIN_FULL_METRES = 17;
/** ...and fades out by this far, so the line eases off as two bores part. */
const TWIN_MAX_METRES = 24;
/** Tracks this close to the route are the route's own track. */
const OWN_TRACK_METRES = 1.2;
/** The sideways shift is averaged over this length of line, so it never steps. */
const SHIFT_WINDOW_METRES = 30;
const SAMPLE_METRES = 2;

/**
 * Moves each point of a route halfway toward the nearest other running track (not a crossover or
 * siding) that runs parallel to it within TWIN_MAX_METRES, so a route on either track of a
 * double-track tunnel comes out on the tunnel's centreline. Single track stays where it is.
 */
export function centreTwinTracks(pts: EN[], g: Graph): EN[] {
  const s = resample(pts, SAMPLE_METRES);
  if (s.length < 2) return s;
  const tangent = (i: number): EN => {
    const a = s[Math.max(0, i - 1)]!;
    const b = s[Math.min(s.length - 1, i + 1)]!;
    const d = dist(a, b) || 1;
    return { e: (b.e - a.e) / d, n: (b.n - a.n) / d };
  };
  const shift = s.map((p, i) => {
    const t = tangent(i);
    const left = { e: -t.n, n: t.e };
    let best: number | null = null;
    for (const c of candidates(g, p.e, p.n, TWIN_MAX_METRES, 24)) {
      const ed = g.edges[c.edge]!;
      if (ed.service || c.dist < OWN_TRACK_METRES) continue;
      const de = g.e[ed.v]! - g.e[ed.u]!;
      const dn = g.n[ed.v]! - g.n[ed.u]!;
      const cos = Math.abs(de * t.e + dn * t.n) / (Math.hypot(de, dn) || 1);
      if (cos < 0.96) continue;
      // Only a track straight across counts (not one further along the same line).
      const off = (c.e - p.e) * left.e + (c.n - p.n) * left.n;
      const along = (c.e - p.e) * t.e + (c.n - p.n) * t.n;
      if (Math.abs(along) > 1 || Math.abs(off) < OWN_TRACK_METRES) continue;
      if (best === null || Math.abs(off) < Math.abs(best)) best = off;
    }
    if (best === null) return 0;
    const d = Math.abs(best);
    const w = d <= TWIN_FULL_METRES ? 1 : Math.max(0, (TWIN_MAX_METRES - d) / (TWIN_MAX_METRES - TWIN_FULL_METRES));
    return (best / 2) * w;
  });
  const half = Math.round(SHIFT_WINDOW_METRES / SAMPLE_METRES / 2);
  return s.map((p, i) => {
    let sum = 0;
    let n = 0;
    for (let k = i - half; k <= i + half; k++) {
      // Past the ends the shift is held at the end value, so the ends keep their shift.
      sum += shift[Math.min(s.length - 1, Math.max(0, k))]!;
      n++;
    }
    const t = tangent(i);
    const k = sum / n;
    return { e: p.e - t.n * k, n: p.n + t.e * k };
  });
}

export interface RoundOpts {
  /** The line is simplified to straights and turns at this tolerance first, metres. */
  tolerance?: number;
  /** Corners get arcs no wider than this, metres. */
  maxRadius?: number;
  /** Arcs are drawn with a point at least every this many degrees... */
  arcDegrees?: number;
  /** ...and every this many metres. */
  arcMetres?: number;
}

/**
 * Simplifies the line, then rounds every corner with a circular arc tangent to the straights on
 * either side. A straight shared by two corners gives each half its length; the first and last
 * straights give their whole length to their one corner. The radius is the largest that fits, up
 * to maxRadius. The ends stay where they are.
 */
export function roundCorners(pts: EN[], opts: RoundOpts = {}): EN[] {
  const { tolerance = 0.75, maxRadius = 400, arcDegrees = 3, arcMetres = 3 } = opts;
  const v = simplifyEN(pts, tolerance);
  if (v.length < 3) return v;
  const out: EN[] = [v[0]!];
  for (let i = 1; i < v.length - 1; i++) {
    const a = v[i - 1]!;
    const b = v[i]!;
    const c = v[i + 1]!;
    const l1 = dist(a, b);
    const l2 = dist(b, c);
    const u1 = { e: (b.e - a.e) / l1, n: (b.n - a.n) / l1 };
    const u2 = { e: (c.e - b.e) / l2, n: (c.n - b.n) / l2 };
    const cross = u1.e * u2.n - u1.n * u2.e;
    const theta = Math.acos(Math.max(-1, Math.min(1, u1.e * u2.e + u1.n * u2.n)));
    if (theta < 1e-3) continue; // straight through
    const room1 = i === 1 ? l1 : l1 / 2;
    const room2 = i === v.length - 2 ? l2 : l2 / 2;
    const tanHalf = Math.tan(theta / 2);
    const r = Math.min(maxRadius, Math.min(room1, room2) / tanHalf);
    const T = r * tanHalf;
    const p1 = { e: b.e - u1.e * T, n: b.n - u1.n * T };
    const side = cross > 0 ? 1 : -1; // 1: turning left
    const centre = { e: p1.e - u1.n * r * side, n: p1.n + u1.e * r * side };
    const a0 = Math.atan2(p1.n - centre.n, p1.e - centre.e);
    const steps = Math.max(1, Math.ceil(Math.max((theta * 180) / Math.PI / arcDegrees, (theta * r) / arcMetres)));
    for (let k = 0; k <= steps; k++) {
      const ang = a0 + side * theta * (k / steps);
      out.push({ e: centre.e + r * Math.cos(ang), n: centre.n + r * Math.sin(ang) });
    }
  }
  out.push(v[v.length - 1]!);
  // Arcs that use a whole straight meet end to end: drop the doubled points.
  return out.filter((p, i) => i === 0 || dist(p, out[i - 1]!) > 0.05);
}

/** Largest turn, in degrees, between consecutive segments: a smooth line has none above a few. */
export function maxTurnDegrees(pts: EN[]): number {
  let worst = 0;
  for (let i = 1; i + 1 < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const c = pts[i + 1]!;
    const l1 = dist(a, b);
    const l2 = dist(b, c);
    if (l1 < 1e-6 || l2 < 1e-6) continue;
    const cos = ((b.e - a.e) * (c.e - b.e) + (b.n - a.n) * (c.n - b.n)) / (l1 * l2);
    worst = Math.max(worst, (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI);
  }
  return worst;
}

/** Streets this close to the line, and parallel to it, are the street it runs under... */
const STREET_NEAR_METRES = 20;
/** ...and their middle pulls the line all the way within this distance, fading out by STREET_NEAR_METRES. */
const STREET_FULL_METRES = 12;
/** The pull toward the middle of the street is averaged over this length of line. */
const STREET_WINDOW_METRES = 40;

/**
 * Moves a subway line under the middle of the street above it. OpenStreetMap draws subways that
 * are stacked (Muni Metro over BART under Market St) side by side, several metres either side of
 * the street's middle; drawn there, the band runs along the kerb.
 *
 * The middle comes from the first of `graphs` with anything running parallel to the line within
 * STREET_NEAR_METRES: halfway between the outermost of those. Pass the surface rails first (the F
 * runs down the middle of Market, the J and N down Church and Duboce), then the streets (a
 * divided street is mapped as one way per side). Crossovers and sidings don't count. Where the
 * subway leaves the street (under a block, to a portal) nothing is parallel and it keeps its course.
 */
export function underStreetMiddle(pts: EN[], ...graphs: Graph[]): EN[] {
  const s = resample(pts, SAMPLE_METRES);
  if (s.length < 2) return s;
  const tangent = (i: number): EN => {
    const a = s[Math.max(0, i - 1)]!;
    const b = s[Math.min(s.length - 1, i + 1)]!;
    const d = dist(a, b) || 1;
    return { e: (b.e - a.e) / d, n: (b.n - a.n) / d };
  };
  const pull = s.map((p, i) => {
    const t = tangent(i);
    const left = { e: -t.n, n: t.e };
    let lo = Infinity;
    let hi = -Infinity;
    for (const g of graphs) {
      for (const c of candidates(g, p.e, p.n, STREET_NEAR_METRES, 24)) {
        const ed = g.edges[c.edge]!;
        if (ed.service) continue;
        const de = g.e[ed.v]! - g.e[ed.u]!;
        const dn = g.n[ed.v]! - g.n[ed.u]!;
        const cos = Math.abs(de * t.e + dn * t.n) / (Math.hypot(de, dn) || 1);
        if (cos < 0.96) continue;
        const along = (c.e - p.e) * t.e + (c.n - p.n) * t.n;
        if (Math.abs(along) > 1) continue;
        const off = (c.e - p.e) * left.e + (c.n - p.n) * left.n;
        lo = Math.min(lo, off);
        hi = Math.max(hi, off);
      }
      if (lo <= hi) break;
    }
    if (lo > hi) return 0;
    const mid = (lo + hi) / 2;
    const d = Math.abs(mid);
    const w = d <= STREET_FULL_METRES ? 1 : Math.max(0, (STREET_NEAR_METRES - d) / (STREET_NEAR_METRES - STREET_FULL_METRES));
    return mid * w;
  });
  const half = Math.round(STREET_WINDOW_METRES / SAMPLE_METRES / 2);
  return s.map((p, i) => {
    let sum = 0;
    for (let k = i - half; k <= i + half; k++) sum += pull[Math.min(s.length - 1, Math.max(0, k))]!;
    const k = sum / (2 * half + 1);
    const t = tangent(i);
    return { e: p.e - t.n * k, n: p.n + t.e * k };
  });
}

/** Within this distance of a line already drawn, and parallel to it, a line takes that line's course... */
const SHARE_FULL_METRES = 1.5;
/** ...easing back to its own course by this far, where lines part at a junction. */
const SHARE_MAX_METRES = 4;

interface Near {
  line: number;
  /** Arc length of the nearest point along that line. */
  along: number;
  q: EN;
  d: number;
}

function nearestOn(drawn: EN[][], cums: number[][], p: EN, t: EN): Near | null {
  let best: Near | null = null;
  drawn.forEach((line, li) => {
    for (let k = 1; k < line.length; k++) {
      const u = line[k - 1]!;
      const v = line[k]!;
      const de = v.e - u.e;
      const dn = v.n - u.n;
      const l2 = de * de + dn * dn;
      if (l2 < 1e-6) continue;
      if (Math.abs(de * t.e + dn * t.n) / Math.sqrt(l2) < 0.95) continue;
      const f = Math.max(0, Math.min(1, ((p.e - u.e) * de + (p.n - u.n) * dn) / l2));
      const q = { e: u.e + f * de, n: u.n + f * dn };
      const d = dist(p, q);
      // Lines drawn earlier win ties: where two drawn lines coincide, the first one's points are used.
      if (d > SHARE_MAX_METRES || (best && d >= best.d - 1e-6)) continue;
      best = { line: li, along: cums[li]![k - 1]! + f * Math.sqrt(l2), q, d };
    }
  });
  return best;
}

/** The part of a line between two arc lengths, in the order given (backwards if to < from). */
function between(line: EN[], cum: number[], from: number, to: number): EN[] {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const at = (a: number): EN => {
    let k = 1;
    while (k < line.length - 1 && cum[k]! < a) k++;
    const u = line[k - 1]!;
    const v = line[k]!;
    const len = cum[k]! - cum[k - 1]! || 1;
    const f = Math.max(0, Math.min(1, (a - cum[k - 1]!) / len));
    return { e: u.e + (v.e - u.e) * f, n: u.n + (v.n - u.n) * f };
  };
  const out = [at(lo), ...line.filter((_, k) => cum[k]! > lo && cum[k]! < hi), at(hi)];
  return to < from ? out.reverse() : out;
}

/**
 * Lines that share a tunnel come out of the matcher a few tenths of a metre apart (each GTFS shape
 * is sampled from its own start), and the band would draw each one's rails: a smear of near-
 * parallel lines. Wherever this line runs along one drawn before it (`drawn`), that stretch is
 * replaced by the drawn line's own points, so every shared stretch has exactly one course; where
 * it parts, it eases back to its own course.
 */
export function shareCourse(pts: EN[], drawn: EN[][]): EN[] {
  if (!drawn.length || pts.length < 2) return pts;
  const cums = drawn.map((l) => {
    const c = [0];
    for (let k = 1; k < l.length; k++) c.push(c[k - 1]! + dist(l[k - 1]!, l[k]!));
    return c;
  });
  const s = resample(pts, SAMPLE_METRES);
  const near = s.map((p, i) => {
    const a = s[Math.max(0, i - 1)]!;
    const b = s[Math.min(s.length - 1, i + 1)]!;
    const tl = dist(a, b) || 1;
    return nearestOn(drawn, cums, p, { e: (b.e - a.e) / tl, n: (b.n - a.n) / tl });
  });
  const out: EN[] = [];
  let i = 0;
  while (i < s.length) {
    const n = near[i];
    if (n && n.d <= SHARE_FULL_METRES) {
      // A run alongside one drawn line: splice in its points.
      let j = i;
      while (j + 1 < s.length && near[j + 1] && near[j + 1]!.d <= SHARE_FULL_METRES && near[j + 1]!.line === n.line) j++;
      out.push(...between(drawn[n.line]!, cums[n.line]!, n.along, near[j]!.along));
      i = j + 1;
      continue;
    }
    const p = s[i]!;
    if (!n) out.push(p);
    else {
      const w = (SHARE_MAX_METRES - n.d) / (SHARE_MAX_METRES - SHARE_FULL_METRES);
      out.push({ e: p.e + (n.q.e - p.e) * w, n: p.n + (n.q.n - p.n) * w });
    }
    i++;
  }
  // Keep the corners of the lines taken over: drop only points on a straight, and doubled ones.
  return simplifyEN(
    out.filter((p, k) => k === 0 || dist(p, out[k - 1]!) > 0.01),
    0.02,
  );
}

/** Corners and wiggles shorter than this are averaged out before the corners are rounded. */
const COURSE_WINDOW_METRES = 24;

/**
 * Averages the line over COURSE_WINDOW_METRES of its length (the window shrinks toward the ends,
 * which stay put). A matched route has small kinks where it crosses between tracks or meets a
 * portal, and the moves to the middle of the tunnel and of the street add a little more; offset
 * 12 m sideways into a band, a kink a few metres across folds over itself.
 */
export function smoothCourse(pts: EN[], window = COURSE_WINDOW_METRES): EN[] {
  const s = resample(pts, SAMPLE_METRES);
  const half = Math.round(window / SAMPLE_METRES / 2);
  return s.map((_, i) => {
    const h = Math.min(half, i, s.length - 1 - i);
    let e = 0;
    let n = 0;
    for (let k = i - h; k <= i + h; k++) {
      e += s[k]!.e;
      n += s[k]!.n;
    }
    return { e: e / (2 * h + 1), n: n / (2 * h + 1) };
  });
}

/**
 * Moves one end of a line onto `target`, shifting the points within `metres` of that end by a
 * share of the gap that falls from all of it at the end to none at `metres` along. A smoothed
 * tunnel then meets the street track it continues exactly, without a kink.
 */
export function taperEnd(pts: EN[], target: EN, end: "start" | "end", metres = 40): EN[] {
  if (pts.length < 2) return pts;
  const line = end === "start" ? pts : [...pts].reverse();
  const de = target.e - line[0]!.e;
  const dn = target.n - line[0]!.n;
  let along = 0;
  const out = line.map((p, i) => {
    if (i > 0) along += dist(line[i - 1]!, p);
    const k = Math.max(0, 1 - along / metres);
    return k > 0 ? { e: p.e + de * k, n: p.n + dn * k } : p;
  });
  return end === "start" ? out : out.reverse();
}
