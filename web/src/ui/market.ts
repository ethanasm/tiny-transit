// Market Street as one line through the map, and the maths for moving the camera along it: what
// the slider on the right edge and the arrow keys use. Pure, no DOM; see scrubber.ts for the UI.
import type { MapManifest, StaticData } from "@tms/shared";
import { project } from "@tms/shared";
import { type Band, type Rect, clipSegment, xLimits } from "../map/extent";
import { type EN, enToPx, makeLine, nearestOnLine, shapeLine, toEN } from "../map/geom";
import { type Pt, Track } from "../motion/track";

/**
 * A station this close to the F's shape is on Market Street. Castro is the tight case: the station
 * is 32 m from the F's terminal on 17th St.
 */
export const STATION_SNAP_METRES = 40;
/** Labelled first when labels would collide, in this order. Other stations follow, top to bottom. */
export const MAIN_STATIONS = ["embarcadero", "montgomery", "powell", "civic-center", "van-ness", "castro"];
/**
 * Between two stations the F keeps to Market, give or take the width of the street. A stretch that
 * strays further than this from the straight line between them has left Market: past Church the F
 * turns up Noe and along 17th St to reach Castro, off the side of the art.
 */
export const DETOUR_METRES = 60;

export interface CorridorStation {
  id: string;
  name: string;
  /** Map px along the corridor track. */
  s: number;
}

/**
 * The line carries on past its end stations in the direction of its last stretch of this many
 * metres: long enough that a kink in the tracks near the last station does not steer it.
 */
const EXTEND_OVER_METRES = 600;

export interface Corridor {
  /**
   * Market St in full-resolution map px, from the top of the screen down: the street between its end
   * stations, carried on in a straight line at each end to the edge of the map. At the bay end that
   * line runs through the Ferry Building and out over the water.
   */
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
  insets: { top: number; bottom: number; left?: number };
  /** The drawn part of the map, top to bottom (map/extent.ts): one band, the whole image, when the art fills it. */
  bands: Band[];
  openMiddle(): Pt;
  toImage(s: Pt): Pt;
}

/**
 * Market St from the static data: the F line's outbound shape (it runs most of the length of
 * Market), trimmed to its first and last stations so the Embarcadero approach is left out, with
 * any stretch where the F leaves Market between two stations replaced by the straight line to the
 * station (Market itself is straight), carried on straight past both end stations, then clipped
 * to the part the map covers. Null when there is no F shape or none of it is on the map.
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
  let street = whole.pts;
  const chain = [...stations].sort((a, b) => a.on!.s - b.on!.s);
  // Two stations a real distance apart: with fewer there is no street to build between them.
  if (chain.length >= 2 && chain[chain.length - 1]!.on!.s - chain[0]!.on!.s >= 1) {
    street = [];
    for (let i = 0; i < chain.length - 1; i++) {
      // Two stations at one point on the route: no leg between them.
      if (chain[i + 1]!.on!.s - chain[i]!.on!.s < 1) continue;
      let leg = sliceLine(whole.pts, whole.cum, chain[i]!.on!.s, chain[i + 1]!.on!.s);
      if (straysFromChord(leg) > DETOUR_METRES) leg = [leg[0]!, toEN(m, chain[i + 1]!.p)];
      // Each leg starts where the last one ended, so a replaced leg leaves no jog at its station.
      street.push(...(street.length ? leg.slice(1) : leg));
    }
  }

  const ground = extendEnds(street, m);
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

/** The furthest a polyline gets from the straight line between its two ends, in its own units. */
function straysFromChord(pts: EN[]): number {
  const a = pts[0]!;
  const b = pts[pts.length - 1]!;
  const len = Math.hypot(b.e - a.e, b.n - a.n);
  if (len <= 0) return 0;
  let worst = 0;
  for (const p of pts) {
    const t = Math.max(0, Math.min(1, ((p.e - a.e) * (b.e - a.e) + (p.n - a.n) * (b.n - a.n)) / (len * len)));
    worst = Math.max(worst, Math.hypot(p.e - (a.e + (b.e - a.e) * t), p.n - (a.n + (b.n - a.n) * t)));
  }
  return worst;
}

/**
 * A ground line with a far point added beyond each end, in the direction of its last stretch, so
 * that clipping to the map takes it to the map's edge. The far points are further than any map is long.
 */
function extendEnds(pts: EN[], m: MapManifest): EN[] {
  const line = makeLine(pts);
  if (line.length <= 0) return pts;
  // The map shows the ground foreshortened along the street, so allow well over its size in metres.
  const far = (3 * (m.width + m.height)) / Math.max(0.1, m.pxPerMetre) + line.length;
  const span = Math.min(line.length, EXTEND_OVER_METRES);
  const beyond = (end: EN, back: EN): EN => {
    const d = Math.hypot(end.e - back.e, end.n - back.n) || 1;
    return { e: end.e + ((end.e - back.e) / d) * far, n: end.n + ((end.n - back.n) / d) * far };
  };
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const nearStart = sliceLine(line.pts, line.cum, 0, span).at(-1)!;
  const nearEnd = sliceLine(line.pts, line.cum, line.length - span, line.length)[0]!;
  return [beyond(first, nearStart), ...pts, beyond(last, nearEnd)];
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
 * How far up and down the map the camera can put in the middle of the open screen without the
 * map's top or bottom edge stopping it. Moving along Market keeps whatever sideways offset the map
 * has, so only up and down limits the slider; the camera's own limits look after left and right.
 * When the drawn map is shorter than the screen the camera holds it centred whatever we ask, so
 * nothing constrains.
 */
export function centrableRect(c: CameraLike): Rect {
  const mid = c.openMiddle();
  const bottom = c.height - c.insets.bottom;
  let y0 = c.bands[0]!.y0 + mid.y / c.scale; // the map runs under the top bar, up to the screen's edge
  let y1 = c.bands[c.bands.length - 1]!.y1 - (bottom - mid.y) / c.scale;
  if (y0 > y1) [y0, y1] = [-Infinity, Infinity];
  return { x0: -Infinity, y0, x1: Infinity, y1 };
}

/**
 * How far along the street the camera ends up from s when asked to centre on it, in map px. The
 * camera's sideways limits can hold it off the street; where the street runs straight up the map
 * that costs nothing, but where it runs at a slant the nearest point of the street to the held
 * camera is a different one, and the slider's thumb would drift from the finger.
 */
function slip(corridor: Corridor, c: CameraLike, s: number): number {
  const p = corridor.track.pointAt(s);
  const mid = c.openMiddle();
  const bottom = c.height - c.insets.bottom;
  const x = xLimits(c.bands, p.y - mid.y / c.scale, p.y + (bottom - mid.y) / c.scale);
  const half = (c.width - mid.x) / c.scale; // to either side of the middle of the open part
  const lo = x.x0 + half;
  const hi = x.x1 - half;
  const held = lo > hi ? (lo + hi) / 2 : clamp(p.x, lo, hi); // narrower than the screen: held centred
  return Math.abs((held - p.x) * Math.sin((corridor.track.angleAt(s) * Math.PI) / 180));
}

/**
 * The stretch of the corridor the camera can bring level with the middle of the open screen at its
 * current zoom and insets: the slider's full travel. The thumb meets the end of the track where the
 * camera meets the top or bottom edge of the map, or, on a map where Market runs at a slant, where
 * the map's side stops the camera following the street.
 */
export function reachableRange(corridor: Corridor, c: CameraLike): Range | null {
  const r = yRange(corridor, c);
  if (!r) return null;
  // Under a screen px of slip is as good as on the street.
  const ok = (s: number) => slip(corridor, c, s) * c.scale < 1;
  const step = 12 / c.scale;
  if (!(step > 0 && Number.isFinite(step))) return null; // a camera with no usable zoom: no slider, no endless walk
  /** The first s from `from` towards `to` that is ok, to within a screen px. */
  const firstOk = (from: number, to: number): number | null => {
    if (ok(from)) return from;
    const dir = Math.sign(to - from);
    let bad = from;
    for (;;) {
      if (bad === to) return null;
      const next = dir > 0 ? Math.min(to, bad + step) : Math.max(to, bad - step);
      if (ok(next)) {
        let good = next;
        while (Math.abs(good - bad) * c.scale > 0.5) {
          const m = (good + bad) / 2;
          if (ok(m)) good = m;
          else bad = m;
        }
        return good;
      }
      bad = next;
    }
  };
  const lo = firstOk(r.lo, r.hi);
  if (lo === null) return null;
  const hi = firstOk(r.hi, lo) ?? lo;
  return { lo, hi };
}

/** Use the rider's zoom for the bay end even while the slider zooms in to reach Castro.
 * Shorter maps without Castro still run from edge to edge. */
export function sliderRange(corridor: Corridor, c: CameraLike, scale: number): Range | null {
  const range = reachableRange(corridor, {
    scale, width: c.width, height: c.height, bands: c.bands, insets: c.insets,
    openMiddle: () => c.openMiddle(), toImage: (p) => c.toImage(p),
  });
  const first = corridor.stations[0];
  if (!range || first?.id !== "castro" || first.s >= range.hi) return range;
  return { lo: first.s, hi: range.hi };
}

/** The map must cover the screen above the target, even when the sheet is collapsed. */
export function sliderScale(corridor: Corridor, c: CameraLike, scale: number, s: number): number {
  if (corridor.stations[0]?.id !== "castro") return scale;
  const room = corridor.track.pointAt(s).y - c.bands[0]!.y0;
  return room > 0 ? Math.max(scale, c.openMiddle().y / room) : scale;
}

/** The stretch of the corridor the map's top and bottom let the camera bring to the middle of the open screen. */
function yRange(corridor: Corridor, c: CameraLike): Range | null {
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

/**
 * How far to the side of Market the middle of the open screen is, in map px (positive: to the left
 * of travel down the track). Zero when the camera is centred on the street.
 */
export function cameraLateral(corridor: Corridor, c: CameraLike, range: Range): number {
  return corridor.track.locate(c.toImage(c.openMiddle()), range.lo, range.hi).offset;
}

/**
 * Move the camera along the corridor to s, keeping its zoom and whatever sideways offset it has: a
 * map that has been panned to one side, to the Embarcadero say, travels parallel to Market instead
 * of jumping back onto it. The view shifts by the same step the street point takes, so it always
 * makes headway, round a bend in the line too.
 */
export function travelTo(corridor: Corridor, c: CameraLike & { centreOn(p: Pt): void }, range: Range, s: number): void {
  const at = c.toImage(c.openMiddle());
  const from = corridor.track.pointAt(corridor.track.locate(at).s);
  const to = corridor.track.pointAt(clamp(s, range.lo, range.hi));
  c.centreOn({ x: at.x + to.x - from.x, y: at.y + to.y - from.y });
}

/**
 * Point the camera at s along the corridor, keeping its zoom. `lateral` holds the view that far to
 * the side of the street (as cameraLateral measures it): used to ease a sideways offset away on
 * the way to a station.
 */
export function centreAtS(corridor: Corridor, c: { centreOn(p: Pt): void }, range: Range, s: number, lateral = 0): void {
  const at = clamp(s, range.lo, range.hi);
  const p = corridor.track.pointAt(at);
  if (lateral === 0) return c.centreOn(p);
  // Left of travel on screen is the direction of travel turned a quarter anticlockwise.
  const a = (corridor.track.angleAt(at) * Math.PI) / 180;
  const tx = Math.sin(a);
  const ty = -Math.cos(a);
  c.centreOn({ x: p.x + ty * lateral, y: p.y - tx * lateral });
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
 * Whether there is enough of Market off screen at this zoom to be worth a slider: travel of at
 * least half the open screen's height, with a margin so it doesn't flicker on and off at the line
 * during a pinch. It is measured on what the camera can reach, not on the map's size, so it holds
 * on a map of any width and at any minimum zoom.
 */
export function worthShowing(range: Range | null, c: CameraLike, shownNow: boolean): boolean {
  if (!range) return false;
  const open = Math.max(1, c.height - c.insets.top - c.insets.bottom);
  const ratio = ((range.hi - range.lo) * c.scale) / open;
  return shownNow ? ratio >= 0.4 : ratio >= 0.5;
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
