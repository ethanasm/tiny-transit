import { afterAll, beforeAll, describe, expect, it } from "vitest";
import bus from "../../web/public/sf/bus.json";
import demo from "../../web/public/demo/sf.json";
import busTimes from "../data/city-timetable.json";
import railTimes from "../data/rail-timetable.json";
import { type BusRoute, follow, journeys, locate, type CalledOff, type Place, type RailTimetable, search, setBuses, setCancelled, setRailTimetable, setTimetable, type Timetable, timedJourneys, type Trip, type Vehicle, type When } from "./city-planner";
import { runs } from "./city-lines";
import { scheduledTrains } from "./city-timetable";
import { PACE } from "./city-walk";

const buses = busTimes as unknown as Timetable, trains = railTimes as unknown as RailTimetable;
const at = (name: string): Place => search(name)[0]!;
const home = at("Fillmore St & Haight St"), work = at("Embarcadero");
/** A weekday that every timetable has, far enough ahead that nothing is live. */
const first = Math.max(buses.days[0]![0], ...Object.values(trains).map(t => t.days[0]![0]));
const day = buses.days.map(([base]) => base).find(base => base > first && new Date((base + 43200) * 1000).getUTCDay() === 3)!;
const time = (h: number, m = 0) => day + h * 3600 + m * 60, now = day - 86400;
const starts = (t: Trip) => t.legs[0]!.startAt!, ends = (t: Trip) => t.legs.at(-1)!.endAt!;
const rides = (t: Trip) => t.legs.filter(l => l.kind === "ride"), lines = (t: Trip) => rides(t).map(r => r.line).join("/");
const find = (mode: When["mode"], at: number, kind?: "all" | "direct" | "mixed", from = home, to = work) => timedJourneys(from, to, { mode, at }, [], now, kind);

beforeAll(() => {
  setBuses(bus.routes as BusRoute[]);
  setTimetable(buses);
  expect(setRailTimetable(trains)).toBeGreaterThan(40);
});
afterAll(() => {
  setBuses([]);
  setTimetable(null);
  setRailTimetable(null);
  setCancelled(null);
});

describe("a trip to leave by a time, or to be there by one", () => {
  it("names where a bus goes as its live times do", () => {
    const signs = scheduledTrains(time(8), time(20)).map(t => t.destination);
    expect(signs).toContain("Fisherman's Wharf");
    expect(signs.join()).not.toContain("`");
  });
  it("keeps to it from door to door, by the timetable alone", () => {
    for (const mode of ["leave", "arrive"] as const) {
      const { trips, missing } = find(mode, time(17, 43));
      expect(missing).toEqual([]);
      expect(trips.length).toBeGreaterThan(3);
      for (const t of trips) {
        expect(mode === "leave" ? starts(t) : ends(t)).toBeLessThanOrEqual(time(17, 43));
        expect(t.live).toBe(false);
        for (const r of rides(t)) expect(r).toMatchObject({ scheduled: true, vehicleId: "", predicted: false });
        for (let i = 1; i < t.legs.length; i++) expect(t.legs[i]!.startAt!).toBeGreaterThanOrEqual(t.legs[i - 1]!.endAt! - 1);
      }
    }
  });
  it("allows the second itself, and not one less", () => {
    for (const mode of ["leave", "arrive"] as const) {
      const edge = mode === "leave" ? starts : ends, has = (at: number, t: Trip) => find(mode, at).trips.some(o => lines(o) === lines(t) && starts(o) === starts(t));
      for (const wanted of [1, 2]) {
        const trip = find(mode, time(8, 30)).trips.find(t => rides(t).length === wanted)!, exact = edge(trip);
        expect(find(mode, exact).trips.every(t => edge(t) <= exact)).toBe(true);
        expect(has(exact, trip), `${mode}, ${wanted} rides`).toBe(true);
        expect(has(exact - 1, trip), `${mode}, ${wanted} rides`).toBe(false);
      }
    }
  });
  it("counts the walk to the first stop, and from the last one", () => {
    const [trip] = find("arrive", time(17, 43), "direct").trips, [walk] = trip!.legs, ride = rides(trip!)[0]!, last = trip!.legs.at(-1)!;
    expect(ride.startAt! - starts(trip!)).toBe((walk!.minutes + (ride.platform ?? 0)) * 60);
    if (last.kind === "walk") expect(ends(trip!) - ride.endAt!).toBe(Math.round(last.metres / PACE * 60) + (last.platform ?? 0) * 60);
  });
  it("counts the way up from an underground platform once, and none off the street or at the platform itself", () => {
    const last = (t: Trip) => rides(t).at(-1)!, walk = (t: Trip) => t.legs.at(-1)!;
    const on = (to: Place, line: string, off: string, changes = 0) => [7, 9, 12, 17, 20].flatMap(h => find("arrive", time(h, 30), "all", at("Duboce Park"), to).trips)
      .find(t => rides(t).length === changes + 1 && last(t).line === line && last(t).to === off);
    const ferry = at("Ferry Building");
    for (const [trip, up] of [[on(ferry, "N", "Embarcadero"), 1], [on(at("4th St & King St"), "N", "4th & King"), 0], [on(at("Embarcadero"), "N", "Embarcadero"), 0]] as const) {
      expect(trip).toBeDefined();
      const end = walk(trip!), feet = end.kind === "walk" ? Math.round(end.metres / PACE * 60) : 0;
      expect(end.kind === "walk" ? end.platform ?? 0 : 0).toBe(up);
      expect(ends(trip!) - last(trip!).endAt!).toBe(feet + up * 60);
    }
  });
  it("is there by the second with the way up, on one ride and on two", () => {
    for (const wanted of [1, 2]) {
      const from = wanted === 1 ? at("Duboce Park") : home, to = at("Ferry Building");
      const list = (at: number) => find("arrive", at, "all", from, to).trips;
      const trip = [8, 12, 17].flatMap(h => list(time(h, 30))).find(t => rides(t).length === wanted && t.legs.at(-1)!.platform)!;
      expect(trip, `${wanted} rides`).toBeDefined();
      const has = (at: number) => list(at).some(o => lines(o) === lines(trip) && starts(o) === starts(trip));
      expect([has(ends(trip) - 1), has(ends(trip)), has(ends(trip) + 1)]).toEqual([false, true, true]);
    }
  });
  it("is there when it said once started, where a train stops on the street", () => {
    const trip = find("arrive", time(17, 43), "direct", at("Duboce Park"), at("4th St & King St")).trips.find(t => t.legs.at(-1)!.platform === 0)!, off = trip.legs.length - 1, ride = trip.legs[off - 1]!;
    expect(trip.legs[off]!.metres % PACE).toBeGreaterThan(0);
    expect(ends(follow(trip, off - 1, true, [], ride.startAt! + 60))).toBe(ends(trip));
  });
  it("keeps that minute once started, until the rider is out on the street", () => {
    const trip = find("arrive", time(17, 43), "direct", at("Duboce Park"), at("Ferry Building")).trips.find(t => t.legs.at(-1)!.platform)!;
    const off = trip.legs.length - 1, ride = trip.legs[off - 1]!, walk = trip.legs[off]!;
    expect(ends(follow(trip, off - 1, true, [], ride.startAt! + 60))).toBe(ends(trip));
    const down = { name: "", detail: "", ...ride.path.at(-1)! }, out = { name: "", detail: "", ...walk.path[Math.floor(walk.path.length / 2)]! };
    const then = ride.endAt! + 20, left = (here?: Place) => follow(trip, off, false, [], then, here).legs.at(-1)!;
    expect(left().endAt).toBe(walk.endAt);
    expect(left(down)).toMatchObject({ platform: 1 });
    expect(left(out).platform).toBe(0);
    expect(left(out).endAt).toBe(then + Math.round(left(out).metres / PACE * 60));
  });
  it("gets there by leaving the latest first, with an earlier one among the rest", () => {
    const { trips } = find("arrive", time(17, 43));
    expect(starts(trips[0]!)).toBe(Math.max(...trips.map(starts)));
    expect(Math.min(...trips.map(ends))).toBeLessThanOrEqual(ends(trips[0]!) - 300);
    const leave = find("leave", time(8, 17)).trips;
    expect(starts(leave[0]!)).toBeGreaterThan(time(8, 5));
    expect(Math.min(...leave.map(starts))).toBeLessThanOrEqual(starts(leave[0]!) - 300);
  });
  it("leaves room for each change", () => {
    const changing = find("arrive", time(17, 43)).trips.filter(t => rides(t).length === 2);
    expect(changing.length).toBeGreaterThan(0);
    for (const t of changing) expect(rides(t)[1]!.margin).toBeGreaterThanOrEqual(0);
  });
  it("finds only those without a change, or only those by bus and by rail", () => {
    for (const t of find("leave", time(8, 17), "direct").trips) expect(rides(t).length).toBeLessThan(2);
    const mixed = find("leave", time(8, 17), "mixed").trips;
    expect(mixed.length).toBeGreaterThan(0);
    for (const t of mixed) expect(rides(t).map(r => r.mode === "bus").sort()).toEqual([false, true]);
  });
  it("runs past midnight on the service of the day before", () => {
    const { trips } = find("leave", time(24, 20), "all", at("Ocean Beach"), at("Glen Park"));
    expect(trips.some(t => starts(t) < time(24) && ends(t) > time(24))).toBe(true);
  });
  it("has nothing for a time that has passed or that no timetable has, and says which", () => {
    expect(timedJourneys(home, work, { mode: "leave", at: now - 1 }, [], now)).toEqual({ trips: [], missing: [] });
    const { trips, missing } = find("arrive", day + 3 * 366 * 86400);
    expect(trips.filter(t => rides(t).length)).toEqual([]);
    expect([...missing].sort()).toEqual(["bart", "bus", "muni"]);
    setRailTimetable({ ...trains, bart: { ...trains.bart, days: [] } });
    const without = find("leave", time(8, 17));
    expect(without.missing).toEqual(["bart"]);
    expect(without.trips.length).toBeGreaterThan(3);
    setRailTimetable(trains);
  });
  it("leaves out a bus that Muni has cancelled", () => {
    const trip = find("leave", time(8, 17), "direct").trips.find(t => rides(t)[0]?.mode === "bus")!, { line, startAt } = rides(trip)[0]!;
    // Muni's list holds for a few minutes, and the trip is later than that.
    const then = time(6, 40), same = () => timedJourneys(home, work, { mode: "leave", at: time(8, 17) }, [], then, "direct").trips.some(t => rides(t)[0]?.line === line && rides(t)[0]!.startAt === startAt);
    expect(same()).toBe(true);
    const gone: { line: string; direction: number; start: number; end: number }[] = [];
    // Each trip of the line that could be that one.
    for (let start = startAt! - 7200; start <= startAt!; start += 10) for (const direction of [0, 1]) for (let end = startAt!; end < startAt! + 7200; end += 10) gone.push({ line, direction, start, end });
    setCancelled({ expires: then + 300, trips: gone } as never);
    expect(same()).toBe(false);
    setCancelled({ expires: then - 1, trips: gone } as never);
    expect(same()).toBe(true);
    setCancelled(null);
  });
});

describe("what an agency has called off", () => {
  const then = time(7, 40), at = time(8, 30);
  const search = (off: CalledOff[] = []) => timedJourneys(home, work, { mode: "leave", at }, [], then, "direct", [], undefined, off).trips;
  let line: string, from: string, to: string, startAt: number, all: CalledOff["calls"];
  const has = (trips: Trip[]) => trips.some(t => rides(t)[0]?.line === line && rides(t)[0]!.startAt === startAt);
  beforeAll(() => {
    const ride = rides(search().find(t => rides(t)[0]?.mode === "metro")!)[0]!;
    ({ line, from, to } = ride);
    startAt = ride.startAt!;
    all = [{ name: from, at: startAt }, ...ride.calls!];
  });
  it("isn't offered: a train that won't run", () => {
    expect(has(search())).toBe(true);
    expect(has(search([{ line, direction: null, whole: true, calls: all }]))).toBe(false);
    // One of its times says too little without the way that it goes.
    expect(has(search([{ line, direction: null, whole: true, calls: all.slice(0, 1) }]))).toBe(true);
    // Nor does being close to another at some of them.
    expect(has(search([{ line, direction: null, whole: true, calls: all.map((c, i) => i < 2 ? c : { ...c, at: c.at + 200 }) }]))).toBe(true);
    expect(has(search([{ line, direction: null, whole: true, calls: all.map(c => ({ ...c, at: c.at + 200 })) }]))).toBe(true);
  });
  it("isn't offered: a stop that a trip skips, at either end", () => {
    const skips = (calls: CalledOff["calls"]) => search([{ line, direction: null, whole: false, calls }]).flatMap(rides).filter(r => r.line === line);
    expect(skips([all[0]!]).some(r => r.from === from && r.startAt === startAt)).toBe(false);
    expect(skips([all.at(-1)!]).some(r => r.to === to && r.endAt === all.at(-1)!.at)).toBe(false);
    expect(has(search([{ line: "other", direction: null, whole: false, calls: all }]))).toBe(true);
  });
});

it("keeps a short trip that runs beside the one that won't, and the other way round", () => {
  const cars = scheduledTrains(time(0), time(24)).filter(t => t.run.line === "PM").map(t => ({ direction: t.run.direction, calls: t.stops.map((i, k) => ({ name: t.run.calls[i]!.name, at: t.at[k]! })) }));
  const beside = (short: (typeof cars)[number], long: (typeof cars)[number]) => short.direction === long.direction && short.calls.length < long.calls.length &&
    short.calls.every(c => long.calls.some(d => d.name === c.name && Math.abs(d.at - c.at) <= 90));
  const [short, long] = cars.flatMap(a => cars.filter(b => beside(a, b)).map(b => [a, b] as const))[0]!;
  const [board, exit] = [short.calls[0]!, short.calls.at(-1)!], leaves = (off: CalledOff[]) =>
    timedJourneys(at(board.name), at(exit.name), { mode: "arrive", at: exit.at + 240 }, [], board.at - 86400, "direct", [], undefined, off).trips.flatMap(rides).filter(r => r.line === "PM").map(r => r.startAt);
  const then = long.calls.find(c => c.name === board.name)!.at, whole = (car: typeof short): CalledOff[] => [{ line: "PM", direction: car.direction, whole: true, calls: car.calls }];
  expect(leaves(whole(long))).toContain(board.at);
  expect(leaves(whole(long))).not.toContain(then);
  expect(leaves(whole(short))).toContain(then);
  expect(leaves(whole(short))).not.toContain(board.at);
});

it("leaving now, finds the trips of one kind where none is among the best of all", () => {
  const vehicles = demo.frames[0]!.changed.concat(demo.frames[0]!.upcoming as never) as unknown as Vehicle[], then = demo.recordedAt;
  const place = (name: string, lat: number, lon: number) => ({ ...locate(lat, lon)!, name }) as Place;
  const ferry = place("Ferry", 37.7955, -122.3937), hall = place("City Hall", 37.7793, -122.4193), south = place("24th", 37.7523, -122.4184), haight = place("Haight", 37.7721, -122.4302);
  const now = (from: Place, to: Place, kind?: "all" | "direct" | "mixed") => journeys(from, to, vehicles, then, [], undefined, undefined, undefined, kind);
  const mixed = now(ferry, hall, "mixed"), direct = now(south, haight, "direct");
  expect(mixed.length).toBeGreaterThan(0);
  for (const t of mixed) expect(rides(t).map(r => r.mode === "bus").sort()).toEqual([false, true]);
  expect(direct.some(t => rides(t).length)).toBe(true);
  for (const t of direct) expect(rides(t).length).toBeLessThan(2);
  expect(now(ferry, hall, "all")).toEqual(now(ferry, hall));
});

describe("with vehicles on the map", () => {
  const vehicles = demo.frames[0]!.changed.concat(demo.frames[0]!.upcoming as never) as unknown as Vehicle[], then = demo.recordedAt;
  it("says live only for a time that they reach", () => {
    const soon = timedJourneys(home, work, { mode: "leave", at: then + 1200 }, vehicles, then).trips;
    expect(soon.some(t => t.live)).toBe(true);
    for (const r of soon.flatMap(rides)) {
      if (r.vehicleId) expect(vehicles.some(v => v.id === r.vehicleId)).toBe(true);
      // Muni would know of one that is this close.
      else if (["metro", "bus"].includes(r.mode) && !runs.some(x => x.line === r.line && x.mode === "train")) expect(r.startAt!).toBeGreaterThanOrEqual(then + 900);
    }
    for (const t of soon) expect(starts(t)).toBeGreaterThanOrEqual(then);
    const later = timedJourneys(home, work, { mode: "leave", at: then + 86400 }, vehicles, then).trips;
    expect(later.length).toBeGreaterThan(3);
    for (const t of later) expect(t.live).toBe(false);
  });
});

it("has BART on the days before and after its new timetable starts", () => {
  const start = Date.UTC(2027, 0, 11, 8);
  for (const days of [-5, -1, 0, 1]) {
    const noon = start / 1000 + days * 86400 + 12 * 3600, found = scheduledTrains(noon, noon + 3600, r => r.mode === "bart");
    expect(new Set(found.map(t => t.run.line)), `${days}`).toEqual(new Set(["Blue", "Green", "Red", "Yellow"]));
    // One timetable at a time.
    expect(new Set(found.map(t => `${t.run.line} ${t.run.direction} ${t.at[0]}`)).size).toBe(found.length);
  }
});

it("the trains' timetable is for the stops that the map has now", () => {
  const made = Object.values(trains).flatMap(t => Object.values(t.lines)).reduce((sum, l) => sum + l.runs.length, 0);
  // After a change of the stops, run tools/city/rail-timetable.ts again.
  expect(setRailTimetable(trains)).toBe(made);
});
