// The home's map: the whole city fills its part of the page, and zooms in from there.
import { SF_ART, clamp, openingScale } from "../map/sf";
import type { Pt } from "../map/view";

/** The middle of the city in the art. */
const MIDDLE: Pt = { x: 724, y: 540 };
/** As far in as today's map goes, in CSS px for each unit of the art. */
const CLOSEST = 64;
/** A trip is shown no closer than this many times the whole city. */
const FRAMED = 5;
/** Zoomed in, no more sky than this, in px, moves the middle down from half the height. */
const SKY = 120;
/** How close the map opens on the rider, and comes to them on the location button, in CSS px for each unit of the art. Buses show from 2.5. */
const NEAR = 3;
/** What is in the middle as the map opens without the rider's place, as on today's map. */
const OPENING = { upright: { x: 865, y: 587 }, wide: { x: 750, y: 587 } };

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
  private loose = false;
  /** Any point of the map can come to the middle, to choose one. */
  set free(free: boolean) {
    if (free === this.loose) return;
    this.loose = free;
    this.bound();
  }
  /** The middle of what the list leaves to the map, on the screen. */
  get middle(): Pt { return this.fit.middle; }

  /** Zoomed in, things stay the size that the rider made them. */
  resize(width: number, height: number, beside: boolean) {
    const { scale } = this, close = this.zoom > 1 && scale > 0;
    [this.width, this.height, this.beside] = [width, height, beside];
    if (close && this.fit.least) this.zoom = clamp(scale / this.fit.least, 1, this.closest);
    this.bound();
  }

  /** What shows stays where it is on the screen. A map that grows comes closer where the city would leave it half empty. */
  hold(width: number, height: number, beside: boolean) {
    const at = this.fit.middle, point = this.world(at), scale = Math.max(this.scale, height > this.height ? height / SF_ART.height : 0);
    [this.width, this.height, this.beside] = [width, height, beside];
    this.zoom = clamp(scale / this.fit.least, 1, this.closest);
    const now = this.screen(point);
    this.pan(at.x - now.x, at.y - now.y);
  }

  /** The scale at which the city fills the view, and the sky left over it where the view is too tall. */
  private get fit() {
    const { width: w, height: h } = this;
    const least = Math.min(w / (this.beside ? 1308 : 1340), Math.max(w / 1448, h / SF_ART.height));
    const sky = Math.max(0, h - least * SF_ART.height), left = Math.max(0, h - least * this.zoom * SF_ART.height);
    return { least, sky, middle: { x: w / 2, y: (h + Math.min(sky, Math.max(SKY, left))) / 2 } };
  }
  private get closest() { return Math.max(1, CLOSEST / (this.fit.least || 1)); }
  get scale() { return this.fit.least * this.zoom; }
  get ox() { return this.fit.middle.x - this.x * this.scale; }
  get oy() { return this.fit.middle.y - this.y * this.scale; }
  /** The art is drawn to its own edge. */
  readonly south = SF_ART.height;

  screen(p: Pt): Pt { return { x: this.ox + p.x * this.scale, y: this.oy + p.y * this.scale }; }
  world(p: Pt): Pt { return { x: (p.x - this.ox) / this.scale, y: (p.y - this.oy) / this.scale }; }

  get spot(): Spot { return { zoom: this.zoom, x: this.x, y: this.y }; }
  set spot({ zoom, x, y }: Spot) {
    this.zoom = clamp(zoom, 1, this.closest);
    [this.x, this.y] = [x, y];
    this.bound();
  }
  /** Back to a spot that was left at this scale, whatever size the map has now. */
  put(spot: Spot, scale = 0) {
    const { least } = this.fit;
    this.spot = { ...spot, zoom: spot.zoom > 1 && scale && least ? scale / least : spot.zoom };
  }
  /** To the rider, and never further out. */
  near(p: Pt) { this.spot = { zoom: Math.max(NEAR / (this.fit.least || 1), this.zoom), x: p.x, y: p.y }; }
  /** Where today's map opens in a window of this size. */
  open(width: number, height: number) {
    this.spot = { zoom: openingScale(width, height) / (this.fit.least || 1), ...(height > width ? OPENING.upright : OPENING.wide) };
  }
  reset() { this.spot = { zoom: 1, ...MIDDLE }; }

  /** The same point of the art stays at `at`, or else in the middle. */
  zoomBy(factor: number, at?: Pt) {
    const point = at && this.world(at);
    this.zoom = clamp(this.zoom * factor, 1, this.closest);
    if (!at || !point) return this.bound();
    const now = this.screen(point);
    this.pan(at.x - now.x, at.y - now.y);
  }
  pan(dx: number, dy: number) {
    this.x -= dx / this.scale;
    this.y -= dy / this.scale;
    this.bound();
  }
  /** A stop that was picked from a list, as close as today's map shows one. */
  find(p: Pt) { this.spot = { zoom: Math.max(6 / this.fit.least, this.zoom), x: p.x, y: p.y }; }
  /** Zooms in to a point, and never out. */
  close(p: Pt, zoom: number) { this.spot = { zoom: Math.max(zoom, this.zoom), x: p.x, y: p.y }; }
  /** As close as all of these fit, with this much room to leave at each edge. */
  frame(points: readonly Pt[], { top, right, bottom, left }: { top: number; right: number; bottom: number; left: number }) {
    const xs = points.map((p) => p.x), ys = points.map((p) => p.y), west = Math.min(...xs), east = Math.max(...xs), north = Math.min(...ys), south = Math.max(...ys);
    const room = { x: Math.max(40, this.width - left - right), y: Math.max(40, this.height - top - bottom) };
    this.zoom = clamp(Math.min(room.x / Math.max(1, east - west), room.y / Math.max(1, south - north)) / this.fit.least, 1, FRAMED);
    const { middle } = this.fit;
    this.spot = { zoom: this.zoom, x: (west + east) / 2 + (middle.x - left - room.x / 2) / this.scale, y: (north + south) / 2 + (middle.y - top - room.y / 2) / this.scale };
  }
  centre(p: Pt) { this.spot = { zoom: this.zoom, x: p.x, y: p.y }; }

  /** No edge of the city comes further in than it is when the whole city shows. */
  private bound() {
    const { least, sky, middle } = this.fit;
    if (!least) return;
    const slack = 1 - (this.loose ? 0 : 1) / this.zoom;
    const across = middle.x / least * slack;
    this.x = clamp(this.x, MIDDLE.x - across, MIDDLE.x + across);
    // Under sky, the city's south edge never comes up from the list.
    const south = sky && !this.loose ? SF_ART.height / 2 - (this.height - middle.y) / this.scale : (this.height - middle.y) / least * slack;
    this.y = clamp(this.y, MIDDLE.y - Math.min(middle.y / least, MIDDLE.y) * slack, MIDDLE.y + south);
  }
}
