import { describe, expect, it } from "vitest";
import { fromMetres } from "@tms/shared";
import { staticData } from "../test/fixtures";
import { resolveOrigin } from "./locate";

const powell = staticData.places.find((p) => p.id === "powell")!;
const position = (lat: number, lon: number) =>
  ({ coords: { latitude: lat, longitude: lon, accuracy: 10 }, timestamp: 0 }) as unknown as GeolocationPosition;
const error = (code: number) => ({ code, message: "", PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }) as GeolocationPositionError;

describe("resolveOrigin", () => {
  it("picks the place you are standing at", () => {
    expect(resolveOrigin(position(powell.lat, powell.lon), staticData)).toEqual({ place: powell });
  });
  it("picks a place up to 400 m away", () => {
    const p = fromMetres(powell, 0, 380);
    expect(resolveOrigin(position(p.lat, p.lon), staticData)).toEqual({ place: powell });
  });
  it("falls back to choosing by hand when location permission is denied", () => {
    expect(resolveOrigin(error(1), staticData)).toEqual({ fallback: "denied" });
  });
  it("falls back to choosing by hand when you are 2 km from every place", () => {
    const p = fromMetres(powell, -2000, 0);
    expect(resolveOrigin(position(p.lat, p.lon), staticData)).toEqual({ fallback: "outside" });
  });
  it("treats a position it could not get like being outside", () => {
    expect(resolveOrigin(error(3), staticData)).toEqual({ fallback: "outside" });
  });
});
