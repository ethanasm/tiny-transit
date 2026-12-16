import { readFileSync } from "node:fs";
import { type MapManifest, project } from "@tms/shared";
import { describe, expect, it } from "vitest";
import { drawMarketStreets, marketStreets, type SignBox } from "./market-streets";
import { Camera, type Pt } from "./view";

const map: MapManifest = JSON.parse(readFileSync(new URL("../../public/lidar/manifest.json", import.meta.url), "utf8"));
const streets = marketStreets(map);
const third = project(map, { lat: 37.7876758, lon: -122.4034364 });
const sixth = project(map, { lat: 37.7822065, lon: -122.4103557 });

function draw(at: Pt, scale: number, used: SignBox[] = [], width = 390) {
  const cam = new Camera(map.width, map.height, width, 844);
  cam.scale = scale;
  cam.centreOn(at);
  const labels = new Map<string, Pt>();
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    roundRect() {},
    fill() {},
    stroke() {},
    measureText: (name: string) => ({ width: 7 * name.length }),
    fillText: (name: string, x: number, y: number) => labels.set(name, { x, y }),
  } as unknown as CanvasRenderingContext2D;
  drawMarketStreets(ctx, cam, map, streets, used);
  return labels;
}

describe("Market Street cross streets on the shipped map", () => {
  it("places 3rd and Kearny on opposite sides of their shared intersection", () => {
    const labels = draw(third, 0.8);
    const south = labels.get("3rd St")!;
    const north = labels.get("Kearny St")!;
    expect(south.x).toBeLessThan(195);
    expect(north.x).toBeGreaterThan(195);
    expect(Math.abs(south.y - 422)).toBeLessThan(1);
    expect(north.y).toBe(south.y);
  });

  it("hides signs at overview zoom and reveals secondary streets later", () => {
    expect(draw(third, 0.4).size).toBe(0);
    const middle = draw(third, 0.6, [], 700);
    expect(middle.has("3rd St")).toBe(true);
    expect(middle.has("Geary St")).toBe(false);
    expect(draw(third, 0.85, [], 700).has("Geary St")).toBe(true);
  });

  it("gives an existing vehicle or station label priority only on the occupied side", () => {
    const position = draw(third, 0.8).get("3rd St")!;
    const labels = draw(third, 0.8, [{ ...position, halfWidth: 23, halfHeight: 11 }]);
    expect(labels.has("3rd St")).toBe(false);
    expect(labels.has("Kearny St")).toBe(true);
  });

  it("separates Taylor and Golden Gate at 6th", () => {
    const labels = draw(sixth, 0.85, [], 700);
    expect(labels.has("6th St")).toBe(true);
    expect(labels.has("Taylor St")).toBe(true);
    expect(labels.has("Golden Gate Ave")).toBe(true);
    expect(Math.abs(labels.get("Golden Gate Ave")!.y - labels.get("Taylor St")!.y)).toBeGreaterThanOrEqual(26);
  });
});
