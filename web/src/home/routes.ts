// What the home's map draws for an open stop, and where things go so that nothing covers anything else.
import type { Leg, Point, Trip } from "@tms/shared/city-planner";
import type { BusRoute, Network } from "../map/sf";
import { HERE, type Row, routeDirection } from "./times";

export type Path = [number, number][];
export interface Route {
  line: string;
  mode: string;
  /** The ways it is drawn, each in the order that vehicles go. */
  paths: Path[];
  stops: Point[];
  ends: (Point & { name: string })[];
}

const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Map units: about two blocks. */
const AHEAD = 25;
type Call = Point & { name: string };

/** A bus's stops one way, in order. `way` is the route's direction. */
export const busCalls = (bus: BusRoute | undefined, way: number): Call[] => bus?.stops?.filter((s) => s.direction === way && !s.variant) ?? [];

/** The first shape each way is the main service. The others are branches and ways to the yard. */
const mainPath = (shape: Network["routes"][number] | undefined, way: number) => shape?.paths.find((p, i) => p.length > 1 && shape.directions?.[i] === way);

/** Which way a ride goes on its line, as the feeds number them. */
export function wayBetween(rail: Network, buses: readonly BusRoute[], { line, mode, from, to, path }: Pick<Leg, "line" | "mode" | "from" | "to" | "path">): number | undefined {
  const bus = mode === "bus" ? buses.find((b) => b.line === line) : undefined, shape = rail.routes.find((r) => r.line === line);
  const a = path[0]!, b = path.at(-1)!;
  return [0, 1].find((way) => {
    if (mode === "bus") {
      const names = busCalls(bus, way).map((c) => c.name), start = names.indexOf(from);
      return start >= 0 && names.indexOf(to, start + 1) > start;
    }
    const marks = mainPath(shape, way) ?? [], far = (p: Point) => marks.map(([x, y]) => Math.hypot(x - p.x, y - p.y)), nearest = (all: number[]) => all.indexOf(Math.min(...all));
    return marks.length > 0 && nearest(far(a)) < nearest(far(b));
  });
}

/** Degrees clockwise from up that a train goes on from a stop, over the next few blocks. At the end of its line, how it came. */
export function railHeading(rail: Network, line: string, way: number, { x, y }: Point): number | undefined {
  const path = mainPath(rail.routes.find((r) => r.line === line), way);
  if (!path) return;
  let gap = HERE, along: number | undefined, length = 0;
  const marks = path.map(([px, py], i) => {
    const [fx, fy] = path[i - 1] ?? [px, py], dx = px - fx, dy = py - fy, step = Math.hypot(dx, dy);
    const t = step ? Math.min(1, Math.max(0, ((x - fx) * dx + (y - fy) * dy) / step ** 2)) : 0, far = Math.hypot(x - fx - dx * t, y - fy - dy * t);
    if (far < gap) [gap, along] = [far, length + step * t];
    return { x: px, y: py, at: length += step };
  });
  if (along === undefined) return;
  const point = (at: number) => {
    const i = Math.max(1, marks.findIndex((m) => m.at >= at)), a = marks[i - 1]!, b = marks[i]!, t = (at - a.at) / (b.at - a.at || 1);
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  };
  const to = Math.min(length, along + AHEAD), a = point(Math.max(0, to - AHEAD)), b = point(to);
  return Math.atan2(b.x - a.x, a.y - b.y) * 180 / Math.PI;
}

/** The open stop's lines, with both ways of each that has two rows. */
export function routesFor(rows: readonly Row[], rail: Network, buses: readonly BusRoute[]): Route[] {
  return [...new Set(rows.map((r) => r.line))].flatMap((line): Route[] => {
    const own = rows.filter((r) => r.line === line), { mode } = own[0]!;
    const wayOf = (r: Row) => routeDirection(line, mode, r.direction);
    const route: Route = { line, mode, paths: [], stops: [], ends: [] };
    const add = (calls: readonly Call[], way: number) => {
      route.stops.push(...calls.map(({ x, y }) => ({ x, y })));
      // A way with several signs has no one end.
      const [sign, ...others] = new Set(own.filter((r) => wayOf(r) === way).map((r) => r.sign));
      const last = calls.at(-1);
      if (!sign || others.length || !last) return;
      const named = [...calls].reverse().find(({ name }) => fold(name).startsWith(fold(sign)) || fold(sign).startsWith(fold(name)));
      const { x, y } = named ?? last;
      route.ends.push({ name: sign, x, y });
    };
    const ways = [...new Set(own.map(wayOf))].sort();
    if (mode === "bus") {
      const bus = buses.find((b) => b.line === line);
      if (!bus) return [];
      for (const way of ways) {
        route.paths.push(...bus.paths.filter((_, i) => bus.directions?.[i] === way));
        add(busCalls(bus, way), way);
      }
      if (!route.paths.length) route.paths = bus.paths;
    } else {
      const shape = rail.routes.find((r) => r.line === line);
      if (!shape) return [];
      for (const way of ways) {
        const path = mainPath(shape, way);
        if (!path) continue;
        route.paths.push(path);
        add(rail.stops.filter((s) => s.lines.includes(line)).map((stop) => {
          const gaps = path.map(([x, y]) => Math.hypot(x - stop.x, y - stop.y)), gap = Math.min(...gaps);
          return { stop, gap, i: gaps.indexOf(gap) };
        }).filter((c) => c.gap < 24).sort((a, b) => a.i - b.i).map((c) => c.stop), way);
      }
      if (!route.paths.length) route.paths = shape.paths;
    }
    return route.paths.length ? [route] : [];
  });
}

/** A trip as the map has it. */
export interface Journey {
  walks: Path[];
  rides: { line: string; mode: string; path: Path; stops: Point[] }[];
  /** Where to board, change and get off. The names on the way matter less. */
  places: (Call & { way?: true })[];
  /** The one that the rider is on or waits for. */
  vehicle?: { id: string; label: string };
}
/** Map units from a line within which a station is on it. */
const ON_LINE = 6;

/** `now` is the ride that the rider is on or waits for. */
export function journeyOf({ legs }: Trip, now: Leg | undefined, rail: Network): Journey {
  const path = (l: Leg): Path => l.path.map(({ x, y }) => [x, y]);
  const rides = legs.filter((l) => l.kind === "ride" && l.path.length > 1);
  const places: Journey["places"] = [];
  const add = (name: string, at: Point, way?: true) => {
    if (!places.some((p) => fold(p.name) === fold(name) || Math.hypot(p.x - at.x, p.y - at.y) < ON_LINE)) places.push({ name, x: at.x, y: at.y, ...(way && { way }) });
  };
  for (const l of rides) for (const [name, at] of [[l.from, l.path[0]!], [l.to, l.path.at(-1)!]] as const) add(name, at);
  const last = legs.at(-1)!;
  if (last.kind === "walk") add(last.to, last.path.at(-1)!);
  const drawn = rides.map((l) => {
    const own = path(l), ends = [l.path[0]!, l.path.at(-1)!];
    const stops = l.mode === "bus" ? [] : rail.stops.filter((s) => s.lines.includes(l.line) && own.some(([x, y]) => Math.hypot(x - s.x, y - s.y) < ON_LINE) &&
      ends.every((e) => Math.hypot(e.x - s.x, e.y - s.y) >= ON_LINE));
    for (const s of stops) add(s.name, s, true);
    return { line: l.line, mode: l.mode, path: own, stops };
  });
  return { walks: legs.filter((l) => l.kind === "walk" && l.path.length > 1).map(path), rides: drawn, places,
    ...(now?.vehicleId && { vehicle: { id: now.vehicleId, label: `${now.line} to ${now.destination}` } }) };
}

/** Halfway along a line. */
export function middleOf(path: Path): Point {
  const lengths = path.slice(1).map(([x, y], i) => Math.hypot(x - path[i]![0], y - path[i]![1]));
  let left = lengths.reduce((a, b) => a + b, 0) / 2;
  for (const [i, length] of lengths.entries()) {
    if (left <= length && length) {
      const [a, b] = [path[i]!, path[i + 1]!], t = left / length;
      return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t };
    }
    left -= length;
  }
  return { x: path[0]![0], y: path[0]![1] };
}

/** Lines in the order that they get a place on the map. */
const ORDER = ["N", "F", "Yellow", "Caltrain", "T", "L", "M", "J", "K"];

/**
 * At the scale of the whole city there is only room for one vehicle of each line. It stays the same one for as long as
 * it can, and the most different lines come first. `at` is where each is on the screen.
 */
export function pickVehicles<V extends { id: string; line: string; at: Point }>(vehicles: readonly V[], held: ReadonlySet<string>,
  taken: readonly Point[], fits: (p: Point) => boolean, apart = 44): V[] {
  const placed = [...taken], out: V[] = [];
  const room = (p: Point) => Math.min(Infinity, ...placed.map((q) => Math.hypot(p.x - q.x, p.y - q.y)));
  for (const line of ORDER) {
    const own = vehicles.filter((v) => v.line === line && fits(v.at)).map((v) => ({ v, room: room(v.at) })).filter((o) => o.room >= apart);
    const best = own.find((o) => held.has(o.v.id)) ?? own.sort((a, b) => b.room - a.room || (a.v.id < b.v.id ? -1 : 1))[0];
    if (!best) continue;
    placed.push(best.v.at);
    out.push(best.v);
  }
  return out;
}

/** Stops far enough apart to tell them from each other. */
export function spaced<P extends Point>(points: readonly P[], apart: number): P[] {
  const out: P[] = [];
  for (const p of points) if (!out.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < apart)) out.push(p);
  return out;
}

/** Places for arrows along a route, `clear` of its bends, with the angle of each in radians. Distances are in the path's own units. */
export function arrowsAlong(path: Path, every: number, clear: number): (Point & { angle: number })[] {
  const out: (Point & { angle: number })[] = [];
  let left = every / 2;
  for (let i = 1; i < path.length; i++) {
    const [x, y] = path[i - 1]!, dx = path[i]![0] - x, dy = path[i]![1] - y, length = Math.hypot(dx, dy);
    for (let at = Math.max(left, clear / 2); at <= length - clear / 2; at += every) {
      out.push({ x: x + dx * at / length, y: y + dy * at / length, angle: Math.atan2(dy, dx) });
      left = at + every;
    }
    left = Math.max(0, left - length);
  }
  return out;
}

/** Where tracks share Market Street they are drawn side by side. `by` is in the map's units. */
export function beside(path: Path, by: number): Path {
  return path.map(([x, y]) => x > 803 && x < 1020 && Math.abs(y - (-0.746 * x + 1136)) < 28 ? [x + 0.6 * by, y + 0.8 * by] : [x, y]);
}
