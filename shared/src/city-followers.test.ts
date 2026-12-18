import { describe, expect, it } from "vitest";
import { rail } from "../data/city-network.json";
import { followers } from "./city-followers";

const path = [[0, 0], [100, 0], [100, 50], [0, 50]];
const route = { line: "L", mode: "metro", directions: [0, 1], paths: [path, [...path].reverse()] };
const now = 500;
const lead = { id: "lead", line: "L", x: 40, y: 50, angle: 270, time: now };

describe("selected city vehicle", () => {
  it("orders fresh followers along a bend, not by heading, proximity or report order", () => {
    const reports = [
      lead, { ...lead, id: "opposite", angle: 90, x: 60 },
      { ...lead, id: "outward", x: 40, y: 0, angle: 90 },
      { ...lead, id: "other", line: "K", x: 65 },
      { ...lead, id: "near", x: 70 },
      { ...lead, id: "ahead", x: 10 },
      { ...lead, id: "level" },
      { ...lead, id: "old", x: 90, time: now - 180 },
      { ...lead, id: "future", x: 95, time: now + 31 },
    ];
    expect(followers(route, [], reports, lead.id, now)).toMatchObject({ direction: 0, ids: ["near", "outward"] });
    expect(followers(route, [], reports, "near", now).ids).toEqual(["outward"]);
    expect(followers(route, [], reports, "gone", now).ids).toEqual([]);
  });

  it("prefers GTFS direction over idle bearings and respects bus namespaces, variants and loops", () => {
    const bus = { ...lead, direction: 0, angle: 90, line: "GG:101" };
    const platform = (name: string, x: number, y: number) => ({ x, y, name, direction: 0 });
    const stops = [
      platform("Start", 0, 0), platform("Loop", 100, 0), platform("Loop", 100, 50), platform("Terminus", 0, 50),
      { ...platform("Variant", 50, 0), variant: true },
      { ...platform("Return", 0, 50), direction: 1 },
    ];
    const line = { line: bus.line, directions: [0, 0], paths: [path.slice(0, 2), path.slice(2)], stops };
    const reports = [bus, { ...bus, id: "behind", x: 80 }, { ...bus, id: "return", x: 70, direction: 1 },
      { ...bus, line: "SM:101", id: "other", x: 90 }, { ...bus, id: "first", x: 40, y: 0 }];
    const result = followers(line, [], reports, bus.id, now);
    expect(result.ids).toEqual(["behind", "first"]);
    expect(result.stops.map(s => s.name)).toEqual(["Start", "Variant", "Loop", "Loop", "Terminus"]);
  });

  it("handles clipped bus fragments without stop data and never treats a reverse path as forward", () => {
    const line = { line: "L", paths: [[[75, 50], [70, 50]], path], directions: [0, 0] };
    expect(followers(line, [], [lead, { ...lead, id: "first", x: 40, y: 0, angle: 90 }], lead.id, now))
      .toEqual({ direction: 0, stops: [], ids: ["first"] });
    const reverse = { ...lead, direction: 1 };
    expect(followers(line, [], [reverse, { ...reverse, id: "other", x: 90 }], reverse.id, now).ids).toEqual([]);
  });

  it("uses the full L line including local stops and unique stations, even without a reliable direction", () => {
    const line = rail.routes.find(r => r.line === "L")!;
    const names = new Set(rail.stops.filter(s => s.lines.includes("L")).map(s => s.name));
    const fix = { ...lead, x: 779, y: 552, direction: 1 };
    const result = followers(line, rail.stops, [fix], lead.id, now);
    const ordered = result.stops.map(s => s.name);
    expect(new Set(ordered)).toEqual(names);
    expect(ordered).toHaveLength(names.size);
    expect(ordered.indexOf("Forest Hill")).toBeLessThan(ordered.indexOf("Church"));
    expect(ordered.indexOf("Church")).toBeLessThan(ordered.indexOf("Powell"));
    const unknown = followers(line, rail.stops, [lead, fix], lead.id, now);
    expect(unknown.direction).toBe(-1);
    expect(unknown.ids).toEqual([]);
    expect(unknown.stops).toHaveLength(names.size);
  });
});
