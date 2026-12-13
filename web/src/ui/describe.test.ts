import { describe, expect, it } from "vitest";
import type { TripOption } from "@tms/shared";
import { CX, manifest, staticData, vehicleAt } from "../test/fixtures";
import { describeWhere, formatDistance, minutesUntil } from "./describe";

const option = (o: Partial<TripOption>): TripOption => ({
  tripId: "t", agency: "muni", line: "N", headsign: "Embarcadero", vehicleId: "muni:1", vehicleLabel: "1",
  boardStopId: "muni:powell-metro", boardStopName: "Powell Station", boardAt: 0, alightStopId: "muni:embarcadero-metro", arriveAt: 0,
  status: "live", ...o,
});
const ALONG = manifest.pxPerMetre * Math.SQRT1_2; // image px per metre along Market

describe("describeWhere", () => {
  it("says no vehicle is assigned when the trip names none", () => {
    expect(describeWhere(option({ vehicleId: null, status: "assigned" }), undefined, staticData, manifest)).toBe("No vehicle assigned yet");
  });
  it("says a named vehicle is on another run when it is not reporting on this trip", () => {
    expect(describeWhere(option({ line: "9", vehicleId: "muni:8742", vehicleLabel: "8742", status: "assigned" }), undefined, staticData, manifest)).toBe(
      "Finishing another run first",
    );
  });
  it("gives the distance to the boarding stop for a train in the tunnel", () => {
    const v = vehicleAt(CX, 760 - 120 * ALONG, { line: "N", direction: "inbound" });
    expect(describeWhere(option({}), v, staticData, manifest)).toBe("In the tunnel, 120 m away");
  });
  it("says on the street for a street vehicle", () => {
    const v = vehicleAt(CX - 12, 760 - 100 * ALONG, { line: "F", direction: "inbound", cars: 1 });
    expect(describeWhere(option({ line: "F", boardStopId: "muni:powell-street" }), v, staticData, manifest)).toBe("On the street, 100 m away");
  });
  it("names the stations either side of an estimated BART train", () => {
    const v = vehicleAt(CX, -900, { agency: "bart", line: "Yellow", source: "estimated" });
    expect(describeWhere(option({ agency: "bart", line: "Yellow", boardStopId: "bart:powell-bart", status: "estimated" }), v, staticData, manifest)).toBe(
      "Between Civic Center and Powell",
    );
  });
  it("says which edge of the map a vehicle is past, and how far it is", () => {
    const v = vehicleAt(CX - 12, 760 - 900 * ALONG, { line: "F", direction: "inbound", cars: 1 });
    expect(describeWhere(option({ line: "F", boardStopId: "muni:powell-street" }), v, staticData, manifest)).toBe("Off the top of the map, 0.9 km");
  });
  it("says it is at the stop once it is there", () => {
    const v = vehicleAt(CX, 762, { line: "N", direction: "inbound" });
    expect(describeWhere(option({}), v, staticData, manifest)).toBe("At the platform");
  });
});

describe("formatDistance", () => {
  it("uses metres to the nearest 10 below half a kilometre and kilometres above", () => {
    expect(formatDistance(314)).toBe("310 m");
    expect(formatDistance(500)).toBe("0.5 km");
  });
});

describe("minutesUntil", () => {
  it("rounds down to whole minutes and never goes below zero", () => {
    expect(minutesUntil(1000 + 179, 1000)).toBe(2);
    expect(minutesUntil(900, 1000)).toBe(0);
  });
});
