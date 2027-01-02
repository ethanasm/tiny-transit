import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bus from "../../web/public/sf/bus.json";
import { packTimes, stopsKey, unpackTimes } from "./city-bus-times";
import { board, type BusRoute, locate, nearby, nextStops, setBuses, type Vehicle } from "./city-planner";

const now = 1_000_000;
const routes = bus.routes as BusRoute[];
const geary = routes.find(r => r.line === "38R")!;
const key = stopsKey(geary.stops!);
const index = (name: string, direction: number) => geary.stops!.findIndex(s => s.name === name && s.direction === direction);
const twentieth = index("Geary Blvd & 20th Ave", 1), sixth = index("Geary Blvd & 6th Ave", 1);
const corner = geary.stops![twentieth]!;
const here = locate(37.78, -122.48)!;
const inbound = (id: string, seconds: number, more: Partial<Vehicle> = {}): Vehicle => ({
  id, line: "38R", x: 300, y: 453, angle: 90, time: now, direction: 1, destination: "Transit Center",
  due: packTimes(key, [{ index: twentieth, at: now + seconds }, { index: sixth, at: now + seconds + 300 }], true), ...more,
});

/** One bus on every line each way, at each of its stops in 25 minutes. */
const everyBus = () => routes.filter(r => !r.line.includes(":") && r.stops).flatMap(r => [0, 1].map((direction): Vehicle => ({
  id: `${r.line}${direction}`, line: r.line, x: 0, y: 0, angle: 0, time: now, direction,
  due: packTimes(stopsKey(r.stops!), r.stops!.flatMap((s, index) => s.direction === direction && !s.variant ? [{ index, at: now + 1500 }] : [])),
})));

describe("packed times", () => {
  it("come back within ten seconds, with the gaps, and never late", () => {
    const times = [{ index: 4, at: now }, { index: 5, at: now + 59 }, { index: 8, at: now + 118 }];
    expect(packTimes(7, times)).toEqual([7, 4, now, 5, null, null, 6]);
    expect(unpackTimes(7, packTimes(7, times))).toEqual([{ index: 4, at: now }, { index: 5, at: now + 50 }, { index: 8, at: now + 110 }]);
    expect(unpackTimes(8, packTimes(7, times))).toBeUndefined();
    expect(unpackTimes(7, packTimes(7, []))).toBeUndefined();
  });
});

describe("buses at their stops", () => {
  beforeAll(() => setBuses(routes));
  afterAll(() => setBuses([]));

  it("lists a corner's buses each way by Muni's times", () => {
    const { directions, arrivals } = board(corner, [inbound("late", 900), inbound("soon", 240), inbound("gone", -31)], now);
    expect(directions.map(d => d.name)).toEqual(["Inbound", "Outbound"]);
    expect(directions[0]!.angle).toBeGreaterThan(80);
    expect(directions[0]!.angle).toBeLessThan(100);
    expect(arrivals).toMatchObject([
      { id: "soon", line: "38R", mode: "bus", minutes: 4, direction: 0, predicted: true, destination: "Transit Center" },
      { id: "late", minutes: 15 },
    ]);
    expect(board(corner, [inbound("soon", 240)], now, ["bus"]).arrivals).toEqual([]);
  });

  it("estimates from the bus's position when the times are for another list of stops", () => {
    const stale = inbound("old", 240, { due: [key + 1, twentieth, now + 240] });
    const [a] = board(corner, [stale], now).arrivals;
    expect(a).toMatchObject({ id: "old", predicted: false });
    expect(nextStops(geary, stale, now)[0]!.predicted).toBe(false);
    expect(nextStops(geary, inbound("a", 240), now).map(s => [s.name, s.minutes, s.predicted])).toEqual([
      ["Geary Blvd & 20th Ave", 4, true], ["Geary Blvd & 6th Ave", 9, true],
    ]);
  });

  it("lists the trip a bus makes next, and doesn't offer a bus where its line ends", () => {
    const out = index("48th Ave & Point Lobos Ave", 0), back = index("48th Ave & Point Lobos Ave", 1);
    const bus: Vehicle = {
      ...inbound("a", 0), direction: 0, destination: "48th Avenue", due: packTimes(key, [{ index: out, at: now + 120 }]),
      later: { direction: 1, destination: "Transit Center", due: packTimes(key, [{ index: back, at: now + 600 }], true) },
    };
    const { directions, arrivals } = board(geary.stops![out]!, [bus], now);
    expect(directions).toEqual([]);
    expect(arrivals).toMatchObject([{ id: "a", destination: "Transit Center", minutes: 10, direction: 0 }]);
  });

  it("doesn't offer a bus at the stop where it turns back early", () => {
    const due = packTimes(key, [{ index: twentieth, at: now + 480 }]);
    expect(board(corner, [inbound("short", 0, { due })], now).arrivals).toEqual([]);
    expect(nearby(here, [inbound("short", 0, { due })], now)).toEqual([]);
    expect(nextStops(geary, inbound("short", 0, { due }), now).map(s => s.name)).toEqual(["Geary Blvd & 20th Ave"]);
  });

  it("opens every row on a board with that line", () => {
    const fleet = everyBus();
    const train: Vehicle = { id: "m", line: "M", x: 543, y: 685, angle: 55, time: now, direction: 1, destination: "Embarcadero",
      stops: { "19th Ave & Junipero Serra Blvd": now + 1200, Church: now + 2400 } };
    let rows = 0;
    for (const [lat, lon] of [[37.7176, -122.4727], [37.78, -122.48], [37.7655, -122.43], [37.7793, -122.4193], [37.75, -122.418]] as const) {
      for (const stop of nearby(locate(lat, lon)!, [...fleet, train], now)) {
        const lines = new Set(board(stop, [...fleet, train], now).arrivals.map(a => a.line));
        for (const line of stop.lines) { rows++; expect(lines, stop.name).toContain(line.times[0]!.line); }
      }
    }
    expect(rows).toBeGreaterThan(20);
  });

  it("lists every line at a corner whose poles are named for different streets", () => {
    const list = nearby(locate(37.7877, -122.4033)!, everyBus(), now);
    const rows = list.flatMap(s => s.lines.map(l => `${l.times[0]!.line} ${l.times[0]!.direction}`));
    expect(rows).toEqual(expect.arrayContaining(["5 0", "5 1", "7 0", "7 1", "9 0", "9 1", "8 1", "38 0", "38 1"]));
    // A corner counts once, and no more than the four nearest are listed.
    const corners: typeof list = [];
    for (const s of list) if (!corners.some(c => Math.hypot(c.x - s.x, c.y - s.y) <= 8)) corners.push(s);
    expect(corners).toHaveLength(4);
    expect(list.length).toBeGreaterThan(4);
  });

  it("adds the buses near the rider with when to leave, and none when they are hidden", () => {
    const list = nearby(here, [inbound("missed", 30), inbound("a", 480)], now);
    expect(list).toMatchObject([{ name: "Geary Blvd & 20th Ave", lines: [{ leave: 8 - list[0]!.walk, ready: list[0]!.walk, times: [{ id: "a", mode: "bus" }] }] }]);
    expect(nearby(here, [inbound("a", 480)], now, ["bus"])).toEqual([]);
  });
});
