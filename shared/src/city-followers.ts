// City coordinates and bearings are from the north-up map. This module is
// also bundled for JavaScriptCore, so it must not depend on the canvas.
import { liveSeconds } from "./city-fresh";
import type { Point, Vehicle } from "./city-planner";
import { type RailStop, serves } from "./rail-stops";

type RouteStop = Point & { name: string };
type Platform = RouteStop & { direction: number; variant?: boolean };
type Route = { line: string; mode?: string; paths: number[][][]; directions?: number[]; stops?: Platform[] };
/** `angle` is missing for a Market Street vehicle that reports no heading. */
type Fix = Omit<Vehicle, "angle"> & { angle?: number; direction?: number };
type Path = { points: Point[]; direction: number };
type Projection = { distance: number; score: number };
const SNAP_LIMIT = 10; // Map units, as in the city feed.

/** `ids` are the vehicles behind the selected one and `ahead` those in front of it, both nearest first. */
export type LineSelection = { direction: number; stops: RouteStop[]; ids: string[]; ahead: string[] };

// Compare fixes by distance travelled along the same path. On overlapping
// sections and loops, heading distinguishes outward and returning segments.
export function locate(points: Point[], at: Point, angle?: number, directed = false): Projection | undefined {
  let best: Projection | undefined;
  let start = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const dx = b.x - a.x, dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (!length) continue;
    const t = Math.max(0, Math.min(1, ((at.x - a.x) * dx + (at.y - a.y) * dy) / (length * length)));
    const gap = Math.hypot(at.x - a.x - t * dx, at.y - a.y - t * dy);
    const alignment = angle === undefined ? 1 : Math.cos(angle * Math.PI / 180 - Math.atan2(dx, -dy));
    const score = gap + 1 - alignment;
    if ((!directed || alignment > .2) && score < (best?.score ?? Infinity)) {
      best = { distance: start + t * length, score };
    }
    start += length;
  }
  return best;
}

function directionOf(paths: Path[], fix: Fix) {
  // An idle GPS fix can have a reversed or zero heading. Prefer GTFS.
  if (fix.direction === 0 || fix.direction === 1) return fix.direction;
  if (fix.angle === undefined) return -1;
  let direction = -1;
  let score = SNAP_LIMIT;
  for (const path of paths) {
    const match = locate(path.points, fix, fix.angle, true);
    if (match && match.score < score) {
      direction = path.direction;
      score = match.score;
    }
  }
  return direction;
}

function stopList(route: Route, platforms: Platform[], rail: readonly RailStop[], guide: Point[], direction: number, due: Record<string, number> = {}) {
  if (platforms.length) {
    // Keep GTFS sequence, including repeat stops on loops. Insert variant
    // stops among the primary stops rather than after the terminal.
    let distance = 0;
    let previous: Point | undefined;
    return platforms.map(stop => {
      const { name, x, y } = stop;
      let progress: number;
      if (stop.variant) {
        progress = locate(guide, stop)?.distance ?? Infinity;
      } else {
        if (previous) distance += Math.hypot(previous.x - x, previous.y - y);
        previous = stop;
        progress = distance;
      }
      return { stop: { name, x, y }, progress };
    }).sort((a, b) => a.progress - b.progress).map(s => s.stop);
  }
  // Rail platforms are shared across directions. Keep the platform
  // nearest this path for each station, including branch-only stations.
  const stations = new Map<string, { stop: RouteStop; at: Projection }>();
  for (const platform of rail) {
    if (direction < 0 ? !platform.lines.includes(route.line) : !serves(platform, route.line, direction, due[platform.name] !== undefined)) continue;
    const { name, x, y } = platform, stop = { name, x, y };
    const at = locate(guide, stop);
    if (at && at.score < (stations.get(name)?.at.score ?? Infinity)) stations.set(name, { stop, at });
  }
  return [...stations.values()].sort((a, b) => a.at.distance - b.at.distance).map(s => s.stop);
}

/** The ordered line and the fresh vehicles either side of a selected report, nearest first.
 * Run on a tap or feed change, never on individual animation frames. */
export function followers(route: Route, rail: readonly RailStop[], vehicles: Fix[],
                          selectedId: string, now: number): LineSelection {
  const selected = vehicles.find(f => f.id === selectedId && f.line === route.line);
  if (!selected) return { direction: -1, stops: [], ids: [], ahead: [] };
  const paths = route.paths.map((path, i) => ({
    points: path.map(([x, y]) => ({ x: x!, y: y! })), direction: route.directions?.[i] ?? 0,
  }));
  // Older geometry can provide an undirected centerline.
  if (!route.directions?.length) {
    paths.push(...paths.map(path => ({ points: path.points.slice().reverse(), direction: 1 })));
  }
  const direction = directionOf(paths, selected);
  const platforms = route.stops?.filter(s => direction < 0 || s.direction === direction) ?? [];
  const primary = platforms.filter(s => !s.variant);
  // Bus artwork can start with tiny clipped fragments (e.g. Muni 22).
  // Use the longest shape in this direction unless it misses stops, in
  // which case the ordered stops bridge the gaps between fragments.
  const matching = paths.filter(p => p.direction === direction);
  let guide = matching[0]?.points;
  if (!route.mode || route.mode === "bus") {
    let longest = 0;
    for (const { points } of matching) {
      let length = 0;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!, b = points[i]!;
        length += Math.hypot(b.x - a.x, b.y - a.y);
      }
      if (length > longest) { longest = length; guide = points; }
    }
    if (primary.length >= 2 && (!guide || primary.some(s => (locate(guide!, s)?.score ?? Infinity) > 5))) {
      guide = primary;
    }
  }
  // Variant stops must be measured against the same stop-to-stop distances
  // used in stopList, not a potentially longer street geometry.
  const stopGuide = primary.length >= 2 ? primary : guide ?? paths[0]?.points ?? [];
  const stops = stopList(route, platforms, rail, stopGuide, direction, selected.stops);
  if (!guide || direction < 0) return { direction, stops, ids: [], ahead: [] };
  // Prefer a directed shape that contains both fixes. A straight guide
  // between stops can cut across a bend, and the primary rail path can
  // miss an entire branch. Keep the guide for disjoint fragments.
  const shapes = matching.flatMap(({ points }) => {
    const lead = locate(points, selected, selected.angle);
    return lead && lead.score < SNAP_LIMIT ? [{ points, lead }] : [];
  });
  const fallback = locate(guide, selected, selected.angle);
  const gaps: { id: string; distance: number }[] = [];
  for (const fix of vehicles) {
    if (fix.id === selectedId || fix.line !== route.line || !(now - fix.time >= -30 && now - fix.time < liveSeconds(fix.line))) continue;
    if (directionOf(paths, fix) !== direction) continue;
    let distance: number | undefined;
    let score = Infinity;
    for (const { points, lead } of shapes) {
      const at = locate(points, fix, fix.angle);
      if (!at || at.score >= SNAP_LIMIT || lead.score + at.score >= score) continue;
      score = lead.score + at.score;
      distance = lead.distance - at.distance;
    }
    if (distance === undefined && fallback) {
      const at = locate(guide, fix, fix.angle);
      if (at) distance = fallback.distance - at.distance;
    }
    // Compare gaps to the selected report, since the shapes can start
    // at different terminals.
    if (distance !== undefined && Math.abs(distance) > .01) gaps.push({ id: fix.id, distance });
  }
  gaps.sort((a, b) => Math.abs(a.distance) - Math.abs(b.distance));
  return {
    direction, stops,
    ids: gaps.filter(g => g.distance > 0).map(g => g.id),
    ahead: gaps.filter(g => g.distance < 0).map(g => g.id),
  };
}
