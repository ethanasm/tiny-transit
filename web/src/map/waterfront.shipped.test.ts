// Shared waterfront regression points on the shipped map.
import { readFileSync } from "node:fs";
import { type MapManifest, type StaticData, project } from "@tms/shared";
import { describe, expect, it } from "vitest";
import { readGreyPng } from "../test/png";
import { drawnArea, drawnDepth, nearestDrawn, parseExtent } from "./extent";
import { FOG, fogGrid } from "./fog";
import { parseWaterMeta } from "./water";

const map = new URL("../../public/lidar/", import.meta.url);
const read = (file: string) => JSON.parse(readFileSync(new URL(file, map), "utf8"));
const m = read("manifest.json") as MapManifest;
const art = drawnArea(parseExtent(read("extent.json"), m), m.width, m.height);

describe("the shipped waterfront", () => {
  function depth(x: number, y: number, scale: number) {
    return fogGrid(art, { scale, ox: -x * scale, oy: -y * scale }, 1, 1, FOG.cell, m.pxPerMetre).depth[0]!;
  }

  it("continues the right fog edge straight down past the Broadway spur at every zoom", () => {
    for (const scale of [0.06, 0.2, 0.35, 0.6, 1]) {
      for (const y of [23000, 23428, 23800, 24282, 24900]) {
        expect(depth(12900, y, scale)).toBe(0);
        expect(depth(12750, y, scale)).toBeGreaterThan(0);
        expect(depth(13200, y, scale)).toBeLessThan(0);
      }
    }
  });

  it("keeps the Broadway F stops in the trip data but the camera and vehicles within the visible edge", () => {
    const data = read("../../../shared/data/static.json") as StaticData;
    const stops = data.places.find((place) => place.id === "embarcadero-broadway")!.stops;
    expect(stops).toHaveLength(2);
    for (const stop of stops) {
      const p = project(m, stop);
      expect(drawnDepth(art, p)).toBeLessThan(0);
      expect(nearestDrawn(art, p)).toEqual({ x: 12900, y: p.y });
    }
  });

  it("keeps open water beside the N portal and preserves the seawall", () => {
    const meta = parseWaterMeta(read("water.json"))!;
    const mask = readGreyPng(new URL("water.png", map).pathname);
    const at = (x: number, y: number) => mask.pixels[Math.floor(y / meta.scale) * mask.width + Math.floor(x / meta.scale)];
    expect(at(7050, 23960)).toBe(255);
    expect(at(7720, 23952)).toBe(255);
    for (let x = 7280; x <= 7510; x += 4) {
      expect(at(x, 23976)).toBe(255);
      expect(at(x, 23920)).toBe(0);
    }
  });
});
