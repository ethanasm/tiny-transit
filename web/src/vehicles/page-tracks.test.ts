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
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "node_modules" || e.name === "dist" || e.name.startsWith(".")) return [];
    const path = join(dir, e.name);
    return e.isDirectory() ? sources(path) : /\.tsx?$/.test(e.name) ? [path] : [];
  });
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

  it("is the only place the page and its tests build tracks", () => {
    const files = [...sources(join(WEB, "src")), ...sources(join(WEB, "e2e"))];
    expect(files.map((f) => relative(WEB, f))).toContain(join("src", "main.ts"));
    expect(files.some((f) => relative(WEB, f).startsWith("e2e"))).toBe(true);
    const building = files.filter((f) => /new\s+Tracks\s*\(/.test(readFileSync(f, "utf8"))).map((f) => relative(WEB, f).split("\\").join("/"));
    expect(building.sort()).toEqual(Object.keys(MAY_BUILD).sort());
  });
});
