// The outline drawn round a train: the selected glow, the dashed outline of an estimated position,
// the outline of one out of sight. It follows the cars, so on a curve it bends with them instead of
// cutting across them as one straight box would. ios/TinyTransit/Logic/TrainOutline.swift is its port.
import type { Pt } from "../map/view";

/** One car as the outline needs it, in screen px. */
export interface OutlineCar {
  /** Centre. */
  x: number;
  y: number;
  /** Direction of travel, degrees clockwise from up the screen. */
  angle: number;
  /** Length along the direction of travel. */
  len: number;
}

/** A ring of corners round a train. */
export interface OutlineRing {
  /** The left side nose to tail, then the right side tail to nose (or a hull round a street corner). */
  corners: Pt[];
  /** The corners that are rounded: the train's four ends. */
  ends: number[];
}

/**
 * Two cars turned further apart than this, degrees, are going round a street corner. The sides
 * don't meet near the cars there, so the outline is the hull round every car instead.
 */
export const OUTLINE_CORNER_TURN = 45;

/** The difference b - a between two angles in degrees, -180 to 180. */
const turn = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;

/** Where the line through p along d meets the line through q along e; null when they are parallel. */
function meet(p: Pt, d: Pt, q: Pt, e: Pt): Pt | null {
  const cross = d.x * e.y - d.y * e.x;
  if (Math.abs(cross) <= 0.02) return null;
  const k = ((q.x - p.x) * e.y - (q.y - p.y) * e.x) / cross;
  return { x: p.x + d.x * k, y: p.y + d.y * k };
}

const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** How far p is from the segment a b. */
function distance(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Whether p is strictly inside the triangle a b c. */
function inTriangle(p: Pt, a: Pt, b: Pt, c: Pt): boolean {
  const d1 = cross(a, b, p);
  const d2 = cross(b, c, p);
  const d3 = cross(c, a, p);
  return (d1 > 1e-9 && d2 > 1e-9 && d3 > 1e-9) || (d1 < -1e-9 && d2 < -1e-9 && d3 < -1e-9);
}

/** Whether the segments a b and c d cross at a point inside both. */
export function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9));
}

/** Whether a ring never crosses itself: no two edges that don't share a corner cross. */
export function isSimple(ring: Pt[]): boolean {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsCross(ring[i]!, ring[(i + 1) % n]!, ring[j]!, ring[(j + 1) % n]!)) return false;
    }
  }
  return true;
}

/** Whether p is inside a ring (even-odd). */
export function insideRing(ring: Pt[], p: Pt): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

/**
 * The corners of a train's outline, `pad` wider than its cars (half on each side and at each end),
 * `width` across. Each car is a box along its own stretch of track; where two cars meet, the sides
 * carry on until they cross, as a stroke's mitre join does, unless a car's corner reaches past the
 * crossing. Then any corner that only steps out by less than half the pad is dropped if every car
 * stays inside without it, so the outline runs straight past small steps at the joins. Every car
 * lies inside, and the ring never crosses itself: where it would (a kink in the track puts two cars
 * side by side, or two cars stand more than OUTLINE_CORNER_TURN apart at a street corner), or would
 * leave a car out or run an edge through one, it is the hull round every car instead.
 */
export function outlineCorners(cars: OutlineCar[], width: number, pad: number): OutlineRing {
  const n = cars.length;
  if (n === 0) return { corners: [], ends: [] };
  const half = (width + pad) / 2;
  const axes = cars.map((car, i) => {
    const a = (car.angle * Math.PI) / 180;
    const d = { x: Math.sin(a), y: -Math.cos(a) };
    const c = { x: car.x, y: car.y };
    const ahead = car.len / 2 + (i === 0 ? pad / 2 : 0);
    const behind = car.len / 2 + (i === n - 1 ? pad / 2 : 0);
    return { front: { x: c.x + d.x * ahead, y: c.y + d.y * ahead }, rear: { x: c.x - d.x * behind, y: c.y - d.y * behind }, c, d };
  });
  // `o` across the train: positive to the left of travel. Left of (dx, dy), y down, is (dy, -dx).
  const across = (p: Pt, d: Pt, o: number): Pt => ({ x: p.x + d.y * o, y: p.y - d.x * o });
  // Each car's own box, a hair inside, for checking that it stays inside the ring.
  const boxes = cars.map((car, i) => {
    const { c, d } = axes[i]!;
    const l = car.len / 2 - 0.05;
    const w = width / 2 - 0.05;
    const fwd = { x: c.x + d.x * l, y: c.y + d.y * l };
    const back = { x: c.x - d.x * l, y: c.y - d.y * l };
    return [across(fwd, d, w), across(back, d, w), across(back, d, -w), across(fwd, d, -w)];
  });
  const hull = (): OutlineRing => {
    const pts: Pt[] = [];
    for (const { front, rear, d } of axes) for (const o of [half, -half]) pts.push(across(front, d, o), across(rear, d, o));
    const h = convexHull(pts);
    return { corners: h, ends: h.map((_, i) => i) };
  };
  if (cars.some((c, i) => i > 0 && Math.abs(turn(cars[i - 1]!.angle, c.angle)) > OUTLINE_CORNER_TURN)) return hull();

  const side = (o: number): Pt[] => {
    const sign = o < 0 ? -1 : 1;
    const pts = [across(axes[0]!.front, axes[0]!.d, o)];
    for (let i = 0; i < n - 1; i++) {
      // The side's end on the car ahead (a) and its start on the car behind (b), each with the
      // direction out of its car on this side.
      const da = axes[i]!.d;
      const db = axes[i + 1]!.d;
      const a = across(axes[i]!.rear, da, o);
      const b = across(axes[i + 1]!.front, db, o);
      const outA = { x: da.y * sign, y: -da.x * sign };
      const outB = { x: db.y * sign, y: -db.x * sign };
      // Cars overlap along the track, so a car's corner may stand out past the other car's side.
      const aOut = (a.x - b.x) * outB.x + (a.y - b.y) * outB.y > 1e-9;
      const bOut = (b.x - a.x) * outA.x + (b.y - a.y) * outA.y > 1e-9;
      // Nearer the nose first: the order the side passes them.
      const bevel = (a.x - b.x) * (da.x + db.x) + (a.y - b.y) * (da.y + db.y) >= 0 ? [a, b] : [b, a];
      let join: Pt[];
      if (!aOut && !bOut) {
        // The outside of a bend: the sides carry on until they cross. Nearly in line, halfway between the ends.
        join = [meet(a, da, b, db) ?? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }];
      } else if (aOut && bOut) {
        // The outside of a bend where the cars overlap: each corner stands out past the other car's side.
        join = bevel;
      } else if (aOut) {
        // Only the car ahead's corner: across its rear end to the side of the car behind.
        const q = meet(a, outA, b, db);
        join = q ? [a, q] : [a];
      } else {
        const q = meet(a, da, b, outB);
        join = q ? [q, b] : [b];
      }
      // Turned so far that the sides would meet far off, or a point that has landed on the other
      // side of either car's axis (two cars side by side at a kink): a bevel.
      const reach = 2 * Math.abs(o);
      const wrong = join.some(
        (p) =>
          Math.min(Math.hypot(p.x - a.x, p.y - a.y), Math.hypot(p.x - b.x, p.y - b.y)) > reach ||
          [i, i + 1].some((j) => {
            const { c, d } = axes[j]!;
            return sign * ((p.x - c.x) * d.y - (p.y - c.y) * d.x) <= 0;
          }),
      );
      pts.push(...(wrong ? bevel : join));
    }
    pts.push(across(axes[n - 1]!.rear, axes[n - 1]!.d, o));
    return pts;
  };
  const left = side(half);
  const right = side(-half);
  const ring = [...left, ...right.reverse()];
  const isEnd = ring.map(() => false);
  for (const k of [0, left.length - 1, left.length, ring.length - 1]) isEnd[k] = true;
  // Drop the small steps: a corner within half the pad of the line past it, when no car pokes out.
  const tolerance = pad / 2;
  let k = 0;
  while (k < ring.length && ring.length > 4) {
    const m = ring.length;
    const prev = ring[(k + m - 1) % m]!;
    const p = ring[k]!;
    const next = ring[(k + 1) % m]!;
    const drop =
      !isEnd[k] &&
      distance(p, prev, next) <= tolerance &&
      !boxes.some((box) => box.some((q) => inTriangle(q, prev, p, next)) || box.some((q, e) => segmentsCross(prev, next, q, box[(e + 1) % 4]!)));
    if (drop) {
      ring.splice(k, 1);
      isEnd.splice(k, 1);
      if (k > 0) k--;
    } else k++;
  }
  // A car's corners can all be inside while a ring edge still runs through it (a corner of one car
  // inside the next at a join): check the edges too.
  const cuts = boxes.some((box) => box.some((q, e) => ring.some((p, k) => segmentsCross(q, box[(e + 1) % 4]!, p, ring[(k + 1) % ring.length]!))));
  if (cuts || !isSimple(ring) || !boxes.every((box) => box.every((q) => insideRing(ring, q)))) return hull();
  return { corners: ring, ends: isEnd.flatMap((e, i) => (e ? [i] : [])) };
}

/** The convex hull of some points, in order round it (Andrew's monotone chain). */
export function convexHull(points: Pt[]): Pt[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length <= 2) return p;
  const lower: Pt[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Pt[] = [];
  for (const q of p.reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** The parts of a canvas path the outline is traced with. */
export type PathSink = Pick<CanvasRenderingContext2D, "moveTo" | "lineTo" | "arcTo" | "closePath">;

/** Traces the ring as a closed path, its ends rounded by up to `radius` and its joins left sharp. */
export function traceOutline(ctx: PathSink, ring: OutlineRing, radius: number): void {
  const c = ring.corners;
  const n = c.length;
  if (n < 4) return;
  const ends = new Set(ring.ends);
  const first = c[0]!;
  const last = c[n - 1]!;
  ctx.moveTo((first.x + last.x) / 2, (first.y + last.y) / 2); // the middle of the nose
  for (let k = 0; k < n; k++) {
    const p = c[k]!;
    const prev = c[(k + n - 1) % n]!;
    const next = c[(k + 1) % n]!;
    const r = Math.min(radius, Math.hypot(p.x - prev.x, p.y - prev.y) / 2, Math.hypot(p.x - next.x, p.y - next.y) / 2);
    if (ends.has(k) && r > 0) ctx.arcTo(p.x, p.y, next.x, next.y, r);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.closePath();
}
