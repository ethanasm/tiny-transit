import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeFeed } from "../../shared/src/gtfsrt";
import { encodeFeed } from "../../shared/src/testing/rt-encode";
import { goesOn, stopsKey, unpackTimes } from "../../shared/src/city-bus-times";
import bus from "../../web/public/sf/bus.json";
import rail from "../../web/public/sf/rail.json";
import busStops from "../src/sf-bus-stops.json";
import stopNames from "../src/sf-muni-stops.json";
import { type BusRoute, follow, journeys, setBuses } from "../../shared/src/city-planner";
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

  const geary = bus.routes.find((r) => r.line === "38R")!.stops!;
  const at = (name: string, direction: number) => geary.findIndex((s) => s.name === name && s.direction === direction);
  const pole = (index: number) => busStops["38R"][index]!;
  const key = stopsKey(geary);

  it("has a code for every Muni bus stop on the map", () => {
    const codes: Record<string, string[]> = busStops;
    for (const { line, stops } of bus.routes) if (!line.includes(":") && stops) expect(codes[line], line).toHaveLength(stops.length);
  });

  it("places every bus prediction in a recorded feed", () => {
    const feed = decodeFeed(new Uint8Array(readFileSync(new URL("./fixtures/muni_tu.pb", import.meta.url))));
    const codes: Record<string, string[]> = busStops;
    const buses = feed.entities.flatMap(({ tripUpdate: t }) => t?.vehicleId && codes[t.trip.routeId] ? [t] : []);
    expect(buses.length).toBeGreaterThan(500);
    const unknown = buses.flatMap((t) => t.stopTimeUpdates.filter((u) => !codes[t.trip.routeId]!.includes(u.stopId)));
    expect(unknown).toEqual([]);
    expect(cityTrips(feed).filter((t) => t.due).length).toBeGreaterThan(buses.length * 0.99);
  });

  it("packs a bus's times by its line's stops, and drops skipped, unknown and backward ones", () => {
    const [sixth, park, twentieth, last] = ["Geary Blvd & 6th Ave", "Geary Blvd & Park Presidio Blvd", "Geary Blvd & 20th Ave", "48th Ave & Point Lobos Ave"].map((n) => at(n, 0));
    const [trip] = cityTrips(decodeFeed(encodeFeed(T, { tripUpdates: [
      update("b", "38R", 0, [[pole(sixth!), 4], ["99999", 5], [pole(park!), 6], [pole(sixth!), 7], [pole(twentieth!), 5], [pole(last!), 60]], "6500"),
    ] })));
    expect(trip).toMatchObject({ line: "38R", vehicleId: "muni:6500", stops: {} });
    expect(unpackTimes(key, trip!.due!)).toEqual([{ index: sixth, at: T + 240 }, { index: park, at: T + 360 }, { index: last, at: T + 3600 }]);

    const vehicle: CityVehicle = { id: "muni:6500", line: "38R", x: 0, y: 0, angle: 0, time: T, direction: 0, mode: "bus" };
    const [v] = withPredictions([vehicle], [trip!], { [vehicle.id]: "b" }, sign, T + 301);
    // The first has gone by, and the last is too far off to send.
    expect(unpackTimes(key, v!.due!)).toEqual([{ index: park, at: T + 360 }]);
    // Its trip goes on past what is sent, so nobody takes that stop for its end.
    expect([goesOn(trip!.due!), goesOn(v!.due!)]).toEqual([false, true]);
    expect(v).not.toHaveProperty("stops");
    expect(v).not.toHaveProperty("later");
  });

  it("adds the way back of a bus near the end of its trip, on the same line only", () => {
    const [end, start] = [at("48th Ave & Point Lobos Ave", 0), at("48th Ave & Point Lobos Ave", 1)];
    const vehicle: CityVehicle = { id: "muni:6500", line: "38R", x: 0, y: 0, angle: 0, time: T, direction: 0, mode: "bus" };
    const trips = cityTrips(decodeFeed(encodeFeed(T, { tripUpdates: [
      update("out", "38R", 0, [[pole(end), 4]], "6500"), update("back", "38R", 1, [[pole(start), 12]], "6500"),
    ] })));
    const [v] = withPredictions([vehicle], trips, { [vehicle.id]: "out" }, sign, T);
    expect(v!.later).toMatchObject({ direction: 1, destination: "38R 1" });
    expect(unpackTimes(key, v!.later!.due)).toEqual([{ index: start, at: T + 720 }]);
    const other = trips.map((t) => t.tripId === "back" ? { ...t, line: "38" } : t);
    expect(withPredictions([vehicle], other, { [vehicle.id]: "out" }, sign, T)[0]).not.toHaveProperty("later");
  });

  it("tells a trip that skips its last stops from one that Muni only has no times for yet, all the way to the rider", () => {
    const stops = bus.routes.find((r) => r.line === "49")!.stops!;
    const [board, mid, exit] = ["Van Ness Ave & O'Farrell St", "Mission St & 16th St", "Mission St & 24th St"].map((n) => stops.findIndex((s) => s.name === n && s.direction === 0)) as [number, number, number];
    const after = stops.flatMap((s, i) => s.direction === 0 && !("variant" in s && s.variant) && i > mid ? [i] : []);
    const vehicle: CityVehicle = { id: "muni:6600", line: "49", x: 0, y: 0, angle: 0, time: T, direction: 0, mode: "bus" };
    const sent = (arrivals: [number, number][], skipped: number[] = []) => {
      const feed = decodeFeed(encodeFeed(T, { tripUpdates: [{ trip: { tripId: "t", routeId: "49", directionId: 0 }, vehicleId: "6600", stops: [
        ...arrivals.map(([i, s]) => ({ stopId: busStops["49"][i]!, arrival: T + s })), ...skipped.map((i) => ({ stopId: busStops["49"][i]!, relationship: 1 })),
      ] }] }));
      return withPredictions([vehicle], cityTrips(feed), { [vehicle.id]: "t" }, sign, T);
    };
    setBuses(bus.routes as BusRoute[]);
    try {
      const place = (i: number, name: string) => ({ ...stops[i]!, name, detail: "" });
      const trip = journeys(place(board, "Home"), place(exit, "Work"), sent([[board, 300], [mid, 720], [exit, 900]]), T).find((t) => t.legs.some((l) => l.line === "49"))!;
      const step = trip.legs.findIndex((l) => l.line === "49");
      const ride = (vehicles: CityVehicle[]) => follow(trip, step, false, vehicles, T).legs[step]!;
      const skips = sent([[board, 300], [mid, 720]], after);
      expect(goesOn(skips[0]!.due!)).toBe(false);
      expect(ride(skips).short).toBe("Mission St & 16th St");
      const far = sent([[board, 300], [mid, 720], [exit, 2700]]);
      expect(goesOn(far[0]!.due!)).toBe(true);
      expect(ride(far)).toMatchObject({ vehicleId: "muni:6600", startAt: T + 300, endAt: T + 900, predicted: false });
      expect(ride(far).short).toBeUndefined();
    } finally {
      setBuses([]);
    }
  });
});
