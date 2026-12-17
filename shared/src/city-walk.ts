// Shortest paths on the public street network. Edges are undirected for
// walking. Street ends use survey node IDs, bends are separate vertices.
import type { Point, Place, Leg } from "./city-planner";
import { network, point, distance, interpolate } from "./city-places";

type Vertex = Point & { links: Vertex[] };
type Snap = { a: Vertex; b: Vertex; p: Point; gap: number };
const vertices: Vertex[] = network.points.map(pair => ({ ...point(pair), links: [] }));
const tiles = new Map<number, [Vertex, Vertex][]>();
const tile = (value: number) => Math.floor(value / 40);
function connect(a: Vertex, b: Vertex) {
  if (!distance(a, b)) return;
  a.links.push(b);
  b.links.push(a);
  for (let x = tile(Math.min(a.x, b.x)); x <= tile(Math.max(a.x, b.x)); x++) {
    for (let y = tile(Math.min(a.y, b.y)); y <= tile(Math.max(a.y, b.y)); y++) {
      const key = x + 64 * y;
      if (!tiles.has(key)) tiles.set(key, []);
      tiles.get(key)!.push([a, b]);
    }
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

const snaps = new WeakMap<Point, Snap>();
function snap(at: Point): Snap | undefined {
  const saved = snaps.get(at);
  if (saved) return saved;
  let best: Snap | undefined;
  for (let x = tile(at.x) - 1; x <= tile(at.x) + 1; x++) {
    for (let y = tile(at.y) - 1; y <= tile(at.y) + 1; y++) {
      for (const [a, b] of tiles.get(x + y * 64) ?? []) {
        const t = ((at.x - a.x) * (b.x - a.x) + (at.y - a.y) * (b.y - a.y)) / distance(a, b) ** 2;
        const p = interpolate(a, b, Math.max(0, Math.min(1, t)));
        const gap = distance(at, p);
        if (gap < (best?.gap ?? 22)) best = { a, b, p, gap };
      }
    }
  }
  if (best) snaps.set(at, best);
  return best;
}

// One bounded Dijkstra search per endpoint, shared by all candidate stops.
type Step = { at: Vertex; cost: number; prev?: Step };
export function walksFrom(start: Place, limit = 160) {
  const root = snap(start);
  const best = new Map<Vertex, Step>();
  const queue: Step[] = [];
  function visit(at: Vertex, cost: number, prev?: Step) {
    if (cost > limit || cost >= (best.get(at)?.cost ?? Infinity)) return;
    const next = { at, cost, prev };
    best.set(at, next);
    let lo = 0, hi = queue.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (queue[mid]!.cost > cost) lo = mid + 1;
      else hi = mid;
    }
    queue.splice(lo, 0, next);
  }
  if (root) {
    for (const at of [root.a, root.b]) visit(at, root.gap + distance(at, root.p));
    while (queue.length) {
      const step = queue.pop()!;
      if (step !== best.get(step.at)) continue;
      for (const next of step.at.links) visit(next, step.cost + distance(next, step.at), step);
    }
  }
  return (end: Place, reverse = false): Leg | null => {
    if (distance(start, end) > limit) return null;
    // Platforms and entrances at one station may project to different streets.
    // A transfer buffer accounts for the time needed to change platforms.
    if (distance(start, end) < 0.1 || (start.name === end.name && distance(start, end) < 10)) {
      return {
        kind: "walk", path: [start, end], from: start.name, to: end.name,
        metres: 0, minutes: 0, stops: 0, wait: 0, line: "", mode: "", destination: "", vehicleId: "",
      };
    }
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
    const path = [end, target.p];
    while (link) {
      path.push({ x: link.at.x, y: link.at.y });
      link = link.prev;
    }
    path.push(root.p, start);
    if (!reverse) path.reverse();
    // At SF's latitude the survey spans ~11 m/unit east and 14 m/unit north.
    let m = 0;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!, b = path[i]!;
      m += Math.hypot((a.x - b.x) * 11, (a.y - b.y) * 14.5);
    }
    return {
      kind: "walk", path, from: (reverse ? end : start).name, to: (reverse ? start : end).name,
      metres: Math.round(m), minutes: Math.ceil(m / 78), stops: 0, wait: 0,
      line: "", mode: "", destination: "", vehicleId: "",
    };
  };
}
