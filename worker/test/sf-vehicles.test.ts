import { describe, expect, it } from "vitest";
import { decodeFeed } from "../../shared/src/gtfsrt";
import { encodeFeed } from "../../shared/src/testing/rt-encode";
import grid from "../src/sf-elevation.json";
import { cityPositions, projectCity, regionalPositions } from "../src/sf-vehicles";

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
    expect(a).not.toHaveProperty("direction");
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
      id: "muni:17", line: "1", mode: "bus", direction: 0, destination: "Presidio Avenue", time: 119,
    }]);
    const later = cityPositions(decodeFeed(encodeFeed(130, { vehicles: [regular] })), "muni", 130);
    expect(later[0]?.id).toBe(fixes[0]?.id);
    expect(later[0]?.direction).toBe(1);
    expect(later[0]?.destination).not.toBe(fixes[0]?.destination);
  });

  it("says when a train's heading is only its trip's", () => {
    const fix = (bearing: number) => cityPositions(decodeFeed(encodeFeed(120, { vehicles: [
      { vehicleId: "2010", lat: 37.7844, lon: -122.4078, timestamp: 119, bearing, trip: { routeId: "M", tripId: "m", directionId: 0 } },
    ] })), "muni", 120)[0]!;
    expect(fix(0).idle).toBe(true);
    expect(fix(0).angle).not.toBe(0);
    expect(fix(45).idle).toBeUndefined();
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

  it("sends a Caltrain waiting at 4th & King with its timetable's times, and none once it has left", () => {
    const time = Date.parse("2026-12-29T16:00:00-08:00") / 1000;
    const at = (lat: number, lon: number, tripId = "518") => cityPositions(decodeFeed(encodeFeed(time, { vehicles: [
      { vehicleId: "518", lat, lon, timestamp: time, trip: { tripId, directionId: 1 } },
    ] })), "caltrain", time)[0]!;
    expect(at(37.77639, -122.394992).timetable).toEqual({ "4th & King": time + 20 * 60, "22nd Street": time + 24 * 60 });
    expect(at(37.77639, -122.394992, "unscheduled")).not.toHaveProperty("timetable");
    expect(at(37.7695, -122.3985)).not.toHaveProperty("timetable");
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

describe("511 regional vehicle positions", () => {
  it("keeps operators separate, restores Caltrain identifiers and clips out-of-city buses", () => {
    const gg = { vehicleId: "10", lat: 37.785626, lon: -122.42121, timestamp: 98,
      trip: { tripId: "GG:9502166", routeId: "GG:101", directionId: 0 } };
    const sm = { vehicleId: "SM:10", lat: 37.757615, lon: -122.407019, timestamp: 98,
      trip: { tripId: "SM:15252184-155-Blocks-Weekday-63", routeId: "SM:292", directionId: 1 } };
    const train = { vehicleId: "CT:10", lat: 37.77639, lon: -122.394992, timestamp: 98,
      trip: { tripId: "CT:401", routeId: "CT:Limited", directionId: 0 } };
    const feed = decodeFeed(encodeFeed(100, { vehicles: [
      gg, sm, train,
      { ...gg, vehicleId: "SF:10" },
      { ...gg, vehicleId: "11", trip: { tripId: "SF:9502166", routeId: "SF:101" } },
      { ...gg, vehicleId: "12", trip: { tripId: "9502166", routeId: "101" } },
      { ...sm, vehicleId: "SM:13", lat: 37.69 },
      { ...sm, vehicleId: "SM:14", lat: 37.79, lon: -122.51 },
    ] }));
    const result = regionalPositions(feed, 100, [], []);
    expect(result.trains).toMatchObject([{ id: "caltrain:10", service: "Limited", destination: "San Francisco" }]);
    expect(result.buses).toMatchObject([
      { id: "ggt:10", line: "GG:101", mode: "bus", destination: "Northbound" },
      { id: "samtrans:10", line: "SM:292", mode: "bus", destination: "Southbound" },
    ]);
    const later = decodeFeed(encodeFeed(120, { vehicles: [
      { ...gg, trip: { ...gg.trip, routeId: "101-274" }, timestamp: 117 },
      { ...sm, timestamp: 117 },
    ] }));
    expect(regionalPositions(later, 120, [], result.buses).buses).toMatchObject([
      { id: "ggt:10", previous: { time: 98, x: result.buses[0]!.x } },
      { id: "samtrans:10", previous: { time: 98, x: result.buses[1]!.x } },
    ]);
  });
});
