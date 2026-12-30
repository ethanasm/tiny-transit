import { describe, expect, it } from "vitest";
import { locate, nearby, placeAt, type NearbyStop, type Vehicle } from "./city-planner";

const now = 1_000_000;
// Church and Market: four minutes from the subway's entrance, with the N, the J and the F in reach.
const here = locate(37.7675, -122.431)!;
const inbound = (id: string, stops: Record<string, number>, more: Partial<Vehicle> = {}): Vehicle => ({
  id, line: "M", x: 543, y: 685, angle: 55, time: now, direction: 1, destination: "Embarcadero Station",
  stops: Object.fromEntries(Object.entries(stops).map(([k, s]) => [k, now + s])), ...more,
});
const church = (list: NearbyStop[]) => list.find(s => s.name === "Church");

describe("departures around the rider", () => {
  it("counts down to when to set off: the train's time less the walk and the stairs", () => {
    const [stop] = nearby(here, [inbound("a", { Church: 600, Embarcadero: 1500 })], now);
    expect(stop).toMatchObject({ name: "Church" });
    expect(stop!.walk).toBeGreaterThan(0);
    expect(stop!.lines).toHaveLength(1);
    expect(stop!.lines[0]).toMatchObject({ leave: 10 - stop!.walk - 1 });
    expect(stop!.lines[0]!.times[0]).toMatchObject({ id: "a", minutes: 10, predicted: true, direction: 0 });
  });

  it("leaves out a train that the rider can no longer walk to", () => {
    const trains = [inbound("gone", { Church: 60, Embarcadero: 900 }), inbound("next", { Church: 900, Embarcadero: 1800 })];
    expect(church(nearby(here, trains, now))!.lines[0]!.times.map(t => t.id)).toEqual(["next"]);
    // Right up to the last moment, which says to leave now.
    const { walk } = church(nearby(here, trains, now))!;
    const last = inbound("last", { Church: (walk + 1) * 60, Embarcadero: 1800 });
    expect(church(nearby(here, [last], now))!.lines[0]!.leave).toBe(0);
    expect(nearby(here, [{ ...last, stops: { ...last.stops, Church: now + (walk + 1) * 60 - 1 } }], now)).toEqual([]);
  });

  it("lists everything that leaves for a place the rider only looks at, however soon", () => {
    const trains = [inbound("soon", { Church: 60, Embarcadero: 900 }), inbound("next", { Church: 900, Embarcadero: 1800 })];
    const [line] = church(nearby(here, trains, now, [], true))!.lines;
    expect(line).toMatchObject({ leave: 1 });
    expect(line!.times.map(t => t.id)).toEqual(["soon", "next"]);
  });

  it("names a place by its station or landmark, then by its corner, and not at all in the bay", () => {
    const name = (lat: number, lon: number) => placeAt(locate(lat, lon)!).name;
    expect(name(37.7749, -122.4194)).toBe("Van Ness");
    expect(name(37.7793, -122.4185)).toBe("City Hall");
    expect(name(37.7675, -122.431)).toBe("Sanchez St & 14th St");
    expect(placeAt({ x: 1300, y: 300 }).name).toBe("here");
    for (let x = 200; x < 1100; x += 25) for (let y = 300; y < 1000; y += 25) expect(placeAt({ x, y }).name).not.toContain("Unnamed");
  });

  it("keeps one row for a terminus with two names, and another for a short trip", () => {
    const at = (s: number) => ({ Church: s, "Van Ness": s + 120, "Civic Center": s + 200, Powell: s + 300, Montgomery: s + 400, Embarcadero: s + 500 });
    const [stop] = nearby(here, [
      inbound("a", at(600)), inbound("b", at(900), { destination: "Embarcadero" }),
      inbound("short", { Church: 1200, "Van Ness": 1320 }, { destination: "Van Ness" }),
    ], now);
    expect(stop!.lines.map(l => l.times.map(t => t.id))).toEqual([["a", "b"], ["short"]]);
  });

  it("leaves out a train that ends its trip at the stop", () => {
    expect(nearby(here, [inbound("ends", { Church: 900 }, { destination: "Church" })], now)).toEqual([]);
  });

  it("lists each line once each way, at the nearest stop, and never sends the rider back from its end", () => {
    const at = { Church: 700, "Van Ness": 1000, "Civic Center": 1100, Powell: 1200, Montgomery: 1300, Embarcadero: 1400 };
    expect(nearby(here, [inbound("a", at)], now).map(s => s.name)).toEqual(["Church"]);
    const ferry = locate(37.793, -122.3965)!;
    expect(nearby(ferry, [inbound("a", at)], now)).toEqual([]);
  });

  // The map's edge isn't the end of the trip: these all go on past the last stop drawn.
  const embarcadero = locate(37.793, -122.3965)!;
  const rider = (list: NearbyStop[]) => list.flatMap(s => s.lines.map(l => [s.name, ...l.times.map(t => t.id)]));

  it("lists BART and Caltrain at the last stop on the map, where they leave the city", () => {
    const bart = (id: string, direction: number, destination: string, stops: Record<string, number>, line = "Yellow") =>
      inbound(id, stops, { line, direction, destination, x: 0, y: 0, angle: 0 });
    expect(rider(nearby(embarcadero, [bart("east", 0, "Antioch", { Montgomery: 780, Embarcadero: 840 })], now)))
      .toEqual([["Embarcadero", "east"]]);
    // A train that stops there for good is not leaving.
    expect(nearby(embarcadero, [bart("ends", 0, "Embarcadero", { Montgomery: 780, Embarcadero: 840 })], now)).toEqual([]);
    const balboa = locate(37.7217, -122.4474)!;
    expect(rider(nearby(balboa, [bart("south", 1, "Daly City", { "Glen Park": 780, "Balboa Park": 900 }, "Green")], now)))
      .toEqual([["Balboa Park", "south"]]);
    const potrero = locate(37.7575, -122.3925)!;
    const caltrain = (id: string, direction: number, stop: string): Vehicle => ({
      id, line: "Caltrain", x: 1057.2, y: 486.7, angle: direction ? 180 : 0, time: now, direction,
      destination: direction ? "San Jose Diridon" : "San Francisco", timetable: { [stop]: now + 1200 },
    });
    expect(rider(nearby(potrero, [caltrain("sj", 1, "22nd Street")], now))).toEqual([["22nd Street", "sj"]]);
  });

  it("lists a Metro train that carries on along the T, and not one signed for the end of its line", () => {
    const stops = { Montgomery: 780, Embarcadero: 840 };
    const l = (destination: string) => inbound("l", stops, { line: "L", destination });
    expect(rider(nearby(embarcadero, [l("Third St & 23rd St")], now))).toEqual([["Embarcadero", "l"]]);
    expect(nearby(embarcadero, [l("Embarcadero Station")], now)).toEqual([]);
    expect(nearby(embarcadero, [l("Eastbound")], now)).toEqual([]);
    const king = locate(37.7763, -122.3942)!;
    const n = (destination: string) => inbound("n", { "4th & King": 900 }, { line: "N", destination });
    expect(rider(nearby(king, [n("23rd St & Third")], now)).map(r => r[1])).toEqual(["n"]);
    expect(nearby(king, [n("Caltrain/Ballpark")], now)).toEqual([]);
  });

  it("lists the nearest stops first and leaves out hidden services", () => {
    const trains = [inbound("m", { Church: 900, Embarcadero: 1500 }),
      inbound("n", { "Church St & Duboce Ave": 900, Embarcadero: 1500 }, { line: "N", destination: "Caltrain/Ballpark" })];
    const list = nearby(here, trains, now);
    expect(list.length).toBeGreaterThan(1);
    expect(list.map(s => s.walk)).toEqual(list.map(s => s.walk).sort((a, b) => a - b));
    expect(nearby(here, trains, now, ["metro"])).toEqual([]);
  });

  it("has nothing where no station is within reach", () => {
    const richmond = locate(37.78, -122.48)!;
    expect(nearby(richmond, [inbound("m", { Church: 900 })], now)).toEqual([]);
  });
});
