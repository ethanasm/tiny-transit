// Market Street as one line through the map, and the maths for moving the camera along it: what
// the slider on the right edge and the arrow keys use. Pure, no DOM; see scrubber.ts for the UI.
import type { MapManifest, StaticData } from "@tms/shared";
import { project } from "@tms/shared";
import { type EN, enToPx, makeLine, nearestOnLine, shapeLine, toEN } from "../map/geom";
import { type Pt, Track } from "../motion/track";

/** A station this close to the F's shape is on Market Street. */
export const STATION_SNAP_METRES = 40;
/** Labelled first when labels would collide, in this order. Other stations follow, top to bottom. */
export const MAIN_STATIONS = ["embarcadero", "montgomery", "powell", "civic-center", "van-ness"];

export interface CorridorStation {
  id: string;
  name: string;
  /** Map px along the corridor track. */
  s: number;
}

export interface Corridor {
  /** Market St in full-resolution map px, from the top of the screen down, clipped to the map. */
  track: Track;
  /** The track's points (map px) and the distance along it at each. */
  pts: Pt[];
  cum: number[];
  /** Stations on the clipped stretch, top to bottom. */
  stations: CorridorStation[];
}

/** A stretch of the corridor track, in map px along it. */
export interface Range {
  lo: number;
  hi: number;
}

/** What the slider maths reads from the map's Camera (map/view.ts), kept structural so it stays DOM-free. */
export interface CameraLike {
  scale: number;
  width: number;
  height: number;
  insets: { top: number; bottom: number };
  imgW: number;
  imgH: number;
  openMiddle(): Pt;
  toImage(s: Pt): Pt;
}

/**
 * Market St from the static data: the F line's outbound shape (it runs the length of Market),
 * trimmed to its first and last stations so the Embarcadero approach and the turn off Market are
 * left out, then clipped to the part the map covers. Null when there is no F shape or none of it
 * is on the map.
 */
export function buildCorridor(staticData: StaticData, m: MapManifest): Corridor | null {
  const shapes = staticData.shapes
    .filter((s) => s.agency === "muni" && s.line === "F" && s.direction === "outbound" && s.points.length >= 2)
    .sort((a, b) => a.seq - b.seq);
  const pts: EN[] = [];
  for (const shape of shapes) {
    for (const p of shapeLine(m, shape).pts) {
      const prev = pts[pts.length - 1];
      if (!prev || Math.hypot(prev.e - p.e, prev.n - p.n) > 0.5) pts.push(p);
    }
  }
  if (pts.length < 2) return null;
  const whole = makeLine(pts);

  const stations = staticData.places
    .filter((p) => p.station)
    .map((p) => ({ p, on: nearestOnLine(whole, toEN(m, p)) }))
    .filter((x) => x.on !== null && x.on.dist <= STATION_SNAP_METRES);
  let from = 0;
  let to = whole.length;
  if (stations.length >= 2) {
    from = Math.min(...stations.map((x) => x.on!.s));
    to = Math.max(...stations.map((x) => x.on!.s));
  }

  const ground = sliceLine(whole.pts, whole.cum, from, to);
  const clipped = clipToRect(
    ground.map((p) => enToPx(m, p)),
    { x0: 0, y0: 0, x1: m.width, y1: m.height },
    ground,
  );
  if (!clipped) return null;
  let { px, extra } = clipped;
  if (px[0]!.y > px[px.length - 1]!.y) {
    px = px.reverse();
    extra = extra.reverse();
  }
  const track = new Track(px, extra);
  if (track.length < 1) return null;

  const onTrack: CorridorStation[] = [];
  const snapPx = STATION_SNAP_METRES * m.pxPerMetre;
  for (const { p } of stations) {
    const xy = project(m, p);
    if (xy.x < 0 || xy.y < 0 || xy.x > m.width || xy.y > m.height) continue;
    const { s, offset } = track.locate(xy);
    if (Math.abs(offset) > snapPx) continue;
    onTrack.push({ id: p.id, name: p.name, s });
  }
  onTrack.sort((a, b) => a.s - b.s);
  const cum = [0];
  for (let i = 1; i < px.length; i++) cum.push(cum[i - 1]! + Math.hypot(px[i]!.x - px[i - 1]!.x, px[i]!.y - px[i - 1]!.y));
  return { track, pts: px, cum, stations: onTrack };
}

/** The points of a polyline between arc lengths from and to. */
function sliceLine(pts: EN[], cum: number[], from: number, to: number): EN[] {
  const at = (s: number): EN => {
    let i = 0;
    while (i < cum.length - 2 && cum[i + 1]! < s) i++;
    const len = cum[i + 1]! - cum[i]!;
    const u = len > 0 ? Math.max(0, Math.min(1, (s - cum[i]!) / len)) : 0;
    return { e: pts[i]!.e + (pts[i + 1]!.e - pts[i]!.e) * u, n: pts[i]!.n + (pts[i + 1]!.n - pts[i]!.n) * u };
  };
  const out = [at(from)];
  for (let i = 0; i < pts.length; i++) if (cum[i]! > from && cum[i]! < to) out.push(pts[i]!);
  out.push(at(to));
  return out;
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Where a segment from a to b is inside the rectangle, as parameters 0..1 along it (Liang-Barsky).
 * An axis whose bounds are infinite does not constrain.
 */
function clipSegment(a: Pt, b: Pt, r: Rect): [number, number] | null {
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

/**
 * A polyline clipped to a rectangle: the longest run that stays inside. `extra` points (ground
 * metres) are cut at the same places; the map is an affine image of the ground, so a fraction
 * along a segment is the same in both.
 */
export function clipToRect<T extends { e: number; n: number }>(px: Pt[], r: Rect, extra: T[]): { px: Pt[]; extra: EN[] } | null {
  const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const lerpEN = (a: T, b: T, t: number): EN => ({ e: a.e + (b.e - a.e) * t, n: a.n + (b.n - a.n) * t });
  const runs: { px: Pt[]; extra: EN[]; len: number }[] = [];
  let run: { px: Pt[]; extra: EN[]; len: number } | null = null;
  for (let i = 0; i < px.length - 1; i++) {
    const c = clipSegment(px[i]!, px[i + 1]!, r);
    if (!c) {
      run = null;
      continue;
    }
    const [t0, t1] = c;
    const a = lerp(px[i]!, px[i + 1]!, t0);
    const b = lerp(px[i]!, px[i + 1]!, t1);
    if (!run || t0 > 0) {
      run = { px: [a], extra: [lerpEN(extra[i]!, extra[i + 1]!, t0)], len: 0 };
      runs.push(run);
    }
    run.px.push(b);
    run.extra.push(lerpEN(extra[i]!, extra[i + 1]!, t1));
    run.len += Math.hypot(b.x - a.x, b.y - a.y);
    if (t1 < 1) run = null;
  }
  const best = runs.sort((a, b) => b.len - a.len)[0];
  return best && best.len > 0 ? { px: best.px, extra: best.extra } : null;
}

/**
 * The image points the camera can put in the middle of the open screen without the map edge
 * stopping it. An axis where the image is smaller than the screen is held centred by the camera
 * whatever we ask, so it does not constrain.
 */
export function centrableRect(c: CameraLike): Rect {
  const mid = c.openMiddle();
  const bottom = c.height - c.insets.bottom;
  let y0 = mid.y / c.scale; // the map runs under the top bar, up to the screen's edge
  let y1 = c.imgH - (bottom - mid.y) / c.scale;
  let x0 = mid.x / c.scale;
  let x1 = c.imgW - (c.width - mid.x) / c.scale;
  if (x0 > x1) [x0, x1] = [-Infinity, Infinity];
  if (y0 > y1) [y0, y1] = [-Infinity, Infinity];
  return { x0, y0, x1, y1 };
}

/**
 * The stretch of the corridor the camera can centre on at its current zoom and insets: the slider's
 * full travel. The thumb meets the end of the track where the camera meets the edge of the map.
 */
export function reachableRange(corridor: Corridor, c: CameraLike): Range | null {
  const r = centrableRect(c);
  const { pts, cum } = corridor;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const cl = clipSegment(pts[i]!, pts[i + 1]!, r);
    if (!cl) continue;
    const len = cum[i + 1]! - cum[i]!;
    lo = Math.min(lo, cum[i]! + len * cl[0]);
    hi = Math.max(hi, cum[i]! + len * cl[1]);
  }
  return lo <= hi ? { lo, hi } : null;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Where along the corridor the camera is: the point of the track nearest the middle of the open screen. */
export function cameraS(corridor: Corridor, c: CameraLike, range: Range): number {
  return corridor.track.locate(c.toImage(c.openMiddle()), range.lo, range.hi).s;
}

/** Point the camera at s along the corridor, keeping its zoom. */
export function centreAtS(corridor: Corridor, c: { centreOn(p: Pt): void }, range: Range, s: number): void {
  c.centreOn(corridor.track.pointAt(clamp(s, range.lo, range.hi)));
}

/** 0 at the top of the track, 1 at the bottom. */
export function fractionOf(range: Range, s: number): number {
  return range.hi > range.lo ? clamp((s - range.lo) / (range.hi - range.lo), 0, 1) : 0;
}

export function sAtFraction(range: Range, f: number): number {
  return range.lo + (range.hi - range.lo) * clamp(f, 0, 1);
}

/** The station nearest s along the track, or null when the stretch has none. */
export function nearestStation(stations: CorridorStation[], s: number): CorridorStation | null {
  let best: CorridorStation | null = null;
  for (const st of stations) if (!best || Math.abs(st.s - s) < Math.abs(best.s - s)) best = st;
  return best;
}

/** What a screen reader hears for the slider: "Near Powell". */
export function valueText(stations: CorridorStation[], s: number): string {
  const st = nearestStation(stations, s);
  return st ? `Near ${st.name}` : "Market Street";
}

/**
 * The next station from s in a direction (+1 down the track, -1 up it), within the range; past the
 * last station, the end of the range. `slack` (map px) is how close counts as already there.
 */
export function stepStation(stations: CorridorStation[], range: Range, s: number, dir: 1 | -1, slack = 2): number {
  const stops = [...new Set([range.lo, ...stations.map((x) => clamp(x.s, range.lo, range.hi)), range.hi])].sort((a, b) => a - b);
  if (dir > 0) return stops.find((v) => v > s + slack) ?? range.hi;
  return [...stops].reverse().find((v) => v < s - slack) ?? range.lo;
}

/**
 * Whether the stretch on the map is long enough at this zoom to be worth a slider: about one and a
 * half screen heights, with a margin so it doesn't flicker on and off at the line during a pinch.
 */
export function worthShowing(corridor: Corridor, c: CameraLike, shownNow: boolean): boolean {
  const ratio = (corridor.track.length * c.scale) / Math.max(1, c.height);
  return shownNow ? ratio >= 1.35 : ratio >= 1.5;
}

/**
 * Which station labels fit along a track of the given height without touching: main stations
 * first, in MAIN_STATIONS order, then the rest top to bottom. `y` is each label's centre.
 */
export function fitLabels(items: { id: string; y: number }[], minGap: number): Set<string> {
  const rank = (id: string) => {
    const i = MAIN_STATIONS.indexOf(id);
    return i < 0 ? MAIN_STATIONS.length : i;
  };
  const order = items.map((it, i) => ({ ...it, i })).sort((a, b) => rank(a.id) - rank(b.id) || a.i - b.i);
  const placed: number[] = [];
  const shown = new Set<string>();
  for (const it of order) {
    if (placed.some((y) => Math.abs(y - it.y) < minGap)) continue;
    placed.push(it.y);
    shown.add(it.id);
  }
  return shown;
}
