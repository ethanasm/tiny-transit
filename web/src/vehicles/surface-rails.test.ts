import type { MapManifest, StaticData } from "@tms/shared";
import realStatic from "@tms/shared/data/static.json";
import { describe, expect, it } from "vitest";
import lidarExtent from "../../public/lidar/extent.json";
import lidarManifest from "../../public/lidar/manifest.json";
import lidarInfo from "../../public/lidar/occlusion.json";
import extent from "../../public/map/extent.json";
import manifest from "../../public/map/manifest.json";
import info from "../../public/map/occlusion.json";
import { drawnArea, drawnDepth, parseExtent } from "../map/extent";
import { readGreyPng } from "../test/png";
import { FourthStreetDeck, OcclusionMask } from "./occlusion";
import { pageTracks } from "./page-tracks";
import { surfaceGeometry } from "./surface-rails";

describe.each([
  { name: "Classic", map: manifest, boundary: extent, layer: info },
  { name: "LiDAR", map: lidarManifest, boundary: lidarExtent, layer: lidarInfo },
])("surface rail on the shipped $name map", ({ map, boundary, layer }) => {
  const m = map as unknown as MapManifest;
  const { tracks } = pageTracks(realStatic as unknown as StaticData, m);
  const drawn = drawnArea(parseExtent(boundary, m), m.width, m.height);
  const png = readGreyPng(new URL(`../../public/${layer.path}`, import.meta.url).pathname);
  const mask = new OcclusionMask(png.pixels, png.width, png.height, layer.scale, layer.kPxPerMetre);
  const { lanes, portals } = surfaceGeometry(tracks, m, drawn, mask, new FourthStreetDeck(tracks, m));

  it("shares Duboce between J/N, marks the N at Embarcadero, and leaves the off-map Sunset Tunnel alone", () => {
    const metro = portals.filter((p) => !p.tube);
    expect(metro).toHaveLength(3);
    expect(metro.some(({ at }) => Math.hypot(at.x - 10600, at.y - 6350) < 8)).toBe(true);
    expect(metro.some(({ at }) => Math.hypot(at.x - 7724, at.y - 23755) < 8)).toBe(true);
    for (const { at } of metro) {
      const nearby = lanes.filter(({ runs }) => runs.some((r) => r.some((p) => Math.hypot(p.x - at.x, p.y - at.y) < 25)));
      expect(nearby.length).toBe(at.y < 10000 ? 4 : 2);
    }
  });

  it("shows both T rails from 4th & Brannan to the open edge of I-80, clear of the deck", () => {
    const ramp = portals.find(({ at }) => Math.hypot(at.x - 4865, at.y - 17560) < 8)!;
    expect(Math.sin(ramp.angle)).toBeGreaterThan(0.98); // opening faces left
    for (const lane of lanes.filter((l) => l.line === "T")) {
      const points = lane.runs.flat();
      expect(lane.runs.some((run) => run.length > 80 && run.some((p) => p.x > ramp.at.x - 5))).toBe(true);
      expect(Math.max(...points.map((p) => p.x))).toBeCloseTo(ramp.at.x, 0);
      expect(points.some((p) => Math.hypot(p.x - 3327, p.y - 17566) < 25)).toBe(true);
    }
  });

  it("marks the Transbay Tube once on the bay side of the Ferry Building, facing out to sea", () => {
    const water = portals.filter((p) => p.tube);
    expect(water).toHaveLength(1);
    const { at, angle } = water[0]!;
    expect(Math.hypot(at.x - 9845, at.y - 24910)).toBeLessThan(140);
    for (let y = -50; y <= 50; y += 2) {
      expect(Array.from({ length: 51 }, (_, i) => i * 2 - 50).every(x => !mask.hidden(at.x + x, at.y + y, 0))).toBe(true);
    }
    expect(mask.hidden(at.x, at.y, 0)).toBe(false);
    expect(Math.cos(angle)).toBeGreaterThan(0.8);
  });

  it.each(["N", "J", "T"])("keeps the two %s lanes separate and rounds every visible turn", (line) => {
    const [one, other] = lanes.filter((l) => l.line === line);
    const opposite = other!.runs.flat();
    let closestSquared = Infinity;
    for (const p of one!.runs.flat()) {
      for (const q of opposite) closestSquared = Math.min(closestSquared, (p.x - q.x) ** 2 + (p.y - q.y) ** 2);
    }
    // Each stroke is sampled every four pixels. A crossing would put two
    // samples at most four pixels apart even if it fell between both pairs.
    expect(Math.sqrt(closestSquared)).toBeGreaterThan(2 * layer.scale);

    let largest = 0;
    for (const run of [...one!.runs, ...other!.runs]) {
      for (let i = 1; i + 1 < run.length; i++) {
        const a = run[i - 1]!, b = run[i]!, c = run[i + 1]!;
        const delta = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x);
        largest = Math.max(largest, Math.acos(Math.cos(delta)));
      }
    }
    expect(largest * 180 / Math.PI).toBeLessThan(10);
  });

  it("keeps both directions continuous behind buildings and splits only at missing art", () => {
    expect(lanes.map((l) => l.line).sort()).toEqual(["J", "J", "N", "N", "T", "T"]);
    for (const lane of lanes) {
      // Only the N re-emerges on the other side of the subway.
      expect(lane.runs).toHaveLength(lane.line === "N" ? 2 : 1);
      if (lane.line === "J") {
        // Both Church tracks must cross 16th and continue behind the next block of buildings.
        const run = lane.runs[0]!;
        for (const [x, y] of [[8727, 4246], [9310, 4600]] as const) {
          expect(run.some((p) => Math.hypot(p.x - x, p.y - y) < 26)).toBe(true);
        }
      }
      for (const run of lane.runs) {
        expect(run.every((p) => drawnDepth(drawn, p) >= 0)).toBe(true);
        expect(run.every((p, i) => !i || Math.hypot(p.x - run[i - 1]!.x, p.y - run[i - 1]!.y) <= layer.scale + 0.01)).toBe(true);
      }
    }
  });
});
