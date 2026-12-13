// Map-matches a coarse GTFS street shape to OpenStreetMap roads or rails.
//
// GTFS street shapes are sparse: a straight chord between two points can run tens of metres off
// the street and across buildings. The shape is sampled every SAMPLE_METRES, each sample gets the
// nearby OSM edges as candidates, and a hidden Markov model (Viterbi) picks the sequence of
// candidates that stays close to the samples (emission) while the route between consecutive
// candidates, through the OSM graph, is about as long as the gap between the samples (transition).
// The output follows the OSM ways between the picked candidates.
//
// Deterministic: same input, same graph, same output (ties break on candidate order, which comes
// from the order of the elements in the Overpass response).
import { type Pt, simplify } from "../../shared/src/geo";
import { fromMetres, toMetres } from "../../shared/src/project";
import type { OsmNode, OsmWay, OverpassResponse } from "./overpass";
import { BUS_HIGHWAYS } from "./routes";

/** Origin of the local metres (EN) the matcher works in. */
export const ORIGIN = { lat: 37.778, lon: -122.415 };

/**
 * Roads for buses, surface rails for streetcars and cable cars, and the subway tracks: Muni Metro
 * (railway=light_rail in a tunnel) and BART (railway=subway), kept apart because under Market St
 * the two run one above the other.
 */
export type GraphKind = "road" | "rail" | "metro-tunnel" | "bart-tunnel" | "street";

/** Streets for the "street" graph: where a subway runs under one, its band goes under the middle. */
const STREETS = ["trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street", "busway", "pedestrian"];

/** Distance between samples along the GTFS shape. */
export const SAMPLE_METRES = 20;
/** OSM edges farther than this from a sample are not candidates for it. */
export const CANDIDATE_METRES = 45;
/** At most this many candidate edges per sample, nearest first. */
const MAX_CANDIDATES = 8;
/** Emission: GPS-style noise of a GTFS shape around the street, metres. */
const SIGMA_METRES = 9;
/** Transition: how much a route may differ from the gap between samples, metres. */
const BETA_METRES = 6;
/** Routes between consecutive candidates longer than this (or than LONG_ROUTE_FACTOR × the gap) are not considered. */
const MAX_ROUTE_METRES = 600;
const LONG_ROUTE_FACTOR = 6;
/** Driving against a one-way street counts this many times its length (buses have contraflow lanes, so it is not banned). */
const AGAINST_ONEWAY = 4;
/** Service roads (alleys, ramps) count this many times their length, and cost this much extra per sample matched to one. */
const SERVICE_FACTOR = 1.5;
const SERVICE_EMISSION = 1;
/** A turn sharper than this inside a route between two samples is a hairpin... */
const HAIRPIN_DEGREES = 120;
/** ...and on rails, where tight streetcar curves bend over 120° at a single OSM vertex, sharper than this. */
const RAIL_HAIRPIN_DEGREES = 150;
/** ...and costs this much on a road (in units of BETA_METRES); real routes turn round with loops. A train can't make one at all. */
const HAIRPIN_COST = 10;
/** Out-and-back spurs shorter than this are cut from the result. */
const SPUR_METRES = 40;
/** Rail crossovers and sidings cost this many extra metres, so a train keeps to one track. */
const CROSSOVER_METRES = 40;
/**
 * A loop shorter than this, measured all the way round from the point where the line crosses itself
 * and back to it, is cut from the result. The loops the matcher makes at junctions of divided
 * streets run from 40 m (the 28 at Van Ness and Lombard) to 133 m (the 91 and the bus bridges by
 * 4th and King); the smallest block a bus can really go round is over 250 m about.
 */
const LOOP_METRES = 140;

interface Edge {
  u: number;
  v: number;
  len: number;
  /** Cost per metre travelling u→v and v→u. */
  fwd: number;
  back: number;
  emission: number;
  /** A crossover, siding, spur or yard track rather than a running line. */
  service: boolean;
}

interface Arc {
  to: number;
  edge: number;
  cost: number;
}

export interface Graph {
  kind: GraphKind;
  e: Float64Array;
  n: Float64Array;
  edges: Edge[];
  adj: Arc[][];
  /** Edge ids by 50 m grid cell. */
  grid: Map<string, number[]>;
}

const GRID = 50;
const cellKey = (e: number, n: number) => `${Math.floor(e / GRID)},${Math.floor(n / GRID)}`;

/** Rail in a tunnel: those stretches are underground levels (TUNNELS in corridor.ts), never matched. */
function railUnderground(t: Record<string, string>): boolean {
  if (t.tunnel === "yes" || t.tunnel === "flooded") return true;
  return Number(t.layer ?? 0) < 0 && (t.tunnel ?? "no") !== "building_passage";
}

function useWay(kind: GraphKind, t: Record<string, string>): boolean {
  if (kind === "metro-tunnel") return t.railway === "light_rail" && railUnderground(t);
  if (kind === "bart-tunnel") return t.railway === "subway" && railUnderground(t);
  if (kind === "street") return STREETS.includes(t.highway ?? "") && t.tunnel !== "yes" && t.bridge !== "yes";
  // Buses drive through road tunnels and underpasses (Stockton Tunnel, Geary under Fillmore, the
  // Transbay ramps), so roads keep them; rails in tunnels are left out.
  if (kind === "rail") return (t.railway === "tram" || t.railway === "light_rail") && !railUnderground(t);
  if (!t.highway || !BUS_HIGHWAYS.includes(t.highway)) return false;
  return !/^(parking_aisle|driveway|drive-through)$/.test(t.service ?? "");
}

/**
 * Road graph for buses, rail graph for streetcars, light rail and cable cars (rails in tunnels left
 * out), one of the two subway graphs (rails in tunnels only), or the streets above them (no
 * routing on it: it only says where the middle of a street is).
 */
export function buildGraph(osm: OverpassResponse, kind: GraphKind): Graph {
  const nodeAt = new Map<number, OsmNode>();
  for (const el of osm.elements) if (el.type === "node") nodeAt.set(el.id, el);
  const index = new Map<number, number>();
  const es: number[] = [];
  const ns: number[] = [];
  const idx = (id: number): number | undefined => {
    let i = index.get(id);
    if (i !== undefined) return i;
    const nd = nodeAt.get(id);
    if (!nd) return undefined;
    const m = toMetres(ORIGIN, nd);
    i = es.length;
    es.push(m.e);
    ns.push(m.n);
    index.set(id, i);
    return i;
  };
  const edges: Edge[] = [];
  for (const el of osm.elements) {
    if (el.type !== "way") continue;
    const w = el as OsmWay;
    const t = w.tags ?? {};
    if (!useWay(kind, t)) continue;
    let fwd = 1;
    let back = 1;
    let emission = 0;
    if (kind === "road") {
      const contra = t["oneway:bus"] === "no" || t["oneway:psv"] === "no";
      const oneway = t.oneway === "yes" || t.oneway === "1" || t.junction === "roundabout";
      if (!contra && oneway) back = AGAINST_ONEWAY;
      if (!contra && t.oneway === "-1") fwd = AGAINST_ONEWAY;
      if (t.highway === "service") {
        fwd *= SERVICE_FACTOR;
        back *= SERVICE_FACTOR;
        emission = SERVICE_EMISSION;
      }
    }
    const service = /^(crossover|siding|yard|spur)$/.test(t.service ?? "");
    const crossover = kind !== "road" && service;
    for (let k = 1; k < w.nodes.length; k++) {
      const u = idx(w.nodes[k - 1]!);
      const v = idx(w.nodes[k]!);
      if (u === undefined || v === undefined || u === v) continue;
      const len = Math.hypot(es[v]! - es[u]!, ns[v]! - ns[u]!);
      if (len < 0.01) continue;
      // Spread a crossover's penalty over its length.
      const extra = crossover ? CROSSOVER_METRES / Math.max(len, 1) : 0;
      edges.push({ u, v, len, fwd: fwd + extra, back: back + extra, emission, service });
    }
  }
  const e = Float64Array.from(es);
  const n = Float64Array.from(ns);
  const adj: Arc[][] = Array.from({ length: es.length }, () => []);
  const grid = new Map<string, number[]>();
  edges.forEach((ed, i) => {
    adj[ed.u]!.push({ to: ed.v, edge: i, cost: ed.len * ed.fwd });
    adj[ed.v]!.push({ to: ed.u, edge: i, cost: ed.len * ed.back });
    // Every grid cell the segment's bounding box touches.
    const e0 = Math.min(e[ed.u]!, e[ed.v]!);
    const e1 = Math.max(e[ed.u]!, e[ed.v]!);
    const n0 = Math.min(n[ed.u]!, n[ed.v]!);
    const n1 = Math.max(n[ed.u]!, n[ed.v]!);
    for (let cx = Math.floor(e0 / GRID); cx <= Math.floor(e1 / GRID); cx++) {
      for (let cy = Math.floor(n0 / GRID); cy <= Math.floor(n1 / GRID); cy++) {
        const k = `${cx},${cy}`;
        let list = grid.get(k);
        if (!list) grid.set(k, (list = []));
        list.push(i);
      }
    }
  });
  return { kind, e, n, edges, adj, grid };
}

interface Candidate {
  edge: number;
  /** Fraction along the edge from u to v. */
  f: number;
  e: number;
  n: number;
  dist: number;
}

/** Nearest point of every edge within `radius`, nearest first. */
export function candidates(g: Graph, pe: number, pn: number, radius = CANDIDATE_METRES, max = MAX_CANDIDATES): Candidate[] {
  const seen = new Set<number>();
  const out: Candidate[] = [];
  const r = Math.ceil(radius / GRID);
  const cx = Math.floor(pe / GRID);
  const cy = Math.floor(pn / GRID);
  for (let dx = -r; dx <= r; dx++) {
    for (let dy = -r; dy <= r; dy++) {
      for (const i of g.grid.get(`${cx + dx},${cy + dy}`) ?? []) {
        if (seen.has(i)) continue;
        seen.add(i);
        const ed = g.edges[i]!;
        const ax = g.e[ed.u]!;
        const ay = g.n[ed.u]!;
        const bx = g.e[ed.v]!;
        const by = g.n[ed.v]!;
        const dxs = bx - ax;
        const dys = by - ay;
        const f = Math.max(0, Math.min(1, ((pe - ax) * dxs + (pn - ay) * dys) / (dxs * dxs + dys * dys)));
        const ce = ax + f * dxs;
        const cn = ay + f * dys;
        const dist = Math.hypot(pe - ce, pn - cn);
        if (dist <= radius) out.push({ edge: i, f, e: ce, n: cn, dist });
      }
    }
  }
  out.sort((a, b) => a.dist - b.dist || a.edge - b.edge);
  return out.slice(0, max);
}

// ---------- routing ----------

interface Reach {
  cost: Map<number, number>;
  len: Map<number, number>;
  prev: Map<number, { node: number; edge: number }>;
}

/** Bounded Dijkstra from `start`, never leaving it along `banEdge` (no U-turn on the edge just driven). */
function dijkstra(g: Graph, start: number, banEdge: number, maxCost: number): Reach {
  const cost = new Map<number, number>([[start, 0]]);
  const len = new Map<number, number>([[start, 0]]);
  const prev = new Map<number, { node: number; edge: number }>();
  // Binary heap of [cost, node].
  const heap: [number, number][] = [[0, start]];
  const push = (x: [number, number]) => {
    heap.push(x);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p]![0] < x[0] || (heap[p]![0] === x[0] && heap[p]![1] <= x[1])) break;
      heap[i] = heap[p]!;
      i = p;
    }
    heap[i] = x;
  };
  const lt = (x: [number, number], y: [number, number]) => x[0] < y[0] || (x[0] === y[0] && x[1] < y[1]);
  const pop = (): [number, number] => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && lt(heap[l]!, heap[m]!)) m = l;
        if (r < heap.length && lt(heap[r]!, heap[m]!)) m = r;
        if (m === i) break;
        [heap[i], heap[m]] = [heap[m]!, heap[i]!];
        i = m;
      }
    }
    return top;
  };
  const done = new Set<number>();
  while (heap.length) {
    const [c, u] = pop();
    if (done.has(u)) continue;
    done.add(u);
    for (const arc of g.adj[u]!) {
      if (u === start && arc.edge === banEdge) continue;
      const nc = c + arc.cost;
      if (nc > maxCost) continue;
      const old = cost.get(arc.to);
      if (old === undefined || nc < old) {
        cost.set(arc.to, nc);
        len.set(arc.to, len.get(u)! + g.edges[arc.edge]!.len);
        prev.set(arc.to, { node: u, edge: arc.edge });
        push([nc, arc.to]);
      }
    }
  }
  return { cost, len, prev };
}

/** A candidate entered travelling u→v (dir 1) or v→u (dir -1). */
interface State {
  c: Candidate;
  dir: 1 | -1;
}

const exitNode = (g: Graph, s: State) => (s.dir === 1 ? g.edges[s.c.edge]!.v : g.edges[s.c.edge]!.u);
const entryNode = (g: Graph, s: State) => (s.dir === 1 ? g.edges[s.c.edge]!.u : g.edges[s.c.edge]!.v);
/** Metres from the candidate to the end of its edge in its direction of travel. */
const toExit = (g: Graph, s: State) => (s.dir === 1 ? 1 - s.c.f : s.c.f) * g.edges[s.c.edge]!.len;
/** Metres from the start of its edge (in its direction) to the candidate. */
const fromEntry = (g: Graph, s: State) => (s.dir === 1 ? s.c.f : 1 - s.c.f) * g.edges[s.c.edge]!.len;
const rate = (g: Graph, s: State) => (s.dir === 1 ? g.edges[s.c.edge]!.fwd : g.edges[s.c.edge]!.back);

/** Same edge, same way, moving on (a few cm of jitter backwards is allowed and counts as standing still). */
function sameEdgeAhead(g: Graph, a: State, b: State): number | null {
  if (a.c.edge !== b.c.edge || a.dir !== b.dir) return null;
  const d = (b.c.f - a.c.f) * a.dir * g.edges[a.c.edge]!.len;
  return d >= -0.5 ? Math.max(0, d) : null;
}

/** Turns sharper than HAIRPIN_DEGREES along a route that leaves state a's point in a's direction. */
function hairpins(g: Graph, a: State, geom: { e: number; n: number }[]): number {
  const limit = Math.cos(((g.kind === "road" ? HAIRPIN_DEGREES : RAIL_HAIRPIN_DEGREES) * Math.PI) / 180);
  if (geom.length < 2) return 0;
  const ed = g.edges[a.c.edge]!;
  let he = (g.e[ed.v]! - g.e[ed.u]!) * a.dir;
  let hn = (g.n[ed.v]! - g.n[ed.u]!) * a.dir;
  let prev = { e: a.c.e, n: a.c.n };
  let count = 0;
  for (const p of geom) {
    const de = p.e - prev.e;
    const dn = p.n - prev.n;
    const len = Math.hypot(de, dn);
    if (len < 0.5) continue;
    const cos = (he * de + hn * dn) / (Math.hypot(he, hn) * len || 1);
    if (cos < limit) count++;
    he = de;
    hn = dn;
    prev = p;
  }
  return count;
}

/** Cuts out-and-back spurs: a vertex where the line turns back on itself with both legs shorter than SPUR_METRES. */
export function despur(pts: { e: number; n: number }[]): { e: number; n: number }[] {
  const out = [...pts];
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 1; i + 1 < out.length; i++) {
      const a = out[i - 1]!;
      const b = out[i]!;
      const c = out[i + 1]!;
      const l1 = Math.hypot(b.e - a.e, b.n - a.n);
      const l2 = Math.hypot(c.e - b.e, c.n - b.n);
      const cos = ((b.e - a.e) * (c.e - b.e) + (b.n - a.n) * (c.n - b.n)) / (l1 * l2 || 1);
      if (cos < -0.86 && Math.min(l1, l2) < SPUR_METRES) {
        // Drop the tip, and the vertex it came back to if that is the one before it again.
        out.splice(i, Math.hypot(c.e - a.e, c.n - a.n) < 0.3 ? 2 : 1);
        changed = true;
        break;
      }
    }
  }
  return out;
}

/**
 * Cuts small loops: where the line crosses or touches its own earlier path and the way round from
 * the crossing back to it is under LOOP_METRES, the vertices in between go and the crossing point
 * stays. At a crossing of two divided streets the matcher can run on to the far carriageway and
 * come back round to the turn it passed (the 28 at Van Ness and Lombard, through one node twice
 * in 40 m).
 * A real loop round a block is far longer.
 */
export function deloop(pts: { e: number; n: number }[]): { e: number; n: number }[] {
  const out = [...pts];
  const len = (i: number) => Math.hypot(out[i + 1]!.e - out[i]!.e, out[i + 1]!.n - out[i]!.n);
  for (let i = 0; i + 2 < out.length; i++) {
    // Segment i (out[i] to out[i+1]) against each later segment j, while the path from the end of
    // segment i to the start of segment j stays short.
    let between = 0;
    for (let j = i + 2; j + 1 < out.length; j++) {
      between += len(j - 1);
      if (between >= LOOP_METRES) break;
      const x = crossing(out[i]!, out[i + 1]!, out[j]!, out[j + 1]!);
      if (!x) continue;
      // The whole loop: the rest of segment i past the crossing, the segments between, and segment
      // j up to the crossing.
      const round = Math.hypot(out[i + 1]!.e - x.e, out[i + 1]!.n - x.n) + between + Math.hypot(x.e - out[j]!.e, x.n - out[j]!.n);
      if (round >= LOOP_METRES) continue;
      out.splice(i + 1, j - i, x);
      // The crossing may sit on an end of either segment: no doubled vertex.
      if (Math.hypot(x.e - out[i]!.e, x.n - out[i]!.n) < 0.3) out.splice(i + 1, 1);
      else if (i + 2 < out.length && Math.hypot(x.e - out[i + 2]!.e, x.n - out[i + 2]!.n) < 0.3) out.splice(i + 1, 1);
      i--; // look at this segment again: it is a new one
      break;
    }
  }
  return out;
}

/** Where segment a-b meets segment c-d (ends included, to within 0.3 m), or null. Parallel segments never meet here. */
function crossing(a: EN, b: EN, c: EN, d: EN): EN | null {
  const r = { e: b.e - a.e, n: b.n - a.n };
  const q = { e: d.e - c.e, n: d.n - c.n };
  const den = r.e * q.n - r.n * q.e;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.e - a.e) * q.n - (c.n - a.n) * q.e) / den;
  const u = ((c.e - a.e) * r.n - (c.n - a.n) * r.e) / den;
  const slackT = 0.3 / (Math.hypot(r.e, r.n) || 1);
  const slackU = 0.3 / (Math.hypot(q.e, q.n) || 1);
  if (t < -slackT || t > 1 + slackT || u < -slackU || u > 1 + slackU) return null;
  const tt = Math.max(0, Math.min(1, t));
  return { e: a.e + r.e * tt, n: a.n + r.n * tt };
}

// ---------- matching ----------

export interface MatchResult {
  points: Pt[];
  /** Share of the samples that were matched (the rest keep the GTFS geometry). */
  matched: number;
}

function sampleLine(pts: { e: number; n: number }[], step: number): { e: number; n: number }[] {
  const out: { e: number; n: number }[] = [];
  if (!pts.length) return out;
  out.push(pts[0]!);
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d = Math.hypot(b.e - a.e, b.n - a.n);
    let s = step - carry;
    while (s < d) {
      out.push({ e: a.e + ((b.e - a.e) * s) / d, n: a.n + ((b.n - a.n) * s) / d });
      s += step;
    }
    carry = d - (s - step);
  }
  const last = pts[pts.length - 1]!;
  const prev = out[out.length - 1]!;
  if (Math.hypot(last.e - prev.e, last.n - prev.n) > 0.5) out.push(last);
  return out;
}

interface Step {
  states: State[];
  score: number[];
  back: number[];
  /** Geometry from the predecessor state to this one (excluding the predecessor's point). */
  path: { e: number; n: number }[][];
}

/**
 * Viterbi over one run of samples that all have candidates. Returns the geometry, or null for the
 * samples where the chain breaks (no feasible transition), splitting the run there.
 */
function viterbi(g: Graph, samples: { e: number; n: number }[], cands: Candidate[][]): { e: number; n: number }[][] {
  const pieces: { e: number; n: number }[][] = [];
  let steps: Step[] = [];
  const emit = (c: Candidate) => 0.5 * (c.dist / SIGMA_METRES) ** 2 + g.edges[c.edge]!.emission;
  const statesOf = (cs: Candidate[]): State[] => cs.flatMap((c) => [{ c, dir: 1 as const }, { c, dir: -1 as const }]);
  const finish = () => {
    if (!steps.length) return;
    const last = steps[steps.length - 1]!;
    let k = 0;
    for (let i = 1; i < last.score.length; i++) if (last.score[i]! < last.score[k]!) k = i;
    const chunks: { e: number; n: number }[][] = [];
    for (let t = steps.length - 1; t >= 0; t--) {
      const st = steps[t]!;
      chunks.push(t === 0 ? [{ e: st.states[k]!.c.e, n: st.states[k]!.c.n }] : st.path[k]!);
      k = st.back[k]!;
    }
    pieces.push(chunks.reverse().flat());
    steps = [];
  };
  for (let t = 0; t < samples.length; t++) {
    const states = statesOf(cands[t]!);
    if (!steps.length) {
      steps.push({ states, score: states.map((s) => emit(s.c)), back: states.map(() => -1), path: states.map(() => []) });
      continue;
    }
    const prevStep = steps[steps.length - 1]!;
    const gap = Math.hypot(samples[t]!.e - samples[t - 1]!.e, samples[t]!.n - samples[t - 1]!.n);
    const maxLen = Math.min(MAX_ROUTE_METRES, LONG_ROUTE_FACTOR * gap + 60);
    const score = states.map(() => Infinity);
    const back = states.map(() => -1);
    const path: { e: number; n: number }[][] = states.map(() => []);
    // One Dijkstra per distinct (exit node, banned edge) of the previous states.
    const reachCache = new Map<string, Reach>();
    prevStep.states.forEach((a, ia) => {
      const base = prevStep.score[ia]!;
      if (!Number.isFinite(base)) return;
      const ex = exitNode(g, a);
      const key = `${ex}:${a.c.edge}`;
      let reach = reachCache.get(key);
      if (!reach) reachCache.set(key, (reach = dijkstra(g, ex, a.c.edge, maxLen * AGAINST_ONEWAY)));
      states.forEach((b, ib) => {
        let routeLen: number;
        let routeCost: number;
        let geom: { e: number; n: number }[];
        const ahead = sameEdgeAhead(g, a, b);
        if (ahead !== null) {
          routeLen = ahead;
          routeCost = ahead * rate(g, a);
          geom = ahead > 0.3 ? [{ e: b.c.e, n: b.c.n }] : [];
        } else {
          const en = entryNode(g, b);
          const mid = reach!.cost.get(en);
          if (mid === undefined) return;
          // No arriving along the candidate's own edge from the far side and turning round.
          const pv = reach!.prev.get(en);
          if (pv && pv.edge === b.c.edge) return;
          if (b.c.edge === a.c.edge && en === ex) return; // would be a U-turn on one edge
          routeLen = toExit(g, a) + reach!.len.get(en)! + fromEntry(g, b);
          routeCost = toExit(g, a) * rate(g, a) + mid + fromEntry(g, b) * rate(g, b);
          if (routeLen > maxLen) return;
          const nodes: number[] = [];
          for (let x: number | undefined = en; x !== undefined; x = reach!.prev.get(x)?.node) {
            nodes.push(x);
            if (x === ex) break;
          }
          nodes.reverse();
          geom = [...nodes.map((x) => ({ e: g.e[x]!, n: g.n[x]! })), { e: b.c.e, n: b.c.n }];
        }
        // Cost: how far the route strays from the gap, with the extra cost of one-way, service or
        // crossover travel, and of hairpin turns.
        const trans =
          Math.abs(routeLen - gap) / BETA_METRES + (routeCost - routeLen) / BETA_METRES + hairpins(g, a, geom) * (g.kind === "road" ? HAIRPIN_COST : Infinity);
        const s = base + trans + emit(b.c);
        if (s < score[ib]!) {
          score[ib] = s;
          back[ib] = ia;
          path[ib] = geom;
        }
      });
    });
    if (score.every((s) => !Number.isFinite(s))) {
      finish();
      steps.push({ states, score: states.map((s) => emit(s.c)), back: states.map(() => -1), path: states.map(() => []) });
      continue;
    }
    steps.push({ states, score, back, path });
  }
  finish();
  return pieces;
}

type EN = { e: number; n: number };

/** Matches samples to the first graph; runs with no candidate there go to the next graph, and finally keep their GTFS position. */
function matchSamples(graphs: Graph[], samples: EN[]): { out: EN[]; matched: number } {
  const [g, ...rest] = graphs;
  if (!g) return { out: samples, matched: 0 };
  const cands = samples.map((s) => candidates(g, s.e, s.n));
  const out: EN[] = [];
  let matched = 0;
  let t = 0;
  while (t < samples.length) {
    let u = t;
    const has = cands[t]!.length > 0;
    while (u < samples.length && cands[u]!.length > 0 === has) u++;
    if (has) {
      matched += u - t;
      for (const piece of viterbi(g, samples.slice(t, u), cands.slice(t, u))) out.push(...piece);
    } else {
      const r = matchSamples(rest, samples.slice(t, u));
      matched += r.matched;
      out.push(...r.out);
    }
    t = u;
  }
  return { out, matched };
}

/**
 * Matches a polyline to the first graph, falling back to the next for runs of samples with no
 * candidate in it. Samples no graph has a candidate for keep their GTFS position, joined straight
 * to the matched pieces either side.
 */
export function matchLine(graphs: Graph | Graph[], points: Pt[]): MatchResult {
  if (points.length < 2) return { points, matched: 0 };
  const local = points.map((p) => toMetres(ORIGIN, { lat: p[0], lon: p[1] }));
  const samples = sampleLine(local, SAMPLE_METRES);
  const { out, matched } = matchSamples(Array.isArray(graphs) ? graphs : [graphs], samples);
  const dedup: EN[] = [];
  for (const p of out) {
    const last = dedup[dedup.length - 1];
    if (!last || Math.hypot(p.e - last.e, p.n - last.n) > 0.3) dedup.push(p);
  }
  const toPt = (p: EN): Pt => {
    const q = fromMetres(ORIGIN, p.e, p.n);
    return [q.lat, q.lon];
  };
  const toEN = (p: Pt): EN => toMetres(ORIGIN, { lat: p[0], lon: p[1] });
  // Drop sub-metre jitter first, so a spur's tip is one vertex.
  const clean = despur(deloop(simplify(dedup.map(toPt), 0.5).map(toEN)));
  return {
    points: clean.map(toPt),
    matched: matched / samples.length,
  };
}

// ---------- routing a subway run ----------

/** Track farther than this from a GTFS shape is not considered for its route. */
export const CORRIDOR_METRES = 60;

/**
 * The route through the graph from the start of a polyline to its end, on track within
 * `corridor` metres of it: the shortest, with crossovers and sidings costing extra. Subways rarely
 * offer a choice of route, so this follows the real tunnel even where a coarse GTFS shape cuts a
 * corner by tens of metres (the T's jog from Stockton to 4th St under Market), which the sampled
 * matcher can't: its samples there are nearer the wrong bore. Null when no such route exists.
 */
export function routeAlong(g: Graph, points: Pt[], corridor = CORRIDOR_METRES): Pt[] | null {
  if (points.length < 2) return null;
  const local = points.map((p) => toMetres(ORIGIN, { lat: p[0], lon: p[1] }));
  const allowed = new Set<number>();
  for (const s of sampleLine(local, 10)) for (const c of candidates(g, s.e, s.n, corridor, Infinity)) allowed.add(c.edge);
  const nearest = (p: EN) => candidates(g, p.e, p.n, corridor, Infinity).find((c) => allowed.has(c.edge)) ?? null;
  const a = nearest(local[0]!);
  const b = nearest(local[local.length - 1]!);
  if (!a || !b) return null;
  const ea = g.edges[a.edge]!;
  const eb = g.edges[b.edge]!;
  // Dijkstra over the allowed edges from both ends of the start edge (costed from the start point).
  const cost = new Map<number, number>();
  const prev = new Map<number, number>();
  const heap: [number, number][] = [];
  // Kept sorted, cheapest last: insert by binary search.
  const push = (c: number, n: number) => {
    let lo = 0;
    let hi = heap.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const [mc, mn] = heap[mid]!;
      if (mc > c || (mc === c && mn > n)) lo = mid + 1;
      else hi = mid;
    }
    heap.splice(lo, 0, [c, n]);
  };
  const seed = (n: number, c: number) => {
    if (c < (cost.get(n) ?? Infinity)) (cost.set(n, c), prev.set(n, -1), push(c, n));
  };
  seed(ea.u, a.f * ea.len * ea.back);
  seed(ea.v, (1 - a.f) * ea.len * ea.fwd);
  const done = new Set<number>();
  while (heap.length) {
    const [c, u] = heap.pop()!;
    if (done.has(u)) continue;
    done.add(u);
    for (const arc of g.adj[u]!) {
      if (!allowed.has(arc.edge)) continue;
      const nc = c + arc.cost;
      if (nc < (cost.get(arc.to) ?? Infinity)) (cost.set(arc.to, nc), prev.set(arc.to, u), push(nc, arc.to));
    }
  }
  const viaU = (cost.get(eb.u) ?? Infinity) + b.f * eb.len * eb.fwd;
  const viaV = (cost.get(eb.v) ?? Infinity) + (1 - b.f) * eb.len * eb.back;
  const sameEdge = a.edge === b.edge ? Math.abs(b.f - a.f) * ea.len : Infinity;
  if (!Number.isFinite(Math.min(viaU, viaV, sameEdge))) return null;
  const path: EN[] = [{ e: a.e, n: a.n }];
  if (sameEdge > Math.min(viaU, viaV)) {
    const nodes: number[] = [];
    for (let x: number | undefined = viaU <= viaV ? eb.u : eb.v; x !== undefined && x !== -1; x = prev.get(x)) nodes.push(x);
    for (const x of nodes.reverse()) path.push({ e: g.e[x]!, n: g.n[x]! });
  }
  path.push({ e: b.e, n: b.n });
  return despur(path).map((p) => {
    const q = fromMetres(ORIGIN, p.e, p.n);
    return [q.lat, q.lon] as Pt;
  });
}
