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

/**
 * The corners of a train's outline, `pad` wider than its cars (half on each side and at each end),
 * `width` across. Each car is a box along its own stretch of track; where two cars meet, the sides
 * carry on until they cross, as a stroke's mitre join does, unless a car's corner reaches past the
 * crossing. Every car lies inside.
 */
export function outlineCorners(cars: OutlineCar[], width: number, pad: number): OutlineRing {
  const n = cars.length;
  if (n === 0) return { corners: [], ends: [] };
  const half = (width + pad) / 2;
  const axes = cars.map((c, i) => {
    const a = (c.angle * Math.PI) / 180;
    const d = { x: Math.sin(a), y: -Math.cos(a) };
    const ahead = c.len / 2 + (i === 0 ? pad / 2 : 0);
    const behind = c.len / 2 + (i === n - 1 ? pad / 2 : 0);
    return { front: { x: c.x + d.x * ahead, y: c.y + d.y * ahead }, rear: { x: c.x - d.x * behind, y: c.y - d.y * behind }, d };
  });
  // `o` across the train: positive to the left of travel. Left of (dx, dy), y down, is (dy, -dx).
  const across = (p: Pt, d: Pt, o: number): Pt => ({ x: p.x + d.y * o, y: p.y - d.x * o });

  const corner = cars.some((c, i) => i > 0 && Math.abs(turn(cars[i - 1]!.angle, c.angle)) > OUTLINE_CORNER_TURN);
  if (corner) {
    const pts: Pt[] = [];
    for (const { front, rear, d } of axes) for (const o of [half, -half]) pts.push(across(front, d, o), across(rear, d, o));
    const hull = convexHull(pts);
    return { corners: hull, ends: hull.map((_, i) => i) };
  }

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
      // Turned so far that the sides would meet far off: a bevel.
      const reach = 2 * Math.abs(o);
      if (join.some((p) => Math.min(Math.hypot(p.x - a.x, p.y - a.y), Math.hypot(p.x - b.x, p.y - b.y)) > reach)) join = bevel;
      pts.push(...join);
    }
    pts.push(across(axes[n - 1]!.rear, axes[n - 1]!.d, o));
    return pts;
  };
  const left = side(half);
  const right = side(-half);
  return { corners: [...left, ...right.reverse()], ends: [0, left.length - 1, left.length, left.length + right.length - 1] };
}

/** The convex hull of some points, in order round it (Andrew's monotone chain). */
export function convexHull(points: Pt[]): Pt[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length <= 2) return p;
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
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
  if (n < 3) return;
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
