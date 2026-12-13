// A path a vehicle runs along, in map pixels, with positions measured as distance along it.

export interface Pt {
  x: number;
  y: number;
}

interface Ground {
  e: number;
  n: number;
}

/**
 * A polyline in full-resolution map pixels. `s` is distance along it in pixels. Given the same
 * points in ground metres it also converts between pixels and metres segment by segment, because
 * the camera foreshortens the along-street direction and a pixel is not the same distance
 * everywhere. Without ground points a pixel counts as a metre.
 */
export class Track {
  readonly length: number;
  readonly metres: number;
  private readonly pts: Pt[];
  /** Pixel distance at each point. */
  private readonly cum: number[];
  /** Ground distance at each point. */
  private readonly cumM: number[];

  constructor(points: Pt[], ground?: Ground[]) {
    if (points.length < 2) throw new Error("a track needs two points");
    if (ground && ground.length !== points.length) throw new Error("ground points must match the track points");
    this.pts = points;
    this.cum = [0];
    for (let i = 1; i < points.length; i++) this.cum.push(this.cum[i - 1]! + Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y));
    if (ground) {
      this.cumM = [0];
      for (let i = 1; i < ground.length; i++) this.cumM.push(this.cumM[i - 1]! + Math.hypot(ground[i]!.e - ground[i - 1]!.e, ground[i]!.n - ground[i - 1]!.n));
    } else this.cumM = this.cum;
    this.length = this.cum[this.cum.length - 1]!;
    this.metres = this.cumM[this.cumM.length - 1]!;
  }

  /** Index of the segment holding s; s outside the track falls in the first or last segment. */
  private seg(s: number, cum = this.cum): number {
    let lo = 0;
    let hi = cum.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cum[mid]! <= s) lo = mid;
      else hi = mid - 1;
    }
    // Skip zero-length segments so a direction always exists.
    while (lo < cum.length - 2 && cum[lo + 1]! - cum[lo]! === 0) lo++;
    return lo;
  }

  /** The point at distance s. Past either end it carries on in a straight line along the end segment. */
  pointAt(s: number): Pt {
    const i = this.seg(s);
    const a = this.pts[i]!;
    const b = this.pts[i + 1]!;
    const len = this.cum[i + 1]! - this.cum[i]!;
    const u = len > 0 ? (s - this.cum[i]!) / len : 0;
    return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
  }

  /**
   * Direction of travel at s, in degrees clockwise from screen up, 0 to 360. With a span, the
   * direction from s - span/2 to s + span/2: a vehicle that long turns gradually through a bend
   * instead of snapping round at the corner point.
   */
  angleAt(s: number, span = 0): number {
    let dx: number;
    let dy: number;
    if (span > 0) {
      const a = this.pointAt(s - span / 2);
      const b = this.pointAt(s + span / 2);
      dx = b.x - a.x;
      dy = b.y - a.y;
    } else {
      const i = this.seg(s);
      dx = this.pts[i + 1]!.x - this.pts[i]!.x;
      dy = this.pts[i + 1]!.y - this.pts[i]!.y;
    }
    const deg = (Math.atan2(dx, -dy) * 180) / Math.PI;
    return (deg + 360) % 360;
  }

  /**
   * The nearest point of the track to p, searching only between `from` and `to`: its distance
   * along, and p's signed offset in pixels, positive to the left of travel as seen on screen.
   */
  locate(p: Pt, from = 0, to = this.length): { s: number; offset: number } {
    let best = { s: 0, offset: 0, d: Infinity };
    for (let i = 0; i < this.pts.length - 1; i++) {
      const c0 = this.cum[i]!;
      const c1 = this.cum[i + 1]!;
      const len = c1 - c0;
      if (len === 0 || c1 < from || c0 > to) continue;
      const a = this.pts[i]!;
      const b = this.pts[i + 1]!;
      const tx = (b.x - a.x) / len;
      const ty = (b.y - a.y) / len;
      const along = Math.max(Math.max(0, from - c0), Math.min(Math.min(len, to - c0), (p.x - a.x) * tx + (p.y - a.y) * ty));
      const qx = a.x + tx * along;
      const qy = a.y + ty * along;
      const d = Math.hypot(p.x - qx, p.y - qy);
      // Left of travel on screen (y down) is the direction turned a quarter anticlockwise: (ty, -tx).
      if (d < best.d) best = { s: c0 + along, offset: (p.x - qx) * ty - (p.y - qy) * tx, d };
    }
    return { s: best.s, offset: best.offset };
  }

  /** Ground metres at pixel distance s. */
  metresAt(s: number): number {
    return this.convert(s, this.cum, this.cumM);
  }

  /** Pixel distance at ground metres m. */
  sAt(m: number): number {
    return this.convert(m, this.cumM, this.cum);
  }

  private convert(v: number, from: number[], to: number[]): number {
    if (from === to) return v;
    const i = this.seg(v, from);
    const len = from[i + 1]! - from[i]!;
    const u = len > 0 ? (v - from[i]!) / len : 0;
    return to[i]! + (to[i + 1]! - to[i]!) * u;
  }
}

/**
 * Where each car of a train sits: the lead car's centre at leadS, every car behind it one car
 * length further back along the same track, so a train bends round a curve. Each car's angle is
 * the direction from its rear end to its front end, both on the track, as its bogies would be.
 * `carLengthPx` is one length for every car or a length per car, lead first; neighbours' centres
 * sit half of each one's length apart.
 */
export function carPositions(track: Track, leadS: number, cars: number, carLengthPx: number | number[]): { x: number; y: number; angle: number }[] {
  const lenOf = (i: number) => (typeof carLengthPx === "number" ? carLengthPx : (carLengthPx[i] ?? carLengthPx[carLengthPx.length - 1] ?? 0));
  const out: { x: number; y: number; angle: number }[] = [];
  let s = leadS;
  for (let i = 0; i < cars; i++) {
    if (i > 0) s -= (lenOf(i - 1) + lenOf(i)) / 2;
    const p = track.pointAt(s);
    out.push({ x: p.x, y: p.y, angle: track.angleAt(s, lenOf(i)) });
  }
  return out;
}
