// Which part of the manifest's rectangle is drawn. The art may be T-shaped (Market, a wider bay end,
// a strip along the Embarcadero) inside its bounding rectangle, with the rest painted fog. The art
// says so in lidar/extent.json, by convention next to the tiles: { "rects": [[x0, y0, x1, y1], ...] } in
// full-resolution map px. An optional maxVisibleX clips surplus art along the right edge for
// the fog, camera and vehicles. Without the file the whole rectangle counts as drawn.

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Where a segment from a to b is inside the rectangle, as parameters 0..1 along it (Liang-Barsky).
 * An axis whose bounds are infinite does not constrain.
 */
export function clipSegment(a: { x: number; y: number }, b: { x: number; y: number }, r: Rect): [number, number] | null {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const edges: [number, number][] = [
    [-dx, a.x - r.x0],
    [dx, r.x1 - a.x],
    [-dy, a.y - r.y0],
    [dy, r.y1 - a.y],
  ];
  for (const [p, q] of edges) {
    if (!Number.isFinite(q)) continue;
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return null;
  }
  return [t0, t1];
}

/** A horizontal slice of the map and the drawn width across it. Bands run top to bottom without overlap. */
export type Band = Rect;

/** The rectangles in an extent file, clipped to the map. Null when the content is not a usable extent. */
export function parseExtent(json: unknown, m: { width: number; height: number }): Rect[] | null {
  const extent = json as { rects?: unknown; maxVisibleX?: unknown } | null;
  const list = extent?.rects;
  if (!Array.isArray(list)) return null;
  const limit = extent?.maxVisibleX;
  if (limit !== undefined && (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0)) return null;
  const right = Math.min(m.width, limit ?? m.width);
  const out: Rect[] = [];
  for (const r of list) {
    if (!Array.isArray(r) || r.length !== 4 || !r.every((v) => typeof v === "number" && Number.isFinite(v))) return null;
    const [a, b, c, d] = r as [number, number, number, number];
    const rect = { x0: Math.max(0, Math.min(a, c)), y0: Math.max(0, Math.min(b, d)), x1: Math.min(right, Math.max(a, c)), y1: Math.min(m.height, Math.max(b, d)) };
    if (rect.x1 - rect.x0 >= 1 && rect.y1 - rect.y0 >= 1) out.push(rect);
  }
  if (!out.length) return null;
  // An extent that covers only a sliver of the map would pin the camera to it. Take it for a
  // mistake and fall back to the whole rectangle.
  const top = Math.min(...out.map((r) => r.y0));
  const end = Math.max(...out.map((r) => r.y1));
  const widest = Math.max(...out.map((r) => r.x1 - r.x0));
  if (end - top < m.height * MIN_SHARE || widest < m.width * MIN_SHARE) return null;
  return out;
}

/** The drawn part must span at least this share of the map each way to be believed. */
const MIN_SHARE = 0.1;

/** The drawn area: its rectangles, and the pieces of their sides that make its outline. */
export interface Drawn {
  rects: Rect[];
  /** Each a straight piece of the outline, across or up and down. */
  edges: Rect[];
}

/** The parts of [a, b] left after cutting out each of `cuts`. */
function cutOut(a: number, b: number, cuts: Array<[number, number]>): Array<[number, number]> {
  let left: Array<[number, number]> = [[a, b]];
  for (const [c, d] of cuts) left = left.flatMap(([p, q]) => [[p, Math.min(q, c)], [Math.max(p, d), q]] as Array<[number, number]>).filter(([p, q]) => q > p);
  return left;
}

/**
 * The drawn area of a map: the extent's rectangles, or the whole map when the art gives none. Its
 * outline is every stretch of a rectangle's side that no other rectangle carries on past.
 */
export function drawnArea(rects: Rect[] | null, width: number, height: number): Drawn {
  const all = rects?.length ? rects : [{ x0: 0, y0: 0, x1: width, y1: height }];
  const edges: Rect[] = [];
  for (const r of all) {
    const others = all.filter((s) => s !== r);
    const ys = (cover: (s: Rect) => boolean) => cutOut(r.y0, r.y1, others.filter(cover).map((s) => [s.y0, s.y1]));
    const xs = (cover: (s: Rect) => boolean) => cutOut(r.x0, r.x1, others.filter(cover).map((s) => [s.x0, s.x1]));
    for (const [a, b] of ys((s) => s.x0 < r.x0 && s.x1 >= r.x0)) edges.push({ x0: r.x0, y0: a, x1: r.x0, y1: b });
    for (const [a, b] of ys((s) => s.x1 > r.x1 && s.x0 <= r.x1)) edges.push({ x0: r.x1, y0: a, x1: r.x1, y1: b });
    for (const [a, b] of xs((s) => s.y0 < r.y0 && s.y1 >= r.y0)) edges.push({ x0: a, y0: r.y0, x1: b, y1: r.y0 });
    for (const [a, b] of xs((s) => s.y1 > r.y1 && s.y0 <= r.y1)) edges.push({ x0: a, y0: r.y1, x1: b, y1: r.y1 });
  }
  return { rects: all, edges };
}

/**
 * How far inside the drawn area a map point is, in map px: its distance to the nearest piece of
 * the outline, negative outside the area. It changes by no more than the distance the point moves,
 * so a fade made from it has no step at an inside corner. For one rectangle (no extent) it is the
 * distance to the map's nearest edge.
 */
export function drawnDepth(d: Drawn, p: { x: number; y: number }): number {
  let best = Infinity;
  for (const e of d.edges) {
    const dx = p.x - Math.max(e.x0, Math.min(e.x1, p.x));
    const dy = p.y - Math.max(e.y0, Math.min(e.y1, p.y));
    best = Math.min(best, Math.hypot(dx, dy));
  }
  const inside = d.rects.some((r) => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1);
  return inside ? best : -best;
}

/** The point of the drawn area nearest a map point: the point itself when it is drawn. */
export function nearestDrawn(d: Drawn, p: { x: number; y: number }): { x: number; y: number } {
  let best = p;
  let bestD = Infinity;
  for (const r of d.rects) {
    const q = { x: Math.max(r.x0, Math.min(r.x1, p.x)), y: Math.max(r.y0, Math.min(r.y1, p.y)) };
    const dist = Math.hypot(q.x - p.x, q.y - p.y);
    if (dist < bestD) {
      best = dist === 0 ? p : q;
      bestD = dist;
    }
  }
  return best;
}

/** The extent in lidar/extent.json's text. Anything else (no file, not JSON, malformed) means "no extent". */
export function extentFrom(text: string | null, m: { width: number; height: number }): Rect[] | null {
  if (text === null) return null;
  try {
    return parseExtent(JSON.parse(text), m);
  } catch {
    return null;
  }
}

/**
 * The drawn area as bands: between each pair of neighbouring rectangle edges (top or bottom), the
 * span from the leftmost to the rightmost rectangle there. Neighbouring bands of the same width are
 * joined. With no rectangles: one band, the whole map.
 */
export function bandsOf(rects: Rect[] | null, width: number, height: number): Band[] {
  if (!rects?.length) return [{ x0: 0, y0: 0, x1: width, y1: height }];
  const ys = [...new Set(rects.flatMap((r) => [r.y0, r.y1]))].sort((a, b) => a - b);
  const bands: Band[] = [];
  for (let i = 0; i < ys.length - 1; i++) {
    const y0 = ys[i]!;
    const y1 = ys[i + 1]!;
    const over = rects.filter((r) => r.y0 <= y0 && r.y1 >= y1);
    if (!over.length) continue;
    const x0 = Math.min(...over.map((r) => r.x0));
    const x1 = Math.max(...over.map((r) => r.x1));
    const prev = bands[bands.length - 1];
    if (prev && prev.y1 === y0 && prev.x0 === x0 && prev.x1 === x1) prev.y1 = y1;
    else bands.push({ x0, y0, x1, y1 });
  }
  return bands;
}

/**
 * The drawn width of what is on screen: for a view from vy0 down to vy1 (map px), each band's left
 * and right edge weighted by how much of the view it fills. Inside one band that is the band's own
 * width; as the view slides from a narrow band into a wide one the limits widen with it, so the
 * camera is never thrown sideways when a band comes into or leaves the screen.
 */
export function xLimits(bands: Band[], vy0: number, vy1: number): { x0: number; x1: number } {
  if (bands.length === 1) return { x0: bands[0]!.x0, x1: bands[0]!.x1 };
  let w = 0;
  let sx0 = 0;
  let sx1 = 0;
  for (const b of bands) {
    const o = Math.min(vy1, b.y1) - Math.max(vy0, b.y0);
    if (o <= 0) continue;
    w += o;
    sx0 += o * b.x0;
    sx1 += o * b.x1;
  }
  if (w > 0) return { x0: sx0 / w, x1: sx1 / w };
  // The view is wholly above, below or between the bands: the nearest one.
  const mid = (vy0 + vy1) / 2;
  let best = bands[0]!;
  let bestD = Infinity;
  for (const b of bands) {
    const d = mid < b.y0 ? b.y0 - mid : mid > b.y1 ? mid - b.y1 : 0;
    if (d < bestD) {
      best = b;
      bestD = d;
    }
  }
  return { x0: best.x0, x1: best.x1 };
}

/** Bands shorter than this share of the drawn height don't set the minimum zoom. */
const SLIVER = 0.05;

/**
 * The width the minimum zoom fills the screen with: the narrowest band's, leaving out slivers. On a
 * T-shaped map that is the long body, so zooming out stops when Market's drawn width fills the
 * screen, however wide the map is at the bay.
 */
export function narrowestWidth(bands: Band[]): number {
  const total = bands[bands.length - 1]!.y1 - bands[0]!.y0;
  const real = bands.filter((b) => b.y1 - b.y0 >= total * SLIVER);
  return Math.min(...(real.length ? real : bands).map((b) => b.x1 - b.x0));
}
