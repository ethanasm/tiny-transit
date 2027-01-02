import { type RailStop, serves } from "./rail-stops";
import { describe, expect, it } from "vitest";
import bus from "../../web/public/sf/bus.json";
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
    expect(followers(route, [], reports, lead.id, now)).toMatchObject({ direction: 0, ids: ["near", "outward"], ahead: ["ahead"] });
    // Nearest first both ways, and the one it came from is there to go back to.
    expect(followers(route, [], reports, "near", now)).toMatchObject({ ids: ["outward"], ahead: ["lead", "level", "ahead"] });
    expect(followers(route, [], reports, "gone", now).ids).toEqual([]);
  });

  it("keeps a Caltrain behind for the five minutes its report counts as live", () => {
    const train = { ...lead, line: "Caltrain" };
    const behind = (age: number) => followers({ ...route, line: "Caltrain" }, [], [train, { ...train, id: "near", x: 70, time: now - age }], lead.id, now).ids;
    expect([200, 299, 300].map(behind)).toEqual([["near"], ["near"], []]);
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
      .toEqual({ direction: 0, stops: [], ids: ["first"], ahead: [] });
    const reverse = { ...lead, direction: 1 };
    expect(followers(line, [], [reverse, { ...reverse, id: "other", x: 90 }], reverse.id, now).ids).toEqual([]);
  });

  it.each([
    { route: bus.routes.find(r => r.line === "SM:29")!, shape: 0, first: 24, second: 39 },
    { route: rail.routes.find(r => r.line === "M")!, shape: 2, first: 1, second: 12 },
  ])("orders two reports on the same $route.line branch before falling back to a different path", ({ route, shape, first, second }) => {
    const points = route.paths[shape]!;
    const reports = [first, second].map((i, index) => {
      const [x, y] = points[i]!, [nx, ny] = points[i + 1]!;
      const angle = Math.atan2(nx! - x!, y! - ny!) * 180 / Math.PI;
      return { id: String(index), x: x!, y: y!, angle, time: now, line: route.line, direction: route.directions[shape] };
    });
    expect(followers(route, [], reports, "0", now).ids).toEqual([]);
    expect(followers(route, [], reports, "1", now).ids).toEqual(["0"]);
  });

  it("ranks followers by separation even when their branches start at different terminals", () => {
    const line = { ...route, directions: [0, 0], paths: [
      [[-500, 0], [0, 0], [100, 0]], [[0, 50], [0, 0], [100, 0]],
    ] };
    const selected = { ...lead, x: 25, y: 0, angle: 90 };
    const reports = [selected, { ...selected, id: "far", x: -100 },
      { ...selected, id: "near", x: 0, y: 25, angle: 0 }];
    expect(followers(line, [], reports, selected.id, now).ids).toEqual(["near", "far"]);
  });

  it("uses the full L line including local stops and unique stations, even without a reliable direction", () => {
    const line = rail.routes.find(r => r.line === "L")!;
    const all = new Set(rail.stops.filter(s => s.lines.includes("L")).map(s => s.name));
    // Inbound alone once the direction is known.
    const names = new Set((rail.stops as RailStop[]).filter(s => serves(s, "L", 1)).map(s => s.name));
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
    expect(unknown.stops).toHaveLength(all.size);
  });

  // The apps show "Stop list unavailable" for an empty list. Check the shipped
  // data for every mode through the same lookup a tap uses.
  const lines = [...rail.routes, ...bus.routes].flatMap(r =>
    [...new Set(r.directions)].map(direction => ({ route: r, line: r.line, direction })));
  // SamTrans 120 only clips the southern corner of the map this way, between
  // stops.
  const without = new Set(["SM:120/0"]);
  it.each(lines)("lists the stops of $line in direction $direction", ({ route, line, direction }) => {
    const path = route.paths.filter((_, i) => route.directions[i] === direction)
      .reduce((a, b) => b.length > a.length ? b : a);
    const [a, b] = [path[path.length - 2]!, path[path.length - 1]!];
    const fix = { id: "tapped", line, x: b[0]!, y: b[1]!, direction, time: now,
      angle: Math.atan2(b[0]! - a[0]!, a[1]! - b[1]!) * 180 / Math.PI };
    const { stops } = followers(route, rail.stops, [fix], fix.id, now);
    expect(stops.length > 0).toBe(!without.has(`${line}/${direction}`));
    for (const stop of stops) expect(stop.name.trim()).not.toBe("");
  });
});
