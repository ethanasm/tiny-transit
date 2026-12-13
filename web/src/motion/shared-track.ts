// Where two vehicles' tracks are one physical track: the same lane, run the same way, at the same
// level, so that one vehicle on it can be told to stay behind another.
//
// Each line and direction has a track of its own (vehicles/place.ts), so the M and the L under
// Market St run on two tracks that lie on top of each other for 4 km and then part. Nothing in the
// data says so: it is found here from the tracks themselves, once per pair, the first time a pair
// is asked about. The tracks are the page's, laid out and in their lanes (pageTracks), so two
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

/** A line's segments in a grid, to find the nearest point of it to a place without scanning it all. */
class Grid {
  private readonly cells = new Map<number, number[]>();
  /** Per segment, the last query that looked at it: each is looked at once per query. */
  private readonly seen: number[];
  private query = 0;

  constructor(private readonly line: Line) {
    this.seen = new Array<number>(Math.max(0, line.pts.length - 1)).fill(-1);
    for (let i = 0; i < line.pts.length - 1; i++) {
      const a = line.pts[i]!;
      const b = line.pts[i + 1]!;
      for (let cx = Math.floor(Math.min(a.e, b.e) / CELL_METRES); cx <= Math.floor(Math.max(a.e, b.e) / CELL_METRES); cx++) {
        for (let cy = Math.floor(Math.min(a.n, b.n) / CELL_METRES); cy <= Math.floor(Math.max(a.n, b.n) / CELL_METRES); cy++) {
          const k = cx * 100_003 + cy;
          let list = this.cells.get(k);
          if (!list) this.cells.set(k, (list = []));
          list.push(i);
        }
      }
    }
  }

  /** The nearest point of the line to p within r metres: metres along it, how far, and its direction there. Null if none. */
  nearest(p: EN, r: number): { s: number; dist: number; t: EN } | null {
    const q = ++this.query;
    const { pts, cum } = this.line;
    let best: { s: number; dist: number; t: EN; i: number } | null = null;
    for (let cx = Math.floor((p.e - r) / CELL_METRES); cx <= Math.floor((p.e + r) / CELL_METRES); cx++) {
      for (let cy = Math.floor((p.n - r) / CELL_METRES); cy <= Math.floor((p.n + r) / CELL_METRES); cy++) {
        for (const i of this.cells.get(cx * 100_003 + cy) ?? []) {
          if (this.seen[i] === q) continue;
          this.seen[i] = q;
          const a = pts[i]!;
          const b = pts[i + 1]!;
          const de = b.e - a.e;
          const dn = b.n - a.n;
          const len2 = de * de + dn * dn;
          if (len2 === 0) continue;
          const u = Math.max(0, Math.min(1, ((p.e - a.e) * de + (p.n - a.n) * dn) / len2));
          const dist = Math.hypot(p.e - a.e - u * de, p.n - a.n - u * dn);
          // Ties go to the earlier segment, so the order the grid visits them in does not matter.
          if (dist <= r && (!best || dist < best.dist || (dist === best.dist && i < best.i))) {
            const len = Math.sqrt(len2);
            best = { s: cum[i]! + u * len, dist, t: { e: de / len, n: dn / len }, i };
          }
        }
      }
    }
    return best;
  }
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
 * The runs of shared track between pairs of line tracks, found the first time each pair is asked
 * about and kept. A pair is worked out one way round only, from the track earlier in the list it
 * was made with, so the answer does not depend on which way round it is first asked.
 */
export class SharedTracks {
  private readonly index = new Map<LineTrack, number>();
  private readonly grids = new Map<LineTrack, Grid>();
  private readonly boxes = new Map<LineTrack, { e0: number; e1: number; n0: number; n1: number }>();
  /** Runs per ordered pair of list indices, keyed i * n + j. */
  private readonly known = new Map<number, Run[]>();

  constructor(private readonly list: readonly LineTrack[]) {
    list.forEach((lt, i) => this.index.set(lt, i));
  }

  /**
   * Where `from` and `to` are one track, as runs from `from`'s side (`a`) to `to`'s (`b`). None for
   * a track and itself (it is all one with itself), tracks of two agencies, or tracks not in the list.
   */
  runs(from: LineTrack, to: LineTrack): Run[] {
    const i = this.index.get(from);
    const j = this.index.get(to);
    if (i === undefined || j === undefined || i === j || from.agency !== to.agency) return [];
    const n = this.list.length;
    let runs = this.known.get(i * n + j);
    if (!runs) {
      const lo = Math.min(i, j);
      const hi = Math.max(i, j);
      const found = this.find(this.list[lo]!, this.list[hi]!);
      this.known.set(lo * n + hi, found);
      this.known.set(
        hi * n + lo,
        found.map((r) => ({ a: r.b, b: r.a })),
      );
      runs = this.known.get(i * n + j)!;
    }
    return runs;
  }

  private box(lt: LineTrack) {
    let b = this.boxes.get(lt);
    if (!b) {
      b = { e0: Infinity, e1: -Infinity, n0: Infinity, n1: -Infinity };
      for (const p of lt.ground.pts) {
        b.e0 = Math.min(b.e0, p.e);
        b.e1 = Math.max(b.e1, p.e);
        b.n0 = Math.min(b.n0, p.n);
        b.n1 = Math.max(b.n1, p.n);
      }
      this.boxes.set(lt, b);
    }
    return b;
  }

  /** Walks A every STEP_METRES and looks for B in the same lane, running the same way, at the same level. */
  private find(A: LineTrack, B: LineTrack): Run[] {
    const ba = this.box(A);
    const bb = this.box(B);
    if (ba.e0 > bb.e1 + LANE_METRES || bb.e0 > ba.e1 + LANE_METRES || ba.n0 > bb.n1 + LANE_METRES || bb.n0 > ba.n1 + LANE_METRES) return [];
    let grid = this.grids.get(B);
    if (!grid) this.grids.set(B, (grid = new Grid(B.ground)));
    const walk = new Walk();
    const { pts, cum, length } = A.ground;
    // Only where A comes within a lane of B's box: elsewhere nothing of B is near.
    const near = { e0: bb.e0 - LANE_METRES, e1: bb.e1 + LANE_METRES, n0: bb.n0 - LANE_METRES, n1: bb.n1 + LANE_METRES };
    const last = pts.length - 2;
    for (let seg = 0; seg <= last; seg++) {
      const p0 = pts[seg]!;
      const p1 = pts[seg + 1]!;
      const len = cum[seg + 1]! - cum[seg]!;
      if (len === 0) continue;
      if (Math.max(p0.e, p1.e) < near.e0 || Math.min(p0.e, p1.e) > near.e1 || Math.max(p0.n, p1.n) < near.n0 || Math.min(p0.n, p1.n) > near.n1) continue;
      const t = { e: (p1.e - p0.e) / len, n: (p1.n - p0.n) / len };
      // A's places every STEP_METRES from its start that fall on this segment, and its very end on the last.
      for (let k = Math.ceil(cum[seg]! / STEP_METRES); ; k++) {
        let s = k * STEP_METRES;
        if (s >= cum[seg + 1]!) {
          if (seg !== last || (k - 1) * STEP_METRES >= length) break;
          s = length;
        }
        this.sample(A, B, grid, t, { e: p0.e + t.e * (s - cum[seg]!), n: p0.n + t.n * (s - cum[seg]!) }, s, walk);
        if (s === length) break;
      }
    }
    walk.close();
    return walk.runs;
  }

  /** One place on A, s metres along it at p, heading t: in B's lane or not, and on with the run or not. */
  private sample(A: LineTrack, B: LineTrack, grid: Grid, t: EN, p: EN, s: number, w: Walk): void {
    const hit = grid.nearest(p, LANE_METRES);
    const inLane = hit !== null && hit.dist < LANE_METRES && t.e * hit.t.e + t.n * hit.t.n >= PARALLEL_COS && levelAtMetres(A, s) === levelAtMetres(B, hit.s);
    if (!inLane) {
      if (s - w.lastIn > BRIDGE_METRES) w.close();
      return;
    }
    const c = w.cur;
    const lastB = c ? c.b[c.b.length - 1]! : 0;
    // Carries on the run: not too long after the last place in the lane, and on along B by about as far as along A.
    const along = c !== null && s - w.lastIn <= BRIDGE_METRES && hit.s - lastB <= s - w.lastIn + 2 * LANE_METRES && hit.s - lastB >= -2 * LANE_METRES;
    if (!along) {
      w.close();
      w.cur = { a: [s], b: [hit.s] };
    } else if (hit.s > lastB) {
      c.a.push(s);
      c.b.push(hit.s);
    } // else: no further along B (a bend's inside, or noise): skipped, so both sides keep increasing
    w.lastIn = s;
  }
}
