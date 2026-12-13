// Where two vehicles' tracks are one physical track: the same lane, run the same way, at the same
// level, so that one vehicle on it can be told to stay behind another.
//
// Each line and direction has a track of its own (vehicles/place.ts), so the M and the L under
// Market St run on two tracks that lie on top of each other for 4 km and then part. Nothing in the
// data says so: it is found here from the tracks themselves, for every pair at once when the fleet
// is made. The tracks are the page's, laid out and in their lanes (pageTracks), so two
// tracks that coincide here are drawn on top of each other.
//
// The direction a feed gives does not count. For a bus route "inbound" is whatever its operator
// called direction 0, and the 9 "outbound" runs down Market St with the 19 "inbound". The way each
// track runs does count: two tracks that lie together running opposite ways are a street's two
// sides, or a tunnel's two tracks.
import type { Level } from "@tms/shared";
import type { EN, Line } from "../map/geom";
import type { LineTrack } from "../vehicles/place";

/**
 * Two tracks closer than this are one lane: vehicles on them are drawn over each other. About a
 * vehicle's width (a bus, a Metro car and a streetcar are drawn 3 m wide). A bus route and a
 * streetcar in its lane are 1 to 2 m apart where the shapes come from roads and rails.
 */
export const LANE_METRES = 3;
/** Tracks within this cosine of parallel run the same way (about 25 degrees). */
const PARALLEL_COS = 0.9;
/** One track is looked at every this many metres... */
const STEP_METRES = 4;
/** ...and a run carries on over a stretch this long that is out of the lane, where shapes drift apart a little. */
const BRIDGE_METRES = 20;
/** Shorter runs than this are crossings, not shared track. */
const MIN_RUN_METRES = 20;
/** Grid cell for finding a track's segments near a point, in metres. */
const CELL_METRES = 25;

/**
 * A stretch where two tracks are one: `a[i]` metres along the first and `b[i]` along the second are
 * the same place. Both strictly increase. The first and last entries are where the run begins and
 * ends on each.
 */
export interface Run {
  a: number[];
  b: number[];
}

/**
 * Where `x` on one side of a run is on the other: the run's `xs` and `ys` the other way round map
 * back. Straight between the matched places, and on a metre for a metre past either end.
 */
export function mapAlong(xs: readonly number[], ys: readonly number[], x: number): number {
  const n = xs.length;
  if (x <= xs[0]!) return ys[0]! + (x - xs[0]!);
  if (x >= xs[n - 1]!) return ys[n - 1]! + (x - xs[n - 1]!);
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]! <= x) lo = mid;
    else hi = mid;
  }
  return ys[lo]! + ((ys[hi]! - ys[lo]!) * (x - xs[lo]!)) / (xs[hi]! - xs[lo]!);
}

/** The point m ground metres along a line, clamped to it. */
export function groundPoint(line: Line, m: number): EN {
  const { pts, cum } = line;
  const c = Math.max(0, Math.min(line.length, m));
  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid]! <= c) lo = mid;
    else hi = mid;
  }
  const len = cum[hi]! - cum[lo]!;
  const u = len > 0 ? (c - cum[lo]!) / len : 0;
  return { e: pts[lo]!.e + (pts[hi]!.e - pts[lo]!.e) * u, n: pts[lo]!.n + (pts[hi]!.n - pts[lo]!.n) * u };
}

/** Street, Metro tunnel or BART tunnel at ground metres m along a line track. */
export function levelAtMetres(lt: LineTrack, m: number): Level {
  return (lt.stretches.find((x) => m < x.to) ?? lt.stretches[lt.stretches.length - 1]!).level;
}

/** A walk along one track looking for another: the runs found so far and the one going on. */
class Walk {
  readonly runs: Run[] = [];
  cur: Run | null = null;
  /** Metres along the track walked of the last place that was in the other's lane. */
  lastIn = -Infinity;

  /** Ends the run going on, keeping it if it is long enough to be shared track. */
  close(): void {
    const c = this.cur;
    if (c && c.a.length >= 2 && c.a[c.a.length - 1]! - c.a[0]! >= MIN_RUN_METRES) this.runs.push(c);
    this.cur = null;
  }
}

/**
 * The runs of shared track between every pair of line tracks, found all at once when made.
 *
 * One sweep, not a search per pair: every track's segments go in one grid per agency, and each
 * track is walked once, every STEP_METRES, looking in the grid for the tracks later in the list
 * that are within a lane of it there. So the work goes with how much track lies close to other
 * track, not with how many pairs there are (135 tracks make 8,029 pairs, most of them far apart
 * but in each other's boxes). For each segment of the track walked, the segments within a lane of
 * it are found once; if none of them runs the same way the segment's places are not looked at,
 * and each place looks only at the segments whose ends fall within a lane of it along the track.
 * None of that changes which place is in which lane: it only skips places and segments that
 * cannot be. A pair is worked out one way round only, walking the track earlier in the list, and
 * the runs the other way round are the same runs with the sides swapped.
 *
 * Done when the fleet is made, so that no frame waits for it: about 50 ms on a desktop for the
 * shipped map's 135 tracks the first time, and half that once the code is warm.
 */
export class SharedTracks {
  private readonly index = new Map<LineTrack, number>();
  /** Runs per ordered pair of list indices, keyed i * n + j; a pair with none is not kept. */
  private readonly known = new Map<number, Run[]>();

  constructor(private readonly list: readonly LineTrack[]) {
    list.forEach((lt, i) => this.index.set(lt, i));
    this.sweep();
  }

  /**
   * Where `from` and `to` are one track, as runs from `from`'s side (`a`) to `to`'s (`b`). None for
   * a track and itself (it is all one with itself), tracks of two agencies, or tracks not in the list.
   */
  runs(from: LineTrack, to: LineTrack): Run[] {
    const i = this.index.get(from);
    const j = this.index.get(to);
    if (i === undefined || j === undefined) return [];
    return this.known.get(i * this.list.length + j) ?? [];
  }

  private sweep(): void {
    const { list } = this;
    const n = list.length;
    // Every segment of every track has a number: track i's segment k is off[i] + k.
    const off: number[] = [];
    let total = 0;
    for (const lt of list) {
      off.push(total);
      total += Math.max(0, lt.ground.pts.length - 1);
    }
    const owner = new Int32Array(total);
    const seen = new Int32Array(total).fill(-1);
    const grids = new Map<string, Map<number, number[]>>();
    list.forEach((lt, i) => {
      let cells = grids.get(lt.agency);
      if (!cells) grids.set(lt.agency, (cells = new Map()));
      const { pts } = lt.ground;
      for (let k = 0; k < pts.length - 1; k++) {
        const id = off[i]! + k;
        owner[id] = i;
        forCells(pts[k]!, pts[k + 1]!, 0, (key) => {
          let ids = cells.get(key);
          if (!ids) cells.set(key, (ids = []));
          if (ids[ids.length - 1] !== id) ids.push(id);
        });
      }
    });
    // Per track, the nearest of its segments to the place being looked round (squared distance, segment,
    // share of the way along it) and the look that found it.
    const bestD2 = new Float64Array(n);
    const bestSeg = new Int32Array(n);
    const bestU = new Float64Array(n);
    const bestAt = new Int32Array(n).fill(-1);
    // Per track, the last segment of the track walked that has a segment of it running the same way within a lane.
    const alongAt = new Int32Array(n).fill(-1);
    const near: number[] = [];
    const cand: number[] = [];
    // The candidates of tracks running the same way, flat: track, segment, start, and run east and north.
    const cj: number[] = [];
    const ck: number[] = [];
    const ce: number[] = [];
    const cn: number[] = [];
    const cde: number[] = [];
    const cdn: number[] = [];
    // ...and the stretch of the track walked, in metres along it, that is within a lane of it end to end.
    const clo: number[] = [];
    const chi: number[] = [];
    const lane2 = LANE_METRES * LANE_METRES;
    let look = 0;
    list.forEach((A, i) => {
      const cells = grids.get(A.agency)!;
      const walks = new Map<number, Walk>();
      const { pts, cum, length } = A.ground;
      const last = pts.length - 2;
      for (let seg = 0; seg <= last; seg++) {
        const p0 = pts[seg]!;
        const p1 = pts[seg + 1]!;
        const len = cum[seg + 1]! - cum[seg]!;
        if (len === 0) continue;
        const te = (p1.e - p0.e) / len;
        const tn = (p1.n - p0.n) / len;
        // The segments of later tracks within a lane of this one: only they can be within a lane of a place on it.
        const q0 = ++look;
        const mark = off[i]! + seg;
        cand.length = 0;
        let any = false;
        forCells(p0, p1, LANE_METRES, (key) => {
          for (const id of cells.get(key) ?? []) {
            const j = owner[id]!;
            if (j <= i || seen[id] === q0) continue;
            seen[id] = q0;
            const B = list[j]!.ground.pts;
            const a = B[id - off[j]!]!;
            const b = B[id - off[j]! + 1]!;
            const de = b.e - a.e;
            const dn = b.n - a.n;
            const len2 = de * de + dn * dn;
            if (len2 === 0 || segmentGap2(p0, p1, a, b) > lane2 + 1e-6) continue;
            cand.push(id);
            if ((te * de + tn * dn) / Math.sqrt(len2) >= PARALLEL_COS - 1e-9) {
              alongAt[j] = mark;
              any = true;
            }
          }
        });
        // No track runs the same way within a lane anywhere on this segment: none of its places is in a lane.
        if (!any) continue;
        // Only tracks with a segment here running the same way can be in the lane, but all their segments here count for the nearest.
        cj.length = ck.length = ce.length = cn.length = cde.length = cdn.length = clo.length = chi.length = 0;
        for (const id of cand) {
          const j = owner[id]!;
          if (alongAt[j] !== mark) continue;
          const B = list[j]!.ground.pts;
          const k2 = id - off[j]!;
          cj.push(j);
          ck.push(k2);
          ce.push(B[k2]!.e);
          cn.push(B[k2]!.n);
          cde.push(B[k2 + 1]!.e - B[k2]!.e);
          cdn.push(B[k2 + 1]!.n - B[k2]!.n);
          // A place on A within a lane of this segment is within a lane of it along A too: between where its ends fall on A, a lane more each way.
          const s0 = cum[seg]! + (B[k2]!.e - p0.e) * te + (B[k2]!.n - p0.n) * tn;
          const s1 = cum[seg]! + (B[k2 + 1]!.e - p0.e) * te + (B[k2 + 1]!.n - p0.n) * tn;
          clo.push(Math.min(s0, s1) - LANE_METRES - 1e-6);
          chi.push(Math.max(s0, s1) + LANE_METRES + 1e-6);
        }
        const nc = cj.length;
        // A's places every STEP_METRES from its start that fall on this segment, and its very end on the last.
        for (let k = Math.ceil(cum[seg]! / STEP_METRES); ; k++) {
          let s = k * STEP_METRES;
          if (s >= cum[seg + 1]!) {
            if (seg !== last || (k - 1) * STEP_METRES >= length) break;
            s = length;
          }
          const pe = p0.e + te * (s - cum[seg]!);
          const pn = p0.n + tn * (s - cum[seg]!);
          // The nearest segment within a lane of p of each track later in the list; ties go to the earlier segment.
          const q = ++look;
          near.length = 0;
          for (let c = 0; c < nc; c++) {
            if (s < clo[c]! || s > chi[c]!) continue;
            const de = cde[c]!;
            const dn = cdn[c]!;
            const len2 = de * de + dn * dn;
            const u = Math.max(0, Math.min(1, ((pe - ce[c]!) * de + (pn - cn[c]!) * dn) / len2));
            const xe = pe - ce[c]! - u * de;
            const xn = pn - cn[c]! - u * dn;
            const d2 = xe * xe + xn * xn;
            if (d2 > lane2) continue;
            const j = cj[c]!;
            const k2 = ck[c]!;
            if (bestAt[j] !== q) {
              bestAt[j] = q;
              bestD2[j] = d2;
              bestSeg[j] = k2;
              bestU[j] = u;
              near.push(j);
            } else if (d2 < bestD2[j]! || (d2 === bestD2[j]! && k2 < bestSeg[j]!)) {
              bestD2[j] = d2;
              bestSeg[j] = k2;
              bestU[j] = u;
            }
          }
          for (const j of near) {
            if (bestD2[j]! >= lane2) continue;
            const B = list[j]!;
            const h = bestSeg[j]!;
            const a = B.ground.pts[h]!;
            const b = B.ground.pts[h + 1]!;
            const de = b.e - a.e;
            const dn = b.n - a.n;
            const blen = Math.sqrt(de * de + dn * dn);
            const bs = B.ground.cum[h]! + bestU[j]! * blen;
            if ((te * de + tn * dn) / blen < PARALLEL_COS || levelAtMetres(A, s) !== levelAtMetres(B, bs)) continue;
            let w = walks.get(j);
            if (!w) walks.set(j, (w = new Walk()));
            follow(w, s, bs);
          }
          if (s === length) break;
        }
      }
      for (const [j, w] of walks) {
        w.close();
        if (w.runs.length === 0) continue;
        this.known.set(i * n + j, w.runs);
        this.known.set(
          j * n + i,
          w.runs.map((r) => ({ a: r.b, b: r.a })),
        );
      }
    });
  }
}

/**
 * Calls back with the key of every grid cell that the segment ab, widened by r metres each side,
 * reaches into: ab cut into pieces no longer than a cell, and each piece's box widened by r. Some
 * cells more than once, and some a little further than r away; never one missed.
 */
function forCells(a: EN, b: EN, r: number, cb: (key: number) => void): void {
  const pieces = Math.max(1, Math.ceil(Math.hypot(b.e - a.e, b.n - a.n) / CELL_METRES));
  for (let k = 0; k < pieces; k++) {
    const u0 = k / pieces;
    const u1 = (k + 1) / pieces;
    const e0 = a.e + (b.e - a.e) * u0;
    const e1 = a.e + (b.e - a.e) * u1;
    const n0 = a.n + (b.n - a.n) * u0;
    const n1 = a.n + (b.n - a.n) * u1;
    for (let cx = Math.floor((Math.min(e0, e1) - r) / CELL_METRES); cx <= Math.floor((Math.max(e0, e1) + r) / CELL_METRES); cx++) {
      for (let cy = Math.floor((Math.min(n0, n1) - r) / CELL_METRES); cy <= Math.floor((Math.max(n0, n1) + r) / CELL_METRES); cy++) cb(cx * 100_003 + cy);
    }
  }
}

/** The shortest distance between segments pq and ab, squared: nothing if they cross, else from an end of one to the other. */
function segmentGap2(p: EN, q: EN, a: EN, b: EN): number {
  const side = (o: EN, x: EN, y: EN) => (x.e - o.e) * (y.n - o.n) - (x.n - o.n) * (y.e - o.e);
  const d1 = side(p, q, a);
  const d2 = side(p, q, b);
  const d3 = side(a, b, p);
  const d4 = side(a, b, q);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(toSegment2(p, a, b), toSegment2(q, a, b), toSegment2(a, p, q), toSegment2(b, p, q));
}

/** How far x is from segment ab, squared. */
function toSegment2(x: EN, a: EN, b: EN): number {
  const de = b.e - a.e;
  const dn = b.n - a.n;
  const len2 = de * de + dn * dn;
  const u = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x.e - a.e) * de + (x.n - a.n) * dn) / len2));
  const xe = x.e - a.e - u * de;
  const xn = x.n - a.n - u * dn;
  return xe * xe + xn * xn;
}

/**
 * A place s metres along the track walked that is in the other track's lane, bs metres along that:
 * on with the run going on, or the start of a new one. Places between that are out of the lane
 * count only as a gap: a run carries on over a gap up to BRIDGE_METRES long.
 */
function follow(w: Walk, s: number, bs: number): void {
  const c = w.cur;
  const lastB = c ? c.b[c.b.length - 1]! : 0;
  // Carries on the run: not too long after the last place in the lane, and on along B by about as far as along A.
  const along = c !== null && s - w.lastIn <= BRIDGE_METRES && bs - lastB <= s - w.lastIn + 2 * LANE_METRES && bs - lastB >= -2 * LANE_METRES;
  if (!along) {
    w.close();
    w.cur = { a: [s], b: [bs] };
  } else if (bs > lastB) {
    c.a.push(s);
    c.b.push(bs);
  } // else: no further along B (a bend's inside, or noise): skipped, so both sides keep increasing
  w.lastIn = s;
}
