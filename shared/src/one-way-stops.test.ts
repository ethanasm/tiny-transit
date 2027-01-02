import { expect, it } from "vitest";
import raw from "../data/city-network.json";
import { followers } from "./city-followers";
import { board, runs } from "./city-lines";
import { nextStops } from "./city-next";
import { type Leg, trips, type Vehicle } from "./city-planner";
import { follow } from "./city-trip";
import { type RailStop, serves } from "./rail-stops";

const names = (line: string, direction: number) => runs.find(r => r.line === line && r.direction === direction)!.calls.map(c => c.name);

it("a train stops only where its own direction does", () => {
  // Outbound the N stops at 23rd Avenue and goes past 22nd, where the trains inbound stop.
  expect(names("N", 0)).toContain("Judah St & 23rd Ave");
  expect(names("N", 0)).not.toContain("Judah St & 22nd Ave");
  expect(names("N", 1)).toContain("Judah St & 22nd Ave");
  expect(names("N", 1)).not.toContain("Judah St & 23rd Ave");
  const ways = raw.rail.stops as { x: number; y: number; name: string; lines: string[]; oneWay?: Record<string, number> }[];
  for (const { line, direction, calls } of runs) {
    for (const { name, x, y } of calls) {
      const stop = ways.find(s => s.x === x && s.y === y && s.name === name && s.lines.includes(line));
      // The M's last stop is the end of its path, which no stop has.
      if (stop) expect(stop.oneWay?.[line] ?? direction, `${line} at ${name}`).toBe(direction);
      else expect(`${line} ${name}`).toBe("M Balboa Park");
    }
  }
});

it("every platform of Muni's that one way uses is reached by it", () => {
  for (const stop of raw.rail.stops as RailStop[]) {
    const { name } = stop;
    for (const [line, direction] of Object.entries(stop.oneWay ?? {}) as [string, number][]) {
      if (!serves(stop, line, direction)) continue;
      // Trips that go on past Embarcadero, and the M’s platforms at Balboa Park, aren't the line's usual way.
      if (/Embarcadero & |San Jose Ave & Geneva Ave|Balboa Park/.test(name)) continue;
      expect(names(line, direction), `${line} at ${name}`).toContain(name);
    }
  }
});

const now = 1_798_848_000;
const on = (line: string, direction: number) => runs.find(r => r.line === line && r.direction === direction)!;
/** A train on its way, predicted at every stop it serves. */
function through(line: string, direction: number): Vehicle {
  const run = on(line, direction), { p, angle } = run.calls[0]!;
  return { id: `${line}${direction}`, line, direction, ...p, angle, time: now, destination: run.destination, stops: Object.fromEntries(run.calls.filter(c => !c.rare).slice(1).map((c, i) => [c.name, now + 120 * (i + 1)])) };
}

it("where only a few trains start or end, only one that is predicted there is offered", () => {
  for (const [line, direction, name] of [["J", 0, "Church St & Duboce Ave"], ["L", 0, "Ulloa & West Portal/Lenox"], ["L", 1, "Ulloa & West Portal/Lenox"],
    ["M", 0, "Ulloa & West Portal/Lenox"], ["M", 1, "Ulloa & West Portal/Lenox"], ["F", 0, "17th St & Noe St"]] as const) {
    const run = on(line, direction), i = run.calls.findIndex(c => c.name === name), stop = run.calls[i]!, train = through(line, direction), what = `${line} ${direction}`;
    const before = run.calls[i - 2]!, after = run.calls[i + 2] ?? run.calls.at(-1)!;
    expect(stop.rare, what).toBe(true);
    expect(board(stop, [train], now).arrivals, what).toEqual([]);
    expect(nextStops({ line }, train, now).map(s => s.name), what).not.toContain(name);
    for (const [from, to] of [[stop, after], [before, stop]] as const) {
      const ridden = trips(from, to, [train], now).flatMap(t => t.legs).filter(l => l.kind === "ride" && l.line === line);
      expect(ridden.filter(l => l.from === name || l.to === name || l.calls?.some(c => c.name === name)), what).toEqual([]);
    }
    const calling = { ...train, stops: { ...train.stops, [name]: train.stops![run.calls[i - 1]!.name]! + 60 } };
    expect(board(stop, [calling], now).arrivals, what).toHaveLength(1);
  }
  // Inbound the J does stop there.
  expect(on("J", 1).calls.find(c => c.name === "Church St & Duboce Ave")).not.toHaveProperty("rare");
});

it("a selected train's line has its own way's stops alone", () => {
  const route = raw.rail.routes.find(r => r.line === "N")!, train = through("N", 0);
  const list = followers(route, raw.rail.stops as RailStop[], [train], train.id, now).stops.map(s => s.name);
  expect(list).toContain("Judah St & 23rd Ave");
  expect(list).not.toContain("Judah St & 22nd Ave");
});

/** A ride on a train that is at the second stop of its run, as `calls` were when it was planned. */
function riding(train: Vehicle, from: string, to: string, calls: [string, number][]): Leg {
  return { kind: "ride", line: train.line, mode: "metro", destination: train.destination!, vehicleId: train.id, wait: 2, stops: calls.length, from, to,
    path: [], minutes: 20, metres: 5000, startAt: now + 120, endAt: calls.at(-1)![1], predicted: true, calls: calls.map(([name, at]) => ({ name, at })) };
}
const ends = (ride: Leg, train: Vehicle, aboard: boolean) => follow({ legs: [ride], minutes: 22, walking: 0, live: true }, 0, aboard, [train], now).legs[0]!;

it("a trip from an older app, to a stop its train goes past, keeps following the train", () => {
  const train = through("N", 0), calls = on("N", 0).calls, due = (name: string) => train.stops![name]!, [, a] = calls;
  const late = { ...train, stops: Object.fromEntries(Object.entries(train.stops!).map(([name, at]) => [name, at + 180])) };
  const gone = "Judah St & 22nd Ave", corner = due("Judah St & 23rd Ave");
  // To the stop that is gone, and past it.
  for (const [to, end] of [[gone, corner], ["Judah St & 28th Ave", due("Judah St & 28th Ave")]] as const) {
    const ride = riding(train, a!.name, to, [["Duboce Park", due("Duboce Park")], [gone, corner - 20], ...(to === gone ? [] : [[to, end] as [string, number]])]);
    for (const aboard of [false, true]) expect(ends(ride, late, aboard).endAt, `${to} ${aboard}`).toBe(end + 180);
  }
});

it("a ride to a stop that few trains make survives a report without it", () => {
  const train = through("L", 0), run = on("L", 0), i = run.calls.findIndex(c => c.rare), [from, to] = [run.calls[i - 3]!, run.calls[i]!];
  const at = train.stops![run.calls[i - 1]!.name]! + 60, calling = { ...train, stops: { ...train.stops, [to.name]: at } };
  const ride = trips(from, to, [calling], now).flatMap(t => t.legs).find(l => l.line === "L" && l.to === to.name)!;
  expect(ride.endAt).toBe(at);
  expect(ride.stops).toBe(ride.calls!.length);
  for (const aboard of [false, true]) {
    const next = ends(ride, train, aboard);
    expect(next.endAt, `${aboard}`).toBe(at);
    expect(next.calls!.at(-1)!.name).toBe(to.name);
  }
  const route = raw.rail.routes.find(r => r.line === "L")!;
  const listed = (t: Vehicle) => followers(route, raw.rail.stops as RailStop[], [t], t.id, now).stops.map(s => s.name);
  expect(listed(calling)).toContain(to.name);
  expect(listed(train)).not.toContain(to.name);
});
