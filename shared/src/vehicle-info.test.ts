import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Snapshot, StaticData, TripPrediction, Vehicle } from "./contract";
import { tripForVehicle, vehicleInfo } from "./vehicle-info";

const staticData: StaticData = JSON.parse(readFileSync(new URL("../data/static.json", import.meta.url), "utf8"));
const NOW = 1_797_128_400;

const vehicle = (o: Partial<Vehicle> = {}): Vehicle => ({
  id: "muni:2042",
  agency: "muni",
  line: "M",
  headsign: "Balboa Park",
  label: "2042",
  direction: "outbound",
  bearing: null,
  cars: 2,
  source: "gps",
  fixTime: NOW - 14,
  tripId: "t1",
  lat: 37.785,
  lon: -122.406,
  ...o,
});

const trip = (o: Partial<TripPrediction> & { calls?: [string, number][] } = {}): TripPrediction => {
  const { calls = [["montgomery", NOW - 60], ["powell", NOW + 60], ["civic-center", NOW + 180]], ...rest } = o;
  return {
    tripId: "t1",
    agency: "muni",
    line: "M",
    headsign: "Balboa Park via trip",
    direction: "outbound",
    vehicleId: "muni:2042",
    vehicleOnTrip: true,
    stops: calls.map(([placeId, at]) => ({ placeId, stopId: `muni:${placeId}`, arrive: at, depart: at + 20 })),
    ...rest,
  };
};

const snap = (trips: TripPrediction[], vehicles: Vehicle[] = [vehicle()]): Snapshot => ({
  generatedAt: NOW,
  vehicles,
  trips,
  stale: { muni: false, bart: false },
  fetchedAt: { muniPositions: NOW, muniTrips: NOW, bart: NOW },
});

describe("tripForVehicle", () => {
  it("takes the run the vehicle reports itself on", () => {
    expect(tripForVehicle(vehicle(), snap([trip()]))?.tripId).toBe("t1");
  });

  it("ignores a run that only names the vehicle: that is its next run", () => {
    expect(tripForVehicle(vehicle(), snap([trip({ vehicleOnTrip: false })]))).toBeNull();
  });

  it("prefers the run matching the vehicle's own trip id when two claim it", () => {
    const t = tripForVehicle(vehicle({ tripId: "t2" }), snap([trip(), trip({ tripId: "t2" })]));
    expect(t?.tripId).toBe("t2");
  });

  it("falls back to a run that claims the vehicle when its trip id is unknown", () => {
    expect(tripForVehicle(vehicle({ tripId: null }), snap([trip()]))?.tripId).toBe("t1");
  });
});

describe("vehicleInfo", () => {
  it("lists upcoming stops by place name and drops ones already left", () => {
    const info = vehicleInfo(vehicle(), snap([trip()]), staticData, NOW);
    expect(info.nextStops.map((s) => s.placeName)).toEqual(["Powell", "Civic Center"]);
    expect(info.nextStops[0]!.at).toBe(NOW + 60);
    expect(info.lastOnMap).toBe("Civic Center");
    expect(info.moreStops).toBe(0);
  });

  it("keeps a stop it is standing at, timed by its departure", () => {
    const info = vehicleInfo(vehicle(), snap([trip({ calls: [["powell", NOW - 10], ["civic-center", NOW + 120]] })]), staticData, NOW);
    expect(info.nextStops[0]).toMatchObject({ placeName: "Powell", at: NOW + 10 });
  });

  it("caps the list and counts the rest", () => {
    const calls: [string, number][] = ["embarcadero", "montgomery", "powell", "civic-center", "van-ness", "church", "castro"].map((p, i) => [p, NOW + 60 * (i + 1)]);
    const info = vehicleInfo(vehicle(), snap([trip({ calls })]), staticData, NOW, 5);
    expect(info.nextStops).toHaveLength(5);
    expect(info.moreStops).toBe(2);
    expect(info.lastOnMap).toBe("Castro");
  });

  it("shows one row per place when a run calls twice in one place", () => {
    const info = vehicleInfo(vehicle(), snap([trip({ calls: [["powell", NOW + 60], ["powell", NOW + 90], ["civic-center", NOW + 200]] })]), staticData, NOW);
    expect(info.nextStops.map((s) => s.placeId)).toEqual(["powell", "civic-center"]);
  });

  it("borrows the run's headsign when the vehicle has none", () => {
    expect(vehicleInfo(vehicle({ headsign: "" }), snap([trip()]), staticData, NOW).headsign).toBe("Balboa Park via trip");
  });

  it("says nothing about stops for a vehicle with no run", () => {
    const info = vehicleInfo(vehicle({ tripId: null }), snap([]), staticData, NOW);
    expect(info).toMatchObject({ tripId: null, nextStops: [], moreStops: 0, lastOnMap: null, headsign: "Balboa Park" });
  });

  it("works for every vehicle in the recorded snapshot", () => {
    const recorded: Snapshot = JSON.parse(readFileSync(new URL("../fixtures/snapshot.recorded.json", import.meta.url), "utf8"));
    const infos = recorded.vehicles.map((v) => vehicleInfo(v, recorded, staticData, recorded.generatedAt));
    expect(infos.some((i) => i.nextStops.length > 0)).toBe(true);
    const bart = infos.filter((i) => i.agency === "bart");
    expect(bart.length).toBeGreaterThan(0);
    // A BART train has its run, except one past its last corridor station: it is drawn on its way
    // out through the tube with no run left in the snapshot.
    const runs = new Set(recorded.trips.map((t) => t.tripId));
    recorded.vehicles.forEach((v, k) => {
      if (v.agency === "bart") expect(infos[k]!.tripId !== null, v.id).toBe(runs.has(v.tripId ?? ""));
    });
    expect(bart.some((i) => i.tripId !== null)).toBe(true);
    for (const i of infos) for (const s of i.nextStops) expect(s.at).toBeGreaterThanOrEqual(recorded.generatedAt);
  });
});
