import { describe, expect, it } from "vitest";
import bus from "../../web/public/sf/bus.json";
import { rail } from "../data/city-network.json";
import { board, nextStops, ride } from "./city-planner";

const now = 5000;
const stop = (name: string, x: number, y: number) => ({ name, x, y, direction: 0 });
const route = { line: "9", pace: 10, stops: [
  stop("Start", 0, 0), stop("Corner", 100, 0), stop("Middle", 100, 50), stop("End", 100, 100),
  { ...stop("Branch", 60, 0), variant: true }, { ...stop("Back", 100, 100), direction: 1 },
] };
const fix = { id: "a", line: "9", x: 50, y: 1, angle: 90, time: now, direction: 0 };

describe("a vehicle's next stops", () => {
  it("lists a bus's stops ahead at its route's pace, without branches or the other direction", () => {
    expect(nextStops(route, fix, now).map(s => [s.name, s.minutes])).toEqual([["Corner", 5], ["Middle", 10], ["End", 15]]);
    expect(nextStops({ ...route, pace: undefined }, fix, now).map(s => s.minutes)).toEqual([3, 5, 8]);
  });

  it("allows for the age of the report and drops a stop it has passed since", () => {
    expect(nextStops(route, { ...fix, time: now - 60 }, now).map(s => s.minutes)).toEqual([4, 9, 14]);
    expect(nextStops(route, { ...fix, x: 95, time: now - 120 }, now).map(s => s.name)).toEqual(["Middle", "End"]);
  });

  it("keeps the stop a bus is standing at, and claims nothing for a bus off its route or an old report", () => {
    expect(nextStops(route, { ...fix, x: 100, y: 50, angle: 180 }, now)[0]).toMatchObject({ name: "Middle", minutes: 0 });
    expect(nextStops(route, { ...fix, x: 50, y: 80 }, now)).toEqual([]);
    expect(nextStops(route, { ...fix, time: now - 200 }, now)).toEqual([]);
    expect(nextStops(route, { ...fix, direction: undefined }, now)).toEqual([]);
  });

  it("goes by a regional bus's report until the next one, three minutes on", () => {
    for (const line of ["GG:130", "SM:292"]) {
      const names = (age: number) => nextStops({ ...route, line }, { ...fix, line, time: now - age }, now).map(s => s.name);
      expect(names(200)).toEqual(["Corner", "Middle", "End"]);
      expect(names(300)).toEqual([]);
    }
  });

  it("gives a train the same minutes as the station boards", () => {
    const line = rail.routes.find(r => r.line === "N")!;
    const path = line.paths[line.directions.indexOf(1)]!;
    const [a, b] = [path[2]!, path[3]!];
    const train = { id: "n", line: "N", x: a[0]!, y: a[1]!, angle: Math.atan2(b[0]! - a[0]!, a[1]! - b[1]!) * 180 / Math.PI, time: now, direction: 1 };
    const next = nextStops({ line: "N" }, train, now);
    expect(next.length).toBeGreaterThan(5);
    const powell = next.find(s => s.name === "Powell")!;
    expect(board(powell, [train], now).arrivals).toMatchObject([{ id: "n", minutes: powell.minutes }]);
    expect(next.map(s => s.minutes)).toEqual([...next.map(s => s.minutes)].sort((x, y) => x - y));
  });

  it("rides that train to a later stop, and only while it can be boarded before it", () => {
    const train = { id: "k", line: "K", x: 861, y: 495, angle: 233, time: now, destination: "Balboa Park" };
    const next = nextStops({ line: "K" }, train, now);
    const [first, second] = next, to = next[4]!;
    const trip = ride(train, to, now).trip!;
    expect(trip).toMatchObject({ live: true, walking: 0, minutes: to.minutes });
    expect(trip.legs).toHaveLength(1);
    expect(trip.legs[0]).toMatchObject({ vehicleId: "k", from: first!.name, to: to.name, wait: first!.minutes, stops: 4, destination: "Balboa Park" });
    // At the next stop but one, the ride starts there instead.
    const later = ride({ ...train, x: second!.x, y: second!.y }, to, now).trip!;
    expect(later.legs[0]).toMatchObject({ vehicleId: "k", from: second!.name, wait: 0, stops: 3 });
    // About to arrive there, and gone past it: the train is known not to be a ride there.
    expect(ride(train, first!, now)).toMatchObject({ trip: null, next: first!.name });
    expect(ride({ ...train, x: to.x, y: to.y }, first!, now)).toMatchObject({ trip: null, next: to.name });
    // Only estimated to be about to arrive since its report, which a newer one may correct.
    expect(ride(train, second!, now).trip).not.toBeNull();
    for (const age of [60, 120, 179]) expect(ride({ ...train, time: now - age }, second!, now)).toMatchObject({ trip: null, next: null });
    // Turned round for its next trip, by its destination.
    const { direction: out } = ride(train, to, now);
    expect(ride({ ...train, destination: "Embarcadero", angle: 53 }, to, now, out)).toMatchObject({ trip: null, next: "" });
    // An old report, or one off the track, says nothing either way.
    expect(ride({ ...train, time: now - 200 }, to, now)).toMatchObject({ trip: null, next: null });
    expect(ride({ ...train, y: 700 }, to, now)).toMatchObject({ trip: null, next: null });
    expect(ride(train, { ...to, x: 0 }, now).trip).toBeNull();
    // Nor does a bearing turned round, on a line whose direction comes from it.
    const line = rail.routes.find(r => r.line === "F")!;
    const path = line.paths[line.directions.indexOf(1)]!;
    const [p, q] = [path[20]!, path[21]!];
    const angle = (Math.atan2(q[0]! - p[0]!, p[1]! - q[1]!) * 180 / Math.PI + 360) % 360;
    const car = { id: "f", line: "F", x: p[0]!, y: p[1]!, angle, time: now };
    const stops = nextStops({ line: "F" }, car, now), end = stops[4]!;
    const { trip: there, direction } = ride(car, end, now);
    expect(there).not.toBeNull();
    const turned = { ...car, angle: (angle + 180) % 360 };
    expect(ride(turned, end, now).next).not.toBeNull();
    expect(ride(turned, end, now, direction)).toEqual({ trip: null, next: null, direction: null });
  });

  it("ships a believable pace for every scheduled Muni route", () => {
    const muni = bus.routes.filter(r => !r.line.includes(":") && !["KLM", "LBUS"].includes(r.line));
    for (const r of muni) {
      expect((r as { pace?: number }).pace, r.line).toBeGreaterThan(9); // 4 mph
      expect((r as { pace?: number }).pace, r.line).toBeLessThan(45); // 20 mph
    }
  });
});
