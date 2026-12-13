import { describe, expect, it } from "vitest";
import type { StaticData } from "@tms/shared";
import builtStatic from "../../../shared/data/static.json";
import { manifest } from "../test/fixtures";
import { buildStrip, shortName, stripX } from "./strip";

const real = builtStatic as unknown as StaticData;
const place = (id: string) => real.places.find((p) => p.id === id)!;

describe("buildStrip", () => {
  it("lays the M's stations out evenly, Embarcadero on the left, and marks the ridden stretch", () => {
    const s = buildStrip(real, manifest, { agency: "muni", line: "M" }, "powell", "castro")!;
    expect(s.stops.map((x) => x.id)).toEqual(["embarcadero", "montgomery", "powell", "civic-center", "van-ness", "church", "castro"]);
    expect(s.stops.map((x) => x.role)).toEqual(["outside", "outside", "origin", "inside", "inside", "inside", "dest"]);
    expect(s.stops[0]!.x).toBe(0);
    expect(s.stops[6]!.x).toBe(1);
    expect(s.span).toEqual([2 / 6, 1]);
    expect(s.stops.every((x) => x.labelled)).toBe(true);
  });

  it("follows BART down Mission to 16th St, not Market", () => {
    const s = buildStrip(real, manifest, { agency: "bart", line: "Yellow" }, "16th-st-mission", "montgomery")!;
    expect(s.stops.map((x) => x.id)).toEqual(["embarcadero", "montgomery", "powell", "civic-center", "16th-st-mission"]);
    expect(s.stops.find((x) => x.id === "16th-st-mission")!.role).toBe("origin");
    expect(s.span).toEqual([0.25, 1]);
  });

  it("adds a street-stop origin and labels only the ends and the trip's stops when crowded", () => {
    const s = buildStrip(real, manifest, { agency: "muni", line: "F" }, "market-3rd", "castro")!;
    const ids = s.stops.map((x) => x.id);
    expect(ids).toContain("market-3rd");
    expect(ids.indexOf("market-3rd")).toBeGreaterThan(ids.indexOf("montgomery"));
    expect(ids.indexOf("market-3rd")).toBeLessThan(ids.indexOf("powell"));
    expect(s.stops.length).toBeGreaterThan(7);
    expect(s.stops.filter((x) => x.labelled).map((x) => x.id)).toEqual([ids[0], "market-3rd", "castro"].filter((v, i, a) => a.indexOf(v) === i));
  });

  it("is null when the line does not reach both places", () => {
    expect(buildStrip(real, manifest, { agency: "bart", line: "Yellow" }, "powell", "castro")).toBeNull();
    expect(buildStrip(real, manifest, { agency: "muni", line: "nope" }, "powell", "castro")).toBeNull();
  });
});

describe("stripX", () => {
  const s = buildStrip(real, manifest, { agency: "muni", line: "M" }, "powell", "castro")!;
  it("puts a station's own position on its pip", () => {
    expect(stripX(s, place("civic-center"), manifest)!.x).toBeCloseTo(0.5, 1);
  });
  it("puts a point halfway between two stations halfway between their pips", () => {
    const a = place("powell");
    const b = place("civic-center");
    const mid = stripX(s, { lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 }, manifest)!;
    expect(mid.x).toBeGreaterThan(s.stops[2]!.x);
    expect(mid.x).toBeLessThan(s.stops[3]!.x);
    expect(mid.beyond).toBe(false);
  });
  it("pins a vehicle past the end to that end", () => {
    const r = stripX(s, { lat: 37.7952, lon: -122.3937 }, manifest); // out past Embarcadero toward the Ferry Building
    expect(r).not.toBeNull();
    expect(r!.x).toBe(0);
  });
  it("has a car at the F's terminal on the line: Castro's two F stops are both inside the strip", () => {
    const s = buildStrip(real, manifest, { agency: "muni", line: "F" }, "church", "castro")!;
    // 17th St & Castro St, where the F loads, is 170 m past 17th St & Noe St, where some runs end.
    const stop = (name: string) => place("castro").stops.find((x) => x.name === name)!;
    expect(stripX(s, stop("17th St & Castro St"), manifest)).toEqual({ x: 1, beyond: false });
    const noe = stripX(s, stop("17th St & Noe St"), manifest)!;
    expect(noe.beyond).toBe(false);
    expect(noe.x).toBeGreaterThan(0.9);
    expect(noe.x).toBeLessThan(1);
  });

  it("leaves out a vehicle far from the line", () => {
    expect(stripX(s, place("16th-st-mission"), manifest)).toBeNull();
  });
});

describe("shortName", () => {
  it("shortens long station names and street stops", () => {
    expect(shortName("Civic Center")).toBe("Civic Ctr");
    expect(shortName("Market & 3rd / Kearny")).toBe("3rd");
    expect(shortName("Castro")).toBe("Castro");
  });
});
