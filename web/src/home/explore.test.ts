import { beforeAll, describe, expect, it } from "vitest";
import * as city from "@tms/shared/city-planner";
import bus from "../../public/sf/bus.json";
import railData from "../../public/sf/rail.json";
import demo from "../../public/demo/sf.json";
import type { BusRoute, Fix, Network } from "../map/sf";
import { ahead, coming, groupsOf, isStation, lineName, linesAt, linesNote, modeName, nearestOf, stopNote } from "./explore";
import { Finder, allStops } from "./finder";

const network = railData as unknown as Network, buses = bus.routes as unknown as BusRoute[];
const frame = (demo as unknown as { frames: { changed: Fix[] }[] }).frames[0]!, now = Math.max(...frame.changed.map((f) => f.time)) + 5;
/** As the free data has them, without predictions. */
const fixes = frame.changed.map(({ id, line, x, y, angle, time, destination, direction }): Fix => ({ id, line, x, y, angle, time, destination, direction }));
const names = new Map([...network.routes, ...buses.filter((b) => !b.line.includes(":"))].map(({ line }) => [line, lineName(line, buses)]));
const finder = new Finder(allStops(network, buses), names);
beforeAll(() => city.setBuses(bus.routes as unknown as Parameters<typeof city.setBuses>[0]));
const at = (name: string, now = fixes) => linesAt(finder.named(name)!, city, network, now);

describe("a stop without times", () => {
  it("has each way with the sign that its buses have, and no times", () => {
    expect(at("Haight St & Pierce St").map((r) => `${r.line} ${r.sign}`)).toEqual(["7 Ocean Beach", "7 Transit Center"]);
    expect(at("Haight St & Pierce St").every((r) => !r.times.length)).toBe(true);
    expect(linesNote(at("Haight St & Pierce St"))).toBe("7 · Ocean Beach / Transit Center");
    expect(stopNote(at("Haight St & Pierce St"), buses)).toBe("Muni · 7 Haight-Noriega");
  });
  it("names a night bus only while one is out", () => {
    const owl = { ...fixes.find((f) => f.line === "7")!, line: "NOWL" };
    expect(at("Haight St & Pierce St", [...fixes, owl]).some((r) => r.line === "NOWL")).toBe(true);
  });
  it("groups a station's lines, with the streetcar over it", () => {
    const groups = groupsOf(at("Embarcadero"));
    expect(isStation(groups)).toBe(true);
    expect(groups.slice(0, 3).map((g) => g.title)).toEqual(["F Market & Wharves", "Muni Metro", "BART"]);
    expect(isStation(groupsOf(at("Haight St & Pierce St")))).toBe(false);
  });
});

describe("vehicles", () => {
  it("finds those that have yet to reach the stop, and go that way", () => {
    const stop = finder.named("Haight St & Pierce St")!;
    for (const row of at("Haight St & Pierce St")) {
      const ids = coming(stop, row, fixes, city, network, buses, now);
      expect(ids.length).toBeGreaterThan(0);
      for (const id of ids) expect(fixes.find((f) => f.id === id)!.destination).toBe(row.sign);
    }
  });
  it("finds BART trains, whose data has no direction", () => {
    const row = at("Embarcadero").find((r) => r.line === "Yellow" && r.sign === "Antioch")!;
    for (const id of coming(finder.named("Embarcadero")!, row, fixes, city, network, buses, now)) expect(fixes.find((f) => f.id === id)!.destination).toMatch(/Antioch|Bay Point/);
  });
  it("leaves out those that haven't reported lately", () => {
    expect(nearestOf("F", { x: 1000, y: 300 }, fixes, now)?.line).toBe("F");
    expect(nearestOf("F", { x: 1000, y: 300 }, fixes, now + 3600)).toBeUndefined();
  });
  it("knows the next stop, and says that BART's place is estimated", () => {
    const f = nearestOf("F", { x: 1000, y: 300 }, fixes, now)!;
    expect(ahead(f, city, network, buses, now)[0]?.name).toBeTruthy();
    expect(modeName({ line: "Yellow" }, network)).toBe("BART · Estimated");
    expect(modeName({ line: "7" }, network)).toBe("Muni");
  });
});

describe("finding", () => {
  it("finds lines by name or number", () => {
    expect([finder.lines("n judah"), finder.lines("Judah N"), finder.lines("f market"), finder.lines("f judah")]).toEqual([["N"], ["N"], ["F"], []]);
    expect([finder.lines("judah"), finder.lines("38r"), finder.lines("F"), finder.lines("zz")]).toEqual([["N"], ["38R"], ["F"], []]);
  });
  it("lists a station before the bus stops around it", () => {
    expect(finder.around({ x: 1020, y: 355 })[0]).toMatchObject({ name: "Embarcadero" });
    expect(finder.around({ x: 20, y: 200 })).toEqual([]);
  });
  it("suggests only stops with a line that runs now", () => {
    const running = (s: { name: string; x: number; y: number }) => linesAt(s, city, network, fixes).map((r) => r.line);
    for (let x = 100; x < 1400; x += 100) for (let y = 100; y < 1000; y += 100) {
      for (const stop of finder.around({ x, y }, running)) expect(running(stop), stop.name).not.toEqual([]);
    }
  });
});
