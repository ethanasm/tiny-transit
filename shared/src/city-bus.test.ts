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
  due: packTimes(key, [{ index: twentieth, at: now + seconds }, { index: sixth, at: now + seconds + 300 }]), ...more,
});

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
      later: { direction: 1, destination: "Transit Center", due: packTimes(key, [{ index: back, at: now + 600 }]) },
    };
    const { directions, arrivals } = board(geary.stops![out]!, [bus], now);
    expect(directions).toEqual([]);
    expect(arrivals).toMatchObject([{ id: "a", destination: "Transit Center", minutes: 10, direction: 0 }]);
  });

  it("adds the buses near the rider with when to leave, and none when they are hidden", () => {
    const list = nearby(here, [inbound("missed", 30), inbound("a", 480)], now);
    expect(list).toMatchObject([{ name: "Geary Blvd & 20th Ave", lines: [{ leave: 8 - list[0]!.walk, times: [{ id: "a", mode: "bus" }] }] }]);
    expect(nearby(here, [inbound("a", 480)], now, ["bus"])).toEqual([]);
  });
});
