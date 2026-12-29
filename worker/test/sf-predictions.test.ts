import { describe, expect, it } from "vitest";
import { decodeFeed } from "../../shared/src/gtfsrt";
import { encodeFeed } from "../../shared/src/testing/rt-encode";
import rail from "../../web/public/sf/rail.json";
import stopNames from "../src/sf-muni-stops.json";
import { cityTrips, withPredictions } from "../src/sf-predictions";
import type { CityVehicle } from "../src/sf-vehicles";

const T = 1_797_128_000;
const code = (name: string, nth = 0) => Object.keys(stopNames).filter((k) => stopNames[k as keyof typeof stopNames] === name)[nth]!;
const update = (tripId: string, routeId: string, directionId: number, stops: [string, number][], vehicleId = "2010") => ({
  trip: { tripId, routeId, directionId }, vehicleId,
  stops: stops.map(([name, minutes]) => ({ stopId: name, arrival: T + 60 * minutes })),
});
const train: CityVehicle = { id: "muni:2010", line: "M", x: 0, y: 0, angle: 0, time: T, direction: 1 };
const sign = (line: string, direction: number | null) => `${line} ${direction}`;

describe("All SF predictions", () => {
  it("knows every Muni rail stop on the map by its code", () => {
    const named = new Set(Object.values(stopNames));
    const muni = new Set(rail.routes.filter((r) => r.agency === "muni").map((r) => r.line));
    const missing = rail.stops.filter((s) => s.lines.some((l) => muni.has(l)) && !named.has(s.name));
    expect(missing.map((s) => s.name)).toEqual([]);
  });

  it("keeps rail trips with a vehicle, by stop name", () => {
    const feed = decodeFeed(encodeFeed(T, { tripUpdates: [
      update("m", "M", 1, [[code("Powell"), 4], ["99999", 5], [code("Montgomery"), 6]]),
      update("bus", "38", 1, [[code("Powell"), 4]]),
      update("spare", "M", 1, [[code("Powell"), 4]], ""),
    ] }));
    expect(cityTrips(feed)).toEqual([{
      tripId: "m", line: "M", direction: 1, vehicleId: "muni:2010", stops: { Powell: T + 240, Montgomery: T + 360 },
    }]);
  });

  it("matches a prediction to the trip the vehicle reports, and adds its next one", () => {
    const trip = (tripId: string, direction: number, from: number) =>
      ({ tripId, line: "M", direction, vehicleId: train.id, stops: { Powell: T + 60 * from, Montgomery: T + 60 * (from + 2) } });
    const trips = [trip("later", 1, 50), trip("next", 0, 20), trip("now", 1, 4), trip("tomorrow", 0, 70)];
    const [v] = withPredictions([train], trips, { [train.id]: "now" }, sign, T);
    expect(v!.stops).toEqual({ Powell: T + 240, Montgomery: T + 360 });
    expect(v!.next).toEqual({ line: "M", direction: 0, destination: "M 0", stops: { Powell: T + 1200, Montgomery: T + 1320 } });
    // Its stops go as it passes them, and none are borrowed from a trip it isn't on.
    expect(withPredictions([train], trips, { [train.id]: "now" }, sign, T + 301)[0]!.stops).toEqual({ Montgomery: T + 360 });
    // The last stays when overdue, so a short trip still has an end.
    expect(withPredictions([train], trips, { [train.id]: "now" }, sign, T + 600)[0]!.stops).toEqual({ Montgomery: T + 360 });
    expect(withPredictions([train], trips, { [train.id]: "other" }, sign, T)[0]).toBe(train);
    expect(withPredictions([train], trips, {}, sign, T)[0]).toBe(train);
  });
});
