// The north-up art has its own tile scales and image coordinates. Unlike the
// Market Street canvas this only redraws on camera, data and tile changes.
import type { Sprites } from "../vehicles/sprites";
import { gradeNight } from "./lighting";
import { type Fix, type Label, type Mode, type Network, type Stop, SF, SfCamera, clamp, modes, opacity } from "./sf";
import { BASE_LEVEL, type CityTile, type DetailIndex, cityTiles, detailIndex } from "./sf-tiles";
import type { Pt } from "./view";

type Tile = { ref: CityTile; image: HTMLImageElement; delay: number; retry?: boolean };
const loaded = (img: HTMLImageElement) => img.complete && img.naturalWidth > 0;

/** Keep the full overview below a dense fallback and the current detail.
 * During zoom transitions, keep drawing the last sharp tiles until the
 * new ones cover the view. Night grading once per viewport avoids holding
 * a second 4 MB bitmap for every high-resolution tile. */
export class CityArt {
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

  draw(ctx: CanvasRenderingContext2D, cam: SfCamera, dpr: number, night: boolean) {
    const ready = loaded(this.overview);
    if (ready) {
      const w = SF.width * cam.scale;
      const h = SF.height * cam.scale;
      if (cam.ox > 0) {
        ctx.drawImage(this.overview, 0, 0, 52, SF.height, 0, cam.oy, cam.ox + 1, h);
        ctx.drawImage(this.overview, SF.width - 46, 0, 46, SF.height, cam.ox + w - 1, cam.oy, cam.ox + 1, h);
      }
      ctx.drawImage(this.overview, cam.ox, cam.oy, w, h);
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

type Box = { x: number; y: number; w: number; h: number; stop?: Stop };
const overlap = (a: Box, b: Box) => a.x < b.x + b.w + 4 && b.x < a.x + a.w + 4 && a.y < b.y + b.h + 3 && b.y < a.y + a.h + 3;
const face = "-apple-system,system-ui,sans-serif";
const order: Mode[] = ["metro", "bart", "cable", "f", "train"];

/** One halo per mode so shared tracks and opposite directions read as a
 * continuous line. Path2D is built once, independent of zoom and night. */
export class RailLayer {
  private paths = new Map<Mode, Path2D>();
  private labels: Box[] = [];
  private landmarks = new Map<Label, Stop>();
  private caltrain = new Image();
  readonly byLine = new Map<string, Mode>();

  constructor(readonly data: Network, private sprites: Sprites, redraw: () => void) {
    for (const r of data.routes) {
      this.byLine.set(r.line, r.mode);
      // In SF all BART services share one tunnel. Stroking it again in
      // reverse puts the dashes out of phase, filling the gaps on zoom.
      if (r.mode === "bart" && this.paths.has(r.mode)) continue;
      const tracks = r.mode === "bart" ? r.paths.slice(0, 1) : r.paths;
      const path = this.paths.get(r.mode) ?? new Path2D();
      for (const ps of tracks) ps.forEach(([x, y], i) => i ? path.lineTo(x, y) : path.moveTo(x, y));
      this.paths.set(r.mode, path);
    }
    // Callouts are drawn away from their anchor. Tapping the name should
    // select the same nearby station as tapping the dot itself.
    for (const label of data.labels) {
      if (label.name === label.name.toUpperCase()) continue;
      let radius = 20;
      for (const stop of data.stops) {
        const distance = Math.hypot(stop.x - label.x, stop.y - label.y);
        if (distance < radius) { this.landmarks.set(label, stop); radius = distance; }
      }
    }
    this.caltrain.onload = redraw;
    this.caltrain.src = import.meta.env.BASE_URL + "sprites/caltrain.svg";
  }

  hit(cam: SfCamera, tap: Pt) {
    const label = this.labels.find((l) => l.stop && tap.x >= l.x && tap.y >= l.y && tap.x <= l.x + l.w && tap.y <= l.y + l.h);
    if (label) return label.stop;
    let closest: Stop | undefined;
    let radius = 22;
    for (const stop of this.data.stops) {
      const p = cam.screen(stop);
      const d = Math.hypot(p.x - tap.x, p.y - tap.y);
      if (d < radius) { radius = d; closest = stop; }
    }
    return closest;
  }

  draw(ctx: CanvasRenderingContext2D, cam: SfCamera, night: boolean, fixes: Fix[], now: number, selected?: Stop) {
    const s = cam.scale;
    const unit = clamp(Math.sqrt(s), 0.55, 1.6) + clamp((s - 8) / 80, 0, 0.7);
    const color = (mode: Mode) => modes[mode][night ? 2 : 1];
    const paper = night ? "#14273f" : "#fffef8";
    const ink = night ? "#eef7ff" : "#132f45";
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.save();
    ctx.translate(cam.ox, cam.oy);
    ctx.scale(s, s);
    for (const mode of order) {
      const path = this.paths.get(mode);
      if (!path) continue;
      const w = (mode === "bart" || mode === "train" ? 5.8 : 4.5) * unit;
      const stroke = () => {
        ctx.strokeStyle = paper;
        ctx.lineWidth = (w + 2.9 * unit) / s;
        ctx.stroke(path);
        ctx.lineWidth = w / s;
        ctx.strokeStyle = color(mode);
        if (mode === "bart") ctx.setLineDash([9 * unit / s, 7 * unit / s]);
        ctx.stroke(path);
      };
      if (mode !== "bart") {
        stroke();
        continue;
      }
      // BART remains underground under the Ferry Building and across the
      // bay. Clip the same path twice so the dashes continue in phase
      // and the white halo fades along with the rail.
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
    }
    ctx.restore();

    const dot = (p: Pt, r: number, c: string, w: number) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
      ctx.fillStyle = paper;
      ctx.fill();
      ctx.lineWidth = w;
      ctx.strokeStyle = c;
      ctx.stroke();
    };
    const visible = this.data.stops.filter((st) => {
      const p = cam.screen(st);
      return p.x > -8 && p.x < cam.width + 8 && p.y > -8 && p.y < cam.height + 8;
    });
    for (const stop of visible) {
      const mode = this.byLine.get(stop.lines[0]!) ?? "metro";
      const major = mode === "bart" || mode === "train";
      if (major || s > 0.4) dot(cam.screen(stop), (major ? 5.4 : 2.4) * unit, color(mode), (major ? 2.6 : 1.45) * unit);
    }

    // Reserve the controls and already chosen callouts. Never put a
    // station name under the zoom buttons or repeat both platforms.
    this.labels = [{ x: 8, y: 8, w: 49, h: 178 }];
    const names = new Set<string>();
    const occupied = this.labels;
    const vehicles: { p: Pt; image: HTMLImageElement; angle: number; alpha: number; length: number }[] = [];
    for (const fix of fixes) {
      const mode = this.byLine.get(fix.line);
      const alpha = opacity(now - fix.time);
      if (!mode || !alpha) continue;
      const p = cam.screen(fix);
      if (p.x < -64 || p.x > cam.width + 64 || p.y < -64 || p.y > cam.height + 64) continue;
      const image = mode === "train" ? this.caltrain : mode === "bart" ? this.sprites.bart_lead :
        mode === "metro" ? this.sprites.lrv : this.sprites.pcc;
      if (!loaded(image)) continue;
      const length = clamp(23 * s, 15, Math.max(58, 1.8 * s));
      vehicles.push({ p, image, angle: (fix.angle + (mode === "train" ? 0 : 180)) * Math.PI / 180, alpha, length });
      occupied.push({ x: p.x - length / 2, y: p.y - length / 2, w: length, h: length });
    }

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
        [gap, -h - gap / 2], [-w - gap, -h - gap / 2], [gap, gap / 2], [-w - gap, gap / 2],
      ] as const;
      for (const [dx, dy] of candidates) {
        const box = { x: p.x + dx, y: p.y + dy, w, h, stop: stop ?? this.landmarks.get(l) };
        if (box.x < 5 || box.y < 5 || box.x + w > cam.width - 5 || box.y + h > cam.height - 5 ||
            occupied.some((b) => overlap(b, box))) continue;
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
    if (s < 1.4) for (const l of this.data.labels) {
      if (l.name !== l.name.toUpperCase()) label(l, false);
    }
    if (s >= 1.4) for (const stop of visible) label(stop, false, stop);
    for (const l of this.data.labels) if (l.name === l.name.toUpperCase()) label(l, true);
    for (const { p, image, angle, alpha, length } of vehicles) {
      const w = Math.max(6, length * image.naturalWidth / image.naturalHeight);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(angle);
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.roundRect(-w / 2 - 1, -length / 2 - 1, w + 2, length + 2, 3);
      ctx.fillStyle = "#fff";
      ctx.strokeStyle = "#132f45";
      ctx.lineWidth = 1.25;
      ctx.fill();
      ctx.stroke();
      ctx.drawImage(image, -w / 2, -length / 2, w, length);
      ctx.restore();
    }
    if (selected) {
      dot(cam.screen(selected), 9, ink, 3);
      dot(cam.screen(selected), 4, color(this.byLine.get(selected.lines[0]!) ?? "metro"), 4);
    }
  }
}
