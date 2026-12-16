// Serves the long stand-in map of Market (src/test/long-map.ts: Van Ness to just past Embarcadero,
// stopping short of the Ferry Building) in place of the shipped one, with the shipped map's first
// tiles repeated, so tests on it don't depend on the art's extent.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { longManifest } from "../src/test/long-map.ts";

const MAP_DIR = join(import.meta.dirname, "../public/lidar");

export async function useLongMap(page: Page): Promise<void> {
  await page.route("**/lidar/manifest.json", (r) => r.fulfill({ json: longManifest }));
  await page.route(/\/lidar\/z(\d)\/(\d+)_(\d+)\.jpg$/, (r) => {
    const [, z, col, row] = r.request().url().match(/\/lidar\/z(\d)\/(\d+)_(\d+)\.jpg$/)!;
    const [cols, rows] = z === "0" ? [3, 5] : [2, 3];
    return r.fulfill({ body: readFileSync(join(MAP_DIR, `z${z}`, `${Number(col) % cols}_${Number(row) % rows}.jpg`)), contentType: "image/jpeg" });
  });
}
