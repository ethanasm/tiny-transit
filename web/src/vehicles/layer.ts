import type { LatLon, LineInfo, MapManifest, Mode, Place, Shape, StaticData, Vehicle } from "@tms/shared";
import { regional } from "../map/agencies";
import type { RegionalBus } from "./regional";
import { type EN, type Line, enToPx, leftOf, nearestOnLine, offsetLine, pointAt, shapeLine, toEN } from "../map/geom";
import { hasConcourse } from "../map/market-stations";
import type { SignBox } from "../map/market-streets";
import { outline } from "../map/sf-marks";
import type { MapView, Pt } from "../map/view";
import { type Track, carPositions } from "../motion/track";
import { badgeLabel, badgeShape } from "../ui/format";
import type { Freshness } from "./freshness";
import type { SurfaceRails } from "./surface-rails";
import type { OcclusionMask } from "./occlusion";
import { BART_STRETCH, type BandBody, FADE_CELL, OVER_BUILDINGS, bandBodies, bandStrength, bodyLine, fadeBartStretch, tunnelGroups } from "./band";
import { outlineCorners, traceOutline } from "./outline";
import { LANES, type Placement } from "./place";
import { SPRITE_SIZE, type Sprites, UNITS_PER_METRE, trainLook } from "./sprites";

export interface Placed {
  vehicle: Vehicle | RegionalBus;
  placement: Placement;
  fresh: Freshness;
  line: LineInfo | undefined;
  /** 1 unless fading across a large correction. */
  alpha?: number;
  /** 1 unless fading in or out of sight (see Fleet). */
  presence?: number;
  /** Fading out after leaving the feed or its track; see FleetItem.ghost. */
  ghost?: true;
  /** 0 in the open, 1 behind a building or underground (see occlusion.ts): drawn dimmed with an outline, never hidden. */
  behind?: number;
  /** The track it runs on and the lead car's place along it (map px); trailing cars follow the track. */
  track?: Track;
  s?: number;
}

export interface Callout {
  vehicleId: string;
  text: string;
}

const INK = "#10131b";

/** How much of a vehicle shows: its correction fade times its presence. */
const shown = (p: Placed) => (p.alpha ?? 1) * (p.presence ?? 1);
/** A vehicle fading in or out takes taps only once it is this much in sight. */
const TAP_PRESENCE = 0.35;

export function modeOf(v: Pick<Placed["vehicle"], "agency">, line: LineInfo | undefined): Mode {
  return line?.mode ?? (v.agency === "bart" ? "bart" : "bus");
}

// ---------- tunnel band ----------

/**
 * A station is one lighter stretch across the band, this long along the street. Shorter than a real
 * BART platform (213 m) on purpose: at true length it filled most of a phone screen and read as band.
 */
const STATION_M = 100;
/** Half the distance between the two rails of one track. */
const GAUGE_HALF = 0.72;

interface BandPaths {
  body: Path2D;
  rails: Path2D;
  edges: Path2D;
  divider: Path2D;
  platforms: Path2D;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const union = (a: Rect | null, b: Rect | null): Rect | null => {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

/**
 * The see-through band along the street that holds the underground tracks: BART nearest the
 * centreline, Metro outside it, offsets in metres left of the centreline facing outbound. Pass it
 * the shapes from layoutTunnels (band.ts), which moves them so the band sits under the street.
 * Built once in image px; drawn each frame under the camera transform, one tunnel group at a time
 * (tunnelGroups), and faded where buildings stand in front of it once setOcclusion has a mask.
 */
export class TunnelBand {
  private groups: BandPaths[] = [];
  private surface?: SurfaceRails;
  private readonly tunnelBoxCount: number;
  /** Each body's middle line in image px, for the fade along BART_STRETCH. */
  private readonly bodies: BandBody[];
  private bodyWidth: number;
  // Undefined while the mask is loading, null if it failed. Never draw a bare band over the roofs.
  private occlusion: { image: HTMLCanvasElement; scale: number } | null | undefined;
  private layer: HTMLCanvasElement | null = null;
  /** The screen, transform and camera the offscreen layer was last drawn for (see cameraMoved). */
  private readonly drawnFor = new Float64Array(11);
  private layerFresh = false;
  /** Image px boxes around the band, a few hundred px of it each, to find what is on screen. */
  private readonly boxes: number[] = [];
  /** The device px rectangle of the offscreen layer the band was last drawn in; null when off screen. */
  private drawnRect: Rect | null = null;

  constructor(
    private readonly m: MapManifest,
    staticData: StaticData,
  ) {
    this.bodyWidth = 6 * m.pxPerMetre;
    const groupOf = new Map<Shape, BandPaths>();
    const groups = tunnelGroups(staticData, m);
    this.bodies = bandBodies(groups.flat(), m);
    for (const shapes of groups) {
      const g: BandPaths = { body: new Path2D(), rails: new Path2D(), edges: new Path2D(), divider: new Path2D(), platforms: new Path2D() };
      this.groups.push(g);
      for (const shape of shapes) {
        groupOf.set(shape, g);
        const line = shapeLine(m, shape);
        const sign = shape.direction === "outbound" ? 1 : -1; // offsets are to the left facing outbound
        const lanes = LANES[shape.level as "metro" | "bart"];
        const near = shape.level === "bart" ? 0 : 6;
        const body = bodyLine(line, shape);
        this.addLine(g.body, body);
        this.addBoxes(body.map((p) => enToPx(m, p)), this.bodyWidth / 2 + 2);
        for (const lane of [lanes.inbound, lanes.outbound]) {
          for (const r of [-GAUGE_HALF, GAUGE_HALF]) this.addLine(g.rails, offsetLine(line, sign * (lane + r)));
        }
        this.addLine(g.edges, offsetLine(line, sign * near));
        this.addLine(g.edges, offsetLine(line, sign * (near + 6)));
        if (shape.level === "metro") this.addLine(g.divider, offsetLine(line, sign * 6));
      }
    }
    for (const place of staticData.places) this.addPlatforms(place, staticData.shapes, groupOf);
    this.tunnelBoxCount = this.boxes.length;
  }

  /**
   * The building-height mask next to the tiles (occlusion.png, 0 = open ground): turned into an
   * alpha mask, full strength on open ground and faded where a building is drawn (bandStrength).
   */
  setOcclusion(mask: OcclusionMask | null, surface?: SurfaceRails): void {
    this.surface = surface;
    this.boxes.length = this.tunnelBoxCount;
    // Include surface-only views in the cached layer, allowing for the widest rail casing.
    for (const run of surface?.runs ?? []) this.addBoxes(run, 10);
    if (!mask) {
      this.occlusion = null;
      return;
    }
    // Cover the whole map, not just the mask: the band is composited with destination-in, which
    // clears whatever the drawn image doesn't cover, and outside the mask nothing is hidden.
    const scale = mask.scale * FADE_CELL; // map px per cell
    const w = Math.ceil(Math.max(mask.width * mask.scale, this.m.width) / scale);
    const h = Math.ceil(Math.max(mask.height * mask.scale, this.m.height) / scale);
    const strength = bandStrength(mask.heights, mask.width, mask.height, w, h);
    const at = (p: LatLon) => enToPx(this.m, toEN(this.m, p));
    fadeBartStretch(strength, w, h, scale, this.bodies, at(BART_STRETCH.market), at(BART_STRETCH.shore), this.m.pxPerMetre);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d")!;
    // In strips, so the RGBA copy is a few MB at a time, not four bytes for every cell at once.
    const rows = 256;
    const strip = new ImageData(w, rows);
    for (let y0 = 0; y0 < h; y0 += rows) {
      const n = Math.min(rows, h - y0);
      const px = strip.data;
      for (let k = 0; k < w * n; k++) px[k * 4 + 3] = strength[y0 * w + k]!;
      g.putImageData(strip, 0, y0, 0, 0, w, n);
    }
    this.occlusion = { image: c, scale };
    this.layerFresh = false;
  }

  private addLine(path: Path2D, pts: EN[]): void {
    pts.forEach((p, i) => {
      const q = enToPx(this.m, p);
      if (i === 0) path.moveTo(q.x, q.y);
      else path.lineTo(q.x, q.y);
    });
  }

  private addPlatforms(place: Place, shapes: Shape[], groupOf: Map<Shape, BandPaths>): void {
    if (!place.station || hasConcourse(place.id)) return;
    const levels = (["bart", "metro"] as const).filter((l) => place.stops.some((s) => s.level === l));
    if (levels.length === 0) return;
    // Measure along whichever underground shape passes nearest the station.
    const stop = place.stops.find((s) => s.level === levels[0])!;
    const best = nearestOutbound(this.m, shapes, levels[0]!, toEN(this.m, stop));
    if (!best) return;
    const inner = levels.includes("bart") ? 0 : 6;
    const outer = levels.includes("metro") ? 12 : 6;
    this.addStrip(groupOf.get(best.shape)!.platforms, best.line, best.on.s - STATION_M / 2, best.on.s + STATION_M / 2, inner + 0.3, outer - 0.3);
  }

  private addStrip(path: Path2D, line: Line, s0: number, s1: number, off0: number, off1: number): void {
    const inner: EN[] = [];
    const outer: EN[] = [];
    for (let s = s0; s <= s1 + 0.01; s += Math.max(2, (s1 - s0) / 40)) {
      const p = pointAt(line, s);
      const l = leftOf(p.t);
      inner.push({ e: p.e + l.e * off0, n: p.n + l.n * off0 });
      outer.push({ e: p.e + l.e * off1, n: p.n + l.n * off1 });
    }
    const ring = [...inner, ...outer.reverse()].map((p) => enToPx(this.m, p));
    ring.forEach((q, i) => (i === 0 ? path.moveTo(q.x, q.y) : path.lineTo(q.x, q.y)));
    this.boxes.push(Math.min(...ring.map((q) => q.x)) - 4, Math.min(...ring.map((q) => q.y)) - 4, Math.max(...ring.map((q) => q.x)) + 4, Math.max(...ring.map((q) => q.y)) + 4);
    path.closePath();
  }

  draw(ctx: CanvasRenderingContext2D, view: MapView): void {
    const cam = view.camera;
    if (this.occlusion === undefined) return;
    if (!this.occlusion) {
      ctx.save();
      ctx.globalAlpha *= OVER_BUILDINGS / 255;
      this.drawBand(ctx, cam);
      ctx.restore();
      return;
    }
    // The band doesn't change between frames: draw it and its mask offscreen only when the camera
    // or the screen does, and otherwise just copy it, which costs less than stroking it again.
    const { width, height } = ctx.canvas;
    const layer = this.layerFor(ctx);
    if (this.cameraMoved(ctx, cam)) {
      // Only the part of the screen the band covers is cleared, masked and copied: a pan redraws
      // the layer every frame, and the band is a narrow strip of the screen.
      const base = ctx.getTransform();
      const rect = this.screenRect(base, cam, width, height);
      const dirty = union(rect, this.drawnRect);
      layer.save();
      layer.setTransform(1, 0, 0, 1, 0, 0);
      if (dirty) layer.clearRect(dirty.x, dirty.y, dirty.w, dirty.h);
      if (rect) {
        layer.beginPath();
        layer.rect(rect.x, rect.y, rect.w, rect.h);
        layer.clip();
        layer.setTransform(base);
        this.drawBand(layer, cam);
        this.surface?.drawTracks(layer, cam.scale);
        const { image, scale } = this.occlusion;
        layer.globalCompositeOperation = "destination-in";
        layer.imageSmoothingEnabled = true;
        layer.drawImage(image, 0, 0, image.width * scale, image.height * scale);
      }
      layer.restore();
      this.drawnRect = rect;
    }
    const r = this.drawnRect;
    if (r) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(layer.canvas, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
      ctx.restore();
    }
    this.surface?.drawPortals(ctx, cam);
  }

  /** The device px rectangle around the band's boxes on screen, or null when none is. */
  private screenRect(t: DOMMatrix, cam: MapView["camera"], width: number, height: number): Rect | null {
    if (t.b !== 0 || t.c !== 0) return { x: 0, y: 0, w: width, h: height }; // rotated: don't try
    const sx = t.a * cam.scale;
    const sy = t.d * cam.scale;
    const ox = t.a * cam.ox + t.e;
    const oy = t.d * cam.oy + t.f;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const b = this.boxes;
    for (let i = 0; i < b.length; i += 4) {
      const bx0 = ox + sx * b[i]!;
      const by0 = oy + sy * b[i + 1]!;
      const bx1 = ox + sx * b[i + 2]!;
      const by1 = oy + sy * b[i + 3]!;
      if (bx1 < 0 || by1 < 0 || bx0 > width || by0 > height) continue;
      if (bx0 < x0) x0 = bx0;
      if (by0 < y0) y0 = by0;
      if (bx1 > x1) x1 = bx1;
      if (by1 > y1) y1 = by1;
    }
    if (x0 > x1) return null;
    const x = Math.max(0, Math.floor(x0));
    const y = Math.max(0, Math.floor(y0));
    const w = Math.min(width, Math.ceil(x1)) - x;
    const h = Math.min(height, Math.ceil(y1)) - y;
    return w > 0 && h > 0 ? { x, y, w, h } : null;
  }

  /** Boxes around a line in image px, `pad` px wider than it, a few hundred px of line each. */
  private addBoxes(pts: Pt[], pad: number): void {
    const CHUNK = 300;
    let box: number[] | null = null;
    let along = 0;
    let prev: { x: number; y: number } | null = null;
    for (const q of pts) {
      if (prev) along += Math.hypot(q.x - prev.x, q.y - prev.y);
      if (!box) box = [q.x, q.y, q.x, q.y];
      box = [Math.min(box[0]!, q.x), Math.min(box[1]!, q.y), Math.max(box[2]!, q.x), Math.max(box[3]!, q.y)];
      if (along >= CHUNK) {
        this.boxes.push(box[0]! - pad, box[1]! - pad, box[2]! + pad, box[3]! + pad);
        box = [q.x, q.y, q.x, q.y]; // the next box starts where this one ends
        along = 0;
      }
      prev = q;
    }
    if (box) this.boxes.push(box[0]! - pad, box[1]! - pad, box[2]! + pad, box[3]! + pad);
  }

  /**
   * Whether the screen, its transform or the camera changed since the offscreen layer was drawn
   * (and remember them if so). The transform is the canvas's DPR scale, set by the view.
   */
  private cameraMoved(ctx: CanvasRenderingContext2D, cam: MapView["camera"]): boolean {
    const t = ctx.getTransform();
    const last = this.drawnFor;
    const same =
      this.layerFresh &&
      last[0] === ctx.canvas.width && last[1] === ctx.canvas.height &&
      last[2] === t.a && last[3] === t.b && last[4] === t.c && last[5] === t.d && last[6] === t.e && last[7] === t.f &&
      last[8] === cam.ox && last[9] === cam.oy && last[10] === cam.scale;
    if (same) return false;
    last[0] = ctx.canvas.width;
    last[1] = ctx.canvas.height;
    last[2] = t.a;
    last[3] = t.b;
    last[4] = t.c;
    last[5] = t.d;
    last[6] = t.e;
    last[7] = t.f;
    last[8] = cam.ox;
    last[9] = cam.oy;
    last[10] = cam.scale;
    this.layerFresh = true;
    return true;
  }

  /** Every group in image px, under the camera, on top of whatever transform ctx already has. */
  private drawBand(ctx: CanvasRenderingContext2D, cam: MapView["camera"]): void {
    ctx.translate(cam.ox, cam.oy);
    ctx.scale(cam.scale, cam.scale);
    for (const g of this.groups) this.drawGroup(ctx, g, 1 / cam.scale);
  }

  /** An offscreen canvas the size of the screen's, for the band before its occlusion mask. */
  private layerFor(ctx: CanvasRenderingContext2D): CanvasRenderingContext2D {
    const { width, height } = ctx.canvas;
    if (!this.layer) this.layer = document.createElement("canvas");
    if (this.layer.width !== width || this.layer.height !== height) {
      this.layer.width = width;
      this.layer.height = height;
    }
    return this.layer.getContext("2d")!;
  }

  private drawGroup(ctx: CanvasRenderingContext2D, g: BandPaths, px: number): void {
    // px: one CSS px in image px
    ctx.lineCap = "butt";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(14,19,32,0.68)";
    ctx.lineWidth = this.bodyWidth;
    ctx.stroke(g.body);
    ctx.fillStyle = "rgba(255,236,170,0.26)";
    ctx.fill(g.platforms);
    ctx.strokeStyle = "rgba(255,255,255,0.3)";
    ctx.lineWidth = 1.1 * px;
    ctx.stroke(g.rails);
    ctx.strokeStyle = "rgba(255,255,255,0.55)";
    ctx.lineWidth = 1 * px;
    ctx.stroke(g.divider);
    ctx.strokeStyle = "rgba(255,255,255,0.4)";
    ctx.stroke(g.edges);
    ctx.strokeStyle = "#ffe9a8";
    ctx.lineWidth = 1.5 * px;
    ctx.stroke(g.platforms);
  }
}

// ---------- vehicles ----------

interface CarDraw {
  img: HTMLImageElement;
  cx: number;
  cy: number;
  w: number;
  h: number;
  /** Radians to turn the sprite so it points along its own stretch of track. */
  rotate: number;
  /** Its direction of travel, degrees clockwise from up, and its length along it, screen px: what its outline goes round. */
  angle: number;
  len: number;
}

interface TrainGeom {
  cars: CarDraw[];
  mirror: boolean;
  /** Screen point just ahead of the lead car, where its badge goes. */
  ahead: Pt;
  /** Screen point at the middle of the train. */
  middle: Pt;
  /** Train length and width in screen px, along and across its direction of travel. */
  length: number;
  width: number;
  forward: Pt;
  /** Nose, each car's centre, tail: the line a tap is measured against. */
  spine: Pt[];
}

/** The parts of a map view the train geometry needs. */
type GeomView = Pick<MapView, "manifest" | "scale" | "toScreen">;

/** The difference b - a between two angles in degrees, -180 to 180. */
function turn(a: number, b: number): number {
  return ((((b - a) % 360) + 540) % 360) - 180;
}

function trainGeom(p: Placed, view: GeomView, sprites: Sprites): TrainGeom {
  const { placement } = p;
  const agency = p.vehicle.agency;
  const bus = agency === "ggt" || agency === "samtrans" ? regional[agency].sprite : "bus";
  const look = trainLook(modeOf(p.vehicle, p.line), p.vehicle.cars || p.line?.cars || 1, placement.view, placement.screenAngle, bus);
  const unit = view.manifest.pxPerMetre / UNITS_PER_METRE; // image px per sprite unit
  const k = unit * view.scale; // screen px per sprite unit
  const lenOf = (n: keyof Sprites) => (look.side ? SPRITE_SIZE[n][0] : SPRITE_SIZE[n][1]) * k;
  const widthOf = (n: keyof Sprites) => (look.side ? SPRITE_SIZE[n][1] : SPRITE_SIZE[n][0]) * k;
  const car = (name: keyof Sprites, c: Pt, angle: number): CarDraw => ({
    img: sprites[name],
    cx: c.x,
    cy: c.y,
    w: SPRITE_SIZE[name][0] * k,
    h: SPRITE_SIZE[name][1] * k,
    rotate: ((look.rotate + turn(placement.screenAngle, angle)) * Math.PI) / 180,
    angle,
    len: lenOf(name),
  });
  const lead = view.toScreen(placement);
  const cars: CarDraw[] = [];
  let leadAngle = placement.screenAngle;
  if (p.track && p.s !== undefined) {
    // Each car one car length behind the one ahead along the track, turned its own way on a curve.
    const lengths = look.cars.map((n) => lenOf(n) / view.scale - look.overlap * unit);
    const poses = carPositions(p.track, p.s, look.cars.length, lengths);
    leadAngle = poses[0]!.angle;
    look.cars.forEach((name, i) => cars.push(car(name, view.toScreen(poses[i]!), poses[i]!.angle)));
  } else {
    // No track: cars laid straight back on screen from the lead.
    const a = (placement.screenAngle * Math.PI) / 180;
    const f = { x: Math.sin(a), y: -Math.cos(a) };
    let back = 0;
    look.cars.forEach((name, i) => {
      if (i > 0) back += lenOf(look.cars[i - 1]!) / 2 + lenOf(name) / 2 - look.overlap * k;
      cars.push(car(name, { x: lead.x - f.x * back, y: lead.y - f.y * back }, placement.screenAngle));
    });
  }
  const a = (leadAngle * Math.PI) / 180;
  const f = { x: Math.sin(a), y: -Math.cos(a) }; // forward on screen
  const front = lenOf(look.cars[0]!) / 2;
  const badgeGap = bus === "bus" ? 0 : Math.abs(f.x) * 15;
  const first = cars[0]!;
  const last = cars[cars.length - 1]!;
  const length = front + Math.hypot(first.cx - last.cx, first.cy - last.cy) + lenOf(look.cars[look.cars.length - 1]!) / 2;
  const tail = { x: last.cx - f.x * (lenOf(look.cars[look.cars.length - 1]!) / 2), y: last.cy - f.y * (lenOf(look.cars[look.cars.length - 1]!) / 2) };
  const nose = { x: first.cx + f.x * front, y: first.cy + f.y * front };
  return {
    cars,
    mirror: look.mirror,
    ahead: { x: first.cx + f.x * (front + 14 + badgeGap), y: first.cy + f.y * (front + 14 + badgeGap) },
    middle: { x: (nose.x + tail.x) / 2, y: (nose.y + tail.y) / 2 },
    length,
    width: Math.max(...look.cars.map(widthOf)),
    forward: f,
    spine: [nose, ...cars.map((c) => ({ x: c.cx, y: c.cy })), tail],
  };
}

function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** A finger is about this wide: a tap this close to a train's outline counts. */
const TAP_SLOP = 14;
const MIN_TAP_RADIUS = 22;

/**
 * The vehicle under a tap at screen point `pt`, or null. Measured against the whole train,
 * nose to tail, and its badge, so the back of a 5-car BART train is as tappable as the front.
 * Nearest wins when two overlap at a platform.
 */
export function hitVehicle(items: Placed[], view: GeomView, sprites: Sprites, pt: Pt): Placed | null {
  let best: { p: Placed; d: number } | null = null;
  for (const p of items) {
    if (p.ghost || (p.presence ?? 1) < TAP_PRESENCE) continue; // fading out, or not yet in sight
    const g = trainGeom(p, view, sprites);
    const reach = Math.max(MIN_TAP_RADIUS, g.width / 2 + TAP_SLOP);
    let d = Infinity;
    for (let i = 1; i < g.spine.length; i++) d = Math.min(d, distToSegment(pt, g.spine[i - 1]!, g.spine[i]!));
    const regional = p.vehicle.agency === "ggt" || p.vehicle.agency === "samtrans";
    const onBadge = regional ? Math.abs(pt.x - g.ahead.x) <= 28 && Math.abs(pt.y - g.ahead.y) <= 18 :
      Math.hypot(pt.x - g.ahead.x, pt.y - g.ahead.y) <= 18;
    if (d > reach && !onBadge) continue;
    if (onBadge) d = Math.min(d, Math.hypot(pt.x - g.ahead.x, pt.y - g.ahead.y));
    if (!best || d < best.d) best = { p, d };
  }
  return best?.p ?? null;
}

function drawCars(ctx: CanvasRenderingContext2D, g: TrainGeom): void {
  // Nearer the camera is lower on the screen: paint top to bottom so lower cars cover higher ones.
  for (const c of [...g.cars].sort((x, y) => x.cy - y.cy)) {
    ctx.save();
    ctx.translate(c.cx, c.cy);
    ctx.rotate(c.rotate);
    if (g.mirror) ctx.scale(-1, 1);
    if (c.img.naturalWidth !== 0) ctx.drawImage(c.img, -c.w / 2, -c.h / 2, c.w, c.h);
    ctx.restore();
  }
}

function onScreen(view: MapView, p: Pt, margin: number): boolean {
  const c = view.camera;
  return p.x > -margin && p.y > -margin && p.x < c.width + margin && p.y < c.height + margin;
}

/**
 * Underground trains, then street vehicles, then badges and the selected vehicle's label.
 * A street vehicle may cover part of a train below it.
 */
export function drawVehicles(ctx: CanvasRenderingContext2D, view: MapView, items: Placed[], selectedId: string | null, sprites: Sprites, callout: Callout | null, occupied?: SignBox[]): void {
  const geoms = items
    .map((p) => ({ p, g: trainGeom(p, view, sprites) }))
    .filter(({ g }) => onScreen(view, g.middle, g.length / 2 + 40));
  const under = geoms.filter(({ p }) => p.placement.level !== "street");
  const street = geoms.filter(({ p }) => p.placement.level === "street");
  const byY = (a: { g: TrainGeom }, b: { g: TrainGeom }) => a.g.middle.y - b.g.middle.y;

  for (const group of [under.sort(byY), street.sort(byY)]) {
    for (const { p, g } of group) {
      if (occupied) {
        occupied.push({ ...g.ahead, halfWidth: 23, halfHeight: 11 });
        for (const c of g.cars) {
          const cos = Math.abs(Math.cos(c.rotate)), sin = Math.abs(Math.sin(c.rotate));
          occupied.push({ x: c.cx, y: c.cy, halfWidth: (cos * c.w + sin * c.h) / 2, halfHeight: (cos * c.h + sin * c.w) / 2 });
        }
      }
      const selected = !p.ghost && p.vehicle.id === selectedId;
      const behind = p.behind ?? 0;
      const fresh = p.fresh === "faded" ? 0.45 : p.fresh === "estimated" ? 0.88 : 1;
      ctx.save();
      ctx.globalAlpha = fresh * shown(p);
      if (selected) halo(ctx, g); // the selection glow isn't dimmed out of sight (it fades with presence)
      // Dimmed out of sight (behind a building or underground), but never below BEHIND_FLOOR unless it was already fainter; then
      // times how much of it shows (correction fade and presence), so a fade stays even.
      ctx.globalAlpha = Math.max(fresh * (1 - BEHIND_DIM * behind), Math.min(fresh, BEHIND_FLOOR)) * shown(p);
      if (selected) {
        ctx.shadowColor = "#ffffff";
        ctx.shadowBlur = 3;
      } else if (p.placement.level === "street" && behind < 1) {
        ctx.shadowColor = `rgba(0,0,0,${(0.5 * (1 - behind)).toFixed(3)})`; // fading out: no shadow on the roof in front of it
        ctx.shadowBlur = 2;
        ctx.shadowOffsetX = 1;
        ctx.shadowOffsetY = 2;
      }
      drawCars(ctx, g);
      ctx.restore();
      // An estimated vehicle's outline is dashed; out of sight it is the one outline, dashed.
      const estimated = p.fresh === "estimated";
      const outlineAlpha = shown(p) * (p.fresh === "faded" ? 0.6 : 1);
      if (behind > 0) behindOutline(ctx, g, behind * outlineAlpha, estimated);
      if (estimated && behind < 1) dashedOutline(ctx, g, (1 - behind) * shown(p));
    }
  }

  ctx.save();
  for (const { p, g } of geoms) {
    ctx.globalAlpha = (p.fresh === "faded" ? 0.6 : 1) * shown(p);
    const agency = p.vehicle.agency;
    if (agency === "ggt" || agency === "samtrans") {
      const { sprite, color } = regional[agency];
      const icon = sprites[`${sprite}_icon`];
      const label = icon.naturalWidth ? p.vehicle.line : `${sprite.toUpperCase()} ${p.vehicle.line}`;
      badge(ctx, g.ahead, label, color, "#fff", icon.naturalWidth ? icon : undefined);
    } else badge(ctx, g.ahead, badgeLabel(p.line ?? p.vehicle), p.line?.color ?? "#5b6272", p.line?.textColor ?? "#ffffff");
  }
  ctx.restore();

  if (callout) {
    const sel = geoms.find(({ p }) => !p.ghost && p.vehicle.id === callout.vehicleId);
    if (sel) calloutLabel(ctx, sel.g, callout.text, occupied);
  }
}

/**
 * The path round a train's cars, `pad` px wider than them, its ends rounded by `radius` (see
 * outline.ts): it bends with the cars round a curve. Drawn about the train's middle, which it moves
 * the context to: call it between save() and restore().
 */
function outlinePath(ctx: CanvasRenderingContext2D, g: TrainGeom, pad: number, radius: number): void {
  const { x, y } = g.middle;
  ctx.translate(x, y);
  ctx.beginPath();
  traceOutline(ctx, outlineCorners(g.cars.map((c) => ({ x: c.cx - x, y: c.cy - y, angle: c.angle, len: c.len })), g.width, pad), radius);
}

/** The selected vehicle's glow: a blurred blue capsule behind it. */
function halo(ctx: CanvasRenderingContext2D, g: TrainGeom): void {
  ctx.save();
  ctx.shadowColor = "#3ca0ff";
  ctx.fillStyle = "rgba(60,160,255,0.55)";
  outlinePath(ctx, g, 8, (g.width + 8) / 2);
  for (const blur of [16, 8]) {
    ctx.shadowBlur = blur;
    ctx.fill();
  }
  ctx.restore();
}

/** How much a vehicle out of sight (behind a building or underground) fades: it keeps 45% of its strength. */
export const BEHIND_DIM = 0.55;
/** Out of sight, a vehicle is drawn at no less than this (a faded one would otherwise go to 0.2). */
export const BEHIND_FLOOR = 0.3;

/**
 * A vehicle out of sight: a white outline around it, drawn over the roof or the tunnel band so its
 * shape still reads. Dashed for an estimated position, as its outline is in the open.
 */
function behindOutline(ctx: CanvasRenderingContext2D, g: TrainGeom, alpha: number, dashed: boolean): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  if (dashed) ctx.setLineDash([4, 3]);
  ctx.lineJoin = "round"; // a small step left at a join doesn't sprout a mitre
  outlinePath(ctx, g, 3, 4);
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(20,24,32,0.55)"; // a dark edge under the white, so it shows on pale roofs too
  ctx.stroke();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(255,255,255,0.95)";
  ctx.stroke();
  ctx.restore();
}

function dashedOutline(ctx: CanvasRenderingContext2D, g: TrainGeom, alpha: number): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.setLineDash([4, 3]);
  ctx.lineJoin = "round";
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(255,255,255,0.95)";
  outlinePath(ctx, g, 6, 5);
  ctx.stroke();
  ctx.restore();
}

const FONT = '-apple-system, system-ui, "Helvetica Neue", sans-serif';

const services = { circle: "metro", square: "bart", pill: "train", diamond: "f", dome: "cable", wide: "bus" } as const;

export function badge(ctx: CanvasRenderingContext2D, at: Pt, text: string, bg: string, fg: string, icon?: HTMLImageElement): void {
  ctx.font = `800 12px ${FONT}`;
  const shape = badgeShape(text);
  const h = 20;
  const w = icon ? ctx.measureText(text).width + 28 : shape === "wide" || shape === "dome" ? Math.max(h, ctx.measureText(text).width + 11) : h;
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = 3;
  ctx.shadowOffsetY = 1;
  ctx.translate(at.x, at.y);
  outline(ctx, services[shape], shape === "diamond" ? [25, 25] : [w, h]);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.restore();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = INK;
  ctx.stroke();
  ctx.fillStyle = fg;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (icon) ctx.drawImage(icon, at.x - w / 2 + 2, at.y - 8, 16, 16);
  ctx.fillText(text, at.x + (icon ? 8.5 : 0), at.y + 0.5);
}

function calloutLabel(ctx: CanvasRenderingContext2D, g: TrainGeom, text: string, occupied?: SignBox[]): void {
  ctx.font = `700 11px ${FONT}`;
  const w = ctx.measureText(text).width + 16;
  const h = 22;
  // Beside the lead car: to its left, unless that runs off the screen.
  const lead = g.cars[0]!;
  const leftX = lead.cx - g.width / 2 - 6 - w;
  const x = leftX >= 4 ? leftX : lead.cx + g.width / 2 + 6;
  const y = Math.max(4, lead.cy + g.forward.y * (lead.h / 2 - 22) - h / 2);
  occupied?.push({ x: x + w / 2, y: y + h / 2, halfWidth: w / 2, halfHeight: h / 2 });
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.35)";
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 2;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 10);
  ctx.fillStyle = "#1463d8";
  ctx.fill();
  ctx.restore();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 8, y + h / 2 + 0.5);
}

/** A station's platforms and label go by the outbound shape of its level passing nearest it, within 150 m. */
function nearestOutbound(m: MapManifest, shapes: Shape[], level: Shape["level"], p: EN) {
  let best: { shape: Shape; line: Line; on: NonNullable<ReturnType<typeof nearestOnLine>> } | null = null;
  for (const shape of shapes) {
    if (shape.level !== level || shape.direction !== "outbound") continue;
    const line = shapeLine(m, shape);
    const on = nearestOnLine(line, p);
    if (on && (!best || on.dist < best.on.dist)) best = { shape, line, on };
  }
  return best && best.on.dist <= 150 ? best : null;
}

/** Where each station's label goes, worked out on first draw. */
const labelAt = new WeakMap<Place, EN>();

/** Station names on the map, just outside the tunnel band. */
export function drawPlaceLabels(ctx: CanvasRenderingContext2D, view: MapView, staticData: StaticData, occupied?: SignBox[], exitCount = 0): void {
  const m = view.manifest;
  ctx.font = `700 11px ${FONT}`;
  for (const place of staticData.places) {
    if (!place.station) continue;
    const under = place.stops.find((s) => s.level === "metro") ?? place.stops.find((s) => s.level === "bart");
    // The label sits 14 m left of the centreline facing outbound (outside the band), at the station.
    let pos = labelAt.get(place);
    if (!pos) {
      pos = toEN(m, place);
      const near = under && nearestOutbound(m, staticData.shapes, under.level, pos);
      if (near) {
        const l = leftOf(near.on.t);
        pos = { e: near.on.e + l.e * 14, n: near.on.n + l.n * 14 };
      }
      labelAt.set(place, pos);
    }
    const s = view.toScreen(enToPx(m, pos));
    if (!onScreen(view, s, 60)) continue;
    const w = ctx.measureText(place.name).width + 14;
    // On Market a B exit can sit beside the label. Leave the stair
    // marker anchored to its sidewalk and slide the name along the track.
    if (hasConcourse(place.id) && occupied) {
      for (let i = 0; i < exitCount; i++) {
        const box = occupied[i]!;
        if (box.x + box.halfWidth > s.x - w - 4 && box.x - box.halfWidth < s.x + 4 && Math.abs(box.y - s.y) < 24) {
          s.y = box.y - 25;
        }
      }
    }
    const x = s.x - w;
    occupied?.push({ x: s.x - w / 2, y: s.y, halfWidth: w / 2, halfHeight: 10 });
    const y = s.y - 10;
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.3)";
    ctx.shadowBlur = 5;
    ctx.shadowOffsetY = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, w, 20, 9);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.restore();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.fillStyle = INK;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(place.name, x + 7, y + 10.5);
  }
}
