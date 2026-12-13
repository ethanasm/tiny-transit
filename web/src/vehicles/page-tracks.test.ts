// One place builds the tracks vehicles run on: pageTracks. main.ts once built them from the
// laid-out data while every test built them from the static data as served, and the page drew no
// BART with all tests passing. This keeps a second way of building them from coming back.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { manifest, staticData } from "../test/fixtures";
import { layoutTunnels } from "./band";
import { pageTracks } from "./page-tracks";
import { Tracks } from "./place";

const WEB = fileURLToPath(new URL("../..", import.meta.url));
/** Files that may build Tracks themselves, and why. */
const MAY_BUILD: Record<string, string> = {
  "src/vehicles/page-tracks.ts": "the builder",
  "src/vehicles/page-tracks.test.ts": "checks the builder against the class",
  "src/vehicles/place.test.ts": "tests the Tracks class on shapes it makes up",
  "src/vehicles/laid-out.test.ts": "compares the page's tracks with the ones from the data as served",
  "../tools/golden/motion-golden.ts": "the iPhone app's tracks, which it builds from the shapes as served (it does not lay its tunnels out)",
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "node_modules" || e.name === "dist" || e.name.startsWith(".")) return [];
    const path = join(dir, e.name);
    return e.isDirectory() ? sources(path) : /\.tsx?$/.test(e.name) ? [path] : [];
  });
}

/**
 * Whether a file's text builds Tracks or could: `new Tracks(`, or the class taken from place.ts as
 * a value (by name, under another name, with the whole module, by a dynamic import, or handed on
 * by a re-export), whether or not the path carries its extension.
 */
function holdsTracks(code: string): boolean {
  if (/new\s+Tracks\s*\(/.test(code)) return true;
  const PLACE = String.raw`["'][^"']*\/place(?:\.[cm]?[jt]s)?["']`;
  if (new RegExp(String.raw`(?:import|export)\s*\*\s*(?:as\s+\w+\s+)?from\s*${PLACE}`).test(code)) return true;
  if (new RegExp(String.raw`(?:import|require)\s*\(\s*${PLACE}\s*\)`).test(code)) return true;
  for (const m of code.matchAll(new RegExp(String.raw`(?:import|export)\s+(type\s+)?\{([^}]*)\}\s*from\s*${PLACE}`, "g"))) {
    if (m[1]) continue;
    if (m[2]!.split(",").some((n) => /^Tracks(\s+as\s+\w+)?$/.test(n.trim()))) return true;
  }
  return false;
}

describe("pageTracks", () => {
  it("builds the tracks from the laid-out data, and hands that data back", () => {
    const { data, tracks } = pageTracks(staticData, manifest);
    expect(data).toEqual(layoutTunnels(staticData, manifest));
    expect(tracks.staticData).toBe(data);
    const direct = new Tracks(layoutTunnels(staticData, manifest), manifest);
    expect(tracks.all.map((l) => l.ground.pts)).toEqual(direct.all.map((l) => l.ground.pts));
    // The layout moved something: these are not the tracks of the data as served.
    expect(tracks.all.map((l) => l.ground.pts)).not.toEqual(new Tracks(staticData, manifest).all.map((l) => l.ground.pts));
  });

  it("is the only place the page, its tests and the tools build tracks", () => {
    const files = [...sources(join(WEB, "src")), ...sources(join(WEB, "e2e")), ...sources(join(WEB, "..", "tools"))];
    const name = (f: string) => relative(WEB, f).split("\\").join("/");
    expect(files.map(name)).toContain("src/main.ts");
    expect(files.some((f) => name(f).startsWith("e2e/"))).toBe(true);
    expect(files.some((f) => name(f).startsWith("../tools/"))).toBe(true);
    const building = files.filter((f) => holdsTracks(readFileSync(f, "utf8"))).map(name);
    expect(building.sort()).toEqual(Object.keys(MAY_BUILD).sort());
  });

  it("sees the ways a file could get hold of the Tracks class", () => {
    for (const code of [
      "const t = new Tracks(data, m);",
      "const t = new Tracks (data, m);",
      'import { Tracks } from "./vehicles/place";',
      'import { LANES, Tracks as T } from "../vehicles/place";',
      'import * as place from "./place";',
      'const T = (await import("./vehicles/place")).Tracks;',
      'const { Tracks } = require("../../web/src/vehicles/place");',
      'import { Tracks as T } from "../src/vehicles/place.ts";',
      'const T = (await import("../src/vehicles/place.ts")).Tracks;',
      'export { Tracks as Raw } from "./place";',
      'export * from "./vehicles/place";',
    ]) {
      expect(holdsTracks(code), code).toBe(true);
    }
    for (const code of [
      'import type { Tracks } from "./place";',
      'import { LANES, type LineTrack, type Tracks, placeVehicle } from "../vehicles/place";',
      'import { placeVehicle } from "../../web/src/vehicles/place";',
      'import { placesOnArt } from "../ui/places";',
      'import { placesOnArt } from "../ui/places.ts";',
      'export { placeVehicle, type Tracks } from "./place";',
      "const tracks = pageTracks(staticData, manifest).tracks;",
    ]) {
      expect(holdsTracks(code), code).toBe(false);
    }
  });
});
