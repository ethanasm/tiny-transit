import type { MapManifest } from "@tms/shared";
import type { Camera } from "./view";

/**
 * Where the art ends, the view dissolves into slowly drifting fog instead of a hard edge.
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

/**
 * The part of the screen that has any fog on it, or null when the art covers the screen with room
 * to spare. `art` is the art rectangle on screen; the box is clipped to the screen.
 */
export function fogBounds(art: Rect, w: number, h: number, inner: number = FOG.inner): Rect | null {
  const clear = { x0: art.x0 + inner, y0: art.y0 + inner, x1: art.x1 - inner, y1: art.y1 - inner };
  if (clear.x1 <= clear.x0 || clear.y1 <= clear.y0) return { x0: 0, y0: 0, x1: w, y1: h };
  const left = clear.x0 > 0;
  const right = clear.x1 < w;
  const top = clear.y0 > 0;
  const bottom = clear.y1 < h;
  if (!left && !right && !top && !bottom) return null;
  return {
    x0: top || bottom || left ? 0 : Math.max(0, clear.x1),
    x1: top || bottom || right ? w : Math.min(w, clear.x0),
    y0: left || right || top ? 0 : Math.max(0, clear.y1),
    y1: left || right || bottom ? h : Math.min(h, clear.y0),
  };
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

const rgba = (c: Rgb, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a.toFixed(3)})`;

/**
 * Draws the fog over everything else on the map canvas: tiles, vehicles and labels near the edge
 * fade into it. It works on a half-resolution buffer covering only the fogged part of the screen,
 * and skips the frame entirely when no edge is near. No noise is made per frame: the texture is made
 * once and two copies drift over each other.
 */
export class EdgeFog {
  private buf: HTMLCanvasElement | null = null;
  private bctx!: CanvasRenderingContext2D;
  private mask!: HTMLCanvasElement;
  private mctx!: CanvasRenderingContext2D;
  private pattern!: CanvasPattern;
  private maskKey = "";
  private t = 0;
  private last = -1;
  private readonly still: MediaQueryList | null;

  constructor(private readonly m: MapManifest) {
    this.still = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  }

  draw(ctx: CanvasRenderingContext2D, cam: Camera, now = performance.now()): void {
    // With reduced motion the fog holds still; otherwise it drifts. Frame gaps (a hidden tab) don't jump it.
    if (this.last >= 0 && !this.still?.matches) this.t += Math.min(0.1, (now - this.last) / 1000);
    this.last = now;

    const a = cam.toScreen({ x: 0, y: 0 });
    const b = cam.toScreen({ x: this.m.width, y: this.m.height });
    const art = { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
    const box = fogBounds(art, cam.width, cam.height);
    if (!box) return;
    this.ensure(cam.width, cam.height);

    const r = FOG.res;
    // The box in whole buffer pixels, and the same box back in CSS px.
    const bx0 = Math.floor(box.x0 * r);
    const by0 = Math.floor(box.y0 * r);
    const bw = Math.min(this.buf!.width, Math.ceil(box.x1 * r)) - bx0;
    const bh = Math.min(this.buf!.height, Math.ceil(box.y1 * r)) - by0;
    if (bw <= 0 || bh <= 0) return;
    const css = { x0: bx0 / r, y0: by0 / r, x1: (bx0 + bw) / r, y1: (by0 + bh) / r };

    this.drawMask(art, cam.width, cam.height);
    const g = this.bctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    g.clearRect(bx0, by0, bw, bh);

    // 1. Drifting cloud, two layers.
    for (const layer of LAYERS) this.drawLayer(layer, cam, css);
    // 2. Only near the edges: keep the cloud where the reach mask says.
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = "destination-in";
    g.drawImage(this.mask, bx0, by0, bw, bh, bx0, by0, bw, bh);
    // 3. Even fog under it, opaque past the art and fading out inside.
    g.globalCompositeOperation = "destination-over";
    g.setTransform(r, 0, 0, r, 0, 0);
    this.edgeGradients(g, art, cam.width, cam.height, edgeAlpha, FOG.solidReach, BASE);
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "medium";
    ctx.drawImage(this.buf!, bx0, by0, bw, bh, css.x0, css.y0, css.x1 - css.x0, css.y1 - css.y0);
    ctx.restore();
  }

  private ensure(w: number, h: number): void {
    const bw = Math.ceil(w * FOG.res);
    const bh = Math.ceil(h * FOG.res);
    if (this.buf && this.buf.width === bw && this.buf.height === bh) return;
    if (!this.buf) {
      this.buf = document.createElement("canvas");
      this.bctx = this.buf.getContext("2d")!;
      this.mask = document.createElement("canvas");
      this.mctx = this.mask.getContext("2d")!;
      const tex = document.createElement("canvas");
      tex.width = tex.height = TEXTURE;
      tex.getContext("2d")!.putImageData(new ImageData(cloudTexture(TEXTURE), TEXTURE, TEXTURE), 0, 0);
      this.pattern = this.bctx.createPattern(tex, "repeat")!;
    }
    this.buf.width = this.mask.width = bw;
    this.buf.height = this.mask.height = bh;
    this.maskKey = "";
  }

  /** The cloud reach mask depends only on where the art is on screen: redraw it when that moves. */
  private drawMask(art: Rect, w: number, h: number): void {
    const key = `${art.x0.toFixed(1)},${art.y0.toFixed(1)},${art.x1.toFixed(1)},${art.y1.toFixed(1)},${w},${h}`;
    if (key === this.maskKey) return;
    this.maskKey = key;
    const g = this.mctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.mask.width, this.mask.height);
    g.setTransform(FOG.res, 0, 0, FOG.res, 0, 0);
    this.edgeGradients(g, art, w, h, cloudAlpha, FOG.inner, [255, 255, 255]);
  }

  /**
   * One gradient per edge, each across the whole screen; outside the art the gradient's end colour
   * carries on, so the fog is opaque there. Where two edges meet, their fogs add up into a soft corner.
   */
  private edgeGradients(g: CanvasRenderingContext2D, art: Rect, w: number, h: number, alpha: (d: number) => number, reach: number, colour: Rgb): void {
    const edges: [number, number, number, number][] = [
      [art.x0, 0, art.x0 + reach, 0],
      [art.x1, 0, art.x1 - reach, 0],
      [0, art.y0, 0, art.y0 + reach],
      [0, art.y1, 0, art.y1 - reach],
    ];
    for (const [x0, y0, x1, y1] of edges) {
      // Skip an edge whose fog is all off screen.
      if ((x1 > x0 && x1 <= 0) || (x1 < x0 && x1 >= w) || (y1 > y0 && y1 <= 0) || (y1 < y0 && y1 >= h)) continue;
      const grad = g.createLinearGradient(x0, y0, x1, y1);
      const steps = 8;
      for (let i = 0; i <= steps; i++) grad.addColorStop(i / steps, rgba(colour, alpha((i / steps) * reach)));
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
    }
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
