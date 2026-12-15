// Shared waterfront regression points on the shipped map. Fog only changes the presentation.
import { readFileSync } from "node:fs";
import { type MapManifest, type StaticData, project } from "@tms/shared";
import { describe, expect, it } from "vitest";
import { readGreyPng } from "../test/png";
import { drawnArea, drawnDepth, parseExtent } from "./extent";
import { FOG, fogGrid } from "./fog";
import { parseWaterMeta } from "./water";

const map = new URL("../../public/map/", import.meta.url);
const read = (file: string) => JSON.parse(readFileSync(new URL(file, map), "utf8"));
const m = read("manifest.json") as MapManifest;
const art = drawnArea(parseExtent(read("extent.json"), m), m.width, m.height);

describe("the shipped waterfront", () => {
  function depth(x: number, y: number, scale: number) {
    return fogGrid(art, { scale, ox: -x * scale, oy: -y * scale }, 1, 1, FOG.cell, m.pxPerMetre).depth[0]!;
  }

  it("tapers both square corners of the Broadway extension in the overview and retains the close-up art", () => {
    for (const [x, y] of [[13900, 23690], [14001, 24750]] as const) {
      expect(drawnDepth(art, { x, y })).toBeGreaterThan(FOG.inner);
      expect(depth(x, y, 0.2)).toBeLessThan(0);
      expect(depth(x, y, 1)).toBeGreaterThan(FOG.inner);
    }
  });

  it("keeps both Broadway F platforms at the original fog depth down to minimum zoom", () => {
    const data = read("../../../shared/data/static.json") as StaticData;
    const stops = data.places.find((place) => place.id === "embarcadero-broadway")!.stops;
    expect(stops).toHaveLength(2);
    for (const stop of stops) {
      const p = project(m, stop);
      for (const scale of [0.06, 0.2, 0.35, 0.6, 1]) {
        const k = Math.max(scale, FOG.inner / (m.pxPerMetre * FOG.wispMetres));
        expect(depth(p.x, p.y, scale)).toBeCloseTo(Math.min(2 * FOG.inner, drawnDepth(art, p) * k), 3);
      }
    }
  });

  it("restores open water over the stray roof beside the N portal and preserves the seawall", () => {
    const meta = parseWaterMeta(read("water.json"))!;
    const mask = readGreyPng(new URL("water.png", map).pathname);
    const at = (x: number, y: number) => mask.pixels[Math.floor(y / meta.scale) * mask.width + Math.floor(x / meta.scale)];
    expect(meta.flatWater).toEqual([6940, 23940, 7780, 24028]);
    expect(at(7050, 23960)).toBe(255);
    expect(at(7720, 23952)).toBe(255);
    for (let x = 7280; x <= 7510; x += 4) {
      expect(at(x, 23976)).toBe(255);
      expect(at(x, 23920)).toBe(0);
    }
  });
});
