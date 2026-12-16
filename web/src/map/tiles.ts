import type { MapLevel, MapManifest } from "@tms/shared";
import { Windows, nightBase, nightTile } from "./lighting";
import type { Camera } from "./view";

/** Index of the level whose scale is nearest (in ratio terms) to the device px per image px on screen. */
export function chooseLevel(levels: MapLevel[], devicePxPerImagePx: number): number {
  let best = 0;
  let bestErr = Infinity;
  levels.forEach((l, i) => {
    const err = Math.abs(Math.log(l.scale / devicePxPerImagePx));
    if (err < bestErr) {
      best = i;
      bestErr = err;
    }
  });
  return best;
}

export interface TileRef {
  col: number;
  row: number;
  url: string;
  /** Footprint in full-resolution image px. Edge tiles may be cut short by the image itself. */
  x: number;
  y: number;
  size: number;
}

/** Tiles of one level overlapping a rectangle given in full-resolution image px. */
export function visibleTiles(m: Pick<MapManifest, "levels" | "tileSize">, levelIndex: number, r: { x0: number; y0: number; x1: number; y1: number }): TileRef[] {
  const level = m.levels[levelIndex]!;
  const size = m.tileSize / level.scale;
  const c0 = Math.max(0, Math.floor(r.x0 / size));
  const r0 = Math.max(0, Math.floor(r.y0 / size));
  const c1 = Math.min(level.cols - 1, Math.floor(r.x1 / size));
  const r1 = Math.min(level.rows - 1, Math.floor(r.y1 / size));
  const out: TileRef[] = [];
  for (let row = r0; row <= r1; row++) {
    for (let col = c0; col <= c1; col++) {
      out.push({ col, row, x: col * size, y: row * size, size, url: level.path.replace("{col}", String(col)).replace("{row}", String(row)) });
    }
  }
  return out;
}

type OverviewGrid = Pick<MapManifest, "width" | "height" | "origin"> & { georef: number[] };

/** Client-side framing and the bundled preview use pixel coordinates from this grid. */
export function matchesGrid(m: MapManifest, grid: OverviewGrid): boolean {
  return grid.width === m.width && grid.height === m.height &&
    grid.origin.lat === m.origin.lat && grid.origin.lon === m.origin.lon &&
    grid.georef.length === m.georef.length && grid.georef.every((n, i) => n === m.georef[i]);
}

/** Loads and draws tiles. Coarse tiles cover missing detail, the overview covers missing coarse tiles. */
export class TileLayer {
  private readonly cache = new Map<string, HTMLImageElement>();
  private pending = new Map<string, HTMLImageElement>();
  private overview?: HTMLImageElement;
  private nightOverview?: HTMLCanvasElement;

  private night = false;
  private readonly emptyWindows: Windows;
  private windows?: Windows;
  private windowRequest?: Promise<void>;
  private lit = new Map<string, HTMLCanvasElement>();

  setNight(night: boolean): void {
    if (night !== this.night) {
      this.night = night;
      this.nightOverview = undefined;
      this.lit.clear();
    }
    if (night && !this.windows && !this.windowRequest) {
      // Keep the night palette while the windows load. A later lighting refresh can retry.
      void this.loadWindows().catch(() => {});
    }
  }

  private loadWindows(): Promise<void> {
    const requestSignal = AbortSignal.timeout(8_000);
    this.windowRequest = fetch(`${import.meta.env.BASE_URL}lidar/windows.json`, { signal: requestSignal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`Window index returned ${r.status}`);
        const data = await r.json();
        requestSignal.throwIfAborted();
        if (data?.width !== this.m.width || data.height !== this.m.height || !Array.isArray(data.panes)) {
          throw new Error("Invalid window index");
        }
        this.windows = new Windows(this.m, data);
        this.lit.clear();
      })
      .finally(() => { this.windowRequest = undefined; });
    return this.windowRequest;
  }

  constructor(
    private readonly m: MapManifest,
    /** Makes an image to load a tile into; tests pass their own. */
    private readonly make: () => HTMLImageElement = () => new Image(),
  ) {
    this.emptyWindows = new Windows(m);
  }

  /** A build-time preview must use the same image space as the live manifest. */
  loadOverview(grid: OverviewGrid, url: string): void {
    if (this.overview || !matchesGrid(this.m, grid)) return;
    const img = this.make();
    this.overview = img;
    img.fetchPriority = "high";
    img.decoding = "async";
    img.src = url;
  }

  /** Start loading both levels. An aligned overview lets the first frame
   * through immediately. Otherwise, wait for one level to settle, counting
   * failed tiles so they cannot keep the map hidden indefinitely. */
  covers(cam: Camera, dpr: number): boolean {
    const { coarse, detail } = this.requestView(cam, dpr);
    if (this.overview?.complete && this.overview.naturalWidth) return true;
    const settled = (t: TileRef) => this.cache.get(t.url)!.complete;
    return coarse.every(settled) || (detail !== undefined && detail.every(settled));
  }

  /** Request the whole view, coarse first. A fling can move through several screens
   * before any image loads. Drop unfinished requests that have left the viewport. */
  private requestView(cam: Camera, dpr: number) {
    const a = cam.toImage({ x: 0, y: 0 });
    const b = cam.toImage({ x: cam.width, y: cam.height });
    const rect = { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
    const want = chooseLevel(this.m.levels, cam.scale * dpr);
    const last = this.m.levels.length - 1;
    const coarse = visibleTiles(this.m, last, rect);
    const detail = want === last ? undefined : visibleTiles(this.m, want, rect);
    const previous = this.pending;
    this.pending = new Map();
    const request = (t: TileRef, priority: "high" | "auto") => {
      let img = this.cache.get(t.url);
      if (!img) {
        img = this.make();
        img.fetchPriority = priority;
        img.decoding = "async";
        img.src = `${import.meta.env.BASE_URL}${t.url}`;
        this.cache.set(t.url, img);
      }
      if (!img.complete) this.pending.set(t.url, img);
    };
    for (const t of coarse) request(t, "high");
    if (detail) for (const t of detail) request(t, "auto");
    for (const [url, img] of previous) {
      if (!img.complete && !this.pending.has(url)) {
        img.removeAttribute("src");
        this.cache.delete(url);
      }
    }
    return { coarse, detail, want, last };
  }

  draw(ctx: CanvasRenderingContext2D, cam: Camera, dpr: number): void {
    const { coarse, detail, want, last } = this.requestView(cam, dpr);
    // A night canvas costs about 1 MiB. Only keep ones used this frame.
    const previous = this.lit;
    this.lit = new Map();
    ctx.imageSmoothingQuality = "high";
    const missing = (t: TileRef) => {
      const img = this.cache.get(t.url)!;
      return !img.complete || !img.naturalWidth;
    };
    if (!detail || detail.some(missing)) {
      const img = this.overview;
      if (img?.complete && img.naturalWidth && coarse.some(missing)) {
        // The preview's rounded dimensions still span the exact full map. Grade it
        // once at its native size, without painting every window in the city.
        const source = this.night ? (this.nightOverview ??= nightBase(img)) : img;
        ctx.drawImage(source, cam.ox, cam.oy, this.m.width * cam.scale, this.m.height * cam.scale);
      }
      this.drawLevel(ctx, cam, last, coarse, previous);
    }
    if (detail) this.drawLevel(ctx, cam, want, detail, previous);
  }

  private drawLevel(ctx: CanvasRenderingContext2D, cam: Camera, li: number, tiles: TileRef[], previous: Map<string, HTMLCanvasElement>): void {
    const level = this.m.levels[li]!;
    for (const t of tiles) {
      const img = this.cache.get(t.url)!;
      if (!img.complete || !img.naturalWidth) continue;
      const s = cam.toScreen({ x: t.x, y: t.y });
      const w = (img.naturalWidth / level.scale) * cam.scale;
      const h = (img.naturalHeight / level.scale) * cam.scale;
      // Overdraw by a hair so tile joins never show a background line.
      if (this.night) {
        const lit = previous.get(t.url) ?? nightTile(img, t, level.scale, this.windows ?? this.emptyWindows);
        this.lit.set(t.url, lit);
        ctx.drawImage(lit, s.x, s.y, w + 0.5, h + 0.5);
      } else {
        ctx.drawImage(img, s.x, s.y, w + 0.5, h + 0.5);
      }
    }
  }
}
