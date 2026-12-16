// The north-up art has its own tile scales and image coordinates. Unlike the
// Market Street canvas this only redraws on camera, data and tile changes.
import { EdgeFog } from "./fog";
import { gradeNight } from "./lighting";
import { type BusNetwork, type Label, type Mode, type Network, type RailRoute, type Stop, BUS_ROUTES, SF, SF_ART, SF_DRAWN, SfCamera, clamp, modes, nameScale } from "./sf";
import { BASE_LEVEL, type CityTile, type DetailIndex, cityTiles, detailIndex } from "./sf-tiles";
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

  draw(ctx: CanvasRenderingContext2D, cam: SfCamera, dpr: number, night: boolean, rail?: RailLayer) {
    ctx.fillStyle = night ? "#283c60" : "#eaeef3";
    ctx.fillRect(0, 0, cam.width, cam.height);
    ctx.save();
    clipCity(ctx, cam);
    this.drawTiles(ctx, cam, dpr, night);
    rail?.draw(ctx, cam, night);
    ctx.restore();
    this.fog.night = night;
    this.fog.draw(ctx, cam, 0);
  }

  private drawTiles(ctx: CanvasRenderingContext2D, cam: SfCamera, dpr: number, night: boolean) {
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

export function clipCity(ctx: CanvasRenderingContext2D, cam: SfCamera) {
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
const order: Mode[] = ["metro", "bart", "cable", "f", "train"];

function makePath(paths: RailRoute["paths"]) {
  const path = new Path2D();
  for (const ps of paths) ps.forEach(([x, y], i) => i ? path.lineTo(x, y) : path.moveTo(x, y));
  return path;
}

/** One halo per mode so shared tracks and opposite directions read as a
 * continuous line. Path2D is built once, independent of zoom and night. */
export class RailLayer {
  private paths = new Map<Mode, Path2D>();
  private lines = new Map<string, Path2D>();
  highlight?: { line: string; color: string };
  labels: Box[] = [];
  private buses?: Path2D;
  private readonly stops: { stop: Stop; scale: number }[];
  readonly byLine = new Map<string, Mode>();

  constructor(readonly data: Network) {
    // A Daly City short turn shares the tunnel but ends inside the frame.
    // Use a through train for the single dashed line, starting at the south edge.
    const through = data.routes.filter((r) => r.mode === "bart")
      .flatMap((r) => r.paths).find((p) => p[0]?.[1] === SF_ART.height);
    for (const r of data.routes) {
      this.byLine.set(r.line, r.mode);
      const line = makePath(r.paths);
      this.lines.set(r.line, line);
      // In SF all BART services share one tunnel. Stroking it again in
      // reverse puts the dashes out of phase, filling the gaps on zoom.
      if (r.mode === "bart" && this.paths.has(r.mode)) continue;
      const path = this.paths.get(r.mode) ?? new Path2D();
      path.addPath(r.mode === "bart" ? makePath(through ? [through] : r.paths.slice(0, 1)) : line);
      this.paths.set(r.mode, path);
    }
    this.stops = data.stops.map((stop) => ({ stop, scale: nameScale(stop, this.byLine) }))
      .sort((a, b) => a.scale - b.scale);
  }

  setBuses(data: BusNetwork) {
    const path = new Path2D();
    for (const { line, paths } of data.routes) {
      const service = makePath(paths);
      this.lines.set(line, service);
      path.addPath(service);
    }
    this.buses = path;
  }

  hit(cam: SfCamera, tap: Pt) {
    const label = this.labels.find((l) => l.stop && tap.x >= l.x && tap.y >= l.y && tap.x <= l.x + l.w && tap.y <= l.y + l.h);
    if (label) return label.stop;
    let closest: Stop | undefined;
    let radius = 22;
    for (const { stop, scale } of this.stops) {
      if (scale && cam.scale < 1.4) continue;
      const p = cam.screen(stop);
      const d = Math.hypot(p.x - tap.x, p.y - tap.y);
      if (d < radius) { radius = d; closest = stop; }
    }
    return closest;
  }

  draw(ctx: CanvasRenderingContext2D, cam: SfCamera, night: boolean) {
    const s = cam.scale;
    const unit = lineUnit(s);
    const color = (mode: Mode) => modes[mode][night ? 2 : 1];
    const paper = night ? "#14273f" : "#fffef8";
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.save();
    ctx.translate(cam.ox, cam.oy);
    ctx.scale(s, s);
    ctx.beginPath();
    ctx.rect(0, 0, SF.width, SF.height);
    ctx.clip();
    if (this.buses && s >= BUS_ROUTES) {
      ctx.save();
      ctx.globalAlpha = .84;
      ctx.lineWidth = 1.25 * unit / s;
      ctx.strokeStyle = night ? "#ff8580" : "#c5373f";
      ctx.stroke(this.buses);
      ctx.restore();
    }
    const active = this.highlight;
    const activeMode = active && this.byLine.get(active.line);
    const paint = (bart: boolean, stroke: () => void, selected = false) => {
      if (!bart) return stroke();
      // BART remains underground under the Ferry Building and across the
      // bay. Clip the same path twice so the dashes continue in phase
      // and the white halo fades along with the rail.
      const shore = 1060;
      for (const [left, right, alpha] of [[0, shore, 1], [shore, SF.width, .32]] as const) {
        // The selected service already covers the entire bay crossing.
        if (!selected && activeMode === "bart" && left === shore) continue;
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
    for (const mode of order) {
      const path = this.paths.get(mode);
      if (!path) continue;
      const weight = mode === "train" ? Math.min(unit, 1.15) : unit;
      const w = (mode === "bart" || mode === "train" ? 5.8 : 4.5) * weight;
      paint(mode === "bart", () => {
        ctx.strokeStyle = paper;
        ctx.lineWidth = (w + 2.9 * weight) / s;
        ctx.stroke(path);
        ctx.lineWidth = w / s;
        ctx.strokeStyle = color(mode);
        if (mode === "bart") ctx.setLineDash([9 * unit / s, 7 * unit / s]);
        ctx.stroke(path);
      });
    }
    // A selection uses that service's actual branches and both directions,
    // even when the rest of the bus network is hidden at city scale.
    const line = active && this.lines.get(active.line);
    if (line && active) {
      const width = clamp(7 * unit, 5, activeMode === "train" ? 8 : 13);
      paint(activeMode === "bart", () => {
        for (const [color, extra] of [["#132f45", 6], ["#fff", 3], [active.color, 0]] as const) {
          // Composite the underwater line just once. Stacking the two
          // casings under it at 32% each would reach 69% opacity.
          if (extra && ctx.globalAlpha < 1) continue;
          ctx.strokeStyle = color;
          ctx.lineWidth = (width + extra) / s;
          ctx.stroke(line);
        }
      }, true);
    }
    ctx.restore();
  }

  drawStops(ctx: CanvasRenderingContext2D, cam: SfCamera, night: boolean, vehicles: Box[], selected?: Stop, panel?: Box) {
    const s = cam.scale;
    const unit = lineUnit(s);
    const color = (mode: Mode) => modes[mode][night ? 2 : 1];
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
    const visible = this.stops.filter(({ stop, scale }) => {
      if (scale && s < 1.4 && stop !== selected) return false;
      const p = cam.screen(stop);
      return p.x > -8 && p.x < cam.width + 8 && p.y > -8 && p.y < cam.height + 8;
    });
    for (const { stop, scale } of visible) {
      const mode = this.byLine.get(stop.lines[0]!) ?? "metro";
      const major = scale === 0;
      dot(cam.screen(stop), (major ? 5.4 : 2.4) * unit, color(mode), (major ? 2.6 : 1.45) * unit);
    }

    // Labels and vehicle badges share these exclusions. Try another side
    // of the stop or omit its name if the whole label cannot fit.
    this.labels = [{ x: 8, y: 8, w: 49, h: 178 }];
    if (panel) this.labels.push(panel);
    const names = new Set<string>();
    const occupied = this.labels;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const label = (l: Label, area: boolean, stop?: Stop) => {
      const p = cam.screen(l);
      if (p.x < 0 || p.x > cam.width || p.y < 0 || p.y > cam.height || names.has(l.name)) return;
      const size = stop ? clamp(11 + s / 4, 12, 16) : clamp(15 * unit, 11, 16);
      ctx.font = `${area ? 600 : 700} ${size}px ${face}`;
      const w = Math.ceil(ctx.measureText(l.name).width) + (area ? 4 : 20);
      const h = area ? 16 : size + 13;
      const gap = stop ? clamp(s, 10, 18) : 19;
      const candidates = area ? [[-w / 2, -h / 2] as const] : [
        [-w - gap, -h - gap / 2], [gap, gap / 2], [gap, -h - gap / 2], [-w - gap, gap / 2],
        [-w - gap * 2, -h - gap * 2], [gap * 2, gap * 2], [gap * 2, -h - gap * 2], [-w - gap * 2, gap * 2],
      ] as const;
      for (const [dx, dy] of candidates) {
        const box = { x: p.x + dx, y: p.y + dy, w, h, stop };
        if (box.x < 5 || box.y < 5 || box.x + w > cam.width - 5 || box.y + h > cam.height - 5 ||
            occupied.some((b) => overlap(b, box)) || vehicles.some((b) => overlap(b, box))) continue;
        occupied.push(box);
        names.add(l.name);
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
          ctx.lineTo(x + (dx < 0 ? 1 : -1) * (w / 2 - 7), y);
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
    for (const { stop, scale } of visible) if (s >= scale) label(stop, false, stop);
    for (const l of this.data.labels) if (l.name === l.name.toUpperCase()) label(l, true);
    if (selected) {
      dot(cam.screen(selected), 9, ink, 3);
      dot(cam.screen(selected), 4, color(this.byLine.get(selected.lines[0]!) ?? "metro"), 4);
    }
  }
}
