// How far each street shape strays from the OSM roads and rails: the measure behind the
// map-matching report and its tests.
import type { Shape } from "../../shared/src/contract";
import type { Pt } from "../../shared/src/geo";
import { fromMetres, toMetres } from "../../shared/src/project";
import { candidates, type Graph } from "./match";

const ORIGIN = { lat: 37.778, lon: -122.415 };

export interface Offsets {
  /** Metres of shape measured. */
  length: number;
  /** Share of the length more than `far` metres from every road and rail. */
  farShare: number;
  median: number;
  p95: number;
  max: number;
}

/** Distance from p to the nearest edge of any graph, capped at `cap`. */
export function offsetAt(graphs: Graph[], p: Pt, cap = 60): number {
  const m = toMetres(ORIGIN, { lat: p[0], lon: p[1] });
  let best = cap;
  for (const g of graphs) {
    const c = candidates(g, m.e, m.n, cap, 1)[0];
    if (c && c.dist < best) best = c.dist;
  }
  return best;
}

/** Samples every `step` metres along the shapes and measures each sample's offset. */
export function offsets(shapes: Pick<Shape, "points">[], graphs: Graph[], far = 6, step = 5): Offsets {
  const ds: number[] = [];
  for (const s of shapes) {
    const pts = s.points.map((p) => toMetres(ORIGIN, { lat: p[0], lon: p[1] }));
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const d = Math.hypot(b.e - a.e, b.n - a.n);
      for (let x = 0; x < d; x += step) {
        const e = a.e + ((b.e - a.e) * x) / d;
        const n = a.n + ((b.n - a.n) * x) / d;
        const q = fromMetres(ORIGIN, e, n);
        ds.push(offsetAt(graphs, [q.lat, q.lon]));
      }
    }
  }
  const sorted = [...ds].sort((x, y) => x - y);
  const q = (f: number) => sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))] ?? 0;
  return {
    length: ds.length * step,
    farShare: ds.length ? ds.filter((d) => d > far).length / ds.length : 0,
    median: q(0.5),
    p95: q(0.95),
    max: sorted.at(-1) ?? 0,
  };
}
