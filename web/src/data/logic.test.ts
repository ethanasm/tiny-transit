// Tests for the stand-in trip logic. At integration logic.ts becomes a re-export of
// @tms/shared's tripOptions and nearestPlace, which carry their own tests.
import { describe, expect, it } from "vitest";
import { snapshot, staticData } from "../test/fixtures";
import { UnknownPlaceError, nearestPlace, tripOptions } from "./logic";

const T0 = snapshot.generatedAt;

describe("tripOptions (stand-in)", () => {
  it("lists every agency's trips from Powell to Embarcadero, earliest arrival first", () => {
    const opts = tripOptions(snapshot, staticData, "powell", "embarcadero", T0);
    expect(opts.map((o) => o.line)).toEqual(["N", "Yellow", "F", "9", "N"]);
    expect(opts.map((o) => o.arriveAt)).toEqual([...opts.map((o) => o.arriveAt)].sort((a, b) => a - b));
  });
  it("marks a trip with no vehicle on it as assigned", () => {
    const opts = tripOptions(snapshot, staticData, "powell", "embarcadero", T0);
    expect(opts.map((o) => o.status)).toEqual(["live", "estimated", "live", "assigned", "assigned"]);
  });
  it("excludes trips that reach the destination before the origin", () => {
    expect(tripOptions(snapshot, staticData, "embarcadero", "powell", T0)).toEqual([]);
  });
  it("returns nothing for the same place twice", () => {
    expect(tripOptions(snapshot, staticData, "powell", "powell", T0)).toEqual([]);
  });
  it("throws on a place id it does not know", () => {
    expect(() => tripOptions(snapshot, staticData, "powell", "atlantis", T0)).toThrow(UnknownPlaceError);
  });
});

describe("nearestPlace (stand-in)", () => {
  it("finds Powell from right beside it", () => {
    const powell = staticData.places.find((p) => p.id === "powell")!;
    expect(nearestPlace(staticData, { lat: powell.lat + 0.0005, lon: powell.lon }, 400)?.id).toBe("powell");
  });
  it("returns null when every place is farther than the limit", () => {
    expect(nearestPlace(staticData, { lat: 37.8, lon: -122.45 }, 400)).toBeNull();
  });
});
