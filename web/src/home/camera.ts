// The home's map: the whole city fills its part of the page, and zooms in from there.
import { SF_ART, clamp } from "../map/sf";
import type { Pt } from "../map/view";

/** The middle of the city in the art. */
const MIDDLE: Pt = { x: 724, y: 540 };
const CLOSEST = 5;

export interface Spot { zoom: number; x: number; y: number }

export class HomeCamera {
  width = 0;
  height = 0;
  /** From 1, where the whole city shows. */
  zoom = 1;
  /** The point of the art in the middle of the view. */
  private x = MIDDLE.x;
  private y = MIDDLE.y;
  /** The list stands beside the map, not below it. */
  private beside = false;

  resize(width: number, height: number, beside: boolean) {
    [this.width, this.height, this.beside] = [width, height, beside];
    this.bound();
  }

  /** The scale at which the city fills the view, and the sky left over it where the view is too tall. */
  private get fit() {
    const { width: w, height: h } = this;
    const least = Math.min(w / (this.beside ? 1308 : 1340), Math.max(w / 1448, h / SF_ART.height));
    const sky = Math.max(0, h - least * SF_ART.height);
    return { least, middle: { x: w / 2, y: (h + sky) / 2 } };
  }
  get scale() { return this.fit.least * this.zoom; }
  get ox() { return this.fit.middle.x - this.x * this.scale; }
  get oy() { return this.fit.middle.y - this.y * this.scale; }
  /** The art is drawn to its own edge. */
  readonly south = SF_ART.height;

  screen(p: Pt): Pt { return { x: this.ox + p.x * this.scale, y: this.oy + p.y * this.scale }; }
  world(p: Pt): Pt { return { x: (p.x - this.ox) / this.scale, y: (p.y - this.oy) / this.scale }; }

  get spot(): Spot { return { zoom: this.zoom, x: this.x, y: this.y }; }
  set spot({ zoom, x, y }: Spot) {
    this.zoom = clamp(zoom, 1, CLOSEST);
    [this.x, this.y] = [x, y];
    this.bound();
  }
  reset() { this.spot = { zoom: 1, ...MIDDLE }; }

  /** The same point of the art stays at `at`. */
  zoomBy(factor: number, at: Pt = this.fit.middle) {
    const point = this.world(at);
    this.zoom = clamp(this.zoom * factor, 1, CLOSEST);
    const now = this.screen(point);
    this.pan(at.x - now.x, at.y - now.y);
  }
  pan(dx: number, dy: number) {
    this.x -= dx / this.scale;
    this.y -= dy / this.scale;
    this.bound();
  }
  /** Zooms in until these points just fit inside the view's edges, less `edge` on each side. */
  frame(points: readonly Pt[], edge: { top: number; right: number; bottom: number; left: number }) {
    const xs = points.map((p) => p.x), ys = points.map((p) => p.y), { least, middle } = this.fit;
    if (!xs.length || !least) return;
    const [l, r, t, b] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const w = Math.max(40, this.width - edge.left - edge.right), h = Math.max(40, this.height - edge.top - edge.bottom);
    const zoom = clamp(Math.min(w / Math.max(1, r - l), h / Math.max(1, b - t)) / least, 1, CLOSEST), k = least * zoom;
    this.spot = { zoom, x: (l + r) / 2 + (middle.x - edge.left - w / 2) / k, y: (t + b) / 2 + (middle.y - edge.top - h / 2) / k };
  }
  centre(p: Pt) { this.spot = { zoom: this.zoom, x: p.x, y: p.y }; }

  /** No edge of the city comes further in than it is when the whole city shows. */
  private bound() {
    const { least, middle } = this.fit;
    if (!least) return;
    const slack = 1 - 1 / this.zoom;
    const across = middle.x / least * slack;
    this.x = clamp(this.x, MIDDLE.x - across, MIDDLE.x + across);
    this.y = clamp(this.y, MIDDLE.y - Math.min(middle.y / least, MIDDLE.y) * slack, MIDDLE.y + (this.height - middle.y) / least * slack);
  }
}
