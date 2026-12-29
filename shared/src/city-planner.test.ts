import { describe, expect, it } from "vitest";
import { board, locate, search, trips, type Vehicle } from "./city-planner";
import { rail } from "../data/city-network.json";

const now = 1000;
const here = locate(37.7675, -122.431)!;
const church = search("Church")[0]!;
const ferry = search("Ferry Building")[0]!;
const inbound = { id: "in", line: "M", x: 686.67, y: 599.71, angle: 58, time: now };
// Far enough from Church for the walk there and the way down to its platform.
const far = { ...inbound, x: 665.21, y: 609.74 };
const outbound = { id: "out", line: "K", x: 835, y: 511, angle: 235, time: now };

describe("All SF search", () => {
  it("clips GPS fixes to land inside San Francisco", () => {
    expect(here.name).toBe("My location");
    expect(here.x).toBeCloseTo(766.13, 1);
    for (const [lat, lon] of [[37.804, -122.271], [37.706, -122.42], [37.8, -122.363], [37.78, -122.52]] as const)
      expect(locate(lat, lon)).toBeNull();
  });
  it("looks up stations, intersections, landmarks and address ranges locally", () => {
    expect(search("Church Station")[0]).toEqual(church);
    expect(search("14th & Sanchez")[0]?.name).toBe("14th St & Sanchez St");
    expect(search("151 Third Street, San Francisco, CA")[0]?.name).toBe("SFMOMA");
    expect(search("333 Post St")[0]?.name).toBe("Union Square");
    expect(search("1600 Market Street")[0]?.name).toBe("1600 Market St");
    expect(search("1600 Market St," + " ".repeat(50000) + "SF")[0]?.name).toBe("1600 Market St");
    expect(search("Church    and    Market")[0]?.name).toContain("Market");
    expect(search("Golden Gate Bridge")).toHaveLength(1);
    expect(search("Oakland")).toEqual([]);
    expect(search("151 Third Street, Oakland")).toEqual([]);
  });
});

describe("All SF arrivals", () => {
  it("has a direction pair for every Muni and BART station", () => {
    for (const s of rail.stops.filter(s => s.lines.some(l => l !== "Caltrain"))) {
      const directions = board(s, [], now).directions;
      expect(directions, s.name).toHaveLength(2);
      expect(Math.abs(directions[0]!.angle - directions[1]!.angle)).toBeCloseTo(180);
    }
  });
  it("drops past, stale, unrelated and short-turn vehicles before filtering by direction", () => {
    const fleet: Vehicle[] = [inbound, outbound,
      { ...inbound, id: "old", time: now - 180 },
      { ...inbound, id: "short", destination: "Castro Station" },
      { ...outbound, id: "gone", angle: 55 },
      { ...outbound, id: "bus", line: "22" },
      { ...inbound, id: "late", x: 779.67, y: 552.75, time: now - 90 }];
    const result = board(church, fleet, now);
    expect(result.arrivals.map(a => [a.id, a.direction]).sort()).toEqual([["in", 0], ["out", 1]]);
    expect(board(search("Balboa Park")[0]!, [{ ...inbound, angle: 238 }], now).arrivals[0]?.id).toBe("in");
  });
  it("honors a Metro terminus when a reported bearing points the wrong way", () => {
    const south = { ...inbound, x: 414.91, y: 828.66, angle: 25.73, destination: "Balboa Park via S.F. State" };
    expect(board(church, [south], now).arrivals).toEqual([]);
    expect(board(search("Balboa Park")[0]!, [south], now).arrivals[0]?.direction).toBe(1);
    const east = { ...inbound, destination: "Embarcadero Station", angle: 238 };
    expect(board(church, [east], now).arrivals[0]?.direction).toBe(0);
    const n = { ...inbound, line: "N", destination: "Caltrain/Ballpark", x: 690.91, y: 532.65, angle: 270 };
    expect(board(search("Van Ness")[0]!, [n], now).arrivals[0]?.direction).toBe(0);
  });
  it("matches both BART directions at 16th Street", () => {
    const result = board(search("16th Street / Mission")[0]!, [
      { id: "north", line: "Yellow", x: 867, y: 668, angle: 354, time: now },
      { id: "south", line: "Blue", x: 903, y: 462, angle: 233, time: now },
    ], now);
    expect(result.arrivals.map(a => result.directions[a.direction]?.name).sort()).toEqual(["Daly City", "East Bay"]);
  });
});

describe("All SF journeys", () => {
  it("uses a reachable train and accounts for access, wait, ride and egress", () => {
    const trip = trips(here, ferry, [far], now).find(t => t.live)!;
    expect(trip.legs.map(l => l.kind)).toEqual(["walk", "ride", "walk"]);
    expect(trip.legs[1]).toMatchObject({ from: "Church", to: "Embarcadero", vehicleId: "in" });
    expect(trip.minutes).toBe(trip.legs.reduce((n, l) => n + l.minutes + l.wait, 0));
    expect(trip.legs[2]!.path.at(-1)).toMatchObject(ferry);
    // Four minutes' walk and a minute down to the platform before it boards.
    const [walk, ride] = trip.legs;
    expect(walk!.startAt).toBe(ride!.startAt! - (walk!.minutes + 1) * 60);
    expect(ride!.calls!.map(c => c.name)).toEqual(["Van Ness", "Civic Center", "Powell", "Montgomery", "Embarcadero"]);
    expect(ride!.calls!.at(-1)!.at).toBe(ride!.endAt);
    // One that would leave as the rider reaches the street above it is not offered.
    expect(trips(here, ferry, [inbound], now).some(t => t.live)).toBe(false);
    expect(trips(here, ferry, [{ ...inbound, x: 779.67, y: 552.75 }], now).some(t => t.live)).toBe(false);
    expect(trips(here, church, [], now)[0]?.legs.map(l => l.kind)).toEqual(["walk"]);
    expect(trips(here, here, [], now)).toEqual([]);
  });
  it("reaches Oracle Park via the connected street network", () => {
    const trip = trips(church, search("Oracle Park")[0]!, [], now)[0]!;
    expect(trip.legs.at(-1)).toMatchObject({ kind: "walk", from: "King St & 2nd St", to: "Oracle Park" });
    expect(trip.legs.at(-1)!.minutes).toBeLessThan(10);
  });
  it("allows a useful transfer without recommending redundant legs", () => {
    const route = (a: string, b: string) => trips(search(a)[0]!, search(b)[0]!, [], now);
    const transfer = route("16th Street / Mission", "Ocean Beach")[0]!;
    expect(transfer.live).toBe(false);
    expect(transfer.legs.map(l => l.mode)).toEqual(["bart", "metro"]);
    expect(transfer.legs[0]!.to).toBe(transfer.legs[1]!.from);
    for (const trip of [...route("Powell", "Embarcadero"), ...route("Chinatown", "Sunnydale")]) {
      expect(trip.legs.map(l => l.kind)).toEqual(["ride"]);
    }
  });
});

describe("City service filters", () => {
  it("keeps Van Ness available when Streetcar and Metro are switched off", () => {
    const stop = search("Van Ness")[0]!;
    const fleet = ["F", "M"].map(line => ({ ...inbound, line, id: line, x: 779, y: 552, angle: 55 }));
    expect(board(stop, fleet, now).arrivals.map(a => a.line)).toEqual(["M", "F"]);
    expect(board(stop, fleet, now, ["f"]).arrivals.map(a => a.line)).toEqual(["M"]);
    expect(board(stop, fleet, now, ["f", "metro"])).toEqual({ directions: [], arrivals: [] });
    expect(search("Van Ness", ["f", "metro"])[0]).toEqual({ ...stop, detail: "Station" });
    expect(search("Powell", ["bart"])[0]?.detail).toBe("Muni");
    expect(search("Powell")[0]?.detail).toContain("BART");
  });

  it("ranks enabled routes before the three-result cap, including trips without live fixes", () => {
    const rides = (excluded: string[]) => trips(church, ferry, [], now, excluded)
      .flatMap(t => t.legs.filter(l => l.kind === "ride").map(l => l.mode));
    expect(rides([])).toEqual(["metro", "metro", "metro"]);
    expect(rides(["metro"])).toContain("f");
    expect(rides(["metro", "f"])).toContain("bart");
    expect(rides(["metro", "f", "bart"])).toEqual([]);
  });
});
