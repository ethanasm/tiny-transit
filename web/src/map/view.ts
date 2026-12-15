import type { MapManifest } from "@tms/shared";
import { type Band, type Drawn, type Rect, bandsOf, drawnArea, drawnDepth, narrowestWidth, nearestDrawn, xLimits } from "./extent";
import { EdgeFog, FOG } from "./fog";
import { Fling, type Gliding, type Sample, glideFrame, releaseVelocity, trimSamples } from "./fling";
import type { MapArt } from "./style";
import { TileLayer } from "./tiles";
import { WaterLayer } from "./water";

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
 *
 * When the art is not the whole rectangle (see extent.ts), "the image" is the drawn part: its
 * narrowest band sets the smallest scale, and sideways the screen stays over the drawn width of
 * whatever stretch of the map it is showing.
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
    /** The drawn part of the image, top to bottom. Default: all of it. */
    readonly bands: Band[] = bandsOf(null, imgW, imgH),
    /** The drawn part as its rectangles: the middle of the open screen stays over them. */
    readonly drawn: Drawn = drawnArea(null, imgW, imgH),
  ) {
    this.scale = this.minScale;
    this.clamp();
  }

  get minScale(): number {
    const m = 2 * this.margin;
    const drawnH = this.bands[this.bands.length - 1]!.y1 - this.bands[0]!.y0;
    return Math.min(Camera.MAX_SCALE, Math.max((this.width - m) / narrowestWidth(this.bands), (this.height - m) / drawnH));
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
    const start = this.ox;
    // Keep some art above the centre when dragging into an inside corner. Otherwise
    // the stop at the end of the street can disappear behind the departures sheet.
    if (dy > 0 && this.bands.length > 1) {
      const mid = this.openMiddle();
      const probe = this.toImage({ x: mid.x, y: mid.y - (mid.y - this.insets.top) / 3 - dy });
      const edge = nearestDrawn(this.drawn, probe);
      dy = Math.max(0, dy - (edge.y - probe.y) * this.scale);
    }
    this.ox += dx;
    this.oy += dy;
    this.clamp(true, start);
  }

  zoomAt(factor: number, sx: number, sy: number): void {
    const anchor = this.toImage({ x: sx, y: sy });
    const scale = Math.min(Camera.MAX_SCALE, Math.max(this.minScale, this.scale * factor));
    if (scale === this.scale) return;
    this.scale = scale;
    this.ox = sx - anchor.x * this.scale;
    this.oy = sy - anchor.y * this.scale;
    this.clamp(true);
  }

  /** Put an image point in the middle of the open part of the screen. */
  centreOn(p: Pt): void {
    const mid = this.openMiddle();
    this.ox = mid.x - p.x * this.scale;
    this.oy = mid.y - p.y * this.scale;
    this.clamp();
  }

  /**
   * Put an image point as near the middle of the open part of the screen as the map's limits allow.
   * centreOn() settles up and down first and sideways after. On a T-shaped map that can leave the
   * point far off: how far the view goes sideways depends on which bands are on screen, so a view
   * a little higher or lower may reach much further across. This tries those too and keeps the
   * nearest, staying level with the point when nothing is nearer.
   * Meant for a point on or near the drawn area: the search looks as far up and down as the point
   * is off the middle, so a point far off the map costs a step for every two px of that.
   */
  centreNear(p: Pt): void {
    const mid = this.openMiddle();
    const s = this.scale;
    const level = mid.y - p.y * s;
    /** The view at `oy`, held to the limits: how far it leaves `p` from the middle. */
    const off = (oy: number) => {
      this.ox = mid.x - p.x * s;
      this.oy = oy;
      this.clamp();
      return Math.hypot(p.x * s + this.ox - mid.x, p.y * s + this.oy - mid.y);
    };
    let best = off(level);
    let bestOy = this.oy;
    const tryAt = (oy: number) => {
      const d = off(oy);
      if (d < best - 1e-6) {
        best = d;
        bestOy = this.oy;
      }
    };
    // A view more than `best` px higher or lower is already further off than the best so far.
    for (let k = NEAR_STEP; k < best; k += NEAR_STEP) {
      tryAt(level - k);
      tryAt(level + k);
    }
    // Close in on the low point either side of the best step. The distance is continuous almost
    // everywhere (the sideways limits are weighted by how much of each band is on screen), so the
    // answer mostly moves smoothly as the sheet changes height, where the steps alone would make the
    // map saw sideways: they are counted from `level`, which moves with the sheet. Where the middle
    // is held to the art it can step, where two pieces of art are about equally near.
    if (best > 1e-6) {
      let lo = bestOy - NEAR_STEP;
      let hi = bestOy + NEAR_STEP;
      for (let i = 0; i < 30; i++) {
        const a = lo + (hi - lo) / 3;
        const b = hi - (hi - lo) / 3;
        if (off(a) <= off(b)) hi = b;
        else lo = a;
      }
      tryAt((lo + hi) / 2);
    }
    off(bestOy);
  }

  openMiddle(): Pt {
    return { x: this.width / 2, y: (this.insets.top + this.height - this.insets.bottom) / 2 };
  }

  private clamp(gesture = false, startX?: number): void {
    // The view as the caller left it, before any limit: where the finger, the zoom or centreOn put it.
    const asked = this.toImage(this.openMiddle());
    const targetX = this.ox;
    this.clampToBands(gesture);
    // Where the map narrows, a vertical drag can move the weighted limit faster than the
    // pointer. Stop at the edge or slide along it instead of reversing the horizontal drag.
    if (startX !== undefined) this.ox = clampRange(this.ox, Math.min(startX, targetX), Math.max(startX, targetX));
    // A band reaches from its leftmost drawn rectangle to its rightmost, across any undrawn ground
    // between them, so on its own it lets the view sit on a screen of fog. The middle of the open
    // screen stays over the drawn part, and where the two limits disagree the art wins: beside a
    // detached piece such as 2nd & King's, the band limit pushes the view sideways off the piece
    // as the column comes on screen, and fog covers all undrawn ground anyway.
    const here = this.toImage(this.openMiddle());
    if (isDrawn(this.drawn, here)) return;
    // The band limit carried the middle off the art: take back only as much of that push as it takes
    // to stay on it, along the push. Otherwise the caller asked for a view off the art: take the art
    // nearest the limited view or the art nearest the asked one, whichever is the smaller correction
    // from where it starts. After a small drag off the edge that is the asked view, a drag's length
    // from the art, where the limited one can be pushed a screen away (at the corner of 2nd & King's
    // piece the art nearest it was the step 1300 px below); for a far point (centreOn a stop off the
    // art) it is the limited view, which keeps the band limit's choice of where to look.
    let to: Pt;
    if (startX !== undefined) to = nearestDrawn(this.drawn, here);
    else if (isDrawn(this.drawn, asked)) to = lastDrawnOnSegment(this.drawn, asked, here);
    else {
      const a = nearestDrawn(this.drawn, here);
      const b = nearestDrawn(this.drawn, asked);
      to = Math.hypot(b.x - asked.x, b.y - asked.y) < Math.hypot(a.x - here.x, a.y - here.y) ? b : a;
    }
    this.ox -= (to.x - here.x) * this.scale;
    this.oy -= (to.y - here.y) * this.scale;
  }

  private clampToBands(gesture: boolean): void {
    const s = this.scale;
    const m = this.margin;
    const bottom = this.height - this.insets.bottom;
    const top = this.bands[0]!.y0;
    const end = this.bands[this.bands.length - 1]!.y1;
    this.oy = clampRange(this.oy, bottom - end * s - m, m - top * s);
    // Sideways: the drawn width of the stretch now on screen, from the screen's top to the sheet.
    const x = xLimits(this.bands, -this.oy / s, (bottom - this.oy) / s);
    // A gesture in SoMa should reach its full width even with narrower Market visible above.
    // Automatic framing still uses the weighted limits to minimize empty space.
    let leftMargin = m;
    if (gesture) {
      const y = (this.openMiddle().y - this.oy) / s;
      for (const band of this.bands) {
        if (y < band.y0 || y > band.y1) continue;
        x.x0 = Math.min(x.x0, band.x0);
        x.x1 = Math.max(x.x1, band.x1);
        // At overview scale a whole station spacing can fit between the edge and
        // the middle. Leave room to select the outermost stop on a wide branch.
        if (band.x1 - band.x0 > 1.5 * narrowestWidth(this.bands)) leftMargin = Math.max(m, this.width * 0.25 * (2 - s / this.minScale));
      }
    }
    this.ox = clampRange(this.ox, this.width - x.x1 * s - m, leftMargin - x.x0 * s);
  }
}

function isDrawn(d: Drawn, p: Pt): boolean {
  return drawnDepth(d, p) >= 0;
}

/** The point nearest `to` on the segment from `from` (drawn) toward `to` (not) that is still drawn. */
function lastDrawnOnSegment(d: Drawn, from: Pt, to: Pt): Pt {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const t = (lo + hi) / 2;
    if (isDrawn(d, { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t })) lo = t;
    else hi = t;
  }
  return { x: from.x + (to.x - from.x) * lo, y: from.y + (to.y - from.y) * lo };
}

/** Screen px between the views centreNear() tries. */
const NEAR_STEP = 2;

function clampRange(v: number, lo: number, hi: number): number {
  if (lo > hi) return (lo + hi) / 2; // image narrower than the space: centre it
  return Math.min(hi, Math.max(lo, v));
}

export type DrawFn = (ctx: CanvasRenderingContext2D, view: MapView) => void;

/** The longest the map stays hidden waiting for its first art and data, in ms of drawn frames. After this it is shown with what there is. */
export const SHOW_BY_MS = 8000;

/**
 * The map on a device-pixel-ratio canvas. One finger drags it and a flick lets it glide; two fingers
 * pinch to zoom. A wheel or a two-finger trackpad scroll moves it (down the screen is along Market
 * towards the bay); a trackpad pinch, or the wheel with Ctrl or Cmd held, zooms.
 * Draw callbacks run every animation frame after the tiles and the water, with the context in CSS px;
 * they place things with view.toScreen(). The edge fog goes over all of them.
 */
export class MapView {
  readonly camera: Camera;
  private readonly ctx: CanvasRenderingContext2D;
  private tiles: TileLayer;
  private readonly fog: EdgeFog;
  private water: WaterLayer;
  restoringStyle = false;
  private draws: DrawFn[] = [];
  private samples: Sample[] = [];
  private fling: Gliding | null = null;
  private readonly still = matchMedia("(prefers-reduced-motion: reduce)");
  private pointers = new Map<number, Pt>();
  private dpr = 1;
  /**
   * False until the art for the view on screen has first arrived. Until then the canvas is hidden,
   * and the page's loading colour shows where the map will be: on a first visit the tiles can take
   * seconds, and vehicles, station names and the track band drawn over an empty map read as a
   * broken page. Once shown it stays shown; scrolling ahead of the tiles shows fog, as before.
   * Read only outside this class.
   */
  shown = false;
  /**
   * Set by the page while it is still laying itself out round its first data: the sheet takes its
   * height then and the map moves to suit. The map is not shown until this is cleared, so the first
   * map on screen is the view the page settles on.
   */
  settling = false;
  /** How long the map has been drawn hidden, in ms of frames (time in a background tab, where no frames are drawn, does not count), and when the last frame was. */
  private hiddenFor = 0;
  private lastFrame = -1;
  /** Called when the user moves the map by hand (drag, pinch or wheel); `zoomed` when that changed the zoom. */
  onUserMove: ((zoomed: boolean) => void) | null = null;
  /** Called on a tap that did not move the map, with the screen point. */
  onTap: ((p: Pt) => void) | null = null;
  private downAt: { p: Pt; t: number; moved: boolean; stopped: boolean } | null = null;

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly manifest: MapManifest,
    /** The drawn part of the map, when the art says (map/extent.json). */
    extent: Rect[] | null = null,
    /** The text of map/water.json, when the art ships a water mask. */
    water: string | null = null,
  ) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas is not available");
    this.ctx = ctx;
    const drawn = drawnArea(extent, manifest.width, manifest.height);
    this.camera = new Camera(manifest.width, manifest.height, canvas.clientWidth || 390, canvas.clientHeight || 844, FOG.outer, bandsOf(extent, manifest.width, manifest.height), drawn);
    this.tiles = new TileLayer(manifest);
    this.fog = new EdgeFog(manifest, drawn);
    this.water = new WaterLayer(manifest);
    void this.water.load(import.meta.env.BASE_URL, water);
    canvas.style.visibility = "hidden";
    this.fitCanvas();
    new ResizeObserver(() => this.fitCanvas()).observe(canvas);
    this.listen();
    const loop = () => {
      this.render();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  /** Keep drawing the current style while staging a replacement. Check coverage
   * against the live camera, including any pan or follow during the load. */
  async prepareArt(art: MapArt, signal: AbortSignal): Promise<() => void> {
    const tiles = new TileLayer(art.manifest, undefined, art.style);
    const water = new WaterLayer(art.manifest);
    await water.load(import.meta.env.BASE_URL, art.water);
    signal.throwIfAborted();
    if (!water.ready) throw new Error("Water mask unavailable");
    let windows: Promise<void> | undefined;
    let windowError: unknown;
    for (;;) {
      signal.throwIfAborted();
      const night = this.fog.night;
      if (night) {
        if (windowError) throw windowError;
        windows ??= tiles.loadWindows(signal).catch((error: unknown) => { windowError = error; });
      }
      if (tiles.covers(this.camera, this.dpr, true) && (!night || tiles.windowsReady)) break;
      await new Promise(requestAnimationFrame);
    }
    return () => {
      this.tiles = tiles;
      this.water = water;
      this.setNight(this.fog.night);
    };
  }

  setNight(night: boolean): void {
    this.tiles.setNight(night);
    this.water.night = this.fog.night = night;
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
    const now = performance.now();
    this.glide(now);
    // Everything is still drawn and stepped while hidden, so the first frame shown is a whole one.
    if (!this.shown) {
      if (this.lastFrame >= 0) this.hiddenFor += Math.min(250, now - this.lastFrame);
      this.lastFrame = now;
      // A tile that never answers, or first data that never comes, must not keep the map away.
      const waited = this.hiddenFor >= SHOW_BY_MS;
      if (waited || (!this.settling && !this.restoringStyle && this.tiles.covers(this.camera, this.dpr))) {
        this.shown = true;
        this.canvas.style.visibility = "";
      }
    }
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = this.fog.night ? "#283c60" : "#eaeef3"; // the fog colour, under everything
    ctx.fillRect(0, 0, this.camera.width, this.camera.height);
    this.tiles.draw(ctx, this.camera, this.dpr);
    this.water.draw(ctx, this.camera, this.dpr);
    for (const d of this.draws) d(ctx, this);
    this.fog.draw(ctx, this.camera);
  }

  /** Carry on after a flick, until it slows to a stop, meets the map's edge, or something else moves the map. */
  private glide(now: number): void {
    if (this.fling && !glideFrame(this.fling, this.camera, now)) this.fling = null;
  }

  private listen(): void {
    const c = this.canvas;
    c.style.touchAction = "none";
    c.addEventListener("pointerdown", (e) => {
      c.setPointerCapture(e.pointerId);
      // A finger that stops a gliding map is not also a tap on whatever is under it. Not in the
      // glide's slow last moments, when the map looks at rest and a tap is meant as one.
      const stopped = this.fling !== null && this.fling.glide.speed > GLIDING_SPEED;
      this.fling = null;
      this.samples = [];
      this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      this.downAt = this.pointers.size === 1 ? { p: { x: e.offsetX, y: e.offsetY }, t: performance.now(), moved: false, stopped } : null;
    });
    c.addEventListener("pointermove", (e) => {
      const prev = this.pointers.get(e.pointerId);
      if (!prev) return;
      const next = { x: e.offsetX, y: e.offsetY };
      if (this.pointers.size === 1) {
        if (this.downAt && Math.hypot(next.x - this.downAt.p.x, next.y - this.downAt.p.y) > 6) this.downAt.moved = true;
        if (!this.downAt || this.downAt.moved) {
          this.camera.panBy(next.x - prev.x, next.y - prev.y);
          // Every move the browser saw, with the time it happened: a frame that arrives late still
          // carries the finger's real speed. Only differences are used, so client px will do.
          const seen = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
          for (const m of seen.length ? seen : [e]) this.samples.push({ x: m.clientX, y: m.clientY, t: m.timeStamp });
          trimSamples(this.samples);
          this.onUserMove?.(false);
        }
      } else if (this.pointers.size === 2) {
        const other = [...this.pointers.entries()].find(([id]) => id !== e.pointerId)![1];
        const d0 = Math.hypot(prev.x - other.x, prev.y - other.y);
        const d1 = Math.hypot(next.x - other.x, next.y - other.y);
        const m0 = { x: (prev.x + other.x) / 2, y: (prev.y + other.y) / 2 };
        const m1 = { x: (next.x + other.x) / 2, y: (next.y + other.y) / 2 };
        if (d0 > 0) this.camera.zoomAt(d1 / d0, m0.x, m0.y);
        this.camera.panBy(m1.x - m0.x, m1.y - m0.y);
        this.samples = []; // a pinch does not end in a glide
        this.onUserMove?.(true);
      }
      this.pointers.set(e.pointerId, next);
    });
    const up = (e: PointerEvent) => {
      if (this.downAt && !this.downAt.moved && !this.downAt.stopped && this.pointers.size === 1 && performance.now() - this.downAt.t < 500) {
        this.onTap?.(this.downAt.p);
      }
      if (this.pointers.size === 1 && e.type === "pointerup" && !this.still.matches) {
        const v = releaseVelocity(this.samples, e.timeStamp);
        if (v.vx || v.vy) this.fling = { glide: new Fling(v.vx, v.vy), last: performance.now(), ox: this.camera.ox, oy: this.camera.oy };
      }
      this.samples = [];
      this.downAt = null;
      this.pointers.delete(e.pointerId);
    };
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.fling = null;
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.camera.height : 1;
        const w = wheelAction(e.deltaX * unit, e.deltaY * unit, e.ctrlKey || e.metaKey);
        if ("zoom" in w) this.camera.zoomAt(w.zoom, e.offsetX, e.offsetY);
        else this.camera.panBy(w.dx, w.dy);
        this.onUserMove?.("zoom" in w);
      },
      { passive: false },
    );
    // Safari on a Mac sends a trackpad pinch as gesture events, not as a wheel with Ctrl held.
    // Safari on a touch screen sends them for two fingers on the glass too, where the two pointers
    // above already zoom: with a pointer down these only keep track of the scale.
    let last = 1;
    c.addEventListener("gesturestart", (e) => {
      e.preventDefault();
      last = 1;
      this.fling = null;
    });
    c.addEventListener("gesturechange", (e) => {
      e.preventDefault();
      const g = e as Event & { scale?: number; clientX?: number; clientY?: number };
      if (!(g.scale && g.scale > 0)) return;
      const factor = g.scale / last;
      last = g.scale;
      if (this.pointers.size > 0) return;
      const r = c.getBoundingClientRect();
      this.camera.zoomAt(factor, (g.clientX ?? r.left + r.width / 2) - r.left, (g.clientY ?? r.top + r.height / 2) - r.top);
      this.onUserMove?.(true);
    });
    c.addEventListener("gestureend", (e) => e.preventDefault());
  }
}

/** Faster than this, in px a second, a glide is plainly moving. */
const GLIDING_SPEED = 100;

/**
 * What a wheel event does, given its deltas in CSS px. Scrolling moves the map the way it moves a
 * page: content follows the fingers, so scrolling down travels down the screen. With Ctrl or Cmd
 * held, which is also how a trackpad pinch arrives, it zooms about the pointer instead.
 */
export function wheelAction(dx: number, dy: number, zoomKey: boolean): { zoom: number } | { dx: number; dy: number } {
  if (!zoomKey) return { dx: -dx, dy: -dy };
  // One notch of a mouse wheel is about 100 px: hold a single event to a step of about a quarter.
  // A trackpad pinch sends many small deltas, which this leaves as they are.
  const d = Math.max(-25, Math.min(25, dy));
  return { zoom: Math.exp(-d * 0.01) };
}
