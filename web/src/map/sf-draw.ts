// The north-up art has its own tile scales and image coordinates. Unlike the
// Market Street canvas this only redraws on camera, data and tile changes.
import { marketLanes, marketPoint, strokeTrack, trackInk, trackStrokes, trackUnit } from "./sf-tracks";
import { EdgeFog } from "./fog";
import { gradeNight } from "./lighting";
import { type BusNetwork, type Label, type Mode, type Network, type RailRoute, type Stop, BUS_ROUTES, VEHICLE_DETAIL, SF, SF_ART, SF_DRAWN, clamp, isStreetRail, nameScale } from "./sf";
import { BASE_LEVEL, type CityTile, type CityView, type DetailIndex, cityTiles, detailIndex } from "./sf-tiles";
import type { CityStations } from "./sf-stations";
import type { Pt } from "./view";

type Tile = { ref: CityTile; image: HTMLImageElement; delay: number; retry?: boolean };
const loaded = (img: HTMLImageElement) => img.complete && img.naturalWidth > 0;

/** Keep the full overview below a dense fallback and the current detail.
 * During zoom transitions, keep drawing the last sharp tiles until the
 * new ones cover the view. Night grading once per viewport avoids holding
 * a second 4 MB bitmap for every high-resolution tile. */
export class CityArt {
  // One fog unit per projected pixel keeps the edges soft without washing
  // out the waterfront at fit zoom. The mask follows the map on every pan.
  private fog = new EdgeFog({ ...SF, pxPerMetre: 1 }, SF_DRAWN, 18);
  private overview: HTMLImageElement;
  private tiles = new Map<string, Tile>();
  private readonly started = performance.now();
  private index?: DetailIndex;
  private retryAt = 0;

  constructor(private redraw: () => void) {
    this.overview = this.load("sf/overview.jpg", "high");
    setTimeout(() => { if (!this.overview.complete) redraw(); }, 1200);
  }

  private load(path: string, priority: "auto" | "high" = "auto") {
    const image = new Image();
    image.decoding = "async";
    image.fetchPriority = priority;
    image.onload = image.onerror = this.redraw;
    image.src = import.meta.env.BASE_URL + path;
    return image;
  }

  private async loadIndex() {
    if (this.index || performance.now() < this.retryAt) return;
    this.retryAt = Infinity;
    try {
      const res = await fetch(import.meta.env.BASE_URL + "sf/detail.json", { signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw new Error("No detailed map available");
      this.index = detailIndex(await res.json());
      this.redraw();
    } catch {
      // Older installs and offline sessions still have a usable z3.
      this.retryAt = performance.now() + 15_000;
      setTimeout(this.redraw, 15_001);
    }
  }

  draw(ctx: CanvasRenderingContext2D, cam: CityView, dpr: number, night: boolean, rail?: RailLayer, stations?: CityStations) {
    ctx.fillStyle = night ? "#283c60" : "#eaeef3";
    ctx.fillRect(0, 0, cam.width, cam.height);
    ctx.save();
    clipCity(ctx, cam);
    this.paint(ctx, cam, dpr, night);
    stations?.drawHalls(ctx, cam);
    rail?.draw(ctx, cam, night);
    ctx.restore();
    this.fog.night = night;
    this.fog.draw(ctx, cam, 0);
  }

  /** The art alone. */
  paint(ctx: CanvasRenderingContext2D, cam: CityView, dpr: number, night: boolean) {
    const ready = loaded(this.overview);
    if (ready) {
      ctx.drawImage(this.overview, cam.ox, cam.oy, SF_ART.width * cam.scale, SF_ART.height * cam.scale);
    } else if (!this.overview.complete && performance.now() - this.started < 1200) return;

    const { target, base, detail } = cityTiles(cam, dpr, this.index);
    if (target > BASE_LEVEL) void this.loadIndex();
    const next = new Map<string, Tile>();
    const snap = (n: number) => Math.round(n * dpr) / dpr;
    const paint = ({ image, ref }: Tile) => {
      const p = cam.screen(ref);
      const ratio = cam.scale / ref.scale;
      // Snap both sides of each join to the same device pixel. Edge tiles
      // can be cropped, so the bitmap supplies the actual width and height.
      const x = snap(p.x), y = snap(p.y);
      const w = snap(p.x + image.naturalWidth * ratio) - x;
      const h = snap(p.y + image.naturalHeight * ratio) - y;
      if (x < cam.width && y < cam.height && x + w > 0 && y + h > 0) ctx.drawImage(image, x, y, w, h);
    };
    const request = (ref: CityTile) => {
      let tile = this.tiles.get(ref.url);
      if (!tile || tile.retry) {
        const image = this.load(ref.url, ref.z === BASE_LEVEL ? "high" : "auto");
        const delay = Math.min((tile?.delay ?? 750) * 2, 30_000);
        tile = { ref, image, delay };
        // A failed Image is complete but cannot be drawn. Keep the fallback
        // visible and retry only if the same request is still on screen.
        image.onerror = () => {
          if (this.tiles.get(ref.url)?.image !== image) return;
          setTimeout(() => {
            const current = this.tiles.get(ref.url);
            if (current?.image !== image) return;
            current.retry = true;
            this.redraw();
          }, delay);
          this.redraw();
        };
      }
      next.set(ref.url, tile);
      return tile;
    };
    const bottom = ready && target === 0 ? [] : base.map(request);
    const top = detail.map(request);
    const waiting = (t: Tile) => !t.image.complete;
    const transitioning = bottom.some(waiting) || top.some(waiting) || (target > BASE_LEVEL && !this.index);
    const previous: Tile[] = [];
    // Bound retained decoded images by pixel count, not number of files.
    let spare = 12 * 1024 * 1024;
    for (const [key, tile] of this.tiles) {
      if (next.has(key)) continue;
      const { image } = tile;
      if (!image.complete) image.removeAttribute("src");
      if (!loaded(image)) continue;
      if (transitioning) previous.push(tile);
      const pixels = image.naturalWidth * image.naturalHeight;
      if (spare >= pixels) { next.set(key, tile); spare -= pixels; }
    }
    // Draw back-to-front, placing the requested tiles above stale detail.
    if (bottom.some(waiting)) previous.filter((t) => t.ref.z < BASE_LEVEL).forEach(paint);
    bottom.filter((t) => loaded(t.image)).forEach(paint);
    if (target > BASE_LEVEL || bottom.some(waiting)) {
      previous.filter((t) => t.ref.z > BASE_LEVEL).sort((a, b) => a.ref.z - b.ref.z).forEach(paint);
    }
    top.filter((t) => loaded(t.image)).forEach(paint);
    this.tiles = next;
    if (night) {
      ctx.save();
      gradeNight(ctx, cam.width, cam.height);
      ctx.restore();
    }
  }
}

export function clipCity(ctx: CanvasRenderingContext2D, cam: CityView) {
  ctx.beginPath();
  for (const { x0, y0, x1, y1 } of SF_DRAWN.rects) {
    ctx.rect(cam.ox + x0 * cam.scale, cam.oy + y0 * cam.scale, (x1 - x0) * cam.scale, (y1 - y0) * cam.scale);
  }
  ctx.clip();
}

export type Box = { x: number; y: number; w: number; h: number; stop?: Stop };
export const overlap = (a: Box, b: Box) => a.x < b.x + b.w + 4 && b.x < a.x + a.w + 4 && a.y < b.y + b.h + 3 && b.y < a.y + a.h + 3;
const face = "-apple-system,system-ui,sans-serif";
const lineUnit = (s: number) => clamp(Math.sqrt(s), 0.55, 1.6) + clamp((s - 8) / 80, 0, 0.7);
const order: Mode[] = ["bart", "metro", "cable", "f", "train"];

type Segment = { x: number; y: number; dx: number; dy: number };
const BAND = 16;

// Index the actual drawn segments in horizontal strips of map space once.
// A moving vehicle can trigger name layout several times a second.
class TrackPath {
  readonly path = new Path2D();
  private bands = new Map<number, Segment[]>();

  constructor(paths: RailRoute["paths"] = []) { this.add(paths); }

  add(paths: RailRoute["paths"]) {
    for (const points of paths) points.forEach(([x, y], i) => {
      if (!i) return this.path.moveTo(x, y);
      this.path.lineTo(x, y);
      const [u, v] = points[i - 1]!;
      const segment = { x, y, dx: u - x, dy: v - y };
      for (let k = Math.floor(Math.min(y, v) / BAND); k <= Math.floor(Math.max(y, v) / BAND); k++) {
        const band = this.bands.get(k) ?? [];
        band.push(segment);
        this.bands.set(k, band);
      }
    });
  }

  // GTFS platform coordinates can sit a little to one side of the drawn
  // line. Correct that at load time, leaving distant outliers untouched.
  nearest(stop: Pt, best: { point: Pt; distance: number }) {
    for (let k = Math.floor((stop.y - 2) / BAND); k <= Math.floor((stop.y + 2) / BAND); k++) {
      for (const { x, y, dx, dy } of this.bands.get(k) ?? []) {
        const length2 = dx * dx + dy * dy;
        if (!length2) continue;
        const t = clamp(((stop.x - x) * dx + (stop.y - y) * dy) / length2, 0, 1);
        const u = x + t * dx, v = y + t * dy;
        const distance = Math.hypot(stop.x - u, stop.y - v);
        if (distance < best.distance) {
          best.point = { x: u, y: v };
          best.distance = distance;
        }
      }
    }
  }

  crosses(cam: CityView, box: Box, width: number) {
    const centre = cam.world({ x: box.x + box.w / 2, y: box.y + box.h / 2 });
    const rx = (box.w + width + 4) / (2 * cam.scale);
    const ry = (box.h + width + 4) / (2 * cam.scale);
    for (let k = Math.floor((centre.y - ry) / BAND); k <= Math.floor((centre.y + ry) / BAND); k++) {
      const band = this.bands.get(k);
      if (!band) continue;
      for (const { x, y, dx, dy } of band) {
        // Separating axes of a segment and an expanded label rectangle.
        // The third test keeps open space beside diagonal tracks available.
        const u = centre.x - x, v = centre.y - y;
        if (u < Math.min(0, dx) - rx || u > Math.max(0, dx) + rx ||
            v < Math.min(0, dy) - ry || v > Math.max(0, dy) + ry) continue;
        if (Math.abs(u * dy - v * dx) <= rx * Math.abs(dy) + ry * Math.abs(dx)) return true;
      }
    }
    return false;
  }
}

/** One halo per mode so shared tracks and opposite directions read as a
 * continuous line. Only the offset Market paths depend on zoom. */
export class RailLayer {
  filter?: Mode;
  private corridors = new Map<"bart" | "f", RailRoute["paths"]>();
  private lanes = new Map<"bart" | "f", TrackPath>();
  private laneScale = 0;
  private paths = new Map<Mode, TrackPath>();
  private lines = new Map<string, TrackPath>();
  highlight?: { line: string; color: string; direction?: number; stops?: { stop: Stop; scale: number }[]; path?: TrackPath };
  labels: Box[] = [];
  /** Exit signs, which station names and vehicle badges keep clear of. */
  signs: Box[] = [];
  // The side of its stop that each name was on, for as long as the map stays put.
  private sides = new Map<string, number>();
  private sidesFor = "";
  private buses?: TrackPath;
  /** Every Muni bus stop, once for all its lines. */
  private busStops: Stop[] = [];
  busesHidden = false;
  /** Whether the bus lines are drawn, when none is picked out. */
  busRoutes = true;
  /** Whether streetcar and cable car tracks are drawn. They come and go with their vehicles. */
  streetRail = true;
  /** What the page has over the map, which names keep clear of. */
  controls: Box[] = [{ x: 8, y: 8, w: 49, h: 178 }];
  /** The new home draws the tracks and the names of neighborhoods itself. */
  tracksAndAreas = true;
  /** Whether stops have their names beside them. */
  names = true;
  /** Whether a station has a service that the rider has not switched off. */
  shows: (stop: Stop) => boolean = () => true;
  private drawn: { track: TrackPath; width: number }[] = [];
  private platforms = new Map<Stop, Pt>();
  private readonly stops: { stop: Stop; scale: number }[];
  readonly byLine = new Map<string, Mode>();

  constructor(readonly data: Network) {
    // A Daly City short turn shares the tunnel but ends inside the frame.
    // Use one through service to cover the entire shared tunnel.
    const through = data.routes.filter((r) => r.mode === "bart")
      .flatMap((r) => r.paths).find((p) => p[0]?.[1] === SF_ART.height);
    for (const r of data.routes) {
      this.byLine.set(r.line, r.mode);
      const line = new TrackPath(r.paths);
      this.lines.set(r.line, line);
      if (r.mode === "bart" && this.paths.has(r.mode)) continue;
      const path = this.paths.get(r.mode) ?? new TrackPath();
      // Drawing both travel directions puts two sets of sleepers out of phase.
      const paths = r.mode === "bart" && through ? [through] :
        r.mode === "bart" || r.mode === "train" ? r.paths.slice(0, 1) : r.paths;
      if (r.mode === "bart" || r.mode === "f") this.corridors.set(r.mode, paths);
      path.add(paths);
      this.paths.set(r.mode, path);
    }
    for (const stop of data.stops) {
      const best = { point: stop as Pt, distance: 2 };
      for (const line of stop.lines) {
        const mode = this.byLine.get(line);
        const path = mode === "bart" || mode === "train" ? this.paths.get(mode) : this.lines.get(line);
        path?.nearest(stop, best);
      }
      this.platforms.set(stop, best.point);
    }
    this.stops = data.stops.map((stop) => ({ stop, scale: nameScale(stop, this.byLine) }))
      .sort((a, b) => a.scale - b.scale);
  }

  highlightLine(line: string, color: string, direction: number, positions: Label[]) {
    // Bus geometry is clipped into shared fragments at intersections.
    // Keep all fragments so both directions retain a continuous route.
    const route = this.data.routes.find(r => r.line === line);
    const paths = route?.paths.filter((_, i) => route.directions?.[i] === direction);
    const path = paths?.length ? new TrackPath(paths) : undefined;
    const stops = positions.map(p => {
      const platform = this.data.stops.find(s => s.name === p.name && s.x === p.x && s.y === p.y && s.lines.includes(line));
      const stop = platform ?? { ...p, lines: [line] };
      return { stop, scale: platform ? nameScale(platform, this.byLine) : 5 };
    }).sort((a, b) => a.scale - b.scale);
    this.highlight = { line, color, direction, path, stops };
  }

  /** A picked line that there is something to draw of. */
  get lit(): boolean {
    return !!this.highlight && !!(this.highlight.path ?? this.lines.get(this.highlight.line));
  }

  setBuses(data: BusNetwork) {
    const path = new TrackPath();
    const poles = new Map<string, Stop>();
    for (const { line, paths, stops } of data.routes) {
      for (const { name, x, y, variant } of line.includes(":") ? [] : stops ?? []) {
        if (variant) continue;
        const key = `${name}@${x},${y}`;
        const pole = poles.get(key);
        if (!pole) poles.set(key, { name, x, y, lines: [line] });
        else if (!pole.lines.includes(line)) pole.lines.push(line);
      }
      const service = new TrackPath(paths);
      if (paths.some((p) => p.length > 1)) this.lines.set(line, service);
      path.add(paths);
    }
    this.buses = path;
    // One that shares its corner with a rail stop of the same name is on that stop's board.
    this.busStops = [...poles.values()].filter(p => !this.data.stops.some(s => s.name === p.name && Math.hypot(s.x - p.x, s.y - p.y) <= 8));
  }

  busStop(name: string, near: Pt) {
    const away = (s: Stop) => Math.hypot(s.x - near.x, s.y - near.y);
    return this.busStops.filter(s => s.name === name).sort((a, b) => away(a) - away(b))[0];
  }

  /** The bus stops on show: at street scale, unless a line or a kind of train is picked out. */
  private corners(cam: CityView) {
    return this.highlight || this.filter || this.busesHidden || cam.scale < BUS_ROUTES ? [] : this.busStops;
  }

  private stopPoint(cam: CityView, stop: Stop) {
    const mode = this.byLine.get(stop.lines[0]!);
    const point = this.platforms.get(stop) ?? stop;
    return cam.screen(this.filter || this.highlight || !mode ? point : marketPoint(point, mode, cam.scale));
  }

  includes(stop: Stop) {
    if (this.highlight && this.lines.has(this.highlight.line)) return stop.lines.includes(this.highlight.line);
    return (!!this.highlight || this.shows(stop)) && (!this.filter || stop.lines.some(line => this.byLine.get(line) === this.filter));
  }

  hit(cam: CityView, tap: Pt, radius = 22) {
    const label = this.labels.find((l) => l.stop && tap.x >= l.x && tap.y >= l.y && tap.x <= l.x + l.w && tap.y <= l.y + l.h);
    if (label) return label.stop;
    let closest: Stop | undefined;
    for (const { stop, scale } of this.highlight?.stops ?? this.stops) {
      if (!this.includes(stop) || (!this.highlight && scale && cam.scale < VEHICLE_DETAIL)) continue;
      const p = this.stopPoint(cam, stop);
      const d = Math.hypot(p.x - tap.x, p.y - tap.y);
      if (d < radius) { radius = d; closest = stop; }
    }
    for (const stop of this.corners(cam)) {
      const p = cam.screen(stop);
      const d = Math.hypot(p.x - tap.x, p.y - tap.y);
      if (d < radius) { radius = d; closest = stop; }
    }
    return closest;
  }

  draw(ctx: CanvasRenderingContext2D, cam: CityView, night: boolean) {
    const s = cam.scale;
    const unit = lineUnit(s);
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.save();
    ctx.translate(cam.ox, cam.oy);
    ctx.scale(s, s);
    ctx.beginPath();
    ctx.rect(0, 0, SF.width, SF.height);
    ctx.clip();
    // With a selection, keep only the chosen service on the basemap,
    // including where multiple lines would otherwise share a corridor.
    this.drawn = [];
    const active = this.highlight;
    // Bus geometry loads on demand. Keep the network until we can
    // actually draw the selected service, including during retries.
    const line = active && (active.path ?? this.lines.get(active.line));
    if (!line && !this.filter && this.busRoutes && this.buses && s >= BUS_ROUTES) {
      ctx.save();
      ctx.globalAlpha = .84;
      ctx.lineWidth = 1.25 * unit / s;
      ctx.strokeStyle = night ? "#ff8580" : "#c5373f";
      this.drawn.push({ track: this.buses, width: 1.25 * unit });
      ctx.stroke(this.buses.path);
      ctx.restore();
    }
    const activeMode = active && this.byLine.get(active.line);
    const paint = (bart: boolean, stroke: () => void) => {
      if (!bart) return stroke();
      // Split at the shore so the Ferry Building and bay get a single
      // translucent stroke, without an opaque or compounded halo.
      const shore = 1060;
      for (const [left, right, alpha] of [[0, shore, 1], [shore, SF.width, .32]] as const) {
        if (cam.ox + right * s < 0 || cam.ox + left * s > cam.width) continue;
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, 0, right - left, SF.height);
        ctx.clip();
        ctx.globalAlpha = alpha;
        stroke();
        ctx.restore();
      }
    };
    const separate = !line && !this.filter && s < 7;
    if (separate && this.laneScale !== s) {
      this.laneScale = s;
      for (const [mode, paths] of this.corridors) {
        this.lanes.set(mode, new TrackPath(marketLanes(paths, mode, s)));
      }
    }
    for (const mode of line ? [] : order) {
      if (this.filter ? this.filter !== mode : isStreetRail(mode) && !this.streetRail) continue;
      const path = separate && (mode === "bart" || mode === "f") ? this.lanes.get(mode) : this.paths.get(mode);
      if (!path) continue;
      const strokes = trackStrokes(mode, night);
      const weight = trackUnit(s);
      this.drawn.push({ track: path, width: strokes[0]![0] * weight });
      if (this.tracksAndAreas) paint(mode === "bart", () => {
        // Over the bay leave the bridge visible through a single faint stroke.
        strokeTrack(ctx, path.path, ctx.globalAlpha < 1 ? [strokes[1]!] : strokes, weight / s);
      });
    }
    // A selection uses that service's actual branches and both directions,
    // even when the rest of the bus network is hidden at city scale.
    if (line && active) {
      const width = clamp(7 * unit, 5, activeMode === "train" ? 8 : 13);
      this.drawn.push({ track: line, width: width + 6 });
      paint(activeMode === "bart", () => {
        for (const [color, extra] of [["#132f45", 6], ["#fff", 3], [active.color, 0]] as const) {
          // Composite the underwater line just once. Stacking the two
          // casings under it at 32% each would reach 69% opacity.
          if (extra && ctx.globalAlpha < 1) continue;
          ctx.strokeStyle = color;
          ctx.lineWidth = (width + extra) / s;
          ctx.stroke(line.path);
        }
      });
    }
    ctx.restore();
  }

  drawStops(ctx: CanvasRenderingContext2D, cam: CityView, night: boolean, vehicles: Box[], selected?: Stop, panel?: Box) {
    const s = cam.scale;
    const unit = lineUnit(s);
    const paper = night ? "#14273f" : "#fffef8";
    const ink = night ? "#eef7ff" : "#132f45";
    ctx.lineCap = ctx.lineJoin = "round";
    const dot = (p: Pt, r: number, c: string, w: number) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
      ctx.fillStyle = paper;
      ctx.fill();
      ctx.lineWidth = w;
      ctx.strokeStyle = c;
      ctx.stroke();
    };
    const visible = (this.highlight?.stops ?? this.stops).filter(({ stop, scale }) => {
      if (!this.includes(stop)) return false;
      if (!this.highlight && scale && s < VEHICLE_DETAIL && stop !== selected) return false;
      const p = this.stopPoint(cam, stop);
      return p.x > -8 && p.x < cam.width + 8 && p.y > -8 && p.y < cam.height + 8;
    });
    const corners = this.corners(cam);
    // Opened from the list of departures nearby, it can be on show further out.
    for (const stop of selected && this.busStops.includes(selected) && !corners.length ? [selected] : corners) {
      const p = cam.screen(stop);
      if (p.x > -8 && p.x < cam.width + 8 && p.y > -8 && p.y < cam.height + 8) {
        dot(p, stop === selected ? 4 : 3.2, night ? "#ff8580" : "#c5373f", stop === selected ? 2.2 : 1.4);
      }
    }
    const marked = new Set<string>();
    for (const { stop, scale } of visible) {
      if (!this.highlight && s < VEHICLE_DETAIL && marked.has(stop.name)) continue;
      marked.add(stop.name);
      const major = scale === 0;
      dot(this.stopPoint(cam, stop), (major ? 4.2 : this.highlight ? 3 : 2.1) * trackUnit(s), trackInk(night), (major ? 2.3 : 1.3) * trackUnit(s));
    }

    // Labels and vehicle badges share these exclusions. Try another side
    // of the stop or omit its name if the whole label cannot fit.
    this.labels = [...this.controls, ...this.signs];
    if (panel) this.labels.push(panel);
    const names = new Set<string>();
    const occupied = this.labels;
    // A name stays where it is until a vehicle needs the space, instead of
    // hopping back and forth as each one goes by.
    const view = [cam.width, cam.height, s, cam.ox, cam.oy, this.filter, this.highlight?.line, selected?.name].join();
    const sides = this.sidesFor === view ? this.sides : new Map<string, number>();
    this.sides = new Map();
    this.sidesFor = view;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const label = (l: Label, area: boolean, stop?: Stop) => {
      const p = stop ? this.stopPoint(cam, stop) : cam.screen(l);
      if (p.x < 0 || p.x > cam.width || p.y < 0 || p.y > cam.height || names.has(l.name)) return;
      const compact = stop && cam.width < 550 && s < VEHICLE_DETAIL;
      const size = compact ? 11.5 : stop ? clamp(11 + s / 4, 12, 16) : clamp(15 * unit, 11, 16);
      ctx.font = `${area ? 600 : 700} ${size}px ${face}`;
      const w = Math.ceil(ctx.measureText(l.name).width) + (area ? 4 : compact ? 12 : 20);
      const h = area ? 16 : size + (compact ? 8 : 13);
      const gap = stop ? clamp(s, 10, 18) : 19;
      const candidates = area ? [[-w / 2, -h / 2] as const] : [
        [-w - gap, -h - gap / 2], [gap, gap / 2], [gap, -h - gap / 2], [-w - gap, gap / 2],
        [-w - gap, -h / 2], [gap, -h / 2], [-w / 2, -h - gap], [-w / 2, gap],
        [-w - gap * 2, -h - gap * 2], [gap * 2, gap * 2], [gap * 2, -h - gap * 2], [-w - gap * 2, gap * 2],
        [-w - gap, -h - gap * 3], [gap, gap * 3], [gap, -h - gap * 3], [-w - gap, gap * 3],
        [-w * .75, -h - gap * 2], [-w * .25, gap * 2], [-w * .25, -h - gap * 2], [-w * .75, gap * 2],
        [-w / 2, -h - gap * 3], [-w / 2, gap * 3], [-w - gap * 3, -h / 2], [gap * 3, -h / 2],
        [-w - 38, -h - 14], [38, 14], [38, -h - 14], [-w - 38, 14],
      ] as const;
      const side = sides.get(l.name);
      const sideFirst = [...candidates.keys()];
      if (side !== undefined && side < candidates.length) sideFirst.unshift(...sideFirst.splice(side, 1));
      for (const i of sideFirst) {
        const [dx, dy] = candidates[i]!;
        const box = { x: p.x + dx, y: p.y + dy, w, h, stop };
        if (box.x < 5 || box.y < 5 || box.x + w > cam.width - 5 || box.y + h > cam.height - 5 ||
            occupied.some((b) => overlap(b, box)) || vehicles.some((b) => overlap(b, box)) ||
            this.drawn.some(({ track, width }) => track.crosses(cam, box, width))) continue;
        occupied.push(box);
        names.add(l.name);
        this.sides.set(l.name, i);
        const x = box.x + w / 2;
        const y = box.y + h / 2;
        if (area) {
          ctx.lineWidth = 3;
          ctx.strokeStyle = paper;
          ctx.strokeText(l.name, x, y);
          ctx.fillStyle = night ? "#c7d7e8" : "#5d6b6a";
        } else {
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(clamp(p.x, box.x + 7, box.x + w - 7), y);
          ctx.strokeStyle = ink;
          ctx.lineWidth = 1.5;
          ctx.stroke();
          dot(p, stop ? 3 : 4, ink, 2);
          ctx.beginPath();
          ctx.roundRect(box.x, box.y, w, h, h / 2);
          ctx.fillStyle = paper;
          ctx.shadowColor = "#0f22404a";
          ctx.shadowOffsetY = 1.5;
          ctx.shadowBlur = 2;
          ctx.fill();
          ctx.shadowColor = "transparent";
          ctx.fillStyle = ink;
        }
        ctx.fillText(l.name, x, y + 0.5);
        break;
      }
    };
    if (selected) label(selected, false, selected);
    if (this.names) for (const { stop, scale } of visible) if (s >= scale) label(stop, false, stop);
    if (this.tracksAndAreas && !this.filter && !this.highlight) {
      for (const l of this.data.labels) if (l.name === l.name.toUpperCase()) label(l, true);
    }
    if (selected) {
      dot(this.stopPoint(cam, selected), 9, ink, 3);
      dot(this.stopPoint(cam, selected), 4, trackInk(night), 4);
    }
  }
}
