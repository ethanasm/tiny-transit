// Builds shared/data/lanes.json, the lane graph for ambient cars, from the cached Overpass response.
//
//   npm run build:lanes             rebuild from tools/osm/cache/overpass.json
//   npm run build:lanes -- --fetch  fetch from Overpass once first (only to refresh the data)
//
// Steps: keep roads within CLIP_METRES of the corridor streets (cut at that line), split them at
// junctions, give each piece its lanes from the OSM lane tags, offset each lane from the centreline
// at 3.3 m per lane, join lanes through junctions with short connector lanes, drop car lanes that
// lead nowhere, and put timed signals on the junctions OSM marks with highway=traffic_signals.
// The tag rules and what OSM gets wrong here are in tools/osm/README.md.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { StaticData } from "../../shared/src/contract";
import type { Pt } from "../../shared/src/geo";
import type { Lane, LaneData, Signal } from "../../shared/src/lanes";
import { fromMetres, toMetres } from "../../shared/src/project";
import {
  BUFFER_METRES,
  corridorSpines,
  fetchOnce,
  overpassQuery,
  readCache,
  type OsmNode,
  type OsmRelation,
  type OsmWay,
  type OverpassResponse,
} from "./overpass";

export const LANE_WIDTH = 3.3;
/** San Francisco's default speed limit, 25 mph, where a road has no maxspeed. */
const DEFAULT_KMH = 40;
const TURN_KMH = 20;
/** Signal nodes this close together are one junction's signals. */
const SIGNAL_CLUSTER_METRES = 30;
/** A signal more than this far from any junction is a mid-block crossing and is left out. */
export const SIGNAL_JUNCTION_METRES = 15;
const SIMPLIFY_METRES = 0.5;
/**
 * Roads are cut this far from the corridor streets: a little inside the query's buffer, so every
 * road that continues past a kept node was in the response (Overpass measures distance slightly
 * differently from the flat-earth maths here).
 */
export const CLIP_METRES = BUFFER_METRES - 5;

// ---------- local metres ----------

const ORIGIN = { lat: 37.778, lon: -122.415 };
interface XY {
  x: number;
  y: number;
}
const toXY = (p: { lat: number; lon: number }): XY => {
  const m = toMetres(ORIGIN, p);
  return { x: m.e, y: m.n };
};
const toPt = (q: XY): Pt => {
  const p = fromMetres(ORIGIN, q.x, q.y);
  return [Math.round(p.lat * 1e6) / 1e6, Math.round(p.lon * 1e6) / 1e6];
};
const dist = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);
const sub = (a: XY, b: XY): XY => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: XY, b: XY): XY => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a: XY, k: number): XY => ({ x: a.x * k, y: a.y * k });
const unit = (a: XY): XY => {
  const l = Math.hypot(a.x, a.y) || 1;
  return { x: a.x / l, y: a.y / l };
};

function segDist(p: XY, a: XY, b: XY): number {
  const d = sub(b, a);
  const l2 = d.x * d.x + d.y * d.y;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * d.x + (p.y - a.y) * d.y) / l2));
  return dist(p, add(a, mul(d, t)));
}

/** Distance in metres from p to the nearest corridor street. */
export function spineDistance(spines: XY[][], p: XY): number {
  let best = Infinity;
  for (const s of spines) for (let i = 1; i < s.length; i++) best = Math.min(best, segDist(p, s[i - 1]!, s[i]!));
  return best;
}

export function spinesXY(spines: Pt[][]): XY[][] {
  return spines.map((s) => s.map((p) => toXY({ lat: p[0], lon: p[1] })));
}

function simplify(pts: XY[], tol: number): XY[] {
  if (pts.length < 3) return pts;
  const keep = new Array<boolean>(pts.length).fill(false);
  keep[0] = keep[pts.length - 1] = true;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    let worst = -1;
    let at = -1;
    for (let k = i + 1; k < j; k++) {
      const d = segDist(pts[k]!, pts[i]!, pts[j]!);
      if (d > worst) {
        worst = d;
        at = k;
      }
    }
    if (worst > tol) {
      keep[at] = true;
      stack.push([i, at], [at, j]);
    }
  }
  return pts.filter((_, k) => keep[k]);
}

function length(pts: XY[]): number {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += dist(pts[i - 1]!, pts[i]!);
  return l;
}

/** The part of a polyline between distances a and b from its start. */
function slice(pts: XY[], a: number, b: number): XY[] {
  const out: XY[] = [];
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1]!;
    const q = pts[i]!;
    const l = dist(p, q);
    const at = (d: number) => add(p, mul(sub(q, p), l === 0 ? 0 : (d - s) / l));
    if (out.length === 0 && s + l >= a) out.push(at(a));
    if (out.length > 0) {
      if (s + l >= b) {
        out.push(at(b));
        return out;
      }
      out.push(q);
    }
    s += l;
  }
  return out;
}

/** Offset a polyline `d` metres to the right of its direction of travel. */
function offsetRight(pts: XY[], d: number): XY[] {
  if (d === 0) return pts;
  const normals: XY[] = [];
  for (let i = 1; i < pts.length; i++) {
    const t = unit(sub(pts[i]!, pts[i - 1]!));
    normals.push({ x: t.y, y: -t.x });
  }
  return pts.map((p, i) => {
    const a = normals[Math.max(0, i - 1)]!;
    const b = normals[Math.min(normals.length - 1, i)]!;
    const m = unit(add(a, b));
    const cos = Math.max(0.5, m.x * b.x + m.y * b.y);
    return add(p, mul(m, d / cos));
  });
}

/** Heading of a polyline near its start (end = false) or end, averaged over about 10 m. */
function heading(pts: XY[], end: boolean): XY {
  const l = length(pts);
  const span = Math.min(10, l);
  const part = end ? slice(pts, l - span, l) : slice(pts, 0, span);
  return unit(sub(part[part.length - 1]!, part[0]!));
}

/** Signed turn angle in degrees from heading a to heading b; left is positive. */
function turnAngle(a: XY, b: XY): number {
  return (Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y) * 180) / Math.PI;
}

// ---------- tags ----------

const YES = new Set(["yes", "designated", "permissive", "destination"]);
const NO = new Set(["no", "private"]);
type Dir = "forward" | "backward";

export function parseSpeed(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(mph|km\/h|kmh)?\s*$/.exec(v);
  if (!m) return undefined;
  const n = Number(m[1]);
  return Math.round(m[2] === "mph" ? n * 1.609344 : n);
}

const isOneWayTag = (v: string | undefined) => v === "yes" || v === "true" || v === "1";
const isReverseTag = (v: string | undefined) => v === "-1" || v === "reverse";

/** Can a private car drive this way in direction `dir`? Whole-way restrictions only. */
export function carAllowed(tags: Record<string, string>, dir: Dir): boolean {
  if (tags.highway === "busway") return false;
  // Most specific first: motorcar, motor_vehicle, vehicle, access.
  for (const key of ["motorcar", "motor_vehicle", "vehicle", "access"]) {
    const v = tags[`${key}:${dir}`] ?? tags[key];
    if (v === undefined) continue;
    return !NO.has(v);
  }
  return true;
}

function int(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export interface LaneSpec {
  transitOnly: boolean;
}
export interface Profile {
  forward: LaneSpec[];
  backward: LaneSpec[];
  /** Centre two-way turn lanes (they take width, no traffic is put on them). */
  bothWays: number;
  oneWay: boolean;
  speedKmh: number;
}

/** Per-lane values of `<key>:lanes[:dir]`, left to right in the direction of travel. */
function perLane(tags: Record<string, string>, key: string, dir: Dir, oneWay: boolean): string[] | undefined {
  const v = tags[`${key}:lanes:${dir}`] ?? (oneWay ? tags[`${key}:lanes`] : undefined);
  return v === undefined ? undefined : v.split("|").map((s) => s.trim());
}

/** Lanes of one way, in each direction, from its tags. */
export function profile(tags: Record<string, string>): Profile {
  const forwardOnly = isOneWayTag(tags.oneway) || tags.junction === "roundabout" || tags.junction === "circular";
  const backwardOnly = isReverseTag(tags.oneway);
  const oneWay = forwardOnly || backwardOnly;
  const total = int(tags.lanes);
  const bothWays = oneWay ? 0 : (int(tags["lanes:both_ways"]) ?? 0);
  let nf = int(tags["lanes:forward"]);
  let nb = int(tags["lanes:backward"]);
  // Buses (or all public transport) may run against a one-way street.
  const contraflow = ["oneway:bus", "oneway:psv"].some((k) => tags[k] === "no");
  if (forwardOnly) {
    nf = nf ?? total ?? 1;
    nb = contraflow ? (nb ?? 1) : 0;
  } else if (backwardOnly) {
    nb = nb ?? total ?? 1;
    nf = contraflow ? (nf ?? 1) : 0;
  } else {
    const rest = total === undefined ? undefined : Math.max(0, total - bothWays);
    if (nf === undefined && nb === undefined) {
      nf = nb = rest === undefined ? 1 : Math.max(1, Math.floor(rest / 2));
    } else if (nf === undefined) nf = Math.max(1, (rest ?? nb! * 2) - nb!);
    else if (nb === undefined) nb = Math.max(1, (rest ?? nf * 2) - nf);
  }
  const lanesFor = (dir: Dir, n: number, contra: boolean): LaneSpec[] => {
    const carOk = carAllowed(tags, dir);
    const bus = perLane(tags, "bus", dir, oneWay) ?? perLane(tags, "psv", dir, oneWay);
    const car =
      perLane(tags, "motorcar", dir, oneWay) ??
      perLane(tags, "motor_vehicle", dir, oneWay) ??
      perLane(tags, "vehicle", dir, oneWay) ??
      perLane(tags, "access", dir, oneWay);
    const countKey = oneWay && !contra ? "" : `:${dir}`;
    const busCount = int(tags[`lanes:bus${countKey}`]) ?? int(tags[`lanes:psv${countKey}`]);
    // busway=lane and busway:left/right/both=lane say which side of the road the bus lane is on.
    const lane = (k: string) => tags[k] === "lane";
    const both = lane("busway") || lane("busway:both");
    let busLeft = 0;
    let busRight = 0;
    if (oneWay) {
      busLeft = lane("busway:left") ? 1 : 0;
      busRight = lane("busway:right") || both ? 1 : 0;
    } else {
      busRight = (dir === "forward" ? lane("busway:right") : lane("busway:left")) || both ? 1 : 0;
    }
    if (busLeft + busRight === 1 && busCount !== undefined) {
      busLeft *= busCount;
      busRight *= busCount;
    }
    return Array.from({ length: n }, (_, j) => {
      if (!carOk || contra) return { transitOnly: true };
      const c = car && car.length === n ? car[j] : undefined;
      if (c !== undefined && NO.has(c)) return { transitOnly: true };
      if (c !== undefined && YES.has(c)) return { transitOnly: false };
      const b = bus && bus.length === n ? bus[j] : undefined;
      if (b === "designated") return { transitOnly: true };
      if (bus) return { transitOnly: false };
      if (busLeft + busRight > 0) return { transitOnly: j < busLeft || j >= n - busRight };
      // Only a count: assume the kerb-side lanes (rightmost). See README on this guess.
      if (busCount !== undefined && j >= n - busCount) return { transitOnly: true };
      return { transitOnly: false };
    });
  };
  const speedKmh =
    parseSpeed(tags.maxspeed) ?? (tags.highway === "living_street" ? 15 : DEFAULT_KMH);
  return {
    forward: lanesFor("forward", nf ?? 0, backwardOnly && contraflow),
    backward: lanesFor("backward", nb ?? 0, forwardOnly && contraflow),
    bothWays,
    oneWay,
    speedKmh,
  };
}

// ---------- graph ----------

interface GNode {
  id: number;
  p: XY;
  boundary: boolean;
}
interface Edge {
  /** The OSM ways at the first and last node (an edge may join several ways end to end). */
  wayStart: OsmWay;
  wayEnd: OsmWay;
  nodes: number[];
  pts: XY[];
  prof: Profile;
}
interface LaneMeta {
  lane: Lane;
  pts: XY[];
  /** Junction node at the start and end; for connectors both are the junction. */
  from: number;
  to: number;
  edge?: Edge;
  dir?: Dir;
  connector: boolean;
}

function reversed(e: Edge): Edge {
  return {
    wayStart: e.wayEnd,
    wayEnd: e.wayStart,
    nodes: [...e.nodes].reverse(),
    pts: [...e.pts].reverse(),
    prof: { ...e.prof, forward: e.prof.backward, backward: e.prof.forward },
  };
}

const sameLanes = (a: LaneSpec[], b: LaneSpec[]) => a.length === b.length && a.every((x, i) => x.transitOnly === b[i]!.transitOnly);

/**
 * Join edges that meet end to end at a node no other road touches and have the same lanes, so a
 * street is not cut into a new lane at every OSM way split (Market St alone is 206 ways). The
 * joined edge keeps the lower speed limit. Works in place.
 */
function mergeChains(edges: Edge[], nodes: Map<number, GNode>): void {
  for (let changed = true; changed; ) {
    changed = false;
    const ends = new Map<number, Edge[]>();
    for (const e of edges)
      for (const id of [e.nodes[0]!, e.nodes[e.nodes.length - 1]!]) ends.set(id, [...(ends.get(id) ?? []), e]);
    for (const [id, es] of ends) {
      if (es.length !== 2 || es[0] === es[1] || nodes.get(id)!.boundary) continue;
      let a = es[0]!;
      let b = es[1]!;
      if (a.nodes[a.nodes.length - 1] !== id) a = reversed(a);
      if (b.nodes[0] !== id) b = reversed(b);
      const p = a.prof;
      const q = b.prof;
      if (p.oneWay !== q.oneWay || p.bothWays !== q.bothWays || !sameLanes(p.forward, q.forward) || !sameLanes(p.backward, q.backward)) continue;
      const merged: Edge = {
        wayStart: a.wayStart,
        wayEnd: b.wayEnd,
        nodes: [...a.nodes, ...b.nodes.slice(1)],
        pts: simplify([...a.pts, ...b.pts.slice(1)], SIMPLIFY_METRES),
        prof: { ...p, speedKmh: Math.min(p.speedKmh, q.speedKmh) },
      };
      edges.splice(edges.indexOf(es[0]!), 1);
      edges.splice(edges.indexOf(es[1]!), 1);
      edges.push(merged);
      changed = true;
      break;
    }
  }
}

export interface BuildReport {
  ways: number;
  edges: number;
  streetLanes: number;
  connectors: number;
  prunedDeadEnds: number;
  prunedUnreachable: number;
  /** Street names of pruned car lanes, with how many lanes each lost. */
  prunedStreets: Record<string, number>;
  signalsWithoutApproach: number;
  signalNodes: number;
  signalsDropped: { node: number; lat: number; lon: number }[];
  restrictions: { used: number; skipped: number };
  busLaneCountGuesses: number[];
  conditional: { way: number; name?: string; tag: string; value: string }[];
}

export function buildLanes(osm: OverpassResponse, spines: Pt[][], buffer = CLIP_METRES): { data: LaneData; report: BuildReport } {
  const spineXY = spinesXY(spines);
  const inside = (p: XY) => spineDistance(spineXY, p) <= buffer;
  const nodes = new Map<number, GNode>();
  const osmNodes = new Map<number, OsmNode>();
  const ways: OsmWay[] = [];
  const restrictions: OsmRelation[] = [];
  for (const e of osm.elements) {
    if (e.type === "node") {
      osmNodes.set(e.id, e);
      nodes.set(e.id, { id: e.id, p: toXY(e), boundary: false });
    } else if (e.type === "way" && e.tags?.highway && e.tags.area !== "yes") ways.push(e);
    else if (e.type === "relation" && e.tags?.type === "restriction") restrictions.push(e);
  }
  ways.sort((a, b) => a.id - b.id);
  const report: BuildReport = {
    ways: 0,
    edges: 0,
    streetLanes: 0,
    connectors: 0,
    prunedDeadEnds: 0,
    prunedUnreachable: 0,
    prunedStreets: {},
    signalsWithoutApproach: 0,
    signalNodes: 0,
    signalsDropped: [],
    restrictions: { used: 0, skipped: 0 },
    busLaneCountGuesses: [],
    conditional: [],
  };

  // Cut each way at the buffer line into runs of node ids (new boundary nodes get negative ids).
  let nextSynthetic = -1;
  const crossing = (a: GNode, b: GNode): GNode => {
    let lo = 0;
    let hi = 1; // lo inside, hi outside
    const at = (t: number) => add(a.p, mul(sub(b.p, a.p), t));
    for (let k = 0; k < 30; k++) {
      const mid = (lo + hi) / 2;
      if (inside(at(mid))) lo = mid;
      else hi = mid;
    }
    // A crossing right at a node makes that node the edge (no sliver of road beyond it).
    for (const end of [a, b])
      if (dist(end.p, at(lo)) < 1) {
        end.boundary = true;
        return end;
      }
    const n = { id: nextSynthetic--, p: at(lo), boundary: true };
    nodes.set(n.id, n);
    return n;
  };
  const runs: { way: OsmWay; nodes: number[] }[] = [];
  for (const way of ways) {
    const tags = way.tags!;
    for (const [k, v] of Object.entries(tags))
      if (/^(motor_vehicle|motorcar|access|vehicle)(:(forward|backward))?:conditional$/.test(k))
        report.conditional.push({ way: way.id, name: tags.name, tag: k, value: v });
    const ns = way.nodes.map((id) => nodes.get(id)).filter((n): n is GNode => !!n);
    if (ns.length !== way.nodes.length) throw new Error(`way ${way.id} references nodes missing from the response`);
    let cur: number[] = [];
    for (let i = 0; i < ns.length; i++) {
      const n = ns[i]!;
      const isIn = inside(n.p);
      const prev = ns[i - 1];
      if (isIn) {
        if (cur.length === 0 && prev) cur.push(crossing(n, prev).id);
        if (cur[cur.length - 1] !== n.id) cur.push(n.id);
      } else if (cur.length > 0) {
        const c = crossing(prev!, n).id;
        if (cur[cur.length - 1] !== c) cur.push(c);
        if (cur.length > 1) runs.push({ way, nodes: cur });
        cur = [];
      }
    }
    if (cur.length > 1) runs.push({ way, nodes: cur });
    if (runs.some((r) => r.way === way)) report.ways++;
  }

  // Split runs at junctions: nodes used more than once, and run ends.
  const uses = new Map<number, number>();
  for (const r of runs) r.nodes.forEach((id, i) => uses.set(id, (uses.get(id) ?? 0) + (i === 0 || i === r.nodes.length - 1 ? 2 : 1)));
  const edges: Edge[] = [];
  for (const r of runs) {
    let start = 0;
    for (let i = 1; i < r.nodes.length; i++) {
      if ((uses.get(r.nodes[i]!) ?? 0) >= 2) {
        const ids = r.nodes.slice(start, i + 1);
        const pts = simplify(ids.map((id) => nodes.get(id)!.p), SIMPLIFY_METRES);
        if (length(pts) > 0.5) edges.push({ wayStart: r.way, wayEnd: r.way, nodes: ids, pts, prof: profile(r.way.tags!) });
        start = i;
      }
    }
  }
  for (const e of edges) {
    const t = e.wayStart.tags!;
    if (!t["bus:lanes"] && !t["psv:lanes"] && !t["bus:lanes:forward"] && !t["bus:lanes:backward"] &&
      !Object.keys(t).some((k) => /^busway(:(left|right|both))?$/.test(k)) &&
      (t["lanes:bus"] || t["lanes:psv"] || t["lanes:bus:forward"] || t["lanes:bus:backward"] || t["lanes:psv:forward"] || t["lanes:psv:backward"]))
      if (!report.busLaneCountGuesses.includes(e.wayStart.id)) report.busLaneCountGuesses.push(e.wayStart.id);
  }
  mergeChains(edges, nodes);
  report.edges = edges.length;

  // Edge ends at each node, for junction size and movements.
  const at = new Map<number, Edge[]>();
  for (const e of edges)
    for (const id of [e.nodes[0]!, e.nodes[e.nodes.length - 1]!]) {
      const l = at.get(id) ?? [];
      if (!l.includes(e)) l.push(e);
      at.set(id, l);
    }
  const width = (e: Edge) => LANE_WIDTH * (e.prof.forward.length + e.prof.backward.length + e.prof.bothWays);
  const degree = (id: number) => edges.reduce((n, e) => n + (e.nodes[0] === id ? 1 : 0) + (e.nodes[e.nodes.length - 1] === id ? 1 : 0), 0);
  const degrees = new Map<number, number>();
  for (const id of at.keys()) degrees.set(id, degree(id));
  /** How far lanes stop short of a junction node: half the widest crossing road. */
  const trimAt = (id: number, self: Edge): number => {
    const n = nodes.get(id)!;
    if (n.boundary) return 0;
    const d = degrees.get(id) ?? 1;
    if (d <= 1) return 0;
    if (d === 2) return 3;
    let w = 0;
    for (const e of at.get(id) ?? []) if (e !== self) w = Math.max(w, width(e));
    return Math.min(12, Math.max(4, w / 2));
  };

  // Street lanes.
  const metas: LaneMeta[] = [];
  const byEdgeDir = new Map<Edge, Record<Dir, LaneMeta[]>>();
  for (const e of edges) {
    const { forward, backward, bothWays } = e.prof;
    const W = LANE_WIDTH * (forward.length + backward.length + bothWays);
    const rec: Record<Dir, LaneMeta[]> = { forward: [], backward: [] };
    byEdgeDir.set(e, rec);
    for (const dir of ["forward", "backward"] as Dir[]) {
      const specs = dir === "forward" ? forward : backward;
      const others = dir === "forward" ? backward.length : forward.length;
      const base = dir === "forward" ? e.pts : [...e.pts].reverse();
      const ids = dir === "forward" ? e.nodes : [...e.nodes].reverse();
      const from = ids[0]!;
      const to = ids[ids.length - 1]!;
      const L = length(base);
      let a = trimAt(from, e);
      let b = trimAt(to, e);
      if (a + b > L * 0.8) {
        const k = (L * 0.8) / (a + b);
        a *= k;
        b *= k;
      }
      const trimmed = slice(base, a, L - b);
      specs.forEach((spec, j) => {
        const off = -W / 2 + LANE_WIDTH * (others + bothWays + j + 0.5);
        const pts = simplify(offsetRight(trimmed, off), SIMPLIFY_METRES / 2);
        const lane: Lane = {
          id: `${e.wayStart.id}.${e.nodes[0]}${dir[0]}${j}`,
          points: pts.map(toPt),
          oneWay: e.prof.oneWay,
          transitOnly: spec.transitOnly,
          speedKmh: e.prof.speedKmh,
          next: [],
        };
        const m: LaneMeta = { lane, pts, from, to, edge: e, dir, connector: false };
        metas.push(m);
        rec[dir].push(m);
      });
    }
  }

  // Turn restrictions (via a node only).
  const banned = new Set<string>(); // `${fromWay}:${node}:${toWay}`
  const only = new Map<string, number>(); // `${fromWay}:${node}` -> toWay
  for (const r of restrictions) {
    const from = r.members.find((m) => m.role === "from" && m.type === "way");
    const via = r.members.find((m) => m.role === "via");
    const to = r.members.find((m) => m.role === "to" && m.type === "way");
    const kind = r.tags?.restriction ?? "";
    const except = (r.tags?.except ?? "").split(";").map((s) => s.trim());
    if (!from || !via || !to || via.type !== "node" || except.includes("motorcar")) {
      report.restrictions.skipped++;
      continue;
    }
    report.restrictions.used++;
    if (kind.startsWith("no_")) banned.add(`${from.ref}:${via.ref}:${to.ref}`);
    else if (kind.startsWith("only_")) only.set(`${from.ref}:${via.ref}`, to.ref);
  }

  // Movements through each junction node.
  const incoming = new Map<number, LaneMeta[][]>(); // node -> lane groups (one per edge-direction) ending there
  const outgoing = new Map<number, LaneMeta[][]>();
  for (const rec of byEdgeDir.values())
    for (const dir of ["forward", "backward"] as Dir[]) {
      const g = rec[dir];
      if (g.length === 0) continue;
      const push = (m: Map<number, LaneMeta[][]>, id: number) => m.set(id, [...(m.get(id) ?? []), g]);
      push(incoming, g[0]!.to);
      push(outgoing, g[0]!.from);
    }
  /** Which of `nOut` lanes the k-th of `nIn` lanes maps onto (a covering, every lane gets one). */
  const spread = (k: number, nIn: number, nOut: number): number[] => {
    const lo = Math.floor((k * nOut) / nIn);
    const hi = Math.max(lo, Math.ceil(((k + 1) * nOut) / nIn) - 1);
    return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
  };
  const connectors: LaneMeta[] = [];
  const connect = (a: LaneMeta, b: LaneMeta, turn: boolean) => {
    const p0 = a.pts[a.pts.length - 1]!;
    const p3 = b.pts[0]!;
    const h0 = heading(a.pts, true);
    const h3 = heading(b.pts, false);
    const d = dist(p0, p3) / 2.5;
    const c1 = add(p0, mul(h0, d));
    const c2 = sub(p3, mul(h3, d));
    const curve: XY[] = [];
    for (let i = 0; i <= 6; i++) {
      const t = i / 6;
      const u = 1 - t;
      curve.push({
        x: u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p3.x,
        y: u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p3.y,
      });
    }
    const pts = simplify(curve, 0.25);
    const k = a.lane.next.length;
    const lane: Lane = {
      id: `${a.lane.id}>${k}`,
      points: pts.map(toPt),
      oneWay: true,
      transitOnly: false,
      speedKmh: turn ? Math.min(TURN_KMH, a.lane.speedKmh) : Math.min(a.lane.speedKmh, b.lane.speedKmh),
      next: [b.lane.id],
    };
    const m: LaneMeta = { lane, pts, from: a.to, to: a.to, connector: true };
    a.lane.next.push(lane.id);
    connectors.push(m);
  };
  for (const [node, ins] of incoming) {
    const outs = outgoing.get(node) ?? [];
    for (const gin of ins) {
      const ein = gin[0]!.edge!;
      const hin = heading(gin[0]!.pts, true);
      const wayIn = gin[0]!.dir === "forward" ? ein.wayEnd : ein.wayStart;
      const onlyTo = only.get(`${wayIn.id}:${node}`);
      type Move = { g: LaneMeta[]; kind: "straight" | "left" | "right" };
      const moves: Move[] = [];
      for (const gout of outs) {
        const eout = gout[0]!.edge!;
        if (eout === ein && gout[0]!.dir !== gin[0]!.dir) continue; // U-turn on the same street
        const wayOut = gout[0]!.dir === "forward" ? eout.wayStart : eout.wayEnd;
        if (banned.has(`${wayIn.id}:${node}:${wayOut.id}`)) continue;
        if (onlyTo !== undefined && wayOut.id !== onlyTo) continue;
        const a = turnAngle(hin, heading(gout[0]!.pts, false));
        if (Math.abs(a) > 150) continue;
        const kind = outs.length <= 2 || Math.abs(a) <= 40 ? "straight" : a > 0 ? "left" : "right";
        moves.push({ g: gout, kind });
      }
      // Transit lanes: straight on into the matching lane, no connector.
      gin.forEach((m, j) => {
        if (!m.lane.transitOnly) return;
        for (const mv of moves) {
          const prefer = mv.g.filter((x) => x.lane.transitOnly);
          const pool = prefer.length ? prefer : mv.g;
          const target = pool[Math.min(pool.length - 1, Math.round((j / Math.max(1, gin.length - 1)) * (pool.length - 1)))]!;
          if (!m.lane.next.includes(target.lane.id)) m.lane.next.push(target.lane.id);
        }
      });
      // Car lanes: through connectors, into car lanes only.
      const carIn = gin.filter((m) => !m.lane.transitOnly);
      if (carIn.length === 0) continue;
      const carMoves = moves
        .map((mv) => ({ kind: mv.kind, out: mv.g.filter((x) => !x.lane.transitOnly) }))
        .filter((mv) => mv.out.length > 0);
      const served = new Set<LaneMeta>();
      for (const mv of carMoves) {
        if (mv.kind === "straight") {
          carIn.forEach((m, k) => {
            for (const t of spread(k, carIn.length, mv.out.length)) connect(m, mv.out[t]!, false);
            served.add(m);
          });
        } else if (mv.kind === "left") {
          connect(carIn[0]!, mv.out[0]!, true);
          served.add(carIn[0]!);
        } else {
          connect(carIn[carIn.length - 1]!, mv.out[mv.out.length - 1]!, true);
          served.add(carIn[carIn.length - 1]!);
        }
      }
      // A lane with no movement of its own (a middle lane at a T) turns with its half of the road.
      const lefts = carMoves.filter((m) => m.kind === "left");
      const rights = carMoves.filter((m) => m.kind === "right");
      carIn.forEach((m, k) => {
        if (served.has(m)) return;
        const useLeft = lefts.length > 0 && (rights.length === 0 || k < carIn.length / 2);
        for (const mv of useLeft ? lefts : rights) connect(m, useLeft ? mv.out[0]! : mv.out[mv.out.length - 1]!, true);
      });
    }
  }
  metas.push(...connectors);

  // Drop car lanes that lead nowhere (dead ends short of the buffer line) or that no car can reach.
  const byId = new Map(metas.map((m) => [m.lane.id, m]));
  const endsAtEdge = (m: LaneMeta) => !m.connector && nodes.get(m.to)!.boundary;
  const startsAtEdge = (m: LaneMeta) => !m.connector && nodes.get(m.from)!.boundary;
  const noteStreet = (m: LaneMeta) => {
    const name = m.edge!.wayStart.tags!.name ?? `way ${m.edge!.wayStart.id}`;
    report.prunedStreets[name] = (report.prunedStreets[name] ?? 0) + 1;
  };
  for (let changed = true; changed; ) {
    changed = false;
    const preds = new Map<string, number>();
    for (const m of byId.values()) if (!m.lane.transitOnly) for (const n of m.lane.next) preds.set(n, (preds.get(n) ?? 0) + 1);
    for (const m of [...byId.values()]) {
      if (m.lane.transitOnly) continue;
      if (m.lane.next.length === 0 && !endsAtEdge(m)) {
        byId.delete(m.lane.id);
        if (!m.connector) {
          report.prunedDeadEnds++;
          noteStreet(m);
        }
        changed = true;
      } else if (!preds.get(m.lane.id) && !startsAtEdge(m)) {
        byId.delete(m.lane.id);
        if (!m.connector) {
          report.prunedUnreachable++;
          noteStreet(m);
        }
        changed = true;
      }
    }
    if (changed) for (const m of byId.values()) m.lane.next = m.lane.next.filter((id) => byId.has(id));
  }
  const kept = [...byId.values()];
  report.connectors = kept.filter((m) => m.connector).length;
  report.streetLanes = kept.length - report.connectors;

  // Signals: cluster signal nodes, anchor each cluster on the junctions within 15 m.
  const sigNodes = [...osmNodes.values()]
    .filter((n) => n.tags?.highway === "traffic_signals" && uses.has(n.id))
    .sort((a, b) => a.id - b.id);
  report.signalNodes = sigNodes.length;
  const parent = sigNodes.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (let i = 0; i < sigNodes.length; i++)
    for (let j = i + 1; j < sigNodes.length; j++)
      if (dist(toXY(sigNodes[i]!), toXY(sigNodes[j]!)) <= SIGNAL_CLUSTER_METRES) parent[find(i)] = find(j);
  const clusters = new Map<number, OsmNode[]>();
  sigNodes.forEach((n, i) => clusters.set(find(i), [...(clusters.get(find(i)) ?? []), n]));
  const junctions = [...degrees.entries()].filter(([id, d]) => d >= 3 && !nodes.get(id)!.boundary).map(([id]) => id);
  const signals: Signal[] = [];
  for (const group of clusters.values()) {
    const js = junctions.filter((id) => group.some((s) => dist(nodes.get(id)!.p, toXY(s)) <= SIGNAL_JUNCTION_METRES));
    if (js.length === 0) {
      for (const s of group) report.signalsDropped.push({ node: s.id, lat: s.lat, lon: s.lon });
      continue;
    }
    const set = new Set(js);
    const approaches = kept.filter((m) => !m.connector && !m.lane.transitOnly && set.has(m.to) && !set.has(m.from));
    if (approaches.length === 0) {
      report.signalsWithoutApproach++;
      continue;
    }
    const centre = js.map((id) => nodes.get(id)!.p).reduce((s, p) => add(s, mul(p, 1 / js.length)), { x: 0, y: 0 });
    const anchor = js.map((id) => nodes.get(id)!).sort((a, b) => dist(a.p, centre) - dist(b.p, centre))[0]!;
    const axis = (m: LaneMeta) => {
      const h = heading(m.pts, true);
      return ((Math.atan2(h.y, h.x) * 180) / Math.PI + 360) % 180;
    };
    const a0 = axis(approaches[0]!);
    const near = (a: number) => {
      const d = Math.abs(a - a0) % 180;
      return Math.min(d, 180 - d) <= 45;
    };
    const groupA = approaches.filter((m) => near(axis(m))).map((m) => m.lane.id).sort();
    const groupB = approaches.filter((m) => !near(axis(m))).map((m) => m.lane.id).sort();
    const h = fnv1a(String(anchor.id));
    const phaseSec = 24 + (h % 4) * 4;
    const offsetA = h % (2 * phaseSec);
    const [lat, lon] = toPt(anchor.p);
    signals.push({ id: `s${anchor.id}a`, lat, lon, lanes: groupA, phaseSec, offsetSec: offsetA });
    if (groupB.length)
      signals.push({ id: `s${anchor.id}b`, lat, lon, lanes: groupB, phaseSec, offsetSec: (offsetA + phaseSec) % (2 * phaseSec) });
  }

  // Short ids keep the file small: the order of the descriptive build ids, in base 36.
  const lanes = kept.map((m) => m.lane).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const short = new Map(lanes.map((l, i) => [l.id, i.toString(36)]));
  const rename = (id: string) => short.get(id)!;
  const out = lanes.map((l) => ({ ...l, id: rename(l.id), next: l.next.map(rename) }));
  signals.sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const s of signals) s.lanes = s.lanes.map(rename);
  return { data: { lanes: out, signals }, report };
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export function loadStatic(): StaticData {
  return JSON.parse(readFileSync(new URL("../../shared/data/static.json", import.meta.url), "utf8")) as StaticData;
}

async function main() {
  const spines = corridorSpines(loadStatic());
  const osm = process.argv.includes("--fetch") ? await fetchOnce(overpassQuery(spines)) : readCache();
  const { data, report } = buildLanes(osm, spines);
  const out = new URL("../../shared/data/lanes.json", import.meta.url);
  const text = JSON.stringify(data);
  writeFileSync(out, text);
  const car = data.lanes.filter((l) => !l.transitOnly);
  console.log(
    `lanes.json: ${data.lanes.length} lanes (${car.length} car, ${data.lanes.length - car.length} transit-only), ` +
      `${data.signals.length} signals, ${(text.length / 1024).toFixed(0)} KB; OSM base ${osm.osm3s?.timestamp_osm_base ?? "?"}`,
  );
  console.log(JSON.stringify({ ...report, signalsDropped: report.signalsDropped.length }, null, 1));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
