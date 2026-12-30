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
});
