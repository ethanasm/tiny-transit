import type { MapLevel, MapManifest } from "@tms/shared";
import { folder, type MapStyle } from "./style";
import { Windows, nightTile } from "./lighting";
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
export function visibleTiles(m: MapManifest, levelIndex: number, r: { x0: number; y0: number; x1: number; y1: number }): TileRef[] {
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

/** Loads and draws tiles. While a sharper tile loads, the coarsest level fills in underneath. */
export class TileLayer {
  private cache = new Map<string, HTMLImageElement>();

  private night = false;
  private readonly emptyWindows: Windows;
  private windows?: Windows;
  private windowRequest?: Promise<void>;
  private lit = new Map<string, HTMLCanvasElement>();

  setNight(night: boolean): void {
    if (night !== this.night) {
      this.night = night;
      this.lit.clear();
    }
    if (night && !this.windowsReady && !this.windowRequest) {
      // Keep the night palette while the active style loads. A later lighting refresh can retry.
      void this.loadWindows().catch(() => {});
    }
  }

  get windowsReady(): boolean {
    return this.windows !== undefined;
  }

  loadWindows(signal?: AbortSignal): Promise<void> {
    if (this.windowsReady) return Promise.resolve();
    if (this.windowRequest) return this.windowRequest;
    const timeout = AbortSignal.timeout(8_000);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    this.windowRequest = fetch(`${import.meta.env.BASE_URL}${folder(this.style)}/windows.json`, { signal: requestSignal })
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
    private readonly style: MapStyle = "classic",
  ) {
    this.emptyWindows = new Windows(m);
  }

  /**
   * Whether the art for this view is in: every tile on screen has loaded, or failed, at the level
   * the view wants or at the coarsest one that fills in underneath it. Starts loading both, so
   * asking is enough to fetch them. A tile that fails counts: the map is then as drawn as it will
   * be, and nothing should wait on it for good. Style changes require actual art, since
   * a working map can stay on screen instead if the incoming tiles fail.
   */
  covers(cam: Camera, dpr: number, requireArt = false): boolean {
    const { rect, want, coarsest } = this.inView(cam, dpr);
    // Every tile is asked for before any is judged, so one still loading does not hold back the rest.
    const settled = (li: number) =>
      visibleTiles(this.m, li, rect)
        .map((t) => this.image(t.url, true)!)
        .every((img) => img.complete && (!requireArt || img.naturalWidth > 0));
    const coarse = settled(coarsest);
    return want === coarsest ? coarse : settled(want) || coarse;
  }

  /** The part of the map on screen, the level this zoom wants, and the coarsest level. */
  private inView(cam: Camera, dpr: number): { rect: { x0: number; y0: number; x1: number; y1: number }; want: number; coarsest: number } {
    const a = cam.toImage({ x: 0, y: 0 });
    const b = cam.toImage({ x: cam.width, y: cam.height });
    return { rect: { x0: a.x, y0: a.y, x1: b.x, y1: b.y }, want: chooseLevel(this.m.levels, cam.scale * dpr), coarsest: this.m.levels.length - 1 };
  }

  draw(ctx: CanvasRenderingContext2D, cam: Camera, dpr: number): void {
    const { rect, want, coarsest } = this.inView(cam, dpr);
    // A night canvas costs about 1 MiB. Only keep ones used this frame.
    const previous = this.lit;
    this.lit = new Map();
    ctx.imageSmoothingQuality = "high";
    if (want !== coarsest) this.drawLevel(ctx, cam, coarsest, rect, false, previous);
    this.drawLevel(ctx, cam, want, rect, true, previous);
  }

  private drawLevel(ctx: CanvasRenderingContext2D, cam: Camera, li: number, rect: { x0: number; y0: number; x1: number; y1: number }, load: boolean, previous: Map<string, HTMLCanvasElement>): void {
    const level = this.m.levels[li]!;
    for (const t of visibleTiles(this.m, li, rect)) {
      const img = this.image(t.url, load);
      if (!img || !img.complete || img.naturalWidth === 0) continue;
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

  private image(url: string, load: boolean): HTMLImageElement | null {
    let img = this.cache.get(url);
    if (!img && load) {
      img = this.make();
      img.decoding = "async";
      img.src = `${import.meta.env.BASE_URL}${url}`;
      this.cache.set(url, img);
    }
    // The coarse level under a sharper one is loaded all the same, so `covers` asks for nothing
    // that drawing would not.
    if (!img && !load) return this.image(url, true);
    return img ?? null;
  }
}
