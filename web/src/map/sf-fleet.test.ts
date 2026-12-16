import { describe, expect, it } from "vitest";
import { trainLook } from "../vehicles/sprites";
import { badgeShape } from "../ui/format";
import { type Fix, type Network, nameScale } from "./sf";
import { CityFleet, lineBadge } from "./sf-fleet";

const data: Network = {
  labels: [], stops: [],
  routes: [
    { mode: "bart", agency: "bart", line: "Blue", color: "", paths: [[[0, 10], [50, 10], [50, 90]]] },
    { mode: "metro", agency: "muni", line: "J", color: "", paths: [[[0, 10], [700, 10]]] },
  ],
};
const train: Fix = { id: "a", line: "Blue", x: 30, y: 10, angle: 90, time: 100 };
const metro: Fix = { ...train, line: "J" };
const bus: Fix = { ...train, line: "38R", mode: "bus" };

describe("All SF service detail", () => {
  it("prioritizes major, BART and Caltrain names ahead of Metro and local stops", () => {
    const modes = new Map([["M", "metro"], ["Blue", "bart"], ["F", "f"], ["Caltrain", "train"]] as const);
    const stop = (line: string, major = false) => nameScale({ name: "City", lines: [line], x: 0, y: 0, major }, modes);
    expect([stop("Blue"), stop("Caltrain"), stop("M", true), stop("M"), stop("F")]).toEqual([0, 0, 0, 6, 12]);
  });

  it("uses the Market badge shapes, line colors and direction of the cable sprite", () => {
    const bart = lineBadge("Blue", "bart");
    expect(bart.text).toBe("B");
    expect(badgeShape(bart.text)).toBe("square");
    expect(badgeShape(lineBadge("J", "metro").text)).toBe("circle");
    expect(lineBadge("38R", "bus").bg).not.toBe(lineBadge("38", "bus").bg);
    expect(trainLook("cablecar", 1, "front", 0)).toMatchObject({ cars: ["cable"], rotate: -180 });
    expect(trainLook("cablecar", 1, "front", 180)).toMatchObject({ cars: ["cable"], rotate: 0 });
  });

  it("bends a five-car BART train around a turn in either direction", () => {
    const f = new CityFleet(data);
    f.update([{ ...train, x: 50, y: 14, angle: 180 }, { ...train, id: "b", x: 46, angle: 270 }], 100, 0, false);
    const [south, west] = [...f.frame(100, 1, 20, false)];
    expect(south!.cars).toHaveLength(5);
    expect(south!.cars.at(-1)!.x).toBeLessThan(50);
    expect(south!.cars.at(-1)!.y).toBe(10);
    expect(west!.cars.at(-1)!.x).toBe(50);
    expect(west!.cars.at(-1)!.y).toBeGreaterThan(10);
    expect(west!.cars[0]!.angle).toBeCloseTo(270);
  });

  it("keeps moving through repeated polls, including BART estimates on the same feed timestamp", () => {
    const f = new CityFleet(data);
    f.update([train], 100, 0, false);
    const next = { ...train, x: 50, y: 30, angle: 180 };
    f.update([next], 115, 15_000, false);
    f.update([next], 117, 17_000, false);
    expect([...f.frame(122, 22_500, 20, false)][0]!.cars[0]).toMatchObject({ x: 50, y: 10 });
    expect([...f.frame(130, 30_000, 20, false)][0]!.cars[0]).toMatchObject({ x: 50, y: 30 });
  });

  it("glides between distant GPS reports but only draws the last approach on first open", () => {
    const f = new CityFleet(data);
    const next = { ...metro, x: 230, time: 280, previous: metro };
    f.update([metro], 100, 0, false);
    f.update([next], 281, 180_000, false);
    f.update([next], 296, 195_000, false);
    expect([...f.frame(326, 225_000, 10, false)][0]!.cars[0]!.x).toBe(130);
    const cold = new CityFleet(data);
    cold.update([next], 281, 0, false);
    expect([...cold.frame(281, 0, 10, false)][0]!.cars[0]!.x).toBe(220);
    expect([...cold.frame(281, 0, 10, true)][0]!.cars[0]!.x).toBe(230);
    expect([...cold.frame(296, 15_000, 10, false)][0]!.cars[0]!.x).toBe(230);
  });

  it("shows buses only at medium zoom and blends short gaps before geometry arrives", () => {
    const f = new CityFleet(data);
    f.update([bus], 100, 0, false);
    f.update([{ ...bus, time: 115, x: 40 }], 115, 15_000, false);
    expect([...f.frame(117, 17_500, 2.49, false)]).toHaveLength(0);
    expect([...f.frame(117, 17_500, 2.5, false)][0]!.cars[0]!.x).toBe(35);
    expect([...f.frame(117, 17_500, 2.5, true)][0]!.cars[0]!.x).toBe(40);
    expect([...f.frame(715, 17_500, 2.5, false)]).toHaveLength(0);
  });
});
