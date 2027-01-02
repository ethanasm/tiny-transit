import { afterAll, beforeEach, describe, expect, it } from "vitest";
import bus from "../../web/public/sf/bus.json";
import demo from "../../web/public/demo/sf.json";
import packed from "../data/city-timetable.json";
import { problems } from "../../tools/city/journey-check";
import { packTimes, stopsKey } from "./city-bus-times";
import { sailings } from "./city-journeys";
import { type BusRoute, journeys, locate, type Leg, type Place, prepare, setBuses, setCancelled, setTimetable, type Timetable, type Trip, trips, type Vehicle, working as feeds } from "./city-planner";
import { doors } from "./city-doors";
import { runs } from "./city-lines";
import { scheduledTrips } from "./city-timetable";
import { walksFrom } from "./city-walk";

const routes = bus.routes as BusRoute[];
const timetable = packed as unknown as Timetable;
const place = (name: string, lat: number, lon: number): Place => ({ ...locate(lat, lon)!, name });
/** 8:31 on a Wednesday morning, as the demo starts. */
const now = demo.recordedAt;
const vehicles = [...demo.frames[0]!.changed, ...demo.frames[0]!.upcoming] as unknown as Vehicle[];
const rides = (trip: Trip) => trip.legs.filter(l => l.kind === "ride");
const lines = (trip: Trip) => rides(trip).map(r => r.line).join("/");

const stop = (line: string, name: string, direction: number) => {
  const { stops } = routes.find(r => r.line === line)!;
  const index = stops!.findIndex(s => s.name === name && s.direction === direction);
  if (index < 0) throw new Error(`No ${name} on the ${line}`);
  return { index, at: { ...stops![index]!, detail: "" } };
};
/** A bus with its times at some stops, in seconds from now. */
const due = (id: string, line: string, direction: number, calls: [string, number][], destination = "End", goesOn = true): Vehicle => ({
  id, line, x: 0, y: 0, angle: 0, time: now, direction, destination,
  due: packTimes(stopsKey(routes.find(r => r.line === line)!.stops!), calls.map(([name, s]) => ({ index: stop(line, name, direction).index, at: now + s })), goesOn),
});

afterAll(() => {
  setBuses([]);
  setTimetable(null);
});

describe("trips with buses on a recorded morning", () => {
  const places = [
    place("Ferry Building", 37.7955, -122.3937), place("Caltrain", 37.7766, -122.3949), place("Glen Park", 37.7331, -122.4338),
    place("Visitacion Valley", 37.7135, -122.4095), place("Outer Richmond", 37.7799, -122.4937), place("Marina", 37.8053, -122.4386),
    place("SF General", 37.7555, -122.4048), place("Haight", 37.77, -122.4469),
  ];
  setBuses(routes);
  setTimetable(timetable);
  const all = places.flatMap(from => places.filter(to => to !== from).map(to => ({ from, to, found: journeys(from, to, vehicles, now) })));

  it("can all be made, by each vehicle's own times", () => {
    expect(all.flatMap(({ from, to, found }) => problems(from, to, found, vehicles, now, routes, timetable).map(p => `${from.name} to ${to.name}: ${p}`))).toEqual([]);
    expect(all.every(({ found }) => found.length > 0 && found.length <= 10)).toBe(true);
  });

  it("set off at the time asked for, and count their minutes from it", () => {
    const after = now + 1500;
    const later = places.flatMap(from => places.filter(to => to !== from).map(to => ({ from, to, found: journeys(from, to, vehicles, now, [], undefined, undefined, after) })));
    for (const { from, to, found } of later) {
      expect(found.length, `${from.name} to ${to.name}`).toBeGreaterThan(0);
      for (const trip of found) {
        expect(trip.legs[0]!.startAt).toBeGreaterThanOrEqual(after);
        expect(Math.abs((trip.legs.at(-1)!.endAt! - after) / 60 - trip.minutes)).toBeLessThanOrEqual(2);
        for (const [i, leg] of trip.legs.entries()) if (i) expect(leg.startAt).toBeGreaterThanOrEqual(trip.legs[i - 1]!.endAt! - 1);
      }
    }
    expect(later.flatMap(({ from, to, found }) => problems(from, to, found, vehicles, now, routes, timetable).map(p => `${from.name} to ${to.name}: ${p}`))).toEqual([]);
    // Most still go by vehicles that are on the road now, at their own times.
    expect(later.filter(({ found }) => found.some(t => t.live)).length).toBeGreaterThan(50);
    // A time that has passed is no different from now.
    expect(journeys(places[0]!, places[3]!, vehicles, now, [], undefined, undefined, now - 600)).toEqual(all[2]!.found);
  });

  it("join buses and trains, and are never slower than the trains alone", () => {
    const mixed = all.flatMap(a => a.found).filter(t => new Set(rides(t).map(r => r.mode === "bus")).size === 2);
    expect(mixed.length).toBeGreaterThan(40);
    for (const { from, to, found } of all) {
      const train = trips(from, to, vehicles, now);
      if (train.length) expect(Math.min(...found.map(t => t.minutes))).toBeLessThanOrEqual(Math.min(...train.map(t => t.minutes)));
    }
    const best = all.find(a => a.from.name === "Glen Park" && a.to.name === "Visitacion Valley")!.found[0]!;
    expect(lines(best)).toBe("Yellow/8BX");
  });

  it("are the same while and after an app gets ready for them, also if the routes come again", () => {
    const { from, to, found } = all[0]!, steps = prepare(true);
    for (let i = 0; i < 700; i++) steps.next();
    expect(journeys(from, to, vehicles, now)).toEqual(found);
    setBuses(routes);
    setTimetable(timetable);
    expect(journeys(from, to, vehicles, now)).toEqual(found);
    for (let i = 0; i < 700; i++) steps.next();
    expect(journeys(from, to, vehicles, now)).toEqual(found);
    expect([...steps].length).toBeGreaterThan(1000);
    expect(journeys(from, to, vehicles, now)).toEqual(found);
    setBuses(routes);
    setTimetable(timetable);
    for (const step of prepare(true)) void step;
    for (const { from, to, found } of all) expect(journeys(from, to, vehicles, now)).toEqual(found);
    // Without buses there is less to do.
    expect([...prepare()].length).toBe(runs.reduce((n, run) => n + run.calls.length, 0));
  });

  it("are the train trips when buses are left out", () => {
    const [from, , to] = places as [Place, Place, Place];
    expect(journeys(from, to, vehicles, now, ["bus"])).toEqual(trips(from, to, vehicles, now, ["bus"]));
  });

  it("change trains with the longest ride on the first and the shortest on the second, where two stops are as far to walk", () => {
    const ties = { on: 0, off: 0 };
    // Places along the T in the Bayview, and along the K and M, where stops are close together.
    for (let n = 0; n < 50; n++) {
      const from = place("Home", 37.72 + n * 0.0005, -122.398 + n * 0.0001), to = place("Work", 37.721 + n * 0.0002, -122.471 + n * 0.0004);
      for (const [a, b] of [[from, to], [to, from]] as const) {
        const access = walksFrom(a), egress = walksFrom(b);
        for (const trip of trips(a, b, vehicles, now)) {
          const [one, two, more] = rides(trip);
          if (!two || more) continue;
          const taken = (ride: Leg) => runs.find(r => {
            const start = r.calls.findIndex(c => c.name === ride.from);
            return r.line === ride.line && start >= 0 && start < r.calls.findIndex(c => c.name === ride.to);
          })!;
          const on = taken(one!), off = taken(two);
          const calls = (run: typeof on) => run.calls.filter(c => !c.rare);
          const before = calls(on).slice(0, calls(on).findIndex(c => c.name === one!.to)).map(c => ({ name: c.name, walk: access(c, false, doors(on, c))?.minutes ?? Infinity }));
          const after = calls(off).slice(calls(off).findIndex(c => c.name === two.from) + 1).map(c => ({ name: c.name, walk: egress(c, true, doors(off, c))?.minutes ?? Infinity }));
          for (const [list, name, end] of [[before, one!.from, "on"], [after, two.to, "off"]] as const) {
            const least = Math.min(...list.map(c => c.walk)), best = list.filter(c => c.walk === least);
            if (best.length > 1) ties[end]++;
            expect(name).toBe(best[0]!.name);
          }
        }
      }
    }
    expect(ties.on).toBeGreaterThan(5);
    expect(ties.off).toBeGreaterThan(5);
  });

  it("keep the trip that the rider is looking at, on the next buses", () => {
    const [, , from, to] = places as [Place, Place, Place, Place];
    const found = journeys(from, to, vehicles, now), last = found.filter(t => t.legs.some(l => l.mode === "bus")).at(-1)!;
    const again = journeys(from, to, vehicles, now + 30, [], undefined, last);
    const ends = (t: Trip) => rides(t).map(r => [r.line, r.from, r.to]);
    expect(again.map(ends)).toContainEqual(ends(last));
  });
});

describe("one bus and a change", () => {
  // The 38R runs in on Geary to the 49 on Van Ness.
  const from = { ...stop("38R", "Geary Blvd & 20th Ave", 1).at, name: "Home" }, to = { ...stop("49", "Mission St & 24th St", 0).at, name: "Work" };
  const inbound = due("g", "38R", 1, [["Geary Blvd & 20th Ave", 300], ["O'Farrell St & Van Ness Ave", 1200]]);
  const south = (seconds: number, id = "v") => due(id, "49", 0, [["Van Ness Ave & O'Farrell St", seconds], ["Mission St & 24th St", seconds + 900]]);
  const change = (list: Vehicle[], at = now) => journeys(from, to, list, at).find(t => lines(t) === "38R/49");
  beforeEach(() => setTimetable(null));
  afterAll(() => void setTimetable(timetable));

  it("counts the seconds to spare after the walk and an allowance", () => {
    const trip = change([inbound, south(1600)])!, [one, two] = rides(trip);
    const walk = trip.legs[trip.legs.indexOf(two!) - 1]!;
    expect(one).toMatchObject({ vehicleId: "g", startAt: now + 300, endAt: now + 1200, predicted: true });
    expect(two).toMatchObject({ vehicleId: "v", startAt: now + 1600, endAt: now + 2500, predicted: true });
    expect(two!.margin).toBe(Math.floor(400 - walk.metres / 78 * 60 - 60));
    expect(one!.margin).toBeUndefined();
    expect(trip.legs[0]!.kind === "walk" ? trip.legs[0]!.endAt : one!.startAt).toBe(now + 300);
  });

  it("isn't offered when the next bus would be missed, and takes the one after", () => {
    const { margin } = rides(change([inbound, south(1600)])!)[1]!, last = 1600 - margin!;
    expect(rides(change([inbound, south(last)])!)[1]!.margin).toBeLessThan(10);
    expect(change([inbound, south(last - 20)])).toBeUndefined();
    const next = change([inbound, south(last - 20), south(last + 600, "w")])!;
    expect(rides(next)[1]!.vehicleId).toBe("w");
  });

  it("measures the walk between two stops of one name", () => {
    // The 33 and the 49 both call at "Mission St & 18th St", around the corner from each other.
    const start = routes.find(r => r.line === "33")!.stops!, on = start.findIndex(s => s.name === "Mission St & 18th St");
    const { direction } = start[on]!, before = start[on - 9]!;
    const the33 = due("t", "33", direction, [[before.name, 600], ["Mission St & 18th St", 1200]]);
    const home = { ...before, name: "Home", detail: "" }, mission = "Mission St & 18th St";
    const south = (seconds: number) => due("v", "49", 0, [[mission, seconds], ["Mission St & Cortland Ave", seconds + 600]]);
    const end = { ...stop("49", "Mission St & Cortland Ave", 0).at, name: "Work" };
    const find = (seconds: number, keep?: Trip) => journeys(home, end, [the33, south(seconds)], now, [], undefined, keep).find(t => lines(t) === "33/49");
    const ok = find(1700)!, walk = ok.legs[ok.legs.findIndex(l => l.line === "49") - 1]!;
    expect(walk).toMatchObject({ kind: "walk", from: mission, to: mission });
    expect(walk.metres).toBeGreaterThan(60);
    expect(rides(ok)[1]!.margin).toBe(Math.floor(440 - walk.metres / 78 * 60));
    expect(find(1260)).toBeUndefined();
    expect(find(1260, ok)).toBeUndefined();
  });

  it("leaves out a bus that nobody predicts, which may turn back early", () => {
    const seen = { ...inbound, due: undefined, x: from.x, y: from.y, angle: 90 };
    expect(change([seen, south(3000)])).toBeUndefined();
  });

  it("allows more for a bus from the timetable", () => {
    setTimetable(timetable);
    const found = journeys(from, to, [south(1800), south(2700, "w")], now, [], { muni: false, bart: false }).find(t => lines(t) === "38R/49")!;
    const [one, two] = rides(found), walk = found.legs[found.legs.indexOf(two!) - 1]!;
    expect([one!.scheduled, two!.predicted]).toEqual([true, true]);
    expect(two!.margin).toBe(Math.floor(two!.startAt! - one!.endAt! - walk.metres / 78 * 60 - 120));
  });

  it("gets on and off only where the bus is predicted to stop", () => {
    // Muni says nothing of the stop at 24th Street, as when a bus passes it by.
    const skips = due("v", "49", 0, [["Van Ness Ave & O'Farrell St", 1600], ["Mission St & 22nd St", 2400], ["Mission St & 26th St", 2600]]);
    const found = change([inbound, skips])!;
    expect(["Mission St & 22nd St", "Mission St & 26th St"]).toContain(rides(found)[1]!.to);
  });

  it("lists the next buses between the same stops", () => {
    const found = change([inbound, south(1600), south(2200, "w")])!;
    expect(rides(found)[1]!.later).toMatchObject([{ vehicleId: "w", line: "49", startAt: now + 2200 }]);
  });
});

describe("the timetable", () => {
  const from = { ...stop("38R", "Geary Blvd & 20th Ave", 1).at, name: "Home" }, to = { ...stop("38R", "O'Farrell St & Van Ness Ave", 1).at, name: "Work" };
  /** 2:30 in the morning on Thursday, by the service of the day before. */
  const night = now - 8 * 3600 - 31 * 60 + 26.5 * 3600;
  /** One bus far from the trip, which shows that Muni's predictions work. */
  const shore = routes.find(r => r.line === "44")!.stops!.filter(s => s.direction === 0 && !s.variant).slice(-3);
  const other = due("o", "44", 0, shore.map((s, i): [string, number] => [s.name, 300 + i * 100]));
  const working = { muni: true, bart: true }, broken = { muni: false, bart: false };
  beforeEach(() => void setTimetable(timetable));

  it("is for the stops that bus.json lists now", () => {
    const own = routes.filter(r => r.stops && !r.line.includes(":"));
    expect(Object.keys(timetable.lines).sort()).toEqual(own.map(r => r.line).sort());
    expect(own.filter(r => timetable.lines[r.line]!.key !== stopsKey(r.stops!)).map(r => r.line), "Run tools/city/timetable.py").toEqual([]);
    expect(setTimetable({ ...timetable, lines: { ...timetable.lines, "38R": { ...timetable.lines["38R"]!, key: 1 } } }))
      .toBe(Object.values(timetable.lines).reduce((sum, l) => sum + l.runs.length, 0) - timetable.lines["38R"]!.runs.length);
  });

  it("gives a bus that is too far ahead for Muni to predict, and says so", () => {
    const found = journeys(from, to, [other], now, [], working).filter(t => lines(t) === "38R");
    expect(found).toHaveLength(1);
    const [ride] = rides(found[0]!);
    expect(ride).toMatchObject({ scheduled: true, predicted: false, vehicleId: "" });
    expect(found[0]!.live).toBe(false);
    // One due in a few minutes that Muni doesn't have isn't coming.
    expect(ride!.startAt! - now).toBeGreaterThanOrEqual(900);
    const unknown = journeys(from, to, [], now, [], broken).find(t => lines(t) === "38R")!;
    expect(rides(unknown)[0]!.startAt! - now).toBeLessThan(900);
  });

  it("leaves out a bus that should be out by now and isn't", () => {
    const found = journeys(from, to, [other], now, [], working).flatMap(rides).filter(r => r.scheduled);
    expect(found.length).toBeGreaterThan(0);
    for (const ride of found) {
      const starts = scheduledTrips(now, now + 5400).filter(t => t.run.line === ride.line && t.at.includes(ride.startAt!) && t.at.includes(ride.endAt!)).map(t => t.at[0]!);
      expect(Math.max(...starts)).toBeGreaterThanOrEqual(now);
    }
  });

  it("leaves out a bus that Muni has cancelled, and no other", () => {
    const own = (t: ReturnType<typeof scheduledTrips>[number]) => ({ line: t.run.line, direction: t.run.direction, start: t.at[0]!, end: t.at.at(-1)! });
    const all = scheduledTrips(now, now + 4500).map(own), find = () => journeys(from, to, [], now, [], working).flatMap(rides).filter(r => r.scheduled);
    const ride = find()[0]!;
    const taken = scheduledTrips(now, now + 4500).find(t => t.run.line === ride.line && t.at.includes(ride.startAt!) && t.at.includes(ride.endAt!))!;
    try {
      setCancelled({ expires: now + 600, trips: [own(taken)] });
      expect(scheduledTrips(now, now + 4500).map(own)).toEqual(all.filter(t => JSON.stringify(t) !== JSON.stringify(own(taken))));
      expect(scheduledTrips(now, now + 4500)).toHaveLength(all.length - 1);
      expect(find().some(r => r.line === ride.line && r.startAt === ride.startAt)).toBe(false);
      // One with another end is another bus. So is the same one tomorrow.
      for (const other of [{ end: own(taken).end + 10 }, { start: own(taken).start + 86_400, end: own(taken).end + 86_400 }, { direction: 1 - taken.run.direction }]) {
        setCancelled({ expires: now + 600, trips: [{ ...own(taken), ...other }] });
        expect(scheduledTrips(now, now + 4500)).toHaveLength(all.length);
      }
      // Too old to go by.
      setCancelled({ expires: now, trips: [own(taken)] });
      expect(scheduledTrips(now, now + 4500)).toHaveLength(all.length);
      setCancelled({ expires: now + 600, trips: [own(taken)] });
      setCancelled(undefined);
      expect(scheduledTrips(now, now + 4500)).toHaveLength(all.length);
    } finally {
      setCancelled(null);
    }
  });

  it("holds when the routes come after it, or again", () => {
    const list = () => JSON.stringify(journeys(from, to, vehicles, now));
    const expected = list();
    setBuses(routes);
    expect(list()).toBe(expected);
    setBuses(JSON.parse(JSON.stringify(routes)));
    expect(list()).toBe(expected);
    setBuses(routes);
  });

  it("leaves out a bus that is there live", () => {
    const bus = due("g", "38R", 1, [["Geary Blvd & 20th Ave", 1500], ["O'Farrell St & Van Ness Ave", 2400]]);
    const [ride] = rides(journeys(from, to, [bus, other], now, [], working).find(t => lines(t) === "38R")!);
    expect(ride!.vehicleId).toBe("g");
    expect(ride!.later!.every(l => l.line === "38" || l.startAt > now + 1800)).toBe(true);
  });

  describe("for a trip that goes on after Muni's times stop, 45 minutes ahead", () => {
    const from = "Van Ness Ave & O'Farrell St", last = "Mission St & 16th St", work = "Mission St & 24th St";
    const planned = scheduledTrips(now, now + 3600).find(t => t.run.line === "49" && t.run.direction === 0 && t.at[0]! < now && t.stops.length > 30
      && [from, last, work].every(name => t.stops.includes(stop("49", name, 0).index)) && t.at[t.stops.indexOf(stop("49", from, 0).index)]! > now + 300)!;
    const when = (name: string) => planned.at[planned.stops.indexOf(stop("49", name, 0).index)]! - now;
    const ride = (vehicles: Vehicle[]) => journeys({ ...stop("49", from, 0).at, name: "Home" }, { ...stop("49", work, 0).at, name: "Work" }, vehicles, now)
      .flatMap(rides).find(r => r.line === "49" && r.vehicleId === "v" && r.to === work);
    /** Every 49 to the south, or only the live ones. */
    const all = (vehicles: Vehicle[]) => sailings(vehicles, new Map(), now, [], feeds(vehicles, now), run => run.line === "49" && run.direction === 0);
    const live = (vehicles: Vehicle[]) => all(vehicles).filter(s => s.vehicleId);
    const late = (destination?: string, goesOn?: boolean) => due("v", "49", 0, [[from, when(from) + 90], [last, when(last) + 90]], destination, goesOn);

    it("has the rest, as late as the bus is, and doesn't call it predicted", () => {
      const found = ride([late(planned.destination)])!;
      expect(found).toMatchObject({ startAt: now + when(from) + 90, endAt: now + when(work) + 90, predicted: false });
      expect(found.scheduled).toBeUndefined();
      expect(found.calls!.at(-1)).toEqual({ name: work, at: now + when(work) + 90 });
    });

    it("has nothing for a trip that ends there, or that goes somewhere else", () => {
      expect(ride([late(planned.destination, false)])).toBeUndefined();
      expect(ride([late("Somewhere Else")])).toBeUndefined();
      setTimetable(null);
      expect(ride([late(planned.destination)])).toBeUndefined();
    });

    it("goes by a timetable's trip within 15 minutes of the bus, and by no other", () => {
      const others = scheduledTrips(now - 7200, now + 7200).filter(t => t.run.line === "49" && t.run.direction === 0 && t.at[0] !== planned.at[0]);
      setCancelled({ expires: now + 7200, trips: others.map(t => ({ line: "49", direction: 0, start: t.at[0]!, end: t.at.at(-1)! })) });
      const by = (seconds: number) => live([due("v", "49", 0, [[from, when(from) + seconds], [last, when(last) + seconds]], planned.destination)])[0]!.at.length;
      expect(by(880)).toBeGreaterThan(5);
      expect(by(920)).toBe(2);
      setCancelled(null);
    });

    it("isn't there twice, and can't be boarded where it ends", () => {
      const next = scheduledTrips(now, now + 3600).find(t => t.run.line === "49" && t.run.direction === 0 && t.at[0]! > now + 300 && t.destination === planned.destination)!, { stops } = routes.find(r => r.line === "49")!;
      const list = next.stops.flatMap((index, i) => next.at[i]! < now + 2700 ? [{ index, at: next.at[i]! + 60 }] : []), index = next.stops[list.length + 2]!;
      const bus: Vehicle = { id: "v", line: "49", x: 0, y: 0, angle: 0, time: now, direction: 0, destination: next.destination, due: packTimes(stopsKey(stops!), list, true) };
      const at = (vehicles: Vehicle[]) => all(vehicles).filter(s => s.board[s.indexes!.indexOf(index)] && Math.abs(s.at[s.indexes!.indexOf(index)]! - next.at[list.length + 2]!) < 200);
      expect(at([]).map(s => s.vehicleId)).toEqual([""]);
      expect(at([bus]).map(s => s.vehicleId)).toEqual(["v"]);
      expect(at([bus])[0]!.board.at(-1)).toBe(false);
      expect(at([bus])[0]!.board.at(-2)).toBe(true);
    });

    it("needs the longer margin at a change, as its exit isn't predicted", () => {
      const van = "O'Farrell St & Van Ness Ave", twentieth = "Geary Blvd & 20th Ave";
      const next = scheduledTrips(now, now + 3600).find(t => t.run.line === "49" && t.run.direction === 0 && t.at[t.stops.indexOf(stop("49", from, 0).index)]! > now + 1400)!;
      const [board, sixteenth, exit] = [from, last, work].map(name => next.at[next.stops.indexOf(stop("49", name, 0).index)]! - now) as [number, number, number];
      const first = due("g", "38R", 1, [[twentieth, board - 1100], [van, board - 400]]), south: [string, number][] = [[from, board], [last, sixteenth]];
      const margin = (second: Vehicle) => journeys({ ...stop("38R", twentieth, 1).at, name: "Home" }, { ...stop("49", work, 0).at, name: "Work" }, [first, second], now)
        .map(rides).find(r => r.length === 2 && r[1]!.vehicleId === "v" && r[1]!.to === work)![1]!.margin!;
      expect(margin(due("v", "49", 0, [...south, [work, exit]], next.destination)) - margin(due("v", "49", 0, south, next.destination))).toBe(60);
    });

    it("gets from the Presidio to Visitacion Valley and back", () => {
      const presidio = place("Presidio", 37.8005, -122.4586), valley = place("Visitacion Valley", 37.7135, -122.4095);
      for (const [a, b] of [[presidio, valley], [valley, presidio]] as const) {
        const found = journeys(a, b, vehicles, now);
        expect(found.length).toBeGreaterThan(0);
        expect(problems(a, b, found, vehicles, now, routes, timetable)).toEqual([]);
      }
    });
  });

  it("runs a day's last buses into the next morning", () => {
    const late = scheduledTrips(night, night + 1800);
    expect(late.length).toBeGreaterThan(5);
    expect(late.some(t => t.run.line === "38R")).toBe(false);
    const owl = journeys(from, to, [], night, [], broken);
    expect(owl.flatMap(rides).some(r => r.line === "38" && r.scheduled)).toBe(true);
  });

  it("offers nothing on days that it doesn't cover", () => {
    const [last] = timetable.days.at(-1)!;
    expect(scheduledTrips(last + 40 * 3600, last + 50 * 3600)).toEqual([]);
    expect(journeys(from, to, [], last + 60 * 3600, [], working).some(t => rides(t).length)).toBe(false);
  });
});
