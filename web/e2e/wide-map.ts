// Serves the wide stand-in map (src/test/wide-map.ts) to a page in place of the shipped one: its
// manifest, an extent file, a water mask, and flat painted tiles made here. Nothing is read from
// the shipped art, so tests on it don't change when the art does.
import { crc32, deflateSync } from "node:zlib";
import type { Page } from "@playwright/test";
import type { MapManifest } from "@tms/shared";
import { BAY, BODY, MARKET_X, SPINE, STRIP, spineExtent, waterAt, wideExtent, wideManifest } from "../src/test/wide-map.ts";

/** An 8-bit PNG, grey (1 channel) or RGB (3), from raw pixels. */
export function png(width: number, height: number, channels: 1 | 3, pixels: Uint8Array): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  head[9] = channels === 1 ? 0 : 2;
  const row = width * channels;
  const raw = Buffer.alloc((row + 1) * height); // each row starts with filter type 0
  for (let y = 0; y < height; y++) raw.set(pixels.subarray(y * row, (y + 1) * row), y * (row + 1) + 1);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}

type Rgb = [number, number, number];
const FOG: Rgb = [234, 238, 243];
const LAND: Rgb = [216, 210, 196];
const ROAD: Rgb = [188, 182, 170];
const SEA: Rgb = [84, 134, 160];

const inside = (r: { x0: number; y0: number; x1: number; y1: number }, x: number, y: number) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1;

/** The stand-in's colour at a map px: fog where nothing is drawn, plain land with Market and cross streets, flat sea. */
function colourAt(x: number, y: number, body: typeof BODY): Rgb {
  if (!inside(body, x, y) && !inside(BAY, x, y) && !inside(STRIP, x, y)) return FOG;
  const w = waterAt(x, y) / 255;
  const road = Math.abs(x - MARKET_X) < 45 || ((y % 640) + 640) % 640 < 26 || ((x % 900) + 900) % 900 > 874;
  const land = road ? ROAD : LAND;
  return [0, 1, 2].map((i) => Math.round(land[i]! + (SEA[i]! - land[i]!) * w)) as Rgb;
}

const tiles = new Map<string, Buffer>();
function paintedTile(z: number, col: number, row: number, body: typeof BODY): Buffer {
  const key = `${z}/${col}/${row}/${body.x0}`;
  let hit = tiles.get(key);
  if (!hit) {
    const size = wideManifest.tileSize;
    const scale = wideManifest.levels[z]!.scale;
    const px = new Uint8Array(size * size * 3);
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        const c = colourAt((col * size + i + 0.5) / scale, (row * size + j + 0.5) / scale, body);
        px.set(c, (j * size + i) * 3);
      }
    }
    hit = png(size, size, 3, px);
    tiles.set(key, hit);
  }
  return hit;
}

let mask: Buffer | null = null;
/** The stand-in water mask: 8-bit grey at a quarter of the map's size. */
export function waterMask(): Buffer {
  if (!mask) {
    const w = Math.ceil(wideManifest.width / 4);
    const h = Math.ceil(wideManifest.height / 4);
    const px = new Uint8Array(w * h);
    for (let j = Math.floor(STRIP.y0 / 4); j < Math.min(h, Math.ceil(BAY.y1 / 4)); j++) {
      for (let i = 0; i < w; i++) px[j * w + i] = waterAt(i * 4 + 2, j * 4 + 2);
    }
    mask = png(w, h, 1, px);
  }
  return mask;
}

export interface WideMapOptions {
  /** Which extent file the art ships: the finished T, the waterfront-first T with a narrow body, or none. */
  extent?: "wide" | "spine" | null;
  /** Whether the art ships a water mask. */
  water?: boolean;
}

export async function useWideMap(page: Page, opts: WideMapOptions = {}): Promise<void> {
  const extent = opts.extent === undefined ? "wide" : opts.extent;
  const body = extent === "spine" ? SPINE : BODY;
  const manifest: MapManifest = wideManifest;
  const missing = { status: 404, body: "not found" };
  await page.route("**/lidar/manifest.json", (r) => r.fulfill({ json: manifest }));
  await page.route("**/lidar/extent.json", (r) => (extent ? r.fulfill({ json: extent === "spine" ? spineExtent : wideExtent }) : r.fulfill(missing)));
  await page.route("**/lidar/water.json", (r) => (opts.water ? r.fulfill({ json: { path: "lidar/water.png", scale: 4 } }) : r.fulfill(missing)));
  await page.route("**/lidar/water.png", (r) => (opts.water ? r.fulfill({ body: waterMask(), contentType: "image/png" }) : r.fulfill(missing)));
  await page.route(/\/lidar\/z(\d)\/(\d+)_(\d+)\.jpg$/, (r) => {
    const [, z, col, row] = r.request().url().match(/\/lidar\/z(\d)\/(\d+)_(\d+)\.jpg$/)!.map(Number) as [number, number, number, number];
    return r.fulfill({ body: paintedTile(z, col, row, body), contentType: "image/png" });
  });
}
