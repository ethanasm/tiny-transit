// What the home's map draws for an open stop, and where things go so that nothing covers anything else.
import type { Point } from "@tms/shared/city-planner";
import type { BusRoute, Network } from "../map/sf";
import { type Row, routeDirection } from "./times";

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

/** The open stop's lines, with both ways of each that has two rows. */
export function routesFor(rows: readonly Row[], rail: Network, buses: readonly BusRoute[]): Route[] {
  return [...new Set(rows.map((r) => r.line))].flatMap((line): Route[] => {
    const own = rows.filter((r) => r.line === line), { mode } = own[0]!;
    const wayOf = (r: Row) => routeDirection(line, mode, r.direction);
    const route: Route = { line, mode, paths: [], stops: [], ends: [] };
    const add = (calls: readonly (Point & { name: string })[], way: number) => {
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
        add(bus.stops?.filter((s) => s.direction === way && !s.variant) ?? [], way);
      }
      if (!route.paths.length) route.paths = bus.paths;
    } else {
      const shape = rail.routes.find((r) => r.line === line);
      if (!shape) return [];
      for (const way of ways) {
        // The first shape each way is the main service. The others are branches and ways to the yard.
        const path = shape.paths.find((p, i) => p.length > 1 && shape.directions?.[i] === way);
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
