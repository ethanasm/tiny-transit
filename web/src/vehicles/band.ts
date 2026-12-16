// Where the tunnel band goes across the street, worked out once from the static shapes.
//
// Underground shapes in static.json run under the middle of the street (or along the tunnel where
// it leaves the street). The band and the train lanes are offsets from a shape (LANES: BART 0 to
// 6 m left of the shape facing outbound, Muni Metro 6 to 12 m), which suits Market St, where the
// two subways share the street: side by side, they fill 0 to 12 m. Drawn from the middle of the
// street, though, that band runs along one kerb, and a subway alone (the Twin Peaks tunnel, the
// N's branch to Duboce, the Central Subway, BART under Mission) would sit 6 to 12 m off its own
// alignment, over the buildings.
//
// So each underground shape is moved sideways before the band and the tracks are built from it:
// where the other subway runs alongside, the pair is centred on the street (BART -6 to 0, Metro 0
// to 6); where a subway runs alone, its band is centred on its alignment (-3 to 3). The move eases
// in and out over a short stretch where the two meet or part.
import type { LatLon, MapManifest, Shape, StaticData } from "@tms/shared";
import { clipSegment } from "../map/extent";
import { type EN, type Line, enToPx, fromEN, leftOf, offsetLine, shapeLine } from "../map/geom";

/** Each band is this wide; LANES puts BART at 0 to 6 m and Metro at 6 to 12 m left of its shape. */
export const BAND_METRES = 6;
/** The other subway counts as alongside within this distance, running within PARALLEL_COS of parallel. */
const ALONGSIDE_METRES = 8;
const PARALLEL_COS = 0.9;
/** Points along each shape every this many metres... */
const STEP_METRES = 4;
/** ...and the sideways move averaged over this length, so it eases in and out. */
const EASE_METRES = 80;
/** tunnelGroups samples each shape this often. */
const GROUP_STEP_METRES = 20;

type Under = Exclude<Shape["level"], "street">;

/** Metres to move a shape to the right, facing outbound, from where it is in static.json. */
export function shiftFor(level: Under, alongside: boolean): number {
  // Alongside: the 12 m pair centred, so BART (0..6) moves to -6..0 and Metro (6..12) to 0..6.
  if (alongside) return BAND_METRES;
  // Alone: centred on the shape.
  return level === "bart" ? BAND_METRES / 2 : BAND_METRES * 1.5;
}

/** A grid cell as one number (cells stay well inside ±50000 on any map of the city). */
const cellKey = (cx: number, cy: number) => cx * 100_003 + cy;

/** Line segments in a grid, to find what runs alongside a point without scanning every shape. */
class Segments {
  private cells = new Map<number, { a: EN; b: EN; tag: number }[]>();
  private static readonly CELL = 20;

  add(line: Line, tag: number): void {
    const C = Segments.CELL;
    for (let i = 1; i < line.pts.length; i++) {
      const a = line.pts[i - 1]!;
      const b = line.pts[i]!;
      for (let cx = Math.floor(Math.min(a.e, b.e) / C); cx <= Math.floor(Math.max(a.e, b.e) / C); cx++) {
        for (let cy = Math.floor(Math.min(a.n, b.n) / C); cy <= Math.floor(Math.max(a.n, b.n) / C); cy++) {
          const k = cellKey(cx, cy);
          let list = this.cells.get(k);
          if (!list) this.cells.set(k, (list = []));
          list.push({ a, b, tag });
        }
      }
    }
  }

  /**
   * Tags of the segments within ALONGSIDE_METRES of p that run within PARALLEL_COS of its direction
   * t, into `found` (cleared first: one set reused for every probe).
   */
  alongside(p: EN, t: EN, found: Set<number>): Set<number> {
    const C = Segments.CELL;
    found.clear();
    const r = ALONGSIDE_METRES;
    for (let cx = Math.floor((p.e - r) / C); cx <= Math.floor((p.e + r) / C); cx++) {
      for (let cy = Math.floor((p.n - r) / C); cy <= Math.floor((p.n + r) / C); cy++) {
        for (const { a, b, tag } of this.cells.get(cellKey(cx, cy)) ?? []) {
          if (found.has(tag)) continue;
          const de = b.e - a.e;
          const dn = b.n - a.n;
          const l2 = de * de + dn * dn;
          if (l2 < 1e-9) continue;
          if (Math.abs(de * t.e + dn * t.n) / Math.sqrt(l2) < PARALLEL_COS) continue;
          const f = Math.max(0, Math.min(1, ((p.e - a.e) * de + (p.n - a.n) * dn) / l2));
          if (Math.hypot(p.e - a.e - f * de, p.n - a.n - f * dn) <= r) found.add(tag);
        }
      }
    }
    return found;
  }
}

/** Points every `step` metres or so along the line, with the line's direction there (from the points either side). */
function samples(line: Line, step = STEP_METRES): (EN & { t: EN })[] {
  const pts: EN[] = [];
  for (let i = 1; i < line.pts.length; i++) {
    const a = line.pts[i - 1]!;
    const b = line.pts[i]!;
    const len = line.cum[i]! - line.cum[i - 1]!;
    if (len < 1e-6) continue;
    const k = Math.max(1, Math.ceil(len / step));
    for (let j = pts.length ? 1 : 0; j <= k; j++) pts.push({ e: a.e + (b.e - a.e) * (j / k), n: a.n + (b.n - a.n) * (j / k) });
  }
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)]!;
    const b = pts[Math.min(pts.length - 1, i + 1)]!;
    const len = Math.hypot(b.e - a.e, b.n - a.n) || 1;
    return { ...p, t: { e: (b.e - a.e) / len, n: (b.n - a.n) / len } };
  });
}

/** Drops points that lie on the straight between their neighbours (within 5 cm). */
function thin(pts: EN[]): EN[] {
  const out: EN[] = [];
  for (const p of pts) {
    while (out.length >= 2) {
      const a = out[out.length - 2]!;
      const b = out[out.length - 1]!;
      const len = Math.hypot(p.e - a.e, p.n - a.n) || 1;
      const off = Math.abs((p.e - a.e) * (b.n - a.n) - (p.n - a.n) * (b.e - a.e)) / len;
      const within = (b.e - a.e) * (p.e - a.e) + (b.n - a.n) * (p.n - a.n) >= 0;
      if (off < 0.05 && within) out.pop();
      else break;
    }
    out.push(p);
  }
  return out;
}

/**
 * The static data with every underground shape moved sideways so that, offset by LANES, the
 * bands sit under the street as described above. Street shapes and everything else are the same
 * objects as before.
 */
export function layoutTunnels(staticData: StaticData, m: MapManifest): StaticData {
  const under = staticData.shapes.filter((s): s is Shape & { level: Under } => s.level !== "street" && s.points.length >= 2);
  const lines = new Map(under.map((s) => [s, shapeLine(m, s)]));
  const byLevel = { bart: new Segments(), metro: new Segments() };
  for (const s of under) byLevel[s.level].add(lines.get(s)!, 0);
  const moved = new Map<Shape, Shape>();
  const found = new Set<number>();
  for (const shape of under) {
    const line = lines.get(shape)!;
    const others = byLevel[shape.level === "bart" ? "metro" : "bart"];
    const pts = samples(line);
    const target = pts.map((p) => shiftFor(shape.level, others.alongside(p, p.t, found).size > 0));
    const half = Math.round(EASE_METRES / STEP_METRES / 2);
    // To the right facing outbound is to the left of an inbound shape's own direction.
    const sign = shape.direction === "outbound" ? -1 : 1;
    const out = pts.map((p, i) => {
      let sum = 0;
      for (let k = i - half; k <= i + half; k++) sum += target[Math.min(pts.length - 1, Math.max(0, k))]!;
      const k = (sign * sum) / (2 * half + 1);
      const l = leftOf(p.t);
      return { e: p.e + l.e * k, n: p.n + l.n * k };
    });
    const points = thin(out).map((p) => {
      const q: LatLon = fromEN(m, p);
      return [q.lat, q.lon] as [number, number];
    });
    moved.set(shape, { ...shape, points });
  }
  return { ...staticData, shapes: staticData.shapes.map((s) => moved.get(s) ?? s) };
}


/**
 * Underground shapes in groups that share a tunnel or a street (any stretch alongside one another),
 * shortest group first. The band draws each group whole, one after the other, so where a branch
 * crosses under a busier tunnel (the T under Market) the later band covers the earlier one's rails
 * instead of the two sets of lines criss-crossing.
 */
export function tunnelGroups(staticData: StaticData, m: MapManifest): Shape[][] {
  const under = staticData.shapes.filter((s) => s.level !== "street" && s.points.length >= 2);
  const lines = under.map((s) => shapeLine(m, s));
  const parent = under.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const index = new Segments();
  const found = new Set<number>();
  lines.forEach((l, i) => index.add(l, i));
  lines.forEach((l, i) => {
    // Only whether anything runs alongside matters here, not where: a coarse sample is enough.
    for (const p of samples(l, GROUP_STEP_METRES)) for (const j of index.alongside(p, p.t, found)) if (find(j) !== find(i)) parent[find(j)] = find(i);
  });
  const groups = new Map<number, number[]>();
  under.forEach((_, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), i]));
  const length = (g: number[]) => g.reduce((sum, i) => sum + lines[i]!.length, 0);
  return [...groups.values()].sort((a, b) => length(a) - length(b) || a[0]! - b[0]!).map((g) => g.map((i) => under[i]!));
}

/** Over a drawn building the band keeps this much of its strength, of 255... */
export const OVER_BUILDINGS = 31;
/**
 * ...worked out on a grid this many mask px a side (the mask's 4 map px become 8, about 1.3 m:
 * the fade is eased anyway, and a quarter of the pixels costs a quarter of the time and memory)...
 */
export const FADE_CELL = 2;
/**
 * ...and eased between the two over a box this many cells either side of a building's edge,
 * applied twice (a tent of twice the width, about 2.6 m each way), so a row of small buildings or
 * a gap between two doesn't stripe it.
 */
export const FADE_EASE = 1;

/**
 * The band's strength over the map, one byte per cell of FADE_CELL by FADE_CELL mask px (255 =
 * full, on open ground), on a grid `outW` by `outH` cells that may reach past the mask (nothing is
 * a building there): OVER_BUILDINGS where the height mask (occlusion.png) is all building (> 0),
 * in between where part of a cell is, eased over FADE_EASE. Whole numbers throughout, so the
 * iPhone app's port (TunnelFade.swift) gives the same bytes.
 */
export function bandStrength(heights: Uint8Array, w: number, h: number, outW: number, outH: number): Uint8Array {
  // How much of each cell is building, 0 to 255, then blurred twice along each axis. The mask is
  // read once, a row at a time, counting each building px into its cell.
  const count = new Uint8Array(outW * outH);
  const cols = Math.min(w, outW * FADE_CELL);
  for (let j = 0; j < Math.min(h, outH * FADE_CELL); j++) {
    const row = j * w;
    const cells = ((j / FADE_CELL) | 0) * outW;
    for (let i = 0; i < cols; i++) if (heights[row + i]! > 0) count[cells + ((i / FADE_CELL) | 0)]!++;
  }
  const per = FADE_CELL * FADE_CELL;
  const a = count; // counted in place: each cell becomes 0 to 255
  for (let k = 0; k < a.length; k++) a[k] = Math.floor((255 * a[k]! + (per >> 1)) / per);
  const line = new Uint8Array(Math.max(outW, outH));
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 0; j < outH; j++) boxBlur(a, line, j * outW, 1, outW, FADE_EASE); // along each row
    for (let i = 0; i < outW; i++) boxBlur(a, line, i, outW, outH, FADE_EASE); // down each column
  }
  const keep = 255 - OVER_BUILDINGS;
  for (let k = 0; k < a.length; k++) a[k] = 255 - Math.floor((keep * a[k]! + 127) / 255);
  return a;
}

/**
 * Blurs `len` samples of `a`, from `start`, `step` apart, in place with a box of radius r, rounding
 * to whole numbers. Past the ends counts as 0 (open ground). `line` is scratch, at least len long.
 */
function boxBlur(a: Uint8Array, line: Uint8Array, start: number, step: number, len: number, r: number): void {
  const n = 2 * r + 1;
  for (let k = 0; k < len; k++) line[k] = a[start + k * step]!;
  let sum = 0;
  for (let k = 0; k <= Math.min(r, len - 1); k++) sum += line[k]!;
  for (let k = 0; k < len; k++) {
    a[start + k * step] = Math.floor((sum + r) / n);
    if (k + r + 1 < len) sum += line[k + r + 1]!;
    if (k - r >= 0) sum -= line[k - r]!;
  }
}

/**
 * At the foot of Market, BART separates from Muni and continues underground beneath the Ferry
 * Building and the bay. Market marks the middle of the transition to OVER_BUILDINGS. The shoreline
 * establishes the seaward direction only. TunnelFade.swift uses the same reference points and ease.
 */
export const BART_STRETCH = {
  market: { lat: 37.794874, lon: -122.394048 },
  shore: { lat: 37.795982, lon: -122.391441 },
} as const;
export const STRETCH_EASE_METRES = 8;

/** A band body's middle line in map px, and whose it is. */
export interface BandBody {
  level: "bart" | "metro";
  pts: { x: number; y: number }[];
}

/**
 * The middle of the band body an underground shape draws (TunnelBand), in metres: BART's body is 0 to
 * 6 m left of its shape facing outbound, Metro's 6 to 12 m.
 */
export function bodyLine(line: Line, shape: Pick<Shape, "level" | "direction">): EN[] {
  const sign = shape.direction === "outbound" ? 1 : -1; // offsets are to the left facing outbound
  return offsetLine(line, sign * ((shape.level === "bart" ? 0 : BAND_METRES) + BAND_METRES / 2));
}

/** bodyLine for each underground shape, in map px. */
export function bandBodies(shapes: Shape[], m: MapManifest): BandBody[] {
  return shapes
    .filter((s) => s.level !== "street" && s.points.length >= 2)
    .map((s) => ({ level: s.level as "bart" | "metro", pts: bodyLine(shapeLine(m, s), s).map((p) => enToPx(m, p)) }));
}

/**
 * Fades BART's band along BART_STRETCH in `strength` (bandStrength's grid, `cellPx` map px a cell), in
 * place, to OVER_BUILDINGS, never raising a cell. The cells changed are those within half a band and
 * two cells of a BART body, and more than half a band and a cell from every Metro body, so no cell
 * under Muni's band changes (the smoothed image can lend its outer edge a few levels of 255). Along the run, a cell's place is its distance from `market` towards `shore`
 * (map px), eased linearly over STRETCH_EASE_METRES centred on Market.
 */
export function fadeBartStretch(
  strength: Uint8Array,
  outW: number,
  outH: number,
  cellPx: number,
  bodies: BandBody[],
  market: { x: number; y: number },
  shore: { x: number; y: number },
  pxPerMetre: number,
): void {
  const dx = shore.x - market.x;
  const dy = shore.y - market.y;
  const len = Math.hypot(dx, dy);
  if (len < 1 || outW <= 0 || outH <= 0 || cellPx <= 0 || pxPerMetre <= 0) return;
  const ux = dx / len;
  const uy = dy / len;
  const half = (BAND_METRES / 2) * pxPerMetre;
  const ease = STRETCH_EASE_METRES * pxPerMetre;
  const reach = half + 2 * cellPx;
  const clear = half + cellPx;
  // Bound the work by the BART segments on the bay side of Market. A tube segment can
  // continue far beyond the visible map, and its endpoint can lie off the Market–shore axis.
  const along = (p: { x: number; y: number }) => (p.x - market.x) * ux + (p.y - market.y) * uy;
  const pad = reach + ease / 2;
  const grid = { x0: -reach, y0: -reach, x1: outW * cellPx + reach, y1: outH * cellPx + reach };
  let x0 = grid.x1, y0 = grid.y1, x1 = grid.x0, y1 = grid.y0;
  const bart: number[] = []; // x0, y0, x1, y1 per segment
  for (const b of bodies) {
    if (b.level !== "bart") continue;
    for (let i = 1; i < b.pts.length; i++) {
      const p = b.pts[i - 1]!;
      const q = b.pts[i]!;
      if (Math.max(along(p), along(q)) < -pad) continue;
      const clipped = clipSegment(p, q, grid);
      if (!clipped) continue;
      bart.push(p.x, p.y, q.x, q.y);
      for (const t of clipped) {
        const x = p.x + t * (q.x - p.x);
        const y = p.y + t * (q.y - p.y);
        x0 = Math.min(x0, x - reach);
        y0 = Math.min(y0, y - reach);
        x1 = Math.max(x1, x + reach);
        y1 = Math.max(y1, y + reach);
      }
    }
  }
  if (!bart.length) return;
  const metro: number[] = [];
  for (const b of bodies) {
    if (b.level !== "metro") continue;
    for (let i = 1; i < b.pts.length; i++) {
      const p = b.pts[i - 1]!;
      const q = b.pts[i]!;
      if (Math.max(p.x, q.x) < x0 - clear || Math.min(p.x, q.x) > x1 + clear ||
          Math.max(p.y, q.y) < y0 - clear || Math.min(p.y, q.y) > y1 + clear) continue;
      metro.push(p.x, p.y, q.x, q.y);
    }
  }
  const within = (segs: number[], x: number, y: number, r: number): boolean => {
    for (let k = 0; k < segs.length; k += 4) {
      const ax = segs[k]!;
      const ay = segs[k + 1]!;
      const sx = segs[k + 2]! - ax;
      const sy = segs[k + 3]! - ay;
      const l2 = sx * sx + sy * sy;
      const f = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * sx + (y - ay) * sy) / l2)) : 0;
      if (Math.hypot(x - ax - f * sx, y - ay - f * sy) <= r) return true;
    }
    return false;
  };
  const keep = 255 - OVER_BUILDINGS;
  for (let j = Math.max(0, Math.floor(y0 / cellPx)); j < Math.min(outH, Math.ceil(y1 / cellPx)); j++) {
    for (let i = Math.max(0, Math.floor(x0 / cellPx)); i < Math.min(outW, Math.ceil(x1 / cellPx)); i++) {
      const x = (i + 0.5) * cellPx;
      const y = (j + 0.5) * cellPx;
      const u = (x - market.x) * ux + (y - market.y) * uy;
      const t = Math.max(0, Math.min(1, 0.5 - u / ease));
      if (t >= 1) continue;
      if (!within(bart, x, y, reach) || within(metro, x, y, clear)) continue;
      const v = OVER_BUILDINGS + Math.round(keep * t);
      const k = j * outW + i;
      if (v < strength[k]!) strength[k] = v;
    }
  }
}
