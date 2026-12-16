// A stand-in for the wide art: a T-shaped map inside its bounding rectangle. Market's body runs the
// height of the map, 420 m either side of the street; the bay end carries on past the Ferry Building
// over the water; a strip follows the Embarcadero to the left of Market. The rest of the rectangle
// (most of the left side, and a margin at the bottom) is undrawn.
// There are no tiles for it: the phone tests paint flat stand-ins. Used where a test needs a wide
// map whose extent doesn't change with the art.
import type { MapManifest } from "@tms/shared";
import type { Rect } from "../map/extent";

export const wideManifest: MapManifest = {
  width: 10752,
  height: 25600,
  tileSize: 512,
  levels: [
    { scale: 1, cols: 21, rows: 50, path: "lidar/z0/{col}_{row}.jpg" },
    { scale: 0.5, cols: 11, rows: 25, path: "lidar/z1/{col}_{row}.jpg" },
    { scale: 0.25, cols: 6, rows: 13, path: "lidar/z2/{col}_{row}.jpg" },
  ],
  origin: { lat: 37.777502, lon: -122.416318 },
  georef: [-4.29123, 4.36801, 7989.79, 3.06893, 3.04642, 11798.09],
  pxPerMetre: 6.1233,
  note: "Test only: a wide T-shaped map, Castro to the bay, with the Embarcadero strip.",
};

/** Market +-420 m, top of the map to the body's bay end. */
export const BODY: Rect = { x0: 5390, y0: 0, x1: 10617, y1: 23361 };
/** The narrow body drawn first, before the columns either side of it: Market +-135 m. */
export const SPINE: Rect = { x0: 7168, y0: 0, x1: 8838, y1: 23361 };
/** The Ferry Building, the piers and the water behind them. */
export const BAY: Rect = { x0: 5390, y0: 23361, x1: 10617, y1: 25177 };
/** The Embarcadero south-east of Market: to the left on screen. */
export const STRIP: Rect = { x0: 429, y0: 22455, x1: 5658, y1: 24269 };

const file = (rects: Rect[]) => ({ rects: rects.map((r) => [r.x0, r.y0, r.x1, r.y1]) });
/** What lidar/extent.json holds for the finished wide map, and for the waterfront-first version of it. */
export const wideExtent = file([BODY, BAY, STRIP]);
export const spineExtent = file([SPINE, BAY, STRIP]);

/** Where the Ferry Building and Market's centreline are on this map, in map px. */
export const FERRY = { x: 8140, y: 23966 };
export const MARKET_X = 8075;

/** The shoreline's y at x: level behind the Ferry Building, climbing the screen along the Embarcadero to the left. */
const shoreY = (x: number) => 24080 - Math.max(0, FERRY.x - x) * 0.09;
const inside = (r: Rect, x: number, y: number) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1;

/**
 * The stand-in water mask's value at a map px, 0 to 255: water beyond the shoreline inside the bay
 * end and the strip, feathered over 12 map px, with a few piers of land reaching out into it.
 */
export function waterAt(x: number, y: number): number {
  if (!inside(BAY, x, y) && !inside(STRIP, x, y)) return 0;
  const shore = shoreY(x);
  let depth = y - shore;
  // Piers: every 900 px a finger 160 px wide and 520 px long; the Ferry Building's own is wider and shorter.
  const along = ((x % 900) + 900) % 900;
  if (along < 160 && depth < 520) depth = Math.min(depth, Math.max(-1, Math.min(along, 160 - along, 520 - depth) * -1));
  if (Math.abs(x - FERRY.x) < 300 && depth < 150) depth = -1;
  return Math.round(Math.max(0, Math.min(1, depth / 12)) * 255);
}
