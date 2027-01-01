import { SF_ART, type SfCamera } from "./sf";
import { chooseLevel, type TileRef, visibleTiles } from "./tiles";

export const BASE_LEVEL = 3;
const levels = [1, 2, 4, 8, 16, 32, 64].map((scale, z) => {
  const tileSize = z > BASE_LEVEL ? 1024 : 512;
  return {
    scale, tileSize, cols: Math.ceil(SF_ART.width * scale / tileSize), rows: Math.ceil(SF_ART.height * scale / tileSize),
    path: `sf/z${z}/{col}_{row}.${z > BASE_LEVEL ? "webp" : "jpg"}`,
  };
});

export type DetailIndex = Map<number, Set<string>>;
export function detailIndex(data: { levels: { z: number; tiles: string[] }[] }): DetailIndex {
  return new Map(data.levels.map(({ z, tiles }) => [z, new Set(tiles)]));
}

export interface CityTile extends TileRef { z: number; scale: number }

/** z3 covers the full city. The deeper surveys cover only indexed cells.
 * Asking for just the target level and z3 bounds work on a fast pinch. */
export function cityTiles(cam: SfCamera, dpr: number, index?: DetailIndex) {
  const target = chooseLevel(levels, cam.scale * dpr);
  const a = cam.world({ x: 0, y: 0 });
  const b = cam.world({ x: cam.width, y: cam.height });
  const rect = { x0: a.x, y0: a.y, x1: b.x, y1: Math.min(b.y, cam.drawn.rects[0]!.y1) };
  const refs = (z: number): CityTile[] => {
    const { scale, tileSize } = levels[z]!;
    return visibleTiles({ levels, tileSize }, z, rect)
      .filter((t) => z <= BASE_LEVEL || index?.get(z)?.has(`${t.col}_${t.row}`))
      .map((t) => ({ ...t, z, scale }));
  };
  return {
    target, base: refs(Math.min(target, BASE_LEVEL)),
    detail: target > BASE_LEVEL && index ? refs(target) : [],
  };
}
