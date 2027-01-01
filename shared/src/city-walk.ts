// Shortest paths on the public street network. Edges are undirected for
// walking. Street ends use survey node IDs, bends are separate vertices.
import type { Point, Place, Leg } from "./city-planner";
import { network, point, distance, interpolate } from "./city-places";

type Vertex = Point & { links: { to: Vertex; cost: number }[] };
type Snap = { a: Vertex; b: Vertex; p: Point; gap: number };
const vertices: Vertex[] = network.points.map(pair => ({ ...point(pair), links: [] }));
const tiles = new Map<number, [Vertex, Vertex][]>();
const tile = (value: number) => Math.floor(value / 40);
/** The tiles that a line between two points may cross. */
function cover(a: Point, b: Point) {
  const keys: number[] = [];
  for (let x = tile(Math.min(a.x, b.x)); x <= tile(Math.max(a.x, b.x)); x++) {
    for (let y = tile(Math.min(a.y, b.y)); y <= tile(Math.max(a.y, b.y)); y++) keys.push(x + 64 * y);
  }
  return keys;
}
function connect(a: Vertex, b: Vertex) {
  const cost = distance(a, b);
  if (!cost) return;
  a.links.push({ to: b, cost });
  b.links.push({ to: a, cost });
  for (const key of cover(a, b)) {
    if (!tiles.has(key)) tiles.set(key, []);
    tiles.get(key)!.push([a, b]);
  }
}
for (const [start, end, , , , ...bends] of network.edges) {
  let a = vertices[start]!;
  for (const pair of bends) {
    const b = { ...point(pair), links: [] };
    connect(a, b);
    a = b;
  }
  connect(a, vertices[end]!);
}

/** Adds a way on foot from a street corner, joined to every street that it crosses. */
function footpath(corner: Point, to: Point) {
  let last = vertices.reduce((a, b) => distance(b, corner) < distance(a, corner) ? b : a);
  const from = last, dx = to.x - from.x, dy = to.y - from.y;
  const crossed: { t: number; a: Vertex; b: Vertex }[] = [];
  for (const [a, b] of cover(from, to).flatMap(key => tiles.get(key) ?? [])) {
    const ex = b.x - a.x, ey = b.y - a.y, across = dx * ey - dy * ex;
    if (!across || crossed.some(c => c.a === a && c.b === b)) continue;
    const t = ((a.x - from.x) * ey - (a.y - from.y) * ex) / across;
    const u = ((a.x - from.x) * dy - (a.y - from.y) * dx) / across;
    if (t > 0 && t <= 1 && u > 0 && u < 1) crossed.push({ t, a, b });
  }
  for (const { t, a, b } of crossed.sort((p, q) => p.t - q.t)) {
    for (const key of cover(a, b)) tiles.set(key, tiles.get(key)!.filter(e => e[0] !== a || e[1] !== b));
    a.links = a.links.filter(l => l.to !== b);
    b.links = b.links.filter(l => l.to !== a);
    const middle: Vertex = { ...interpolate(from, to, t), links: [] };
    connect(a, middle);
    connect(middle, b);
    connect(last, middle);
    last = middle;
  }
}
// The street survey stops Market at Steuart. On foot it goes on over the plaza and the crossing to
// the Ferry Building.
footpath({ x: 1058.49, y: 348.29 }, { x: 1066.9, y: 341.4 });

const snaps = new WeakMap<Point, Snap>();
export function snap(at: Point): Snap | undefined {
  const saved = snaps.get(at);
  if (saved) return saved;
  let best: Snap | undefined, least = 22 ** 2;
  for (let x = tile(at.x) - 1; x <= tile(at.x) + 1; x++) {
    for (let y = tile(at.y) - 1; y <= tile(at.y) + 1; y++) {
      for (const [a, b] of tiles.get(x + y * 64) ?? []) {
        const dx = b.x - a.x, dy = b.y - a.y, px = at.x - a.x, py = at.y - a.y;
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
        const ox = px - dx * t, oy = py - dy * t;
        if (ox * ox + oy * oy >= least) continue;
        least = ox * ox + oy * oy;
        best = { a, b, p: interpolate(a, b, t), gap: Math.sqrt(least) };
      }
    }
  }
  if (best) snaps.set(at, best);
  return best;
}

/** Metres from the middle of a platform to its end, where a rider coming down from the street gets on or off. */
export const PLATFORM = 100;

/** Metres walked in a minute. */
export const PACE = 78;

// At SF's latitude the survey spans ~11 m/unit east and 14 m/unit north.
export function apart(a: Point, b: Point) {
  const x = (a.x - b.x) * 11, y = (a.y - b.y) * 14.5;
  return Math.sqrt(x * x + y * y);
}
export function metres(path: Point[]) {
  let m = 0;
  for (let i = 1; i < path.length; i++) m += apart(path[i - 1]!, path[i]!);
  return m;
}

// One bounded search per endpoint, shared by all candidate stops. `metres` are along the way so far.
type Step = { at: Vertex; cost: number; metres: number; prev?: Step };
type Way = { end: Point; on: Point; metres: number; link?: Step };

/**
 * A walk whose path is drawn when it is first read. Some walks are kept for good, so this is outside of
 * `walksFrom`: inside, each would hold on to everything that its search has seen.
 */
function walked(way: Way, start: Point, root: Point, end: Point, reverse: boolean, from: string, to: string, far: number): Leg {
  let left: Way | undefined = way, path: Point[] = [];
  return {
    kind: "walk",
    get path() {
      if (left) {
        // From its end back to the start.
        path = left.end === end ? [end, left.on] : [{ x: end.x, y: end.y }, left.end, left.on];
        for (let step = left.link; step; step = step.prev) path.push({ x: step.at.x, y: step.at.y });
        path.push(root, start);
        if (!reverse) path.reverse();
        left = undefined;
      }
      return path;
    },
    from, to, metres: Math.round(far), minutes: Math.ceil(far / PACE), stops: 0, wait: 0,
    line: "", mode: "", destination: "", vehicleId: "",
  };
}

export function walksFrom(start: Place, limit = 180) {
  const root = snap(start);
  const best = new Map<Vertex, Step>();
  // Steps by their cost in whole units: near enough in order, as a cheaper way to a corner replaces the one before.
  const queue: Step[][] = [];
  function visit(at: Vertex, cost: number, far: number, prev?: Step) {
    if (cost > limit) return;
    const known = best.get(at);
    if (known && cost >= known.cost) return;
    const next = { at, cost, metres: far, prev }, place = Math.floor(cost);
    best.set(at, next);
    const same = queue[place];
    if (same) same.push(next);
    else queue[place] = [next];
  }
  const first = root ? apart(root.p, start) : 0;
  if (root) {
    for (const at of [root.a, root.b]) visit(at, root.gap + distance(at, root.p), first + apart(at, root.p));
    for (let i = 0; i < queue.length; i++) {
      const steps = queue[i];
      if (!steps) continue;
      for (let j = 0; j < steps.length; j++) {
        const step = steps[j]!;
        if (step !== best.get(step.at)) continue;
        for (const { to, cost } of step.at.links) {
          if (to !== step.prev?.at) visit(to, step.cost + cost, step.metres + apart(to, step.at), step);
        }
      }
    }
    queue.length = 0;
  }
  // The shortest way to a point.
  function way(end: Point): Way | null {
    const target = snap(end);
    if (!root || !target) return null;
    let cost = root.a === target.a && root.b === target.b
      ? root.gap + distance(root.p, target.p) + target.gap : Infinity;
    let link: Step | undefined;
    for (const at of [target.a, target.b]) {
      const step = best.get(at);
      if (!step) continue;
      const d = step.cost + distance(at, target.p) + target.gap;
      if (d < cost) { cost = d; link = step; }
    }
    if (cost > limit) return null;
    return { end, on: target.p, link, metres: apart(end, target.p) + (link ? apart(target.p, link.at) + link.metres : apart(target.p, root.p) + first) };
  }
  /** To the entrances, which the lines at a station share. */
  const ways = new Map<Point, Way | null>();
  /**
   * `doors` are the street entrances of an underground station, where the walk on the street ends. `name` is for
   * the end, where it isn't its own. Most ways are only compared, so a path is drawn when it is first read.
   */
  return (end: Place, reverse = false, doors: readonly Point[] = [], name = end.name): Leg | null => {
    const gap = distance(start, end);
    if (gap > limit) return null;
    const from = reverse ? name : start.name, to = reverse ? start.name : name;
    // Platforms and entrances at one station may project to different streets.
    // A transfer buffer accounts for the time needed to change platforms.
    if (gap < 0.1 || (start.name === end.name && gap < 10)) {
      return {
        kind: "walk", path: [start, end], from: start.name, to: name,
        metres: 0, minutes: 0, stops: 0, wait: 0, line: "", mode: "", destination: "", vehicleId: "",
      };
    }
    let m = Infinity, found: Way | undefined;
    for (const door of doors.length ? doors : [end]) {
      let one = ways.get(door);
      if (one === undefined) {
        one = way(door);
        if (doors.length) ways.set(door, one);
      }
      if (!one) continue;
      const total = one.metres + (door === end ? 0 : Math.max(0, apart(door, end) - PLATFORM));
      if (total < m) {
        m = total;
        found = one;
      }
    }
    if (!found) return null;
    return walked(found, start, root!.p, end, reverse, from, to, m);
  };
}
