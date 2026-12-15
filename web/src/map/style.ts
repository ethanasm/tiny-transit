import type { MapManifest } from "@tms/shared";
import { type Rect, parseExtent } from "./extent";
import { parseWaterMeta } from "./water";

export type MapStyle = "classic" | "lidar";
export interface MapArt {
  style: MapStyle;
  manifest: MapManifest;
  water: string | null;
}

export const folder = (style: MapStyle) => style === "classic" ? "map" : "lidar";

/** Only the art changes. The camera, tracks, fog and trip share the same coordinate system. */
export function aligned(art: MapManifest, base: MapManifest): boolean {
  return art?.width === base.width && art.height === base.height && art.tileSize === base.tileSize
    && art.pxPerMetre === base.pxPerMetre && art.origin?.lat === base.origin.lat && art.origin.lon === base.origin.lon
    && JSON.stringify(art.georef) === JSON.stringify(base.georef)
    && Array.isArray(art.levels) && art.levels.length === base.levels.length && art.levels.length > 0
    && art.levels.every((l, i) => {
      const b = base.levels[i]!;
      return l?.scale === b.scale && l.cols === b.cols && l.rows === b.rows
        && typeof l.path === "string" && l.path.startsWith("lidar/") && !l.path.includes("..")
        && l.path.includes("{col}") && l.path.includes("{row}");
    });
}

/** Optional alternate artwork. A missing file may return the app shell. */
export async function readLidar(base: MapManifest, extent: Rect[] | null): Promise<MapArt | null> {
  const signal = AbortSignal.timeout(8_000);
  const get = async (file: string) => {
    const response = await fetch(`${import.meta.env.BASE_URL}lidar/${file}.json`, { cache: "no-cache", signal });
    if (!response.ok) throw new Error(file);
    return response.json();
  };
  try {
    const manifest: MapManifest = await get("manifest");
    if (!aligned(manifest, base) || !extent) return null;
    const [rawExtent, rawWater] = await Promise.all([get("extent"), get("water")]);
    if (JSON.stringify(parseExtent(rawExtent, base)) !== JSON.stringify(extent)) return null;
    const water = parseWaterMeta(rawWater);
    if (!water) return null;
    // A copied mask description may still name Classic. Never fetch a different style's mask.
    // flatWater paints over debris in the Classic tiles only.
    delete water.flatWater;
    water.path = "lidar/" + water.path.split("/").pop();
    return { style: "lidar", manifest, water: JSON.stringify(water) };
  } catch {
    return null;
  }
}
