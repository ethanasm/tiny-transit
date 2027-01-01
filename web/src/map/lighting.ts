import type { MapManifest } from "@tms/shared";
import type { TileRef } from "./tiles";

export type Lighting = "auto" | "day" | "night";

/** Solar altitude at San Francisco from the UTC instant. This follows local
 * sunrise/sunset through Pacific daylight saving changes even on a device
 * abroad. No device location, network or transit replay clock involved. */
export function isNight(mode: Lighting, ms: number): boolean {
  if (mode !== "auto") return mode === "night";
  const rad = Math.PI / 180;
  const days = ms / 86_400_000 - 10957.5; // since J2000 noon
  const anomaly = rad * (357.529 + 0.98560028 * days);
  const longitude = rad * (280.459 + 0.98564736 * days + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly));
  const tilt = rad * (23.439 - 0.00000036 * days);
  const declination = Math.asin(Math.sin(tilt) * Math.sin(longitude));
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(longitude), Math.cos(longitude));
  const hour = rad * (280.4606 + 360.98564737 * days - 122.4194) - ascension;
  const lat = rad * 37.7749;
  const altitude = Math.sin(lat) * Math.sin(declination) + Math.cos(lat) * Math.cos(declination) * Math.cos(hour);
  return altitude < Math.sin(-0.833 * rad); // upper limb at the horizon, including refraction
}

// lidar/windows.json. Full-size image pixels, y down, independent of tile level.
// The drop from left to right shears the pane along the facade. Tone 4 is a clock.
type Pane = [x: number, y: number, width: number, height: number, drop: number, tone: number];
const glass = ["#fff1bb", "#ffca73", "#ed9654", "#ffe2bb"];
const cell = 512;
const pad = 80;

export class Windows {
  private cells = new Map<number, Pane[]>();

  constructor(m: MapManifest, data?: { width: number; height: number; panes: Pane[] }) {
    if (data?.width !== m.width || data.height !== m.height || !Array.isArray(data.panes)) return;
    for (const p of data.panes) {
      if (!Array.isArray(p) || p.length !== 6 || !p.every(Number.isInteger)) continue;
      const [x, y, w, h, drop, tone] = p;
      if (x < 0 || y < 0 || x >= m.width || y >= m.height || w < 1 || h < 1 || w > 40 || h > 40 || Math.abs(drop) > w || tone < 0 || tone > 4) continue;
      const key = Math.floor(y / cell) * 65536 + Math.floor(x / cell);
      if (!this.cells.has(key)) this.cells.set(key, []);
      this.cells.get(key)!.push(p);
    }
  }

  // Include neighbouring cells so the same pane and its glow continue over joins.
  *near(t: TileRef): Generator<Pane> {
    for (let row = Math.floor((t.y - pad) / cell); row <= (t.y + t.size + pad) / cell; row++) {
      for (let col = Math.floor((t.x - pad) / cell); col <= (t.x + t.size + pad) / cell; col++) {
        for (const p of this.cells.get(row * 65536 + col) ?? []) {
          if (p[0] >= t.x - pad && p[0] < t.x + t.size + pad && p[1] >= t.y - pad && p[1] < t.y + t.size + pad) yield p;
        }
      }
    }
  }
}

/** The same night palette for tiles and the low-resolution overview. */
export function nightBase(img: HTMLImageElement): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const g = c.getContext("2d", { alpha: false })!;
  g.drawImage(img, 0, 0);
  gradeNight(g, c.width, c.height);
  return c;
}

/** A shared night palette for a Market tile or a composited city viewport. */
export function gradeNight(g: CanvasRenderingContext2D, width: number, height: number) {
  g.globalCompositeOperation = "multiply";
  g.fillStyle = "#4c6086";
  g.fillRect(0, 0, width, height);
  g.globalCompositeOperation = "lighter";
  g.fillStyle = "#080e26";
  g.fillRect(0, 0, width, height);
}

/** The new home's daylight: the aerial map a little paler and greyer, with warm sandstone over it. */
export function gradeHome(g: CanvasRenderingContext2D, width: number, height: number) {
  for (const [mode, color, alpha] of [["saturation", "#808080", 0.22], ["source-over", "#808080", 0.1], ["source-over", "#f2ece0", 0.15]] as const) {
    g.globalCompositeOperation = mode;
    g.globalAlpha = alpha;
    g.fillStyle = color;
    g.fillRect(0, 0, width, height);
  }
}

/** Add lit windows to the graded image once per visible tile. */
export function nightTile(img: HTMLImageElement, tile: TileRef, scale: number, windows: Windows): HTMLCanvasElement {
  const c = nightBase(img);
  const g = c.getContext("2d")!;
  g.scale(scale, scale);
  g.translate(-tile.x, -tile.y);
  for (const [x, y, w, h, drop, tone] of windows.near(tile)) {
    const radius = Math.max(w, h) * 2;
    const glow = g.createRadialGradient(x, y, 0, x, y, radius);
    glow.addColorStop(0, "#ff9a382e");
    glow.addColorStop(1, "#ff862000");
    g.fillStyle = glow;
    g.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    g.save();
    g.translate(x, y);
    g.transform(1, drop / w, 0, 1, 0, 0);
    if (tone === 4) {
      // Retain the illustrated hands and numerals.
      g.beginPath();
      g.ellipse(0, 0, w / 2, h / 2, 0, 0, 2 * Math.PI);
      g.clip();
      g.globalCompositeOperation = "source-over";
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(img, 0, 0);
      g.globalCompositeOperation = "multiply";
      g.fillStyle = "#ffe49d";
      g.fillRect(0, 0, c.width, c.height);
    } else {
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 0.88;
      g.fillStyle = glass[tone]!;
      g.fillRect(-w / 2, -h / 2, w, h);
    }
    g.restore();
  }
  return c;
}
