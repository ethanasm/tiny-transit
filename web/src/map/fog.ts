import type { MapManifest } from "@tms/shared";
import { type Drawn, drawnArea } from "./extent";
import type { Camera } from "./view";

/**
 * Where the art ends, the view dissolves into slowly drifting fog instead of a hard edge. The art's
 * end is the outline of its drawn part (lidar/extent.json), not the image's box: the undrawn corners
 * inside the box are fog too, with the same soft edge.
 *
 * The band is measured in CSS px from the art's edge on screen, so it is the same on a phone at any
 * zoom and on a desktop window, whatever size the art is. Positive distances are inside the art.
 */
export const FOG = {
  /** How far past the art the camera may show, in CSS px. All of it is opaque fog. */
  outer: 36,
  /** Inside the edge, the fog stays fully opaque this far, so the art's ragged rim never shows. */
  solid: 6,
  /** Where the even fog has cleared. Past this only the drifting wisps remain. */
  solidReach: 68,
  /** Where the wisps have cleared too: the art is untouched from here in. */
  inner: 104,
  /** Fog buffer resolution per CSS px. The fog is soft, so half resolution looks the same. */
  res: 0.5,
  /** CSS px between the points where the distance to the art's outline is worked out. */
  cell: 12,
  /**
   * Zoomed far out, the band's CSS px would reach a long way into the art: a narrow piece, such as
   * the waterfront strip at Brannan, would vanish under the fog. So on the ground the even fog
   * clears within `evenMetres` of the edge and the wisps within `wispMetres`; there the band
   * narrows on screen instead. The wisps reach further, so the edge still breaks up into cloud.
   */
  evenMetres: 30,
  wispMetres: 80,
} as const;

/** Fog colour (the even fill) and the light and shadow of the billows, as RGB. */
const BASE: Rgb = [234, 238, 243];
const LIT: Rgb = [255, 255, 255];
const SHADE: Rgb = [206, 214, 226];

type Rgb = [number, number, number];

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Smootherstep from 1 at `a` to 0 at `b`. */
function fall(d: number, a: number, b: number): number {
  if (d <= a) return 1;
  if (d >= b) return 0;
  const t = (d - a) / (b - a);
  return 1 - t * t * t * (t * (t * 6 - 15) + 10);
}

/** Opacity of the even fog at `d` CSS px inside the art edge (negative: outside the art). */
export function edgeAlpha(d: number): number {
  return fall(d, FOG.solid, FOG.solidReach);
}

/** How much of the drifting cloud texture shows at `d` CSS px inside the art edge. */
export function cloudAlpha(d: number): number {
  return fall(d, FOG.solid, FOG.inner);
}

/** How far inside the drawn part each point of a grid over the screen is, in CSS px (stretched where the wisps are held to FOG.wispMetres). */
export interface FogGrid {
  /** Points across and down. Point (i, j) is at (i * cell, j * cell) CSS px. */
  cols: number;
  rows: number;
  cell: number;
  /** Row by row; positive inside the art, negative outside, held within +-2 * FOG.inner. */
  depth: Float32Array;
  /** The even fog reads depth times this (1 or more), so it clears within FOG.evenMetres. */
  even: number;
  /** The part of the screen with any fog on it, or null when there is none. */
  box: Rect | null;
}

/**
 * The distance to the art's outline over a grid covering a w x h screen, for a camera that puts map
 * point (x, y) at screen (x * scale + ox, y * scale + oy). With the map's px per metre, the band is
 * held to FOG.evenMetres and FOG.wispMetres on the ground (see there). Only outline pieces near the screen are
 * measured: further than FOG.inner the fog no longer changes, so a point with none near is just
 * "deep inside" or "far outside".
 */
export function fogGrid(d: Drawn, view: { scale: number; ox: number; oy: number }, w: number, h: number, cell: number = FOG.cell, pxPerMetre = 0): FogGrid {
  const cols = Math.ceil(w / cell) + 1;
  const rows = Math.ceil(h / cell) + 1;
  const depth = new Float32Array(cols * rows);
  const s = view.scale;
  // CSS px of depth per CSS px on screen: more than 1 where the band would reach past its metres.
  const held = (px: number, metres: number) => (pxPerMetre > 0 ? Math.max(1, px / (metres * pxPerMetre * s)) : 1);
  const k = held(FOG.inner, FOG.wispMetres);
  const even = held(FOG.solidReach, FOG.evenMetres) / k;
  const cap = 2 * FOG.inner;
  const reach = cap / s / k;
  const v = { x0: -view.ox / s - reach, y0: -view.oy / s - reach, x1: (w - view.ox) / s + reach, y1: (h - view.oy) / s + reach };
  const edges = d.edges.filter((e) => e.x1 >= v.x0 && e.x0 <= v.x1 && e.y1 >= v.y0 && e.y0 <= v.y1);
  const rects = d.rects.filter((r) => r.x1 >= v.x0 && r.x0 <= v.x1 && r.y1 >= v.y0 && r.y0 <= v.y1);
  // The Broadway extension has a square end beside Pier 7. At overview zoom, let the cloud
  // bank round its tip and roll a little farther into the inside corner. Only this outline
  // gets the taper. The camera, vehicle tracks and close-up view keep the full rectangle.
  const taper = fall(s, 0.24, 0.75);
  const spur = taper > 0 && d.edges.find((e) => e.x0 === 12900 && e.x1 === 14332 && e.y0 === 23428 && e.y1 === e.y0);
  let bx0 = Infinity;
  let by0 = Infinity;
  let bx1 = -Infinity;
  let by1 = -Infinity;
  for (let j = 0; j < rows; j++) {
    const y = (j * cell - view.oy) / s;
    for (let i = 0; i < cols; i++) {
      const x = (i * cell - view.ox) / s;
      let best = reach;
      for (const e of edges) {
        const dx = x - Math.max(e.x0, Math.min(e.x1, x));
        const dy = y - Math.max(e.y0, Math.min(e.y1, y));
        if (Math.abs(dx) < best && Math.abs(dy) < best) best = Math.min(best, Math.hypot(dx, dy));
      }
      const inside = rects.some((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1);
      if (spur && inside && x > spur.x0 - 1350 && y > spur.y0 - 1450) {
        // Smooth union of the inset inland edge and an ellipse along the F tracks.
        // Take the lesser depth so the clouds can never reveal undrawn ground.
        const stem = spur.x0 - x - 375 * fall(Math.abs(y - spur.y0), 0, 1450);
        // Keep the 200 px strip through both Broadway stops at its original depth.
        const tip = 1532 * (1 - Math.hypot(Math.max(0, x - 12800) / 1532, Math.max(0, Math.abs(y - 24282) - 100) / 570));
        const blend = Math.max(0, 1 - Math.abs(stem - tip) / 1100);
        best += taper * Math.min(0, Math.max(stem, tip) + 275 * blend * blend - best);
      }
      const dep = Math.min(cap, best * s * k) * (inside ? 1 : -1);
      depth[j * cols + i] = dep;
      if (dep < FOG.inner) {
        bx0 = Math.min(bx0, i);
        by0 = Math.min(by0, j);
        bx1 = Math.max(bx1, i);
        by1 = Math.max(by1, j);
      }
    }
  }
  // A point with fog spreads it half a cell either way once the grid is smoothed up to the screen.
  const box = bx1 < 0 ? null : { x0: Math.max(0, (bx0 - 1) * cell), y0: Math.max(0, (by0 - 1) * cell), x1: Math.min(w, (bx1 + 1) * cell), y1: Math.min(h, (by1 + 1) * cell) };
  return { cols, rows, cell, depth, even, box };
}

// ---------- the cloud texture, made once ----------

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Value noise that repeats every `cells` cells, sampled in cell units. */
export function valueNoise(cells: number, rand: () => number): (x: number, y: number) => number {
  const grid = new Float32Array(cells * cells);
  for (let i = 0; i < grid.length; i++) grid[i] = rand();
  const at = (i: number, j: number) => grid[(((j % cells) + cells) % cells) * cells + (((i % cells) + cells) % cells)]!;
  return (x, y) => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    const fx = x - i;
    const fy = y - j;
    const u = fx * fx * (3 - 2 * fx);
    const v = fy * fy * (3 - 2 * fy);
    const a = at(i, j) + (at(i + 1, j) - at(i, j)) * u;
    const b = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * u;
    return a + (b - a) * v;
  };
}

/**
 * A seamless square of soft cloud as RGBA: alpha is the cloud's density, colour its light and
 * shade (lit from the top left). Fractal value noise, warped by itself so it reads as fog, not grain.
 */
export function cloudTexture(size: number, seed = 7): Uint8ClampedArray<ArrayBuffer> {
  const rand = rng(seed);
  const octaves = [3, 6, 12, 24, 48].map((cells) => ({ cells, n: valueNoise(cells, rand) }));
  const fbm = (u: number, v: number, skip = 0, upTo = octaves.length) => {
    let sum = 0;
    let amp = 1;
    let norm = 0;
    for (let k = skip; k < upTo; k++) {
      const o = octaves[k]!;
      sum += o.n(u * o.cells, v * o.cells) * amp;
      norm += amp;
      amp *= 0.5;
    }
    return sum / norm;
  };
  // Density over one tile, with u and v in [0, 1). A periodic warp keeps it seamless.
  const density = new Float32Array(size * size);
  const broad = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const wu = fbm(u + 0.37, v + 0.11, 1) - 0.5;
      const wv = fbm(u + 0.71, v + 0.53, 1) - 0.5;
      density[y * size + x] = fbm(u + wu * 0.3, v + wv * 0.3);
      // The billows' light and shade come from the broad shapes only, so the fog reads soft, not crumpled.
      broad[y * size + x] = fbm(u + wu * 0.3, v + wv * 0.3, 0, 3);
    }
  }
  const out = new Uint8ClampedArray(size * size * 4);
  const b = (x: number, y: number) => broad[(((y % size) + size) % size) * size + (((x % size) + size) % size)]!;
  const k = Math.max(1, Math.round(size / 40));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const here = density[y * size + x]!;
      const a = Math.min(1, Math.max(0, (here - 0.38) / 0.28));
      const alpha = a * a * (3 - 2 * a);
      // Facing the light where the density falls away towards the top left.
      const s = Math.min(1, Math.max(0, 0.55 + (b(x, y) - b(x - k, y - k)) * 5));
      const i = (y * size + x) * 4;
      for (let c = 0; c < 3; c++) out[i + c] = s < 0.5 ? SHADE[c]! + (BASE[c]! - SHADE[c]!) * s * 2 : BASE[c]! + (LIT[c]! - BASE[c]!) * (s - 0.5) * 2;
      out[i + 3] = alpha * 255;
    }
  }
  return out;
}

// ---------- drawing ----------

interface Layer {
  /** One texture tile across, in metres on the ground. */
  metres: number;
  /** Drift in metres per second. */
  drift: { x: number; y: number };
  /** Moves this much faster than the ground when the map pans, as if a little higher up. */
  parallax: number;
  alpha: number;
}

const LAYERS: Layer[] = [
  { metres: 170, drift: { x: 0.9, y: 0.25 }, parallax: 1, alpha: 1 },
  { metres: 95, drift: { x: -0.55, y: 0.4 }, parallax: 1.12, alpha: 0.7 },
];

const TEXTURE = 256;
/** On-screen size range of the first layer's tile, in CSS px; the second scales with it. */
const TILE_CSS = { min: 320, max: 720 };

/**
 * Draws the fog over everything else on the map canvas: tiles, vehicles and labels near the edge
 * fade into it. It works on a half-resolution buffer covering only the fogged part of the screen,
 * and skips the frame entirely when no edge is near. No noise is made per frame: the texture is made
 * once and two copies drift over each other.
 */
export class EdgeFog {
  night = false;
  private buf: HTMLCanvasElement | null = null;
  private bctx!: CanvasRenderingContext2D;
  private pattern!: CanvasPattern;
  /** The even fog and the cloud's reach over the grid, one pixel a grid point, redrawn when the view moves. */
  private fogPx!: HTMLCanvasElement;
  private reachPx!: HTMLCanvasElement;
  private gridKey = "";
  private grid: FogGrid | null = null;
  private t = 0;
  private last = -1;
  private readonly still: MediaQueryList | null;

  constructor(
    private readonly m: MapManifest,
    /** The drawn part of the map. Default: the whole image. */
    private readonly drawn: Drawn = drawnArea(null, m.width, m.height),
  ) {
    this.still = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  }

  draw(ctx: CanvasRenderingContext2D, cam: Camera, now = performance.now()): void {
    // With reduced motion the fog holds still; otherwise it drifts. Frame gaps (a hidden tab) don't jump it.
    if (this.last >= 0 && !this.still?.matches) this.t += Math.min(0.1, (now - this.last) / 1000);
    this.last = now;

    this.ensure(cam.width, cam.height);
    const grid = this.updateGrid(cam);
    const box = grid.box;
    if (!box) return;

    const r = FOG.res;
    // The box in whole buffer pixels, and the same box back in CSS px.
    const bx0 = Math.floor(box.x0 * r);
    const by0 = Math.floor(box.y0 * r);
    const bw = Math.min(this.buf!.width, Math.ceil(box.x1 * r)) - bx0;
    const bh = Math.min(this.buf!.height, Math.ceil(box.y1 * r)) - by0;
    if (bw <= 0 || bh <= 0) return;
    const css = { x0: bx0 / r, y0: by0 / r, x1: (bx0 + bw) / r, y1: (by0 + bh) / r };

    const g = this.bctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    g.clearRect(bx0, by0, bw, bh);
    g.save();
    g.beginPath();
    g.rect(bx0, by0, bw, bh);
    g.clip();

    // 1. Drifting cloud, two layers.
    for (const layer of LAYERS) this.drawLayer(layer, cam, css);
    // 2. Only near the art's outline: keep the cloud where the reach says.
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.imageSmoothingEnabled = true;
    g.globalCompositeOperation = "destination-in";
    this.stretch(g, this.reachPx, grid);
    // 3. Even fog under it, opaque past the art and fading out inside.
    g.globalCompositeOperation = "destination-over";
    this.stretch(g, this.fogPx, grid);
    if (this.night) {
      g.globalCompositeOperation = "source-atop";
      g.fillStyle = "rgba(52, 80, 128, 0.72)";
      g.fillRect(bx0, by0, bw, bh);
    }
    g.restore();
    g.globalCompositeOperation = "source-over";

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "medium";
    ctx.drawImage(this.buf!, bx0, by0, bw, bh, css.x0, css.y0, css.x1 - css.x0, css.y1 - css.y0);
    ctx.restore();
  }

  /** A grid picture over the whole buffer: pixel (i, j) centred on grid point (i, j), smoothed between. */
  private stretch(g: CanvasRenderingContext2D, px: HTMLCanvasElement, grid: FogGrid): void {
    const k = grid.cell * FOG.res;
    g.drawImage(px, 0, 0, grid.cols, grid.rows, -k / 2, -k / 2, grid.cols * k, grid.rows * k);
  }

  private ensure(w: number, h: number): void {
    const bw = Math.ceil(w * FOG.res);
    const bh = Math.ceil(h * FOG.res);
    if (this.buf && this.buf.width === bw && this.buf.height === bh) return;
    if (!this.buf) {
      this.buf = document.createElement("canvas");
      this.bctx = this.buf.getContext("2d")!;
      this.fogPx = document.createElement("canvas");
      this.reachPx = document.createElement("canvas");
      const tex = document.createElement("canvas");
      tex.width = tex.height = TEXTURE;
      tex.getContext("2d")!.putImageData(new ImageData(cloudTexture(TEXTURE), TEXTURE, TEXTURE), 0, 0);
      this.pattern = this.bctx.createPattern(tex, "repeat")!;
    }
    this.buf.width = bw;
    this.buf.height = bh;
    this.gridKey = "";
  }

  /** The distance grid and its two pictures depend only on where the art is on screen. */
  private updateGrid(cam: Camera): FogGrid {
    const key = `${this.night},${cam.scale.toFixed(5)},${cam.ox.toFixed(1)},${cam.oy.toFixed(1)},${cam.width},${cam.height}`;
    if (key === this.gridKey && this.grid) return this.grid;
    this.gridKey = key;
    const grid = fogGrid(this.drawn, cam, cam.width, cam.height, FOG.cell, this.m.pxPerMetre);
    this.grid = grid;
    if (!grid.box) return grid;
    for (const px of [this.fogPx, this.reachPx]) {
      if (px.width !== grid.cols || px.height !== grid.rows) {
        px.width = grid.cols;
        px.height = grid.rows;
      }
    }
    const base = this.night ? [40, 60, 96] as const : BASE;
    const fog = new ImageData(grid.cols, grid.rows);
    const reach = new ImageData(grid.cols, grid.rows);
    for (let k = 0; k < grid.depth.length; k++) {
      const d = grid.depth[k]!;
      const i = k * 4;
      fog.data[i] = base[0];
      fog.data[i + 1] = base[1];
      fog.data[i + 2] = base[2];
      fog.data[i + 3] = Math.round(edgeAlpha(d * grid.even) * 255);
      reach.data[i] = reach.data[i + 1] = reach.data[i + 2] = 255;
      reach.data[i + 3] = Math.round(cloudAlpha(d) * 255);
    }
    this.fogPx.getContext("2d")!.putImageData(fog, 0, 0);
    this.reachPx.getContext("2d")!.putImageData(reach, 0, 0);
    return grid;
  }

  /** One drifting copy of the cloud texture over the box (CSS px), anchored to the ground. */
  private drawLayer(layer: Layer, cam: Camera, box: Rect, alpha = layer.alpha): void {
    const g = this.bctx;
    const ppm = this.m.pxPerMetre || 1;
    // CSS px per texel. Tied to the ground, but held within a size band on screen: zoomed far in the
    // billows would swell into a plain gradient, zoomed far out shrink into grain.
    const tile = Math.min(TILE_CSS.max, Math.max(TILE_CSS.min, LAYERS[0]!.metres * ppm * cam.scale)) * (layer.metres / LAYERS[0]!.metres);
    const k = tile / TEXTURE;
    const centre = cam.toScreen({ x: this.m.width / 2, y: this.m.height / 2 });
    const mid = { x: cam.width / 2, y: cam.height / 2 };
    const period = TEXTURE * k;
    const wrap = (v: number) => ((v % period) + period) % period;
    const ox = wrap(mid.x + (centre.x - mid.x) * layer.parallax + layer.drift.x * this.t * (tile / layer.metres));
    const oy = wrap(mid.y + (centre.y - mid.y) * layer.parallax + layer.drift.y * this.t * (tile / layer.metres));
    const r = FOG.res;
    g.setTransform(r * k, 0, 0, r * k, r * ox, r * oy);
    g.globalAlpha = alpha;
    g.fillStyle = this.pattern;
    g.fillRect((box.x0 - ox) / k, (box.y0 - oy) / k, (box.x1 - box.x0) / k, (box.y1 - box.y0) / k);
  }
}
