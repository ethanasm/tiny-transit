import type { MapManifest } from "@tms/shared";
import { EdgeFog, FOG } from "./fog";
import { TileLayer } from "./tiles";

export interface Pt {
  x: number;
  y: number;
}

/**
 * The view maths, with no DOM: screen = image * scale + offset, in CSS px.
 * The image always covers the screen up to `margin` CSS px past each edge, where the edge fog is
 * opaque. At the top that is the screen's own edge, so the map runs under the top bar rather than
 * stopping below it with a band of fog; at the bottom it is the sheet's top, which hides the rest.
 * Scale stays between "image and margins fill the screen" and 2 CSS px per image px.
 */
export class Camera {
  static readonly MAX_SCALE = 2;
  scale = 1;
  ox = 0;
  oy = 0;
  /** Screen strips covered by UI. `centreOn` centres in the space between them. */
  insets = { top: 0, bottom: 0 };

  constructor(
    readonly imgW: number,
    readonly imgH: number,
    public width: number,
    public height: number,
    /** How far past the image's edge the screen may show, in CSS px. */
    readonly margin = 0,
  ) {
    this.scale = this.minScale;
    this.clamp();
  }

  get minScale(): number {
    const m = 2 * this.margin;
    return Math.min(Camera.MAX_SCALE, Math.max((this.width - m) / this.imgW, (this.height - m) / this.imgH));
  }

  resize(width: number, height: number): void {
    const centre = this.toImage({ x: this.width / 2, y: this.height / 2 });
    this.width = width;
    this.height = height;
    this.scale = Math.min(Camera.MAX_SCALE, Math.max(this.minScale, this.scale));
    this.ox = width / 2 - centre.x * this.scale;
    this.oy = height / 2 - centre.y * this.scale;
    this.clamp();
  }

  toScreen(p: Pt): Pt {
    return { x: p.x * this.scale + this.ox, y: p.y * this.scale + this.oy };
  }

  toImage(s: Pt): Pt {
    return { x: (s.x - this.ox) / this.scale, y: (s.y - this.oy) / this.scale };
  }

  panBy(dx: number, dy: number): void {
    this.ox += dx;
    this.oy += dy;
    this.clamp();
  }

  zoomAt(factor: number, sx: number, sy: number): void {
    const anchor = this.toImage({ x: sx, y: sy });
    this.scale = Math.min(Camera.MAX_SCALE, Math.max(this.minScale, this.scale * factor));
    this.ox = sx - anchor.x * this.scale;
    this.oy = sy - anchor.y * this.scale;
    this.clamp();
  }

  /** Put an image point in the middle of the open part of the screen. */
  centreOn(p: Pt): void {
    const mid = this.openMiddle();
    this.ox = mid.x - p.x * this.scale;
    this.oy = mid.y - p.y * this.scale;
    this.clamp();
  }

  openMiddle(): Pt {
    return { x: this.width / 2, y: (this.insets.top + this.height - this.insets.bottom) / 2 };
  }

  private clamp(): void {
    const w = this.imgW * this.scale;
    const h = this.imgH * this.scale;
    const m = this.margin;
    const bottom = this.height - this.insets.bottom;
    this.ox = clampRange(this.ox, this.width - w - m, m);
    this.oy = clampRange(this.oy, bottom - h - m, m);
  }
}

function clampRange(v: number, lo: number, hi: number): number {
  if (lo > hi) return (lo + hi) / 2; // image narrower than the space: centre it
  return Math.min(hi, Math.max(lo, v));
}

export type DrawFn = (ctx: CanvasRenderingContext2D, view: MapView) => void;

/**
 * The map on a device-pixel-ratio canvas: one-finger pan, pinch zoom, wheel zoom.
 * Draw callbacks run every animation frame after the tiles, with the context in CSS px;
 * they place things with view.toScreen(). The edge fog goes over all of them.
 */
export class MapView {
  readonly camera: Camera;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly tiles: TileLayer;
  private readonly fog: EdgeFog;
  private draws: DrawFn[] = [];
  private pointers = new Map<number, Pt>();
  private dpr = 1;
  /** Called when the user moves the map by hand (drag, pinch or wheel). */
  onUserMove: (() => void) | null = null;
  /** Called on a tap that did not move the map, with the screen point. */
  onTap: ((p: Pt) => void) | null = null;
  private downAt: { p: Pt; t: number; moved: boolean } | null = null;

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly manifest: MapManifest,
  ) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas is not available");
    this.ctx = ctx;
    this.camera = new Camera(manifest.width, manifest.height, canvas.clientWidth || 390, canvas.clientHeight || 844, FOG.outer);
    this.tiles = new TileLayer(manifest);
    this.fog = new EdgeFog(manifest);
    this.fitCanvas();
    new ResizeObserver(() => this.fitCanvas()).observe(canvas);
    this.listen();
    const loop = () => {
      this.render();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  /** CSS px per image px. */
  get scale(): number {
    return this.camera.scale;
  }

  toScreen(p: Pt): Pt {
    return this.camera.toScreen(p);
  }

  toImage(p: Pt): Pt {
    return this.camera.toImage(p);
  }

  panBy(dx: number, dy: number): void {
    this.camera.panBy(dx, dy);
  }

  zoomAt(factor: number, sx: number, sy: number): void {
    this.camera.zoomAt(factor, sx, sy);
  }

  centreOn(p: Pt): void {
    this.camera.centreOn(p);
  }

  onFrame(draw: DrawFn): void {
    this.draws.push(draw);
  }

  private fitCanvas(): void {
    this.dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.camera.resize(w, h);
  }

  private render(): void {
    const { ctx } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = "#eaeef3"; // the fog colour, under everything
    ctx.fillRect(0, 0, this.camera.width, this.camera.height);
    this.tiles.draw(ctx, this.camera, this.dpr);
    for (const d of this.draws) d(ctx, this);
    this.fog.draw(ctx, this.camera);
  }

  private listen(): void {
    const c = this.canvas;
    c.style.touchAction = "none";
    c.addEventListener("pointerdown", (e) => {
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      this.downAt = this.pointers.size === 1 ? { p: { x: e.offsetX, y: e.offsetY }, t: performance.now(), moved: false } : null;
    });
    c.addEventListener("pointermove", (e) => {
      const prev = this.pointers.get(e.pointerId);
      if (!prev) return;
      const next = { x: e.offsetX, y: e.offsetY };
      if (this.pointers.size === 1) {
        if (this.downAt && Math.hypot(next.x - this.downAt.p.x, next.y - this.downAt.p.y) > 6) this.downAt.moved = true;
        if (!this.downAt || this.downAt.moved) {
          this.camera.panBy(next.x - prev.x, next.y - prev.y);
          this.onUserMove?.();
        }
      } else if (this.pointers.size === 2) {
        const other = [...this.pointers.entries()].find(([id]) => id !== e.pointerId)![1];
        const d0 = Math.hypot(prev.x - other.x, prev.y - other.y);
        const d1 = Math.hypot(next.x - other.x, next.y - other.y);
        const m0 = { x: (prev.x + other.x) / 2, y: (prev.y + other.y) / 2 };
        const m1 = { x: (next.x + other.x) / 2, y: (next.y + other.y) / 2 };
        if (d0 > 0) this.camera.zoomAt(d1 / d0, m0.x, m0.y);
        this.camera.panBy(m1.x - m0.x, m1.y - m0.y);
        this.onUserMove?.();
      }
      this.pointers.set(e.pointerId, next);
    });
    const up = (e: PointerEvent) => {
      if (this.downAt && !this.downAt.moved && this.pointers.size === 1 && performance.now() - this.downAt.t < 500) {
        this.onTap?.(this.downAt.p);
      }
      this.downAt = null;
      this.pointers.delete(e.pointerId);
    };
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 16 : 1;
        this.camera.zoomAt(Math.exp(-e.deltaY * unit * 0.0015), e.offsetX, e.offsetY);
        this.onUserMove?.();
      },
      { passive: false },
    );
  }
}
