import { describe, expect, it } from "vitest";
import type { MapManifest, StaticData, TripOption, Vehicle } from "@tms/shared";
import { cumulative, isTransbayTube, pointAlong, projectOnLine } from "@tms/shared";
import realStaticJson from "@tms/shared/data/static.json";
import realManifestJson from "../../public/lidar/manifest.json";
import { CX, manifest, staticData, vehicleAt } from "../test/fixtures";
import { describeVehicle, describeWhere, formatDistance, minutesUntil } from "./describe";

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
  it("has Embarcadero ahead of a BART train in the Transbay Tube, a stretch of its own in the data", () => {
    const realStatic = realStaticJson as unknown as StaticData;
    const realManifest = realManifestJson as unknown as MapManifest;
    const tube = realStatic.shapes.find((sh) => isTransbayTube(sh) && sh.line === "Yellow" && sh.direction === "outbound")!;
    const cum = cumulative(tube.points);
    const board = option({ agency: "bart", line: "Yellow", boardStopId: "bart:EMBR", status: "estimated" });
    // From Oakland the tube runs toward the city: 57, 229 and 343 m short of its land end.
    for (const short of [57, 229, 343]) {
      const [lat, lon] = pointAlong(tube.points, cum.at(-1)! - short, cum);
      const v: Vehicle = { id: "bart:1", agency: "bart", line: "Yellow", headsign: "", label: "", direction: "outbound", bearing: null, cars: 10, source: "estimated", fixTime: 0, tripId: "t", lat, lon };
      expect(describeWhere(board, v, realStatic, realManifest), `${short} m`).toBe("On the way to Embarcadero");
    }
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

describe("describeVehicle", () => {
  const realStatic = realStaticJson as unknown as StaticData;
  const realManifest = realManifestJson as unknown as MapManifest;
  it("names only the stations the vehicle's own line calls at: nothing on Market is beside Union Square", () => {
    // Union Square is the T's, 148 m off Market: inside the 150 m a station may be from a track.
    const unionSquare = realStatic.places.find((p) => p.id === "union-square")!;
    const beside = (agency: "muni" | "bart", line: string) => {
      const shape = realStatic.shapes.find((s) => s.agency === agency && s.line === line && s.direction === "outbound" && !isTransbayTube(s))!;
      const on = projectOnLine(shape.points, unionSquare);
      expect(on.dist).toBeLessThan(152); // the Metro and BART tracks are inside the 150 m, the F's just outside
      const [lat, lon] = on.point;
      const v: Vehicle = { id: `${agency}:1`, agency, line, headsign: "", label: "1", direction: "outbound", bearing: null, cars: 2, source: "gps", fixTime: 0, tripId: null, lat, lon };
      return describeVehicle(v, null, realStatic, realManifest);
    };
    expect(beside("muni", "M")).toBe("In the tunnel, between Montgomery and Powell");
    expect(beside("bart", "Yellow")).toBe("In the tunnel, between Montgomery and Powell");
    expect(beside("muni", "F")).toBe("On the street, between Montgomery and Powell");
  });

  it("says how far a train still past the map's edge is from the stop", () => {
    const castro = realStatic.places.find((p) => p.id === "castro")!;
    const stop = castro.stops.find((s) => s.level === "metro")!;
    const westPortal: Vehicle = { id: "muni:1", agency: "muni", line: "M", headsign: "", label: "1", direction: "inbound", bearing: null, cars: 2, source: "gps", fixTime: 0, tripId: null, lat: 37.7411, lon: -122.4657 };
    expect(describeVehicle(westPortal, { stopId: stop.id, placeName: "Castro" }, realStatic, realManifest)).toMatch(/^Off the top of the map, 3\.\d km from Castro$/);
    expect(describeVehicle(westPortal, null, realStatic, realManifest)).toBe("Off the top of the map");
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
