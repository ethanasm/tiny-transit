import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EDGE_RUN_MPS, normaliseBart } from "./bart";
import type { StaticData } from "./contract";
import { cumulative, pointAlong, projectOnLine } from "./geo";
import { decodeFeed, FeedDecodeError } from "./gtfsrt";
import type { TripIndex } from "./lines";
import { metresBetween } from "./project";
import { encodeFeed } from "./testing/rt-encode";
import { joinStretches } from "./tube";

const staticData: StaticData = JSON.parse(readFileSync(new URL("../data/static.json", import.meta.url), "utf8"));
const index: TripIndex = JSON.parse(readFileSync(new URL("../data/trip-index.json", import.meta.url), "utf8"));
const recorded = new Uint8Array(readFileSync(new URL("../../worker/test/fixtures/bart_tu.pb", import.meta.url)));
// Each line's track one way, the tube and the subway joined, as normaliseBart places trains on it.
const bartShapes = joinStretches(staticData.shapes.filter((s) => s.agency === "bart"));
const station = (id: string) => staticData.places.flatMap((p) => p.stops).find((s) => s.id === `bart:${id}`)!;
const distToBart = (p: { lat: number; lon: number }) => Math.min(...bartShapes.map((s) => projectOnLine(s.points, p).dist));

// A real inbound Yellow trip id, so the line comes from the trip index.
const yellowIn = index.bart.routes.findIndex((r) => r.line === "Yellow" && r.direction === "inbound");
const tripId = Object.entries(index.bart.trips).find(([, v]) => v[0] === yellowIn)![0];
const NOW = 1_797_128_400;
const synthetic = (stops: { stopId: string; arrival?: number; departure?: number }[], id = tripId) =>
  normaliseBart(encodeFeed(NOW, { tripUpdates: [{ trip: { tripId: id }, stops }] }), staticData, NOW, index);

describe("normaliseBart with the recorded feed", () => {
  const now = decodeFeed(recorded).timestamp + 30;
  const { vehicles, trips } = normaliseBart(recorded, staticData, now, index);

  it("estimates trains on the BART track only", () => {
    expect(vehicles.length).toBeGreaterThan(0);
    for (const v of vehicles) {
      expect(v.source).toBe("estimated");
      expect(v.fixTime).toBe(now);
      expect(v.id).toBe(`bart:${v.tripId}`);
      expect(distToBart(v), v.id).toBeLessThan(60);
    }
  });

  it("predicts corridor trips with their train", () => {
    expect(trips.length).toBeGreaterThan(5);
    const ids = new Set(vehicles.map((v) => v.id));
    for (const t of trips) {
      expect(t.line).not.toBe("");
      expect(t.direction).not.toBeNull();
      for (const s of t.stops) expect(s.stopId).toMatch(/^bart:(EMBR|MONT|POWL|CIVC|16TH)$/);
      if (t.vehicleId) expect(ids.has(t.vehicleId) && t.vehicleOnTrip).toBe(true);
      else expect(t.vehicleOnTrip).toBe(false);
    }
  });
});

describe("normaliseBart with synthetic trips", () => {
  it("places a train a third of the way from Powell to Montgomery a third of the way through the run", () => {
    const { vehicles, trips } = synthetic([
      { stopId: "M30-1", arrival: NOW - 60, departure: NOW - 30 },
      { stopId: "M20-1", arrival: NOW + 60, departure: NOW + 90 },
    ]);
    expect(vehicles).toHaveLength(1);
    const v = vehicles[0]!;
    expect(v).toMatchObject({ line: "Yellow", direction: "inbound", source: "estimated", cars: 5 });
    const shape = bartShapes.find((s) => s.line === "Yellow" && s.direction === "inbound")!;
    const cum = cumulative(shape.points);
    const a = projectOnLine(shape.points, station("POWL"), cum).along;
    const b = projectOnLine(shape.points, station("MONT"), cum).along;
    const [lat, lon] = pointAlong(shape.points, a + (b - a) / 3, cum);
    expect(metresBetween(v, { lat, lon })).toBeLessThan(30);
    expect(trips[0]!.vehicleId).toBe(v.id);
    expect(trips[0]!.vehicleOnTrip).toBe(true);
  });

  it("uses the scheduled run time when the feed has dropped the previous stop", () => {
    const route = index.bart.routes[yellowIn]!;
    const run = route.runTimes[route.stations.indexOf("POWL")]!;
    const { vehicles } = synthetic([{ stopId: "M20-1", arrival: NOW + run / 2, departure: NOW + run / 2 + 30 }]);
    expect(vehicles).toHaveLength(1);
    const half = metresBetween(station("POWL"), station("MONT")) / 2;
    expect(Math.abs(metresBetween(vehicles[0]!, station("POWL")) - half)).toBeLessThan(40);
  });

  it("keeps a dwelling train at its station", () => {
    const { vehicles } = synthetic([
      { stopId: "M30-1", arrival: NOW - 10, departure: NOW + 20 },
      { stopId: "M20-1", arrival: NOW + 110, departure: NOW + 130 },
    ]);
    expect(metresBetween(vehicles[0]!, station("POWL"))).toBeLessThan(30);
  });

  it("predicts but does not place a train whose next corridor stop is over 20 minutes away", () => {
    const { vehicles, trips } = synthetic([{ stopId: "M20-1", arrival: NOW + 1500, departure: NOW + 1530 }]);
    expect(vehicles).toHaveLength(0);
    expect(trips).toHaveLength(1);
    expect(trips[0]).toMatchObject({ vehicleId: null, vehicleOnTrip: false });
  });

  it("does not place a train arriving from outside the corridor until it is on the corridor's track", () => {
    // Inbound Yellow: the station before 16th St Mission is 24th St, outside the corridor. The track
    // runs on about 1.1 km south of 16th St to the box's edge, a minute's run at EDGE_RUN_MPS.
    const far = synthetic([{ stopId: "M50-1", arrival: NOW + 120, departure: NOW + 150 }]);
    expect(far.trips).toHaveLength(1);
    expect(far.vehicles).toHaveLength(0);
    const near = synthetic([{ stopId: "M50-1", arrival: NOW + 30, departure: NOW + 60 }]);
    expect(near.vehicles).toHaveLength(1);
    expect(near.vehicles[0]!.lat).toBeLessThan(station("16TH").lat); // still south of the station
    expect(metresBetween(near.vehicles[0]!, station("16TH"))).toBeCloseTo(30 * EDGE_RUN_MPS, -2);
  });

  describe("through the Transbay Tube", () => {
    const blueOut = index.bart.routes.findIndex((r) => r.line === "Blue" && r.direction === "outbound");
    const blueOutTrip = Object.entries(index.bart.trips).find(([, v]) => v[0] === blueOut)![0];
    /** Metres along the line's own shape from Embarcadero to v (negative: before it). */
    const fromEmbr = (line: string, direction: string, v: { lat: number; lon: number }) => {
      const shape = bartShapes.find((s) => s.line === line && s.direction === direction)!;
      const cum = cumulative(shape.points);
      const on = projectOnLine(shape.points, v, cum);
      expect(on.dist).toBeLessThan(1);
      return on.along - projectOnLine(shape.points, station("EMBR"), cum).along;
    };

    it("brings a train in from West Oakland short of Embarcadero by its remaining run", () => {
      const { vehicles, trips } = synthetic(
        [
          { stopId: "M10-1", arrival: NOW - 330, departure: NOW - 300 },
          { stopId: "M16-1", arrival: NOW + 30, departure: NOW + 60 },
        ],
        blueOutTrip,
      );
      expect(vehicles).toHaveLength(1);
      expect(vehicles[0]!.lon).toBeGreaterThan(station("EMBR").lon); // still east of the station, toward the bay
      expect(fromEmbr("Blue", "outbound", vehicles[0]!)).toBeCloseTo(-30 * EDGE_RUN_MPS, -1);
      expect(trips[0]!.vehicleId).toBe(vehicles[0]!.id);
    });

    it("leaves a train under the bay unplaced while it is short of the corridor's edge", () => {
      const { vehicles, trips } = synthetic(
        [
          { stopId: "M10-1", arrival: NOW - 130, departure: NOW - 100 },
          { stopId: "M16-1", arrival: NOW + 230, departure: NOW + 260 },
        ],
        blueOutTrip,
      );
      expect(vehicles).toHaveLength(0);
      expect(trips[0]).toMatchObject({ vehicleId: null, vehicleOnTrip: false });
    });

    it("takes a train out past Embarcadero by the time since it left, with nothing left to board", () => {
      const yellow = index.bart.routes[yellowIn]!;
      const run = yellow.runTimes[yellow.stations.indexOf("EMBR")]!;
      for (const stops of [
        [
          { stopId: "M16-1", arrival: NOW - 50, departure: NOW - 20 },
          { stopId: "M10-1", arrival: NOW + run - 20, departure: NOW + run },
        ],
        // The feed has dropped Embarcadero: its departure comes from the route's run time.
        [{ stopId: "M10-1", arrival: NOW + run - 20, departure: NOW + run }],
      ]) {
        const { vehicles, trips } = synthetic(stops);
        expect(vehicles).toHaveLength(1);
        expect(fromEmbr("Yellow", "inbound", vehicles[0]!)).toBeCloseTo(20 * EDGE_RUN_MPS, -1);
        expect(trips).toHaveLength(0);
      }
    });

    it("drops a train once it is past the corridor's edge", () => {
      // 170 s out of Embarcadero at EDGE_RUN_MPS is about 2.9 km, past the box's edge about 2.1 km
      // along the track (the station to the pierhead, then 1.6 km of tube).
      const { vehicles } = synthetic([
        { stopId: "M16-1", arrival: NOW - 200, departure: NOW - 170 },
        { stopId: "M10-1", arrival: NOW + 190, departure: NOW + 220 },
      ]);
      expect(vehicles).toHaveLength(0);
    });
  });

  it("names a trip missing from the index by its stations", () => {
    const { trips } = synthetic(
      [
        { stopId: "M40-1", arrival: NOW + 60, departure: NOW + 90 },
        { stopId: "M30-1", arrival: NOW + 180, departure: NOW + 200 },
        { stopId: "M20-1", arrival: NOW + 280, departure: NOW + 300 },
      ],
      "no-such-trip",
    );
    expect(trips[0]!.line).not.toBe("");
    expect(trips[0]!.direction).toBe("inbound");
  });

  it("names an added trip for the terminus the feed leaves out, not the busiest line that fits", () => {
    // An extra train on 2026-12-29: West Oakland to Balboa Park, signed Daly City. Yellow is busier.
    const added = (...platforms: string[]) => synthetic(platforms.map((stopId, i) => ({ stopId, arrival: NOW + 60 + i * 120, departure: NOW + 80 + i * 120 })), "113150030").trips[0]!;
    const extra = added("M10-1", "M16-1", "M20-1", "M30-1", "M40-1", "M50-1", "M60-1", "M70-1", "M80-1");
    expect(extra).toMatchObject({ headsign: "Daly City", direction: "outbound" });
    expect(["Blue", "Green"]).toContain(extra.line);
    // Every line fits these, and none ends there.
    expect(added("M16-1", "M20-1", "M30-1").line).toBe("Yellow");
  });

  it("throws FeedDecodeError for an empty feed", () => {
    expect(() => normaliseBart(new Uint8Array(), staticData, NOW, index)).toThrow(FeedDecodeError);
  });
});
