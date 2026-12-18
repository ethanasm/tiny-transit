import { describe, expect, it } from "vitest";
import { decodeFeed } from "../../shared/src/gtfsrt";
import { encodeFeed } from "../../shared/src/testing/rt-encode";
import grid from "../src/sf-elevation.json";
import { cityPositions, projectCity } from "../src/sf-vehicles";

describe("city vehicle projection", () => {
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

  it("uses stable Muni ids, de-duplicates stale positions and handles calendar-specific short turns", () => {
    const bus = { vehicleId: "17", lat: 37.77985, lon: -122.492523, timestamp: 119, bearing: 270 };
    const short = { ...bus, trip: { routeId: "1", tripId: "12103526_M21", directionId: 0 } };
    const regular = { ...bus, trip: { routeId: "1", tripId: "unknown", directionId: 1 } };
    const fixes = cityPositions(decodeFeed(encodeFeed(120, { vehicles: [
      { ...regular, timestamp: 118 }, short, { ...regular, timestamp: 117 },
      { ...bus, vehicleId: "19", trip: { routeId: "unknown", tripId: "" } },
    ] })), "muni", 120);
    expect(fixes).toMatchObject([{
      id: "muni:17", line: "1", mode: "bus", destination: "Presidio Avenue", time: 119,
    }]);
    const later = cityPositions(decodeFeed(encodeFeed(130, { vehicles: [regular] })), "muni", 130);
    expect(later[0]?.id).toBe(fixes[0]?.id);
    expect(later[0]?.destination).not.toBe(fixes[0]?.destination);
  });

  it("keeps one previous point for cold starts, never across long gaps or turnbacks", () => {
    function report(time: number, directionId = 0) {
      return decodeFeed(encodeFeed(time, { vehicles: [{
        vehicleId: "7", lat: 37.77639, lon: -122.394992, timestamp: time,
        trip: { tripId: "unscheduled", directionId },
      }] }));
    }
    const first = cityPositions(report(100), "caltrain", 100);
    const second = cityPositions(report(280), "caltrain", 280, first);
    expect(second[0]?.previous).toMatchObject({ time: 100, x: first[0]?.x, y: first[0]?.y });
    expect(cityPositions(report(280), "caltrain", 281, second)).toEqual(second);
    const third = cityPositions(report(460), "caltrain", 460, second);
    expect(third[0]?.previous?.time).toBe(280);
    expect(third[0]?.previous).not.toHaveProperty("previous");
    expect(cityPositions(report(460, 1), "caltrain", 460, second)[0]?.previous).toBeUndefined();
    expect(cityPositions(report(620), "caltrain", 620, second)[0]?.previous).toBeUndefined();
  });

  it("uses the reported Caltrain service first and only known scheduled trips as a fallback", () => {
    const trips = [
      { tripId: "special", routeId: "Local Weekday" }, { tripId: "special", routeId: "Local Weekend" },
      { tripId: "101", routeId: "Limited" }, { tripId: "401", routeId: "Express" },
      { tripId: "101" }, { tripId: "601", routeId: "CT" }, { tripId: "401" }, { tripId: "502" },
      { tripId: "101", routeId: "Special" }, { tripId: "599" }, { tripId: "805" }, undefined,
    ];
    const feed = decodeFeed(encodeFeed(120, { vehicles: trips.map((trip, index) => ({
      vehicleId: String(501 + index), lat: 37.77639, lon: -122.394992, timestamp: 119, trip,
    })) }));
    const trains = cityPositions(feed, "caltrain", 120);
    expect(trains.map(t => t.service)).toEqual([
      "Local", "Local", "Limited", "Express", "Local", "Local", "Limited", "Express",
      undefined, undefined, undefined, undefined,
    ]);
    expect(trains.every(t => t.line === "Caltrain")).toBe(true);
  });

  it("prefers Caltrain's exact terminus and otherwise labels the reported direction", () => {
    const train = { vehicleId: "17", lat: 37.77639, lon: -122.394992, timestamp: 119 };
    const feed = decodeFeed(encodeFeed(120, { vehicles: [
      { ...train, trip: { tripId: "401", directionId: 0 } },
      { ...train, vehicleId: "18", trip: { tripId: "unscheduled", directionId: 1 } },
    ] }));
    expect(cityPositions(feed, "caltrain", 120)).toMatchObject([
      { id: "caltrain:17", destination: "San Francisco" },
      { id: "caltrain:18", destination: "Southbound" },
    ]);
  });
});
