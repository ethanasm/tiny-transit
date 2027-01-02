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

it("a trip from an older app, to a stop its train goes past, keeps following the train", () => {
  const run = on("N", 0), train = through("N", 0), a = run.calls[1]!, b = run.calls.findIndex(c => c.name === "Judah St & 23rd Ave");
  const late = { ...train, stops: Object.fromEntries(Object.entries(train.stops!).map(([name, at]) => [name, at + 180])) };
  const at = (v: Vehicle) => {
    const ride: Leg = { kind: "ride", line: "N", mode: "metro", destination: run.destination, vehicleId: train.id, wait: 2, stops: b - 1, from: a.name, to: "Judah St & 22nd Ave",
      path: [], minutes: 20, metres: 5000, startAt: now + 120, endAt: now + 120 * b, predicted: true };
    return follow({ legs: [ride], minutes: 22, walking: 0, live: true }, 0, false, [v], now).legs[0]!.endAt;
  };
  expect(at(late)! - at(train)!).toBe(180);
});
