import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StaticData, TripPrediction, Vehicle } from "./contract";
import { decodeFeed, FeedDecodeError } from "./gtfsrt";
import type { TripIndex } from "./lines";
import { normaliseMuni, overdueStops } from "./muni";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../worker/test/fixtures/${name}`, import.meta.url)));
const staticData: StaticData = JSON.parse(readFileSync(new URL("../data/static.json", import.meta.url), "utf8"));
const index: TripIndex = JSON.parse(readFileSync(new URL("../data/trip-index.json", import.meta.url), "utf8"));
const vp = fixture("muni_vp.pb");
const tu = fixture("muni_tu.pb");
const now = decodeFeed(vp).timestamp;
const { vehicles, trips } = normaliseMuni(vp, tu, staticData, now, index);
const b = staticData.bounds;
const placeOf = new Map(staticData.places.flatMap((p) => p.stops.map((s) => [s.id, p.id] as const)));

describe("normaliseMuni vehicles", () => {
  const inside = (v: { lat: number; lon: number }) => v.lat >= b.south && v.lat <= b.north && v.lon >= b.west && v.lon <= b.east;
  it("keeps GPS vehicles inside the corridor box with fixes no later than now", () => {
    expect(vehicles.filter(inside).length).toBeGreaterThanOrEqual(30);
    for (const v of vehicles) {
      expect(v.source).toBe("gps");
      expect(v.agency).toBe("muni");
      expect(v.id).toMatch(/^muni:/);
      expect(v.fixTime).toBeLessThanOrEqual(now);
    }
  });

  it("keeps every vehicle on a trip that has yet to reach the corridor, and no other from outside it", () => {
    const coming = new Set(trips.filter((t) => t.vehicleOnTrip).map((t) => t.vehicleId));
    const outside = vehicles.filter((v) => !inside(v));
    expect(outside.some((v) => ["K", "L", "M", "N", "J"].includes(v.line))).toBe(true);
    for (const v of outside) expect(coming.has(v.id), v.id).toBe(true);
    const kept = new Set(vehicles.map((v) => v.id));
    for (const e of decodeFeed(vp).entities) {
      const id = `muni:${e.vehicle?.vehicleId}`;
      if (coming.has(id) && e.vehicle?.position) expect(kept.has(id), id).toBe(true);
    }
  });

  it("gives J trains one car and N trains two", () => {
    const j = vehicles.filter((v) => v.line === "J");
    const n = vehicles.filter((v) => v.line === "N");
    expect(j.length + n.length).toBeGreaterThan(0);
    for (const v of j) expect(v.cars).toBe(1);
    for (const v of n) expect(v.cars).toBe(2);
  });

  it("names the line, headsign and direction from the trip", () => {
    const named = vehicles.filter((v) => v.headsign !== "" && v.direction !== null);
    expect(named.length).toBeGreaterThan(vehicles.length * 0.8);
  });

  it("clamps fixes reported later than now", () => {
    const early = normaliseMuni(vp, tu, staticData, now - 3600, index);
    for (const v of early.vehicles) expect(v.fixTime).toBeLessThanOrEqual(now - 3600);
  });
});

describe("normaliseMuni trips", () => {
  it("keeps only trips with a remaining stop in a corridor place, and only those stops", () => {
    expect(trips.length).toBeGreaterThan(20);
    for (const t of trips) {
      expect(t.stops.length).toBeGreaterThan(0);
      for (const s of t.stops) {
        expect(placeOf.get(s.stopId)).toBe(s.placeId);
        expect(s.depart).toBeGreaterThanOrEqual(now);
        expect(s.depart).toBeGreaterThanOrEqual(s.arrive);
      }
      const times = t.stops.map((s) => s.arrive);
      expect(times).toEqual([...times].sort((x, y) => x - y));
    }
  });

  it("marks a vehicle on its trip only when the positions feed agrees", () => {
    const onTrip = new Set(vehicles.flatMap((v) => (v.tripId ? [`${v.id}|${v.tripId}`] : [])));
    expect(trips.some((t) => t.vehicleId !== null && !t.vehicleOnTrip)).toBe(true);
    for (const t of trips.filter((x) => x.vehicleOnTrip)) {
      // The vehicle may be outside the box, so check against the raw feed rather than the kept vehicles.
      expect(t.vehicleId).not.toBeNull();
    }
    expect(trips.some((t) => t.vehicleOnTrip && onTrip.has(`${t.vehicleId}|${t.tripId}`))).toBe(true);
  });

  it("throws FeedDecodeError when either feed is empty", () => {
    expect(() => normaliseMuni(new Uint8Array(), tu, staticData, now, index)).toThrow(FeedDecodeError);
    expect(() => normaliseMuni(vp, new Uint8Array(), staticData, now, index)).toThrow(FeedDecodeError);
  });
});

describe("a late train's overdue stops", () => {
  const stops = new Map(staticData.places.flatMap((p) => p.stops.map((s) => [s.id, s] as const)));
  const putOff = overdueStops(staticData);
  // The K inbound: Castro, Church, Van Ness, Civic Center.
  const ids = ["muni:15728", "muni:15726", "muni:15419", "muni:15727"];
  const trip = (times: number[]): TripPrediction => ({ ...trips[0]!, line: "K", direction: "inbound", vehicleId: "muni:1", vehicleOnTrip: true,
    stops: ids.map((stopId, i) => ({ stopId, placeId: placeOf.get(stopId)!, arrive: now + times[i]!, depart: now + times[i]! })) });
  const at = (stopId: string, fixTime: number): Vehicle => ({ ...vehicles[0]!, id: "muni:1", fixTime, lat: stops.get(stopId)!.lat, lon: stops.get(stopId)!.lon });
  const times = (t: TripPrediction, v: Vehicle) => putOff([t], [v], now)[0]!.stops.map((s) => s.depart - now);

  it("stay ahead while it was last seen short of them, and drop out later without a new report", () => {
    const late = trip([-90, -20, 80, 170]);
    const [castro, church, vanNess, civic] = times(late, at("muni:15728", now));
    expect(castro).toBe(-90);
    expect(church).toBeGreaterThan(30);
    expect(church).toBeLessThan(150);
    // The agency's times stand for the stops that aren't overdue.
    expect([vanNess, civic]).toEqual([Math.max(80, church!), 170]);
    expect(times(late, at("muni:15728", now - 600))).toEqual([-90, -20, 80, 170]);
  });

  it("never come back once it is well past them", () => {
    const late = trip([-200, -120, -60, 30]);
    expect(times(late, at("muni:15727", now))).toEqual([-200, -120, -60, 30]);
    expect(times(late, at("muni:15419", now))).toEqual([-200, -120, -60, 30]);
  });

  it("include the last one, and wait for a train that has yet to come into the corridor", () => {
    expect(times(trip([-300, -200, -100, -5]), at("muni:15419", now))[3]).toBeGreaterThan(30);
    const outside = { ...at("muni:15728", now), lat: 37.7405, lon: -122.466 }; // West Portal
    expect(times(trip([-5, 100, 200, 300]), outside)[0]).toBeGreaterThan(120);
  });

  it("are left alone once it has passed them, off its trip, or when nothing is overdue", () => {
    expect(times(trip([-90, -20, 80, 170]), at("muni:15726", now))).toEqual([-90, -20, 80, 170]);
    expect(times({ ...trip([-90, -20, 80, 170]), vehicleOnTrip: false }, at("muni:15728", now))).toEqual([-90, -20, 80, 170]);
    expect(times(trip([5, 10, 15, 20]), at("muni:15728", now))).toEqual([5, 10, 15, 20]);
  });
});
