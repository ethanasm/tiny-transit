import { describe, expect, it } from "vitest";
import { decodeFeed } from "../../shared/src/gtfsrt";
import { encodeFeed } from "../../shared/src/testing/rt-encode";
import grid from "../src/sf-elevation.json";
import { cityPositions, projectCity } from "../src/sf-vehicles";

describe("city rail projection", () => {
  it("interpolates the four terrain samples and includes the last grid node", () => {
    const i = 128, j = 130, k = j * grid.cols + i;
    const h = (grid.values[k]! + grid.values[k + 1]! + grid.values[k + grid.cols]! + grid.values[k + grid.cols + 1]!) / 4;
    const u = (i + 0.5) / (grid.cols - 1), v = (j + 0.5) / (grid.rows - 1);
    const point = projectCity(37.84 - v * 0.141, -122.526 + u * 0.186);
    expect(point?.x).toBeCloseTo(u * 1500);
    expect(point?.y).toBeCloseTo(v * 1080 - h * 0.125);
    expect(projectCity(37.699, -122.34)?.y).toBeCloseTo(1080 - grid.values.at(-1)! * 0.125);
    expect(projectCity(37.698, -122.34)).toBeNull();
  });

  it("snaps both directions to the rail, honours heading and rejects distant fixes", () => {
    const fix = { vehicleId: "100", lat: 37.77639, lon: -122.394992, timestamp: 121 };
    const feed = decodeFeed(encodeFeed(120, { vehicles: [
      { ...fix, bearing: 15 },
      { ...fix, vehicleId: "101", bearing: 195 },
      { ...fix, vehicleId: "102", lon: -122.48 },
    ] }));
    const hits = cityPositions(feed, "caltrain", 120);
    expect(hits).toHaveLength(2);
    const [a, b] = hits;
    expect(a?.line).toBe("Caltrain");
    expect(a?.time).toBe(120);
    expect(a?.x).toBeCloseTo(1058, -1);
    expect(a?.y).toBeCloseTo(488, -1);
    expect(a?.x).toEqual(b?.x);
    expect(a?.y).toEqual(b?.y);
    expect(Math.abs(a!.angle - b!.angle)).toBeCloseTo(180);
  });
});
