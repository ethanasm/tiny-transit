import { describe, expect, it } from "vitest";
import { project } from "@tms/shared";
import type { TripPrediction } from "@tms/shared";
import { CX, manifest, staticData, vehicleAt } from "../test/fixtures";
import { glide } from "./glide";

// Powell is at image y 760 on the placeholder map; inbound runs down the screen.
const POWELL_Y = 760;
const v = vehicleAt(CX, 140, { id: "muni:2112", line: "N", direction: "inbound", fixTime: 1000, tripId: "t1" });
const trip: TripPrediction = {
  tripId: "t1", agency: "muni", line: "N", headsign: "Embarcadero", direction: "inbound", vehicleId: "muni:2112", vehicleOnTrip: true,
  stops: [
    { stopId: "muni:powell-metro", placeId: "powell", arrive: 1140, depart: 1160 },
    { stopId: "muni:montgomery-metro", placeId: "montgomery", arrive: 1290, depart: 1310 },
  ],
};
const yAt = (t: number) => project(manifest, glide(v, trip, staticData, manifest, t)).y;

describe("glide", () => {
  it("stays put at the fix time", () => expect(yAt(1000)).toBeCloseTo(140, 0));
  it("moves along the shape in proportion to the time to the next stop", () => expect(yAt(1070)).toBeCloseTo((140 + POWELL_Y) / 2, 0));
  it("waits at the stop between its predicted arrival and departure", () => {
    expect(yAt(1140)).toBeCloseTo(POWELL_Y, 0);
    expect(yAt(1155)).toBeCloseTo(POWELL_Y, 0);
  });
  it("never runs past the last predicted stop", () => {
    const end = yAt(99_999);
    expect(end).toBeCloseTo(yAt(1290), 3);
    expect(yAt(1300)).toBeCloseTo(end, 3);
  });
  it("keeps a street vehicle's offset from its shape while it glides", () => {
    const bus = vehicleAt(CX - 40, 140, { line: "F", direction: "inbound", tripId: "t2", cars: 1 });
    const f: TripPrediction = { ...trip, tripId: "t2", line: "F", stops: [{ stopId: "muni:powell-street", placeId: "powell", arrive: 1140, depart: 1160 }] };
    const p = project(manifest, glide(bus, f, staticData, manifest, 1070));
    expect(p.x).toBeCloseTo(CX - 40, 0);
    expect(p.y).toBeCloseTo((140 + POWELL_Y) / 2, 0);
  });
  it("leaves a vehicle with no trip where it is", () => {
    const p = project(manifest, glide(v, null, staticData, manifest, 1500));
    expect(p.y).toBeCloseTo(140, 3);
  });
});
