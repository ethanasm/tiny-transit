import type { MapManifest } from "@tms/shared";
import { rng, valueNoise } from "./fog";
import type { Camera } from "./view";

/**
 * Moving water on the bay: slow swells of light and shade, and wavelets (the short strokes an
 * illustrated map draws on water) that roll towards the shore, appearing and fading as they go. It is drawn over the map tiles wherever the
 * art's water mask says water, and under vehicles, labels and the edge fog.
 *
 * The mask comes with the art, by convention next to the tiles: map/water.json names an 8-bit grey
 * image at a fraction of the map's size (`scale` map px per mask px), 255 = open water, 0 = land,
 * with soft values at the shore that the layer fades out over. No file, no water.
 *
 * Nothing is computed per pixel per frame: three small textures are made once and drift over each
 * other on a buffer that covers only the water on screen. With no water on screen a
 * frame costs a loop over the mask's tiles; with reduced motion the picture holds still.
 */
export const WATER = {
  /** Buffer resolution: this share of the screen's device pixels, held between 1 and 2 per CSS px. Enough for the wavelets' thin strokes. */
  share: 2 / 3,
  /** The mask is cut into squares of this many mask px; only squares with water in them are kept. */
  tile: 256,
  /** Size in px of the soft textures (swell, fade) and of the wavelets. On a phone a wavelet square is drawn at about half this size to twice it; larger textures would alias when drawn small. */
  texture: 256,
  marks: 256,
} as const;

export interface WaterMeta {
  /** Path of the mask image, relative to the page's base URL. */
  path: string;
  /** Map px per mask px. */
  scale: number;
  /** Where to restore the flat bay colour underneath the translucent waves, in map px. */
  flatWater?: [number, number, number, number];
}

/** The fields the layer needs from map/water.json, or null when it is not a water mask description. */
export function parseWaterMeta(json: unknown): WaterMeta | null {
  const j = json as { path?: unknown; scale?: unknown; flatWater?: unknown } | null;
  if (!j || typeof j.path !== "string" || !j.path || typeof j.scale !== "number" || !(j.scale > 0)) return null;
  const meta: WaterMeta = { path: j.path, scale: j.scale };
  const box = j.flatWater;
  if (Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) && box[0] >= 0 && box[1] >= 0 && box[2] > box[0] && box[3] > box[1]) {
    meta.flatWater = [box[0], box[1], box[2], box[3]];
  }
  return meta;
}

export interface Cell {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A w x h image cut into squares of `size`, the last column and row cut short. */
export function cellGrid(w: number, h: number, size: number): Cell[] {
  const out: Cell[] = [];
  for (let y = 0; y < h; y += size) for (let x = 0; x < w; x += size) out.push({ x, y, w: Math.min(size, w - x), h: Math.min(size, h - y) });
  return out;
}

/**
 * Turns grey mask pixels (RGBA as a canvas reads them) into a white image whose alpha is the grey
 * value, in place. Returns whether any of it is water.
 */
export function greyToAlpha(rgba: Uint8ClampedArray): boolean {
  let any = false;
  for (let i = 0; i < rgba.length; i += 4) {
    const v = rgba[i]!;
    if (v) any = true;
    rgba[i] = rgba[i + 1] = rgba[i + 2] = 255;
    rgba[i + 3] = v;
  }
  return any;
}

// ---------- the textures, made once ----------

type Rgb = [number, number, number];
/** Light on the water and the shade between swells. */
const LIT: Rgb = [214, 242, 248];
const SHADE: Rgb = [14, 58, 92];
const WASH = "rgba(38, 122, 158, 0.06)";

const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function fbmOf(cells: number[], rand: () => number): (u: number, v: number, sy?: number) => number {
  const octaves = cells.map((c) => ({ c, n: valueNoise(c, rand) }));
  return (u, v, sy = 1) => {
    let sum = 0;
    let amp = 1;
    let norm = 0;
    for (const o of octaves) {
      sum += o.n(u * o.c, v * o.c * sy) * amp;
      norm += amp;
      amp *= 0.5;
    }
    return sum / norm;
  };
}

/**
 * A seamless square of slow swell as RGBA: long bands of light where the surface rises and shade
 * where it falls, clear in between, so it shifts the tone of whatever water the art has painted
 * underneath rather than replacing it.
 */
export function swellTexture(size: number, seed = 11): Uint8ClampedArray<ArrayBuffer> {
  const fbm = fbmOf([2, 4, 8], rng(seed));
  const out = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      // Four times as long across as up and down: swells lie along the shore.
      const d = fbm(u + (fbm(u + 0.31, v + 0.67) - 0.5) * 0.2, v, 4) * 2 - 1;
      const c = d > 0 ? LIT : SHADE;
      const i = (y * size + x) * 4;
      out[i] = c[0];
      out[i + 1] = c[1];
      out[i + 2] = c[2];
      out[i + 3] = smooth(0.1, 0.7, Math.abs(d) * 2.4) * (d > 0 ? 105 : 80);
    }
  }
  return out;
}

/**
 * A seamless square of wavelets as RGBA: short, shallow, soft-ended white strokes, each a little
 * arc or a tilde, scattered evenly, alpha is the stroke. The marks an illustrated map draws on water.
 */
export function waveletTexture(size: number, count = 42, seed = 23): Uint8ClampedArray<ArrayBuffer> {
  const rand = rng(seed);
  const out = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < out.length; i += 4) out[i] = out[i + 1] = out[i + 2] = 255;
  const unit = size / 512; // sizes below are for a 512 px square
  // Spread them on a jittered grid so no two strokes sit on top of each other and none bunch up.
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  for (let n = 0; n < count; n++) {
    const cx = (((n % cols) + 0.2 + rand() * 0.6) / cols) * size;
    const cy = ((Math.floor(n / cols) + 0.2 + rand() * 0.6) / rows) * size;
    const half = (24 + rand() * 18) * unit;
    const rise = (6 + rand() * 4) * unit;
    const thick = (3 + rand() * 1.2) * unit;
    const tilde = rand() < 0.35;
    const strength = 0.65 + rand() * 0.35;
    const reach = Math.ceil(rise + thick + 1);
    for (let dx = -Math.ceil(half); dx <= Math.ceil(half); dx++) {
      const t = dx / half; // -1 to 1 along the stroke
      if (Math.abs(t) > 1) continue;
      const yc = tilde ? rise * Math.sin(t * Math.PI) : -rise * Math.cos((t * Math.PI) / 2);
      const taper = 1 - t * t; // the stroke thins out to its ends
      for (let dy = -reach; dy <= reach; dy++) {
        const d = Math.abs(dy - yc);
        const a = smooth(thick * (0.35 + 0.65 * taper), 0, d - 0.4) * Math.sqrt(taper) * strength;
        if (a <= 0) continue;
        const x = (((Math.round(cx) + dx) % size) + size) % size;
        const y = (((Math.round(cy) + dy) % size) + size) % size;
        const i = (y * size + x) * 4 + 3;
        out[i] = Math.max(out[i]!, a * 255);
      }
    }
  }
  return out;
}

/**
 * A seamless square of soft patches as RGBA, alpha only: where it is clear, wavelets under it don't
 * show. Drifting it across them makes them come and go.
 */
export function fadeTexture(size: number, seed = 41): Uint8ClampedArray<ArrayBuffer> {
  const fbm = fbmOf([3, 6, 12], rng(seed));
  const out = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      out[i] = out[i + 1] = out[i + 2] = 255;
      out[i + 3] = smooth(0.45, 0.66, fbm(x / size, y / size, 2)) * 255;
    }
  }
  return out;
}

// ---------- drawing ----------

interface Layer {
  /** One texture square across, in metres on the ground. */
  metres: number;
  /** Drift in metres per second; up the screen is towards the shore. */
  drift: { x: number; y: number };
  alpha: number;
}

/** Two swells crossing slowly. */
const SWELLS: Layer[] = [
  { metres: 190, drift: { x: 1.5, y: -0.8 }, alpha: 0.6 },
  { metres: 120, drift: { x: -1.0, y: -0.45 }, alpha: 0.45 },
];
/**
 * Two sets of wavelets rolling towards the shore at different speeds, each seen through its own
 * patchy fade that drifts the other way, so strokes appear, travel a little and fade out.
 */
const WAVELETS: { marks: Layer; fade: Layer }[] = [
  { marks: { metres: 84, drift: { x: 0.5, y: -1.7 }, alpha: 0.9 }, fade: { metres: 150, drift: { x: -1.3, y: 0.7 }, alpha: 1 } },
  { marks: { metres: 67, drift: { x: -0.8, y: -1.1 }, alpha: 0.55 }, fade: { metres: 115, drift: { x: 1.6, y: 0.4 }, alpha: 1 } },
];
/** On-screen size range of a 100 m texture square, in CSS px: no smaller than grain, no larger than a blur. */
const SQUARE_CSS = { min: 150, max: 560 };
/** The view looks down at an angle, so distances up the screen are shortened. */
const SQUASH = 0.72;

interface MaskTile extends Cell {
  canvas: HTMLCanvasElement;
}

/**
 * Keeps the water cheap where drawing it is not. On a canvas the GPU draws, a frame of water costs
 * a fraction of a millisecond of script; where the browser draws canvases in software it costs
 * many. After a run of slow frames the layer drops to a coarser buffer: softer water, same motion.
 * It never steps back up, so the picture does not flick between sizes.
 */
export const BUDGET = { ms: 6, frames: 12, steps: [1, 0.5, 0.25] };

export class Cost {
  level = 0;
  private slow = 0;

  /** Note how long a frame of water took. True when that drops the quality a step. */
  note(ms: number): boolean {
    this.slow = ms > BUDGET.ms ? this.slow + 1 : 0;
    if (this.slow < BUDGET.frames || this.level >= BUDGET.steps.length - 1) return false;
    this.slow = 0;
    this.level++;
    return true;
  }

  /** Buffer px per CSS px on a screen of this pixel ratio, at the current quality. */
  resolution(dpr: number): number {
    return Math.min(2, Math.max(1, dpr * WATER.share)) * BUDGET.steps[this.level]!;
  }
}

export class WaterLayer {
  night = false;
  private readonly cost = new Cost();
  private tiles: MaskTile[] = [];
  /** Map px per mask px. */
  private maskScale = 4;
  private flatWater: WaterMeta["flatWater"];
  private buf: HTMLCanvasElement | null = null;
  private bctx!: CanvasRenderingContext2D;
  private glint!: HTMLCanvasElement;
  private gctx!: CanvasRenderingContext2D;
  private mask!: HTMLCanvasElement;
  private mctx!: CanvasRenderingContext2D;
  private swell!: CanvasPattern;
  private marks!: CanvasPattern;
  private fade!: CanvasPattern;
  private maskKey = "";
  /** The camera, moment and box the buffer was last painted for. */
  private painted = "";
  /** Buffer px per CSS px. */
  private res = 1;
  private t = 0;
  private last = -1;
  private readonly still: MediaQueryList | null;

  constructor(private readonly m: MapManifest) {
    this.still = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  }

  /** True once a mask with water in it has loaded. */
  get ready(): boolean {
    return this.tiles.length > 0;
  }

  /**
   * Fetch the mask that map/water.json's text names, if the art ships one. Any failure leaves the
   * layer empty: it draws nothing.
   */
  async load(baseUrl: string, description: string | null): Promise<void> {
    try {
      const meta = description === null ? null : parseWaterMeta(JSON.parse(description));
      if (!meta) return;
      this.flatWater = meta.flatWater;
      const img = new Image();
      img.decoding = "async";
      img.src = `${baseUrl}${meta.path}`;
      await img.decode();
      this.maskScale = meta.scale;
      this.tiles = await cutMask(img);
    } catch {
      this.tiles = [];
    }
  }

  draw(ctx: CanvasRenderingContext2D, cam: Camera, dpr = 1, now = performance.now()): void {
    // Restore the open water as soon as the map is shown, even while the mask decodes.
    if (this.flatWater) {
      const [x0, y0, x1, y1] = this.flatWater;
      ctx.save();
      // Same base bay colour as the tiles, including their night multiply and lift.
      ctx.fillStyle = this.night ? "rgb(43, 81, 145)" : "rgb(118, 178, 204)";
      ctx.fillRect(x0 * cam.scale + cam.ox, y0 * cam.scale + cam.oy, (x1 - x0) * cam.scale, (y1 - y0) * cam.scale);
      ctx.restore();
    }
    if (!this.tiles.length) return;
    // With reduced motion the water holds still. Frame gaps (a hidden tab) don't jump it.
    if (this.last >= 0 && !this.still?.matches) this.t += Math.min(0.1, (now - this.last) / 1000);
    this.last = now;

    // The mask tiles on screen, and the box (CSS px) that holds them.
    const k = this.maskScale * cam.scale; // CSS px per mask px
    const seen: MaskTile[] = [];
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const t of this.tiles) {
      const a = { x: t.x * k + cam.ox, y: t.y * k + cam.oy };
      const b = { x: a.x + t.w * k, y: a.y + t.h * k };
      if (b.x <= 0 || b.y <= 0 || a.x >= cam.width || a.y >= cam.height) continue;
      seen.push(t);
      x0 = Math.min(x0, a.x);
      y0 = Math.min(y0, a.y);
      x1 = Math.max(x1, b.x);
      y1 = Math.max(y1, b.y);
    }
    if (!seen.length) return;
    const began = performance.now();
    this.ensure(cam.width, cam.height, this.cost.resolution(dpr));

    const r = this.res;
    // The box in whole buffer pixels, and the same box back in CSS px.
    const bx0 = Math.max(0, Math.floor(x0 * r));
    const by0 = Math.max(0, Math.floor(y0 * r));
    const bw = Math.min(this.buf!.width, Math.ceil(x1 * r)) - bx0;
    const bh = Math.min(this.buf!.height, Math.ceil(y1 * r)) - by0;
    if (bw <= 0 || bh <= 0) return;
    const css = { x0: bx0 / r, y0: by0 / r, x1: (bx0 + bw) / r, y1: (by0 + bh) / r };

    this.drawMask(seen, cam, k);
    // Same camera, same moment (reduced motion holds the water still): the buffer already has this picture.
    const picture = `${this.night}|${this.maskKey}|${this.t}|${r}|${bx0},${by0},${bw},${bh}`;
    if (picture !== this.painted) {
      this.painted = picture;
      this.compose(cam, css, bx0, by0, bw, bh);
    }

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "medium";
    ctx.drawImage(this.buf!, bx0, by0, bw, bh, css.x0, css.y0, css.x1 - css.x0, css.y1 - css.y0);
    ctx.restore();
    this.cost.note(performance.now() - began);
  }

  /** Paint the water for this moment into the buffer's box, cut to the mask. */
  private compose(cam: Camera, css: { x0: number; y0: number; x1: number; y1: number }, bx0: number, by0: number, bw: number, bh: number): void {
    // 1. Light and shade, over the whole box: a faint wash and two swells.
    const g = this.bctx;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    g.clearRect(bx0, by0, bw, bh);
    g.fillStyle = this.night ? "rgba(6, 38, 76, 0.57)" : WASH;
    g.fillRect(bx0, by0, bw, bh);
    for (const layer of SWELLS) this.fill(g, this.swell, layer, cam, css);

    // 2. Wavelets: each set is drawn on its own, thinned by its drifting fade, then laid over the swells.
    const h = this.gctx;
    for (const set of WAVELETS) {
      h.setTransform(1, 0, 0, 1, 0, 0);
      h.globalCompositeOperation = "source-over";
      h.clearRect(bx0, by0, bw, bh);
      this.fill(h, this.marks, { ...set.marks, alpha: 1 }, cam, css);
      h.globalCompositeOperation = "destination-in";
      this.fill(h, this.fade, set.fade, cam, css);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = set.marks.alpha;
      g.drawImage(this.glint, bx0, by0, bw, bh, bx0, by0, bw, bh);
    }

    if (this.night) {
      g.globalAlpha = 0.36;
      g.fillStyle = "#092f55";
      g.fillRect(bx0, by0, bw, bh);
    }
    // 3. Keep it only on the water; the mask's soft shore fades it out.
    g.globalAlpha = 1;
    g.globalCompositeOperation = "destination-in";
    g.drawImage(this.mask, bx0, by0, bw, bh, bx0, by0, bw, bh);
    g.globalCompositeOperation = "source-over";
  }

  private ensure(w: number, h: number, res: number): void {
    const bw = Math.ceil(w * res);
    const bh = Math.ceil(h * res);
    if (this.buf && this.buf.width === bw && this.buf.height === bh && this.res === res) return;
    this.res = res;
    if (!this.buf) {
      const make = (): [HTMLCanvasElement, CanvasRenderingContext2D] => {
        const c = document.createElement("canvas");
        return [c, c.getContext("2d")!];
      };
      [this.buf, this.bctx] = make();
      [this.glint, this.gctx] = make();
      [this.mask, this.mctx] = make();
      const pattern = (data: Uint8ClampedArray<ArrayBuffer>, size: number): CanvasPattern => {
        const tex = document.createElement("canvas");
        tex.width = tex.height = size;
        tex.getContext("2d")!.putImageData(new ImageData(data, size, size), 0, 0);
        return this.bctx.createPattern(tex, "repeat")!;
      };
      this.swell = pattern(swellTexture(WATER.texture), WATER.texture);
      this.fade = pattern(fadeTexture(WATER.texture), WATER.texture);
      this.marks = pattern(waveletTexture(WATER.marks), WATER.marks);
    }
    for (const c of [this.buf, this.glint, this.mask]) {
      c.width = bw;
      c.height = bh;
    }
    this.maskKey = "";
    this.painted = "";
  }

  /** The mask on screen depends only on the camera: redraw it when that moves. */
  private drawMask(seen: MaskTile[], cam: Camera, k: number): void {
    const key = `${cam.ox.toFixed(2)},${cam.oy.toFixed(2)},${cam.scale.toFixed(5)},${cam.width},${cam.height}`;
    if (key === this.maskKey) return;
    this.maskKey = key;
    const g = this.mctx;
    const r = this.res;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.mask.width, this.mask.height);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "medium";
    g.setTransform(r * k, 0, 0, r * k, r * cam.ox, r * cam.oy);
    // Overdraw by half a buffer pixel so tile joins never leave a thin line of no water.
    const over = 0.5 / (r * k);
    for (const t of seen) g.drawImage(t.canvas, t.x, t.y, t.w + over, t.h + over);
  }

  /** One drifting copy of a texture over the box (CSS px), anchored to the ground. */
  private fill(g: CanvasRenderingContext2D, pattern: CanvasPattern, layer: Layer, cam: Camera, box: { x0: number; y0: number; x1: number; y1: number }): void {
    const texels = pattern === this.marks ? WATER.marks : WATER.texture;
    const ppm = this.m.pxPerMetre || 1;
    // CSS px across one texture square. Tied to the ground, but held within a size band on screen.
    const per100 = Math.min(SQUARE_CSS.max, Math.max(SQUARE_CSS.min, 100 * ppm * cam.scale));
    const square = (per100 * layer.metres) / 100;
    const kx = square / texels;
    const ky = kx * SQUASH;
    const cssPerMetre = per100 / 100;
    const wrap = (v: number, period: number) => ((v % period) + period) % period;
    const ox = wrap(cam.ox + layer.drift.x * this.t * cssPerMetre, square);
    const oy = wrap(cam.oy + layer.drift.y * this.t * cssPerMetre * SQUASH, square * SQUASH);
    const r = this.res;
    g.setTransform(r * kx, 0, 0, r * ky, r * ox, r * oy);
    g.globalAlpha = layer.alpha;
    g.fillStyle = pattern;
    g.fillRect((box.x0 - ox) / kx, (box.y0 - oy) / ky, (box.x1 - box.x0) / kx, (box.y1 - box.y0) / ky);
  }
}

/**
 * The mask image as alpha tiles, keeping only squares with water in them. It is read a square at a
 * time through one small canvas, so a mask as large as the whole map never has to fit in a canvas,
 * and the work is spread over several tasks.
 */
async function cutMask(img: HTMLImageElement): Promise<MaskTile[]> {
  const size = WATER.tile;
  const scratch = document.createElement("canvas");
  scratch.width = scratch.height = size;
  const sctx = scratch.getContext("2d", { willReadFrequently: true })!;
  const out: MaskTile[] = [];
  let n = 0;
  for (const cell of cellGrid(img.naturalWidth, img.naturalHeight, size)) {
    sctx.clearRect(0, 0, size, size);
    sctx.drawImage(img, cell.x, cell.y, cell.w, cell.h, 0, 0, cell.w, cell.h);
    const data = sctx.getImageData(0, 0, cell.w, cell.h);
    if (greyToAlpha(data.data)) {
      const canvas = document.createElement("canvas");
      canvas.width = cell.w;
      canvas.height = cell.h;
      canvas.getContext("2d")!.putImageData(data, 0, 0);
      out.push({ ...cell, canvas });
    }
    if (++n % 24 === 0) await new Promise((done) => setTimeout(done, 0));
  }
  return out;
}
