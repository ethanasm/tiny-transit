import { afterAll, beforeEach, describe, expect, it } from "vitest";
import bus from "../../web/public/sf/bus.json";
import demo from "../../web/public/demo/sf.json";
import packed from "../data/city-timetable.json";
import { goesOn, packTimes, stopsKey, unpackTimes } from "./city-bus-times";
import { runs } from "./city-lines";
import { type BusRoute, follow, journeys, locate, type Place, setBuses, setCancelled, setTimetable, type Timetable, type Trip, type Vehicle } from "./city-planner";
import { scheduledTrips } from "./city-timetable";

const routes = bus.routes as BusRoute[];
const now = demo.recordedAt;
const rides = (trip: Trip) => trip.legs.filter(l => l.kind === "ride");
const lines = (trip: Trip) => rides(trip).map(r => r.line).join("/");
const stop = (line: string, name: string, direction: number) => {
  const { stops } = routes.find(r => r.line === line)!, index = stops!.findIndex(s => s.name === name && s.direction === direction);
  return { index, at: { ...stops![index]!, detail: "" } };
};
/** A bus with its times at some stops, in seconds from the start, reported at `time`. */
const due = (id: string, line: string, direction: number, calls: [string, number][], time = 0, goesOn = false): Vehicle => ({
  id, line, x: 0, y: 0, angle: 0, time: now + time, direction, destination: "End",
  due: packTimes(stopsKey(routes.find(r => r.line === line)!.stops!), calls.map(([name, s]) => ({ index: stop(line, name, direction).index, at: now + s })), goesOn),
});
/** The same bus when Muni's times stop at the last of them, though it goes on. */
const onward = (id: string, line: string, direction: number, calls: [string, number][], time = 0) => due(id, line, direction, calls, time, true);

beforeEach(() => {
  setBuses(routes);
  setTimetable(null);
});
afterAll(() => {
  setBuses([]);
  setTimetable(null);
});

describe("a started trip on two buses", () => {
  const twentieth = "Geary Blvd & 20th Ave", van = "O'Farrell St & Van Ness Ave", corner = "Van Ness Ave & O'Farrell St", work = "Mission St & 24th St";
  const from = { ...stop("38R", twentieth, 1).at, name: "Home" }, to = { ...stop("49", work, 0).at, name: "Work" };
  const first = (board: number, off: number, time = 0) => due("g", "38R", 1, [[twentieth, board], [van, off]], time);
  const south = (seconds: number, id = "v", time = 0) => due(id, "49", 0, [[corner, seconds], [work, seconds + 900]], time);
  const plan = () => journeys(from, to, [first(300, 1200), south(1600)], now).find(t => lines(t) === "38R/49")!;
  const at = (trip: Trip, line: string) => trip.legs.findIndex(l => l.line === line);

  it("doesn't change while nothing does", () => {
    const trip = plan(), same = follow(trip, 0, false, [first(300, 1200), south(1600)], now);
    expect(rides(same).map(r => [r.vehicleId, r.startAt, r.endAt])).toEqual(rides(trip).map(r => [r.vehicleId, r.startAt, r.endAt]));
    expect(Math.abs(rides(same)[1]!.margin! - rides(trip)[1]!.margin!)).toBeLessThanOrEqual(1);
    expect(rides(same)[1]!.missed).toBeUndefined();
    expect(same.minutes).toBe(trip.minutes);
  });

  it("moves with both buses, and counts what is left at the change", () => {
    const trip = plan(), { margin } = rides(trip)[1]!;
    const late = follow(trip, 0, false, [first(360, 1320, 60), south(1630, "v", 60)], now + 60);
    expect(rides(late)).toMatchObject([{ startAt: now + 360, endAt: now + 1320 }, { vehicleId: "v", startAt: now + 1630, endAt: now + 2530 }]);
    expect(Math.abs(rides(late)[1]!.margin! - (margin! - 90))).toBeLessThanOrEqual(1);
  });

  it("keeps a tight connection, and says when one is missed", () => {
    const trip = plan(), { margin } = rides(trip)[1]!;
    const behind = (by: number) => follow(trip, 0, false, [first(300, 1200 + by), south(1600), south(2500, "w")], now);
    // Within the allowance it can still be made.
    const tight = rides(behind(Math.ceil((margin! + 30) / 10) * 10))[1]!;
    expect(tight.vehicleId).toBe("v");
    expect(tight.margin).toBeLessThan(0);
    expect(tight.missed).toBeUndefined();
    const missed = behind(Math.ceil((margin! + 80) / 10) * 10), [, next] = rides(missed);
    expect(next).toMatchObject({ vehicleId: "w", startAt: now + 2500, missed: now + 1600 });
    expect(next!.margin).toBeGreaterThan(0);
    // It says so until the rider is on the next one.
    const after = follow(missed, 0, false, [first(300, 1400), south(2520, "w")], now + 10);
    expect(rides(after)[1]).toMatchObject({ vehicleId: "w", startAt: now + 2520, missed: now + 1600 });
  });

  it("counts the walk at the change when the first bus falls behind after the rider has set out", () => {
    // Two minutes from the stop, so that there is a walk to set out on.
    const home = { ...from, x: from.x - 12 };
    const trip = journeys(home, to, [first(300, 1200), south(1600)], now).find(t => lines(t) === "38R/49")!;
    expect(trip.legs[0]).toMatchObject({ kind: "walk" });
    expect(trip.legs[0]!.metres).toBeGreaterThan(50);
    const walk = trip.legs[at(trip, "49") - 1]!, seconds = Math.round(walk.metres / 78 * 60), then = trip.legs[0]!.startAt! + 1 - now;
    const set = follow(trip, 0, false, [first(300, 1200, then), south(1600, "v", then)], now + then);
    const late = (off: number) => rides(follow(set, 0, false, [first(300, off, then), south(1600, "v", then), south(2500, "w", then)], now + then))[1]!;
    expect(Math.abs(late(1400).margin! - (200 - seconds - 60))).toBeLessThanOrEqual(1);
    // Off the bus ten seconds before the next one leaves, with a longer walk than that.
    expect(seconds).toBeGreaterThan(10);
    expect(late(1590)).toMatchObject({ vehicleId: "w", missed: now + 1600 });
  });

  it("has no times for a connection that nothing makes", () => {
    const gone = rides(follow(plan(), 0, false, [first(300, 2000), south(1600)], now))[1]!;
    expect(gone).toMatchObject({ vehicleId: "", predicted: false, missed: now + 1600 });
    expect(gone.margin).toBeUndefined();
    expect(gone.calls).toBeUndefined();
  });

  it("never changes the bus that the rider waits for, and offers the next", () => {
    const trip = plan(), step = at(trip, "38R");
    const other = due("h", "38R", 1, [[twentieth, 200], [van, 1100]]);
    const waiting = rides(follow(trip, step, false, [first(330, 1230), other, due("i", "38R", 1, [[twentieth, 900], [van, 1800]])], now))[0]!;
    expect(waiting).toMatchObject({ vehicleId: "g", startAt: now + 330, later: [{ vehicleId: "i" }] });
    // Out of the reports, it keeps its last times.
    expect(rides(follow(trip, step, false, [], now + 30))[0]).toMatchObject({ vehicleId: "g", startAt: now + 300, endAt: now + 1200, predicted: false });
  });

  it("says that a bus has gone when it left early", () => {
    const trip = plan(), early = due("g", "38R", 1, [[van, 1100]], 200);
    const [one] = rides(follow(trip, 0, false, [early, south(1600, "v", 200)], now + 200));
    expect(one).toMatchObject({ vehicleId: "g", startAt: now + 199, endAt: now + 1100 });
    // As a connection, it is missed.
    const gone = due("v", "49", 0, [[work, 2400]], 200);
    expect(rides(follow(trip, 0, false, [first(300, 1200, 200), gone, south(2500, "w", 200)], now + 200))[1]).toMatchObject({ vehicleId: "w", missed: now + 1600 });
  });

  it("counts the stops on board, and isn't fooled by the bus's trip back", () => {
    const mid = "Geary Blvd & Divisadero St", trip = plan();
    const whole = journeys(from, to, [due("g", "38R", 1, [[twentieth, 300], [mid, 900], [van, 1200]]), south(1600)], now).find(t => lines(t) === "38R/49")!;
    const step = at(whole, "38R");
    const on = rides(follow(whole, step, true, [due("g", "38R", 1, [[van, 1260]], 1000), south(1700, "v", 1000)], now + 1000));
    expect(on[0]!.calls).toEqual([{ name: mid, at: now + 900 }, { name: van, at: now + 1260 }]);
    expect(on[0]!.endAt).toBe(now + 1260);
    expect(on[1]!.startAt).toBe(now + 1700);
    const back = rides(follow(trip, at(trip, "38R"), true, [first(5000, 6000, 1190)], now + 1190))[0]!;
    expect(back.endAt).toBe(now + 1200);
    // On its way back it soon calls across the street, at a stop of the same name.
    const near = { ...stop("38R", mid, 1).at, name: "Shop" };
    const one = journeys(from, near, [due("g", "38R", 1, [[twentieth, 300], [mid, 900]])], now).find(t => lines(t) === "38R")!;
    const turned = follow(one, at(one, "38R"), true, [due("g", "38R", 0, [[mid, 1300]], 920)], now + 920);
    expect(rides(turned)[0]!.endAt).toBe(now + 900);
  });

  it("drops the allowance once the rider is off the first bus", () => {
    const trip = plan(), step = at(trip, "49");
    const walk = step - 1;
    expect(trip.legs[walk]!.kind).toBe("walk");
    const walking = follow(trip, walk, false, [south(1600, "v", 1200)], now + 1200), seconds = trip.legs[walk]!.metres / 78 * 60;
    expect(Math.abs(rides(walking)[1]!.margin! - (400 - seconds))).toBeLessThanOrEqual(2);
    expect(rides(follow(trip, step, false, [south(1600, "v", 1400)], now + 1400))[1]!.margin).toBeUndefined();
  });

  it("says that its own bus turns back early, and leaves one that does", () => {
    const trip = plan(), step = at(trip, "38R"), mid = "Geary Blvd & Divisadero St";
    const cut = (time = 0) => due("g", "38R", 1, [[twentieth, 310], [mid, 900]], time);
    const [one, two] = rides(follow(trip, 0, false, [cut(), south(1600)], now));
    expect(one).toMatchObject({ vehicleId: "g", startAt: now + 310, predicted: false, short: mid });
    expect(two!.margin).toBeUndefined();
    const riding = follow(trip, step, true, [due("g", "38R", 1, [[mid, 900]], 600), south(1600, "v", 600)], now + 600);
    expect(rides(riding)[0]).toMatchObject({ endAt: now + 1200, predicted: false, short: mid });
    // Its times come back, and the warning goes.
    expect(rides(follow(riding, step, true, [first(300, 1210, 620), south(1600, "v", 620)], now + 620))[0]).toMatchObject({ endAt: now + 1210, predicted: true, short: undefined });
    const back = due("v", "49", 0, [[corner, 1600], ["Mission St & 16th St", 2200]]);
    expect(rides(follow(trip, 0, false, [first(300, 1200), back, south(1900, "w")], now))[1]).toMatchObject({ vehicleId: "w", startAt: now + 1900, missed: now + 1600 });
  });

  describe("a bus whose times stop short of the rider's stop, as Muni's reach 45 minutes ahead", () => {
    const sixteenth = "Mission St & 16th St", before = "Van Ness Ave & Sutter St";
    const full = (time = 0) => due("v", "49", 0, [[corner, 1600], [sixteenth, 2200], [work, 2500]], time);
    const trip = () => journeys(from, to, [first(300, 1200), full()], now).find(t => lines(t) === "38R/49")!;
    const seen = (t: Trip, s: number, bus: Vehicle, off = 1200) => follow(t, 0, false, [first(300, off, s), bus, due("w", "49", 0, [[corner, 2300], [work, 3200]], s)], now + s);

    it("stays the connection, with an exit that isn't sure, until Muni says more", () => {
      let t = trip();
      for (const s of [30, 31, 60]) {
        t = seen(t, s, onward("v", "49", 0, [[corner, 1660], [sixteenth, 2290]], s));
        expect(rides(t)[1]).toMatchObject({ vehicleId: "v", startAt: now + 1660, endAt: now + 2590, predicted: false });
        expect(rides(t)[1]!.calls!.slice(-2)).toEqual([{ name: sixteenth, at: now + 2290 }, { name: work, at: now + 2590 }]);
        expect(rides(t)[1]!.missed).toBeUndefined();
        expect(rides(t)[1]!.short).toBeUndefined();
      }
      // Only the rider's stop to board at still has a time.
      t = seen(t, 70, onward("v", "49", 0, [[corner, 1670]], 70));
      expect(rides(t)[1]).toMatchObject({ vehicleId: "v", startAt: now + 1670, endAt: now + 2600, predicted: false });
      t = seen(t, 90, full(90));
      expect(rides(t)[1]).toMatchObject({ vehicleId: "v", startAt: now + 1600, endAt: now + 2500, predicted: true });
      expect(rides(t)[1]!.missed).toBeUndefined();
    });

    it("stays when its times stop before the rider's stop to board at", () => {
      const [, two] = rides(seen(trip(), 30, onward("v", "49", 0, [[before, 1500]], 30)));
      expect(two).toMatchObject({ vehicleId: "v", startAt: now + 1600, endAt: now + 2500, predicted: false });
      expect(two!.missed).toBeUndefined();
      expect(two!.short).toBeUndefined();
    });

    it("is still missed when the rider gets there too late", () => {
      expect(rides(seen(trip(), 30, onward("v", "49", 0, [[corner, 1600], [sixteenth, 2200]], 30), 1700))[1]).toMatchObject({ vehicleId: "w", missed: now + 1600 });
    });

    it("does turn back where its trip ends, or when it passes the rider's stop by", () => {
      expect(rides(seen(trip(), 30, due("v", "49", 0, [[corner, 1600], [sixteenth, 2200]], 30)))[1]).toMatchObject({ vehicleId: "w", missed: now + 1600 });
      expect(rides(seen(trip(), 30, due("v", "49", 0, [[before, 1500]], 30)))[1]).toMatchObject({ vehicleId: "w", missed: now + 1600 });
      const past = onward("v", "49", 0, [[corner, 1600], [sixteenth, 2200], ["Mission St & 26th St", 2600]], 30);
      expect(rides(seen(trip(), 30, past))[1]).toMatchObject({ vehicleId: "w", missed: now + 1600 });
    });

    it("doesn't say that the rider's own bus turns back, waiting for it or on it", () => {
      const direct = journeys({ ...stop("49", corner, 0).at, name: "Home" }, to, [full()], now).find(t => lines(t) === "49")!, step = at(direct, "49");
      const cut = (time: number) => onward("v", "49", 0, [[corner, 1600], [sixteenth, 2230]], time);
      expect(rides(follow(direct, step, false, [cut(30)], now + 30))[0]).toMatchObject({ vehicleId: "v", startAt: now + 1600, endAt: now + 2530, predicted: false, short: undefined });
      const on = follow(direct, step, true, [onward("v", "49", 0, [[sixteenth, 2260]], 1700)], now + 1700);
      expect(rides(on)[0]).toMatchObject({ endAt: now + 2560, predicted: false, short: undefined });
      // Where the trip ends, it does.
      expect(rides(follow(direct, step, true, [due("v", "49", 0, [[sixteenth, 2260]], 1700)], now + 1700))[0]).toMatchObject({ endAt: now + 2500, predicted: false, short: sixteenth });
      // Muni had no time for 16th when the trip was planned. Nothing after it comes before it, and what has gone by stays gone.
      const eddy = "Van Ness Ave & Eddy St", legs = direct.legs.map((l, i) => i === step ? { ...l, calls: [{ name: eddy, at: now + 1700 }, { name: work, at: now + 2500 }] } : l);
      const slow = (calls: [string, number][], time: number) => rides(follow({ ...direct, legs }, step, true, [onward("v", "49", 0, calls, time)], now + time))[0]!.calls;
      expect(slow([[eddy, 1700], [sixteenth, 2900]], 1650)).toEqual([{ name: eddy, at: now + 1700 }, { name: work, at: now + 2900 }]);
      expect(slow([[sixteenth, 2900]], 1800)).toEqual([{ name: eddy, at: now + 1700 }, { name: work, at: now + 2900 }]);
      // Stuck before any of the stops ahead has a time.
      const stuck = follow(direct, step, true, [onward("v", "49", 0, [[corner, 2600]], 1700)], now + 1700);
      expect(rides(stuck)[0]).toMatchObject({ endAt: now + 2900, predicted: false, short: undefined });
      expect(rides(stuck)[0]!.calls!.slice(-2)).toEqual([{ name: sixteenth, at: now + 2600 }, { name: work, at: now + 2900 }]);
      // It passes the rider's stop by, and the rider isn't off it yet.
      const skips = follow(direct, step, true, [onward("v", "49", 0, [[sixteenth, 2260], ["Mission St & 26th St", 2600]], 1700)], now + 1700);
      expect(rides(skips)[0]).toMatchObject({ endAt: now + 2500, predicted: false, short: sixteenth });
      expect(skips.minutes).toBeGreaterThan(10);
    });
  });

  it("says that a stop between two with times is skipped, and not that the bus has been there", () => {
    const direct = journeys({ ...stop("49", corner, 0).at, name: "Home" }, to, [due("v", "49", 0, [[corner, 1600], ["Van Ness Ave & Eddy St", 1700], ["Mission St & 16th St", 2200], [work, 2500]])], now).find(t => lines(t) === "49")!;
    const on = follow(direct, at(direct, "49"), true, [due("v", "49", 0, [[corner, 1630], ["Mission St & 16th St", 2230], [work, 2530]], 1610)], now + 1610);
    expect(rides(on)[0]!.calls!.map(c => c.at - now)).toEqual([1700, 2230, 2530]);
    // With times from after it only, it has been there.
    const past = follow(on, at(on, "49"), true, [due("v", "49", 0, [["Mission St & 16th St", 2230], [work, 2530]], 1690)], now + 1690);
    expect(rides(past)[0]!.calls!.map(c => c.at - now)).toEqual([1689, 2230, 2530]);
  });

  // A branch's stops come last in the route's list, and Muni has no times for them.
  it.each([["38", 0, "Lands End - 48th Avenue", 0], ["38", 0, "Lands End - 48th Avenue", 540], ["14", 1, "30th & Mission", 0], ["14", 1, "30th & Mission", 540]])("follows the %s in direction %i to each stop of a branch towards %s, %i seconds late", (line, direction, destination, late) => {
    setTimetable(packed as unknown as Timetable);
    const { stops } = routes.find(r => r.line === line)!;
    let checked = 0;
    for (const planned of scheduledTrips(now, now + 36 * 3600, r => r.line === line && r.direction === direction).filter(t => t.destination === destination && t.at[0]! > now).slice(0, 6)) {
      const at = planned.at.map(t => t + late), a = planned.stops.findIndex(i => !stops![i]!.variant);
      planned.stops.forEach((end, b) => {
        // Also the two after the branch.
        if (b <= a || !planned.stops.slice(b - 2, b + 1).some(i => stops![i]!.variant)) return;
        const name = (i: number) => stops![planned.stops[i]!]!.name, calls = planned.stops.slice(a + 1, b + 1).map((_, i) => ({ name: name(a + 1 + i), at: at[a + 1 + i]! }));
        const leg: Trip["legs"][0] = { kind: "ride", line, mode: "bus", destination, vehicleId: "v", from: name(a), to: name(b), path: [stops![planned.stops[a]!]!, stops![end]!],
          minutes: 40, metres: 0, stops: b - a, wait: 1, startAt: at[a]!, endAt: at[b]!, predicted: true, calls };
        let trip: Trip = { legs: [leg], minutes: 45, walking: 0, live: true };
        for (const [on, time] of [[false, at[a]! - 60], [true, at[a]! + 15], [true, at[b - 3]! - 30]] as const) {
          const told = planned.stops.flatMap((index, i) => at[i]! > time && at[i]! < time + 2700 && !stops![index]!.variant ? [{ index, at: at[i]! }] : []);
          if (!told.length) continue;
          const bus: Vehicle = { id: "v", line, x: 0, y: 0, angle: 0, time, direction, destination, due: packTimes(stopsKey(stops!), told, told.at(-1)!.at < at.at(-1)!) };
          trip = follow(trip, 0, on, [bus], time);
          const [ride] = rides(trip), seen = ride!.calls!;
          expect(ride!.short).toBeUndefined();
          // Before the rider is on it, a branch's stops can be missing: Muni's list leaves them out, and two ways can have the same sign.
          const due = seen.map(c => calls.find(d => d.name === c.name)!);
          if (on) expect(due).toEqual(calls);
          expect(due.at(-1)).toBe(calls.at(-1));
          // To the two minutes, as the nearest trip in the timetable can have another pace.
          seen.forEach((call, i) => due[i]!.at > time && expect(Math.abs(call.at - due[i]!.at), `${call.name} to ${ride!.to}`).toBeLessThanOrEqual(120));
          checked++;
        }
      });
    }
    expect(checked).toBeGreaterThan(20);
  });

  it.each([["39", 1, 25, 32, 28], ["23", 1, 100, 118, 105], ["36", 0, 8, 20, 11]])("keeps the order of stops on the %s, which passes some names twice, where its times stop", (line, direction, start, end, last) => {
    const stops = routes.find(r => r.line === line)!.stops!, key = stopsKey(stops), between = Array.from({ length: end - start + 1 }, (_, i) => start + i);
    const name = (i: number) => stops[i]!.name, spot = (i: number) => ({ x: stops[i]!.x, y: stops[i]!.y });
    // Each stop a minute after the one before.
    const at = (i: number) => now + 2000 + (i - start) * 60;
    const leg: Trip["legs"][0] = { kind: "ride", line, mode: "bus", destination: "", vehicleId: "v", from: name(start), to: name(end), path: [spot(start), spot(end)],
      minutes: end - start, metres: 0, stops: end - start, wait: 33, startAt: at(start), endAt: at(end), predicted: true, calls: between.slice(1).map(i => ({ name: name(i), at: at(i) })) };
    const trip: Trip = { legs: [leg], minutes: 60, walking: 0, live: true };
    const bus = (from: number, late: number, time: number): Vehicle => ({ id: "v", line, x: 0, y: 0, angle: 0, time, direction, destination: "",
      due: packTimes(key, between.filter(i => i >= from && i <= last).map(index => ({ index, at: at(index) + late })), true) });
    const waiting = follow(trip, 0, false, [bus(start, 60, now)], now).legs[0]!;
    expect(waiting).toMatchObject({ startAt: at(start) + 60, endAt: at(end) + 60, calls: leg.calls!.map(c => ({ name: c.name, at: c.at + 60 })) });
    const then = at(start + 1) + 90, on = follow(trip, 0, true, [bus(start + 2, 60, then)], then).legs[0]!;
    expect(on).toMatchObject({ endAt: at(end) + 60, calls: leg.calls!.map((c, i) => ({ name: c.name, at: i ? c.at + 60 : c.at })) });
  });

  it("gives the next buses' times at the rider's own corner, where a loop passes two of one name", () => {
    const { stops } = routes.find(r => r.line === "36")!;
    const both = stops!.flatMap((s, i) => s.direction === 0 && s.name === "555 Myra Way" ? [i] : []), end = both[1]! + 25;
    expect(both).toHaveLength(2);
    const loop = (id: string, s: number): Vehicle => ({ ...due(id, "36", 0, []),
      due: packTimes(stopsKey(stops!), [[both[0]!, s], [both[1]!, s + 400], [end, s + 1500]].map(([index, at]) => ({ index: index!, at: now + at! }))) });
    const at = (i: number): Place => ({ ...stops![i]!, detail: "", name: `Place ${i}` });
    const plan = journeys(at(both[1]!), at(end), [loop("a", 300)], now).find(t => lines(t) === "36")!, step = plan.legs.findIndex(l => l.line === "36");
    // From the second of the two.
    const legs = plan.legs.map((l, i) => i === step ? { ...l, startAt: now + 700, path: [{ x: stops![both[1]!]!.x, y: stops![both[1]!]!.y }, ...l.path.slice(1)] } : l);
    const [ride] = rides(follow({ ...plan, legs }, step, false, [loop("a", 300), loop("b", 1000)], now));
    expect(ride!.later).toMatchObject([{ vehicleId: "b", startAt: now + 1400 }]);
  });

  it("moves on from a connection that has gone during the walk to it, but not once the rider is at the stop", () => {
    const trip = plan(), step = at(trip, "49"), then = now + 1250;
    const gone = due("v", "49", 0, [[work, 2400]], 1250), next = south(1900, "w", 1250);
    expect(rides(follow(trip, step - 1, false, [gone, next], then))[1]).toMatchObject({ vehicleId: "w", startAt: now + 1900, missed: now + 1600 });
    expect(rides(follow(trip, step, false, [gone, next], then))[1]).toMatchObject({ vehicleId: "v", startAt: then - 1, later: [{ vehicleId: "w" }] });
  });

  it("remembers what was missed while there is nothing to take, until something comes", () => {
    let trip = plan();
    for (let i = 0; i < 3; i++) {
      trip = follow(trip, 0, false, [first(300, 2000, i * 10), south(1600, "v", i * 10)], now + i * 10);
      expect(rides(trip)[1]).toMatchObject({ vehicleId: "", missed: now + 1600 });
    }
    expect(rides(follow(trip, 0, false, [first(300, 2000, 30), south(2900, "w", 30)], now + 30))[1]).toMatchObject({ vehicleId: "w", startAt: now + 2900, missed: now + 1600 });
  });

  it("doesn't count on a connection that left while the rider's bus is out of the reports", () => {
    const trip = plan(), on = follow(trip, at(trip, "38R"), true, [south(1600, "v", 1640), south(2500, "w", 1640)], now + 1640);
    expect(rides(on)[1]).toMatchObject({ vehicleId: "w", missed: now + 1600 });
  });

  it("keeps a timetable connection on a branch, whose stops come last in the route's list", () => {
    setTimetable(packed as unknown as Timetable);
    const start = "46th Ave & Vicente St", corner33 = "33rd Ave & Geary Blvd";
    const one = (off: number) => due("b", "18", 1, [[start, 358], [corner33, off]]);
    const trip = journeys({ ...stop("18", start, 1).at, name: "Home" }, { ...stop("38", "Transit Center Bay D", 0).at, name: "Work" }, [one(1598)], now)
      .find(t => lines(t) === "18/38" && rides(t)[1]!.from === "Geary Blvd & 33rd Ave")!;
    const planned = rides(trip)[1]!;
    expect(planned.scheduled).toBe(true);
    const tight = rides(follow(trip, 0, false, [one(1598 + planned.margin! + 60)], now))[1]!;
    expect(tight).toMatchObject({ scheduled: true, startAt: planned.startAt });
    expect(tight.margin).toBeLessThan(0);
    expect(tight.missed).toBeUndefined();
  });

  it("takes a live bus in place of the timetable's, or the next when it isn't coming", () => {
    setTimetable(packed as unknown as Timetable);
    const other = due("o", "44", 0, [["Hudson Ave & 3rd St", 3000]]);
    const trip = journeys(from, to, [first(300, 1200), other], now).find(t => lines(t) === "38R/49" && rides(t)[1]!.scheduled)!;
    const planned = rides(trip)[1]!, leaves = planned.startAt! - now;
    for (const late of [20, 120, 280]) {
      const live = rides(follow(trip, 0, false, [first(300, 1200), south(leaves + late), other], now))[1]!;
      expect(live).toMatchObject({ vehicleId: "v", startAt: now + leaves + late, predicted: true });
      expect(live.scheduled).toBeUndefined();
      expect(live.missed).toBeUndefined();
    }
    // Muni cancels it, so the rider gets the one after it and is told which one is gone.
    const bus = scheduledTrips(now, now + 4500).find(t => t.run.line === "49" && t.at.includes(planned.startAt!) && t.at.includes(planned.endAt!))!;
    setCancelled({ expires: now + 600, trips: [{ line: "49", direction: bus.run.direction, start: bus.at[0]!, end: bus.at.at(-1)! }] });
    const instead = rides(follow(trip, 0, false, [first(300, 1200), other], now))[1]!;
    setCancelled(null);
    expect(instead).toMatchObject({ line: "49", missed: planned.startAt });
    expect(instead.startAt).toBeGreaterThan(planned.startAt!);
    // Eating into the allowance, it can still be made.
    const tight = rides(follow(trip, 0, false, [first(300, 1200 + planned.margin! + 60), other], now))[1]!;
    expect(tight).toMatchObject({ scheduled: true, startAt: planned.startAt });
    expect(tight.missed).toBeUndefined();
    expect(tight.margin).toBeLessThan(0);
    // Ten minutes before it is due, Muni still says nothing of it.
    const then = leaves - 600, late = { ...other, time: now + then };
    const gone = rides(follow(trip, 0, false, [first(300, 1200, then), late], now + then))[1]!;
    expect(gone.startAt).toBeGreaterThan(planned.startAt!);
    expect(gone.missed).toBe(planned.startAt);
  });
});

describe("a started trip by bus and train", () => {
  const vehicles = [...demo.frames[0]!.changed, ...demo.frames[0]!.upcoming] as unknown as Vehicle[];
  const place = (lat: number, lon: number): Place => ({ ...locate(lat, lon)!, name: "Place" });
  const places = [place(37.7799, -122.4937), place(37.7392, -122.4155), place(37.764, -122.4664), place(37.7766, -122.3949), place(37.7331, -122.4338), place(37.8053, -122.4386)];
  const plans = () => places.flatMap(a => places.filter(b => b !== a).flatMap(b => journeys(a, b, vehicles, now))).filter(t => rides(t).length === 2);

  it("moves on from a train that went by early", () => {
    let tried = 0;
    for (const trip of plans()) {
      const [one, two] = rides(trip) as [Trip["legs"][0], Trip["legs"][0]];
      const run = runs.find(r => r.line === two.line && r.calls.findIndex(c => c.name === two.from) >= 0 && r.calls.findIndex(c => c.name === two.to) > r.calls.findIndex(c => c.name === two.from));
      const own = vehicles.find(v => v.id === two.vehicleId && v.line === two.line);
      if (one.mode !== "bus" || two.mode !== "metro" || !run || !own?.stops || own.stops[two.from] !== two.startAt) continue;
      const i = run.calls.findIndex(c => c.name === two.from) + 1, { x, y } = run.calls[i]!;
      const stops = Object.fromEntries(Object.entries(own.stops).filter(([name]) => run.calls.findIndex(c => c.name === name) > i));
      const { next: _, ...past } = { ...own, x, y, stops };
      const after = rides(follow(trip, 0, false, vehicles.map(v => v === own ? past : v), now))[1]!;
      tried++;
      // The same train can be the next one only on a later trip.
      if (after.vehicleId === own.id) expect(after.startAt! - two.startAt!).toBeGreaterThan(600);
      if (after.startAt! > two.startAt! + 60) expect(after.missed).toBe(two.startAt);
    }
    expect(tried).toBeGreaterThan(5);
  });

  it("counts the way up from the platform on the walk to the bus", () => {
    let tried = 0;
    for (const trip of plans()) {
      const [one, two] = rides(trip) as [Trip["legs"][0], Trip["legs"][0]];
      if (one.mode === "bus" || two.mode !== "bus" || !two.vehicleId || !two.predicted) continue;
      const then = one.endAt!, step = trip.legs.indexOf(two) - 1;
      const walking = rides(follow(trip, step, false, vehicles.map(v => ({ ...v, time: then })), then))[1]!;
      tried++;
      expect(Math.abs(walking.margin! - two.margin! - (one.predicted ? 60 : 120))).toBeLessThanOrEqual(2);
    }
    expect(tried).toBeGreaterThan(5);
  });
});

describe("trips followed through the recorded morning", () => {
  const place = (name: string, lat: number, lon: number): Place => ({ ...locate(lat, lon)!, name });
  const pairs: [Place, Place][] = [
    [place("Glen Park", 37.7331, -122.4338), place("Visitacion Valley", 37.7135, -122.4095)],
    [place("Caltrain", 37.7766, -122.3949), place("Japantown", 37.7853, -122.4297)],
    [place("Outer Richmond", 37.7799, -122.4937), place("SF General", 37.7555, -122.4048)],
    [place("Marina", 37.8053, -122.4386), place("Caltrain", 37.7766, -122.3949)],
    [place("Inner Sunset", 37.764, -122.4664), place("Bernal Heights", 37.7392, -122.4155)],
  ];
  const frames: { at: number; vehicles: Vehicle[] }[] = [];
  const cars = new Map<string, Vehicle>();
  for (const f of demo.frames as unknown as { at: number; changed: Vehicle[]; gone: string[]; upcoming?: Vehicle[] }[]) {
    for (const v of f.changed) cars.set(v.id, v);
    for (const id of f.gone) cars.delete(id);
    frames.push({ at: now + f.at, vehicles: [...cars.values(), ...f.upcoming ?? []] });
  }

  /** The reports with one vehicle running late, as Muni would predict it. */
  const held = (vehicles: Vehicle[], id: string, by: number) => vehicles.map(v => v.id !== id ? v : { ...v,
    ...(v.due && { due: v.due.map((n, i) => i === 2 ? n! + by : n) }), ...(v.stops && { stops: Object.fromEntries(Object.entries(v.stops).map(([name, at]) => [name, at + by])) }) });

  it.each([0, 240])("keeps every connection possible and every time the bus's own, with the first %i seconds late", by => {
    setTimetable(packed as unknown as Timetable);
    let changes = 0, checked = 0;
    for (const [from, to] of pairs) {
      for (const plan of journeys(from, to, frames[0]!.vehicles, now).filter(t => t.legs.some(l => l.mode === "bus"))) {
        let trip = plan;
        for (const { at, vehicles: seen } of frames.slice(1)) {
          const vehicles = held(seen, rides(plan)[0]!.vehicleId, by);
          const before = trip;
          trip = follow(before, 0, false, vehicles, at);
          expect(lines(trip)).toBe(lines(plan));
          // The first vehicle stays the rider's even once it can't be caught, as with a train. All after it is possible.
          const first = trip.legs.findIndex(l => l.kind === "ride");
          trip.legs.forEach((leg, i) => i && i !== first && expect(leg.startAt!).toBeGreaterThanOrEqual(trip.legs[i - 1]!.endAt! - 1));
          for (const [i, ride] of rides(trip).entries()) {
            const was = rides(before)[i]!;
            expect([ride.from, ride.to]).toEqual([was.from, was.to]);
            if (i && was.startAt && ride.startAt && ride.vehicleId !== was.vehicleId && ride.startAt > was.startAt + 60) {
              changes++;
              expect(ride.missed).toBe(was.startAt);
            }
            const fix = vehicles.find(v => v.id === ride.vehicleId && v.line === ride.line);
            if (ride.mode !== "bus" || !fix || at - fix.time >= 180) continue;
            const { stops } = routes.find(r => r.line === ride.line)!;
            const times = [fix.due, fix.later?.due].flatMap(d => d && unpackTimes(stopsKey(stops!), d) || []);
            // A bus that has just gone by keeps its last time.
            if (ride.startAt! < at) continue;
            if (!times.length) {
              expect(ride.predicted).toBe(false);
              continue;
            }
            checked++;
            // After the last of Muni's times, the timetable has the rest.
            const beyond = !ride.predicted && [fix.due, fix.later?.due].some(d => d && goesOn(d) && unpackTimes(stopsKey(stops!), d)!.at(-1)!.at < ride.startAt!);
            expect(beyond || times.some(t => stops![t.index]!.name === ride.from && t.at === ride.startAt), `${ride.line} at ${ride.from}`).toBe(true);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(300);
    if (by) expect(changes).toBeGreaterThan(5);
  // Three seconds on its own, more on a busy machine.
  }, 20_000);
});
