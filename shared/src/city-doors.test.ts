import { describe, expect, it } from "vitest";
import { doors } from "./city-doors";
import { runs } from "./city-lines";
import { follow, locate, search, trips, type Vehicle } from "./city-planner";
import { atStop } from "./city-trip";
import { walksFrom } from "./city-walk";

const stop = (line: string, name: string) => {
  const run = runs.find(r => r.line === line && r.calls.some(c => c.name === name))!;
  return { run, call: run.calls.find(c => c.name === name)! };
};
const walk = (from: ReturnType<typeof locate>, line: string, name: string) => {
  const { run, call } = stop(line, name);
  return { door: walksFrom(from!)(call, false, doors(run, call))!, middle: walksFrom(from!)(call)! };
};

describe("walks to an underground station", () => {
  it("know the entrances of every stop below the street", () => {
    const without = new Set(runs.flatMap(run => run.calls.filter(c => atStop(run, c) && !doors(run, c).length).map(c => c.name)));
    expect([...without]).toEqual([]);
    expect(doors(stop("J", "Church").run, stop("J", "Church").call)).toEqual([]);
    expect(doors(stop("N", "Ocean Beach").run, stop("N", "Ocean Beach").call)).toEqual([]);
  });

  it("end at the nearest entrance", () => {
    const { door, middle } = walk(locate(37.7879, -122.4075), "M", "Powell");
    expect(door.minutes).toBeLessThan(middle.minutes - 1);
    const { run, call } = stop("M", "Powell");
    expect(doors(run, call)).toContainEqual(expect.objectContaining(door.path.at(-2)!));
    expect(door.path.at(-1)).toMatchObject({ x: call.x, y: call.y });
  });

  it("count a long passage below the street", () => {
    // From the Geary entrance the T is right there, and Powell's trains are down the passage.
    const geary = locate(37.7873, -122.4065);
    expect(walk(geary, "T", "Union Square/Market").door.metres).toBeLessThan(150);
    expect(walk(geary, "M", "Powell").door.metres).toBeGreaterThan(300);
  });

  it("cross the plaza in front of the Ferry Building", () => {
    const { door } = walk(search("Ferry Building")[0]!, "M", "Embarcadero");
    expect(door.metres).toBeLessThan(350);
    expect(door.minutes).toBe(4);
  });

  it("are the same once the trip is followed", () => {
    const now = 1000, from = locate(37.7879, -122.4075)!;
    const train: Vehicle = { id: "m", line: "M", x: 665.21, y: 609.74, angle: 58, time: now };
    for (const trip of trips(from, search("Ferry Building")[0]!, [train], now)) {
      expect(follow(trip, 0, false, [train], now, from).legs[0]).toMatchObject({ minutes: trip.legs[0]!.minutes, metres: trip.legs[0]!.metres });
    }
  });

  it("are over for a rider on the platform", () => {
    const now = 1000;
    for (const run of runs) {
      run.calls.slice(0, -1).forEach((call, i) => {
        if (!doors(run, call).length) return;
        const to = run.calls[i + 1]!, blank = { stops: 0, wait: 0, line: "", mode: "", destination: "", vehicleId: "" };
        const path = [{ x: call.x + 9, y: call.y }, { x: call.x, y: call.y }];
        const trip = { minutes: 9, walking: 3, live: false, legs: [
          { ...blank, kind: "walk" as const, path, from: "Here", to: call.name, metres: 200, minutes: 3, startAt: now - 60, endAt: now + 120 },
          { ...blank, kind: "ride" as const, path: [call, to], from: call.name, to: to.name, metres: 0, minutes: 5, stops: 1, wait: 1,
            line: run.line, mode: run.mode, destination: run.calls.at(-1)!.name },
        ] };
        const here = { name: "My location", detail: "", x: call.x + 0.5, y: call.y + 0.3 };
        const walk = follow(trip, 0, false, [], now, here).legs[0]!;
        expect(walk.metres, `${run.line} at ${call.name}`).toBeLessThan(60);
        expect(walk.minutes).toBeLessThan(2);
      });
    }
  });

  it("don't grow as the rider gets off or changes trains", () => {
    const now = 1000;
    let last = 0, changes = 0;
    for (const [a, b] of [["Glen Park", "Ferry Building"], ["Castro", "Union Square"], ["24th Street / Mission", "Chinatown"], ["Forest Hill", "Yerba Buena"]] as const) {
      for (const trip of trips(search(a)[0]!, search(b)[0]!, [], now)) {
        trip.legs.forEach((leg, i) => {
          if (leg.kind !== "walk" || !i) return;
          const here = { name: "My location", detail: "", ...leg.path[0]! };
          const left = follow(trip, i, false, [], now, here).legs[i]!;
          if (i === trip.legs.length - 1) {
            last++;
            expect(left.metres, `${a} to ${b}`).toBeLessThanOrEqual(leg.metres);
          } else {
            changes++;
            expect(left.metres, `${a} to ${b}, changing at ${leg.to}`).toBe(leg.metres);
          }
        });
      }
    }
    expect(last).toBeGreaterThan(3);
    expect(changes).toBeGreaterThan(0);
  });
});
