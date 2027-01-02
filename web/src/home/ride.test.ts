import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { type Leg, type Timetable, type Trip, type Vehicle, follow, journeys, setBuses, setTimetable } from "@tms/shared/city-planner";
import { ACTIVE_TRIP_KEY, PLACE_KEYS } from "../ui/account-key";
import { type Active, type Known, aboard, accept, advance, byTheClock, canUndo, keepActive, keepUp, readActive, sharedLeg, undo, wordsOf } from "./ride";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const recording = read("../../public/demo/sf.json"), buses = read("../../public/sf/bus.json").routes;
/** The 22 from Fillmore & Haight and then BART's Green Line to Balboa Park, on the recorded morning. */
const recorded: Active = read("../../e2e/active-trip.json");
const T = recording.recordedAt + 5;
const [frame] = recording.frames;
const vehicles: Vehicle[] = [...frame.changed, ...frame.upcoming.map((t: object) => ({ ...t, x: 0, y: 0, angle: 0 }))];
const [walk, bus, over, train] = recorded.trip.legs as [Leg, Leg, Leg, Leg];
const known = (more: Partial<Known> = {}): Known => ({ vehicles, now: T, fresh: () => true, ...more });
const at = (step: number, on = false): Active => ({ ...recorded, step, on });
const say = (a: Active, now = T) => wordsOf(a, now, (s) => s);
/** The same buses and trains, with the rider's own 22 this many seconds later at every stop. */
const late = (by: number) => vehicles.map((v) => v.id === bus.vehicleId ? { ...v, due: v.due!.map((n, i) => i === 2 ? n! + by : n) } : v);

beforeAll(() => setBuses(buses));

describe("where the rider is along a trip", () => {
  it("goes from the walk to the end by the rider's presses", () => {
    const seen: string[] = [];
    let now: Active | "finished" = at(0);
    while (now !== "finished") {
      const { stage, title, press, does } = say(now);
      seen.push(`${stage}: ${title} / ${press}`);
      now = advance(now, does, T);
    }
    expect(seen).toEqual([
      "depart: Board at Fillmore St & Haight St / I’m on board", "aboard: Get off at 16th St & Mission St / At my stop",
      "transfer: Transfer at 16th Street / Mission / I’m on board", "aboard: Ride toward Balboa Park / At my stop", "off: Get off at Balboa Park / Finish trip",
    ]);
  });
  it("takes back a press that came too early", () => {
    const presses = [at(0)];
    for (let n = 0; n < 4; n++) presses.push(advance(presses.at(-1)!, say(presses.at(-1)!).does, T) as Active);
    const words = (a: Active) => say(a).title;
    expect(canUndo(presses[0]!)).toBe(false);
    // The walk to the stop isn't over yet, so the rider is on that again.
    expect(undo(presses[1]!, T)).toMatchObject({ step: 0, on: false });
    for (let n = 2; n < 5; n++) {
      expect(canUndo(presses[n]!)).toBe(true);
      expect(words(undo(presses[n]!, T))).toBe(words(presses[n - 1]!));
    }
  });
  it("offers the next one again to a rider who takes back that they are on the one that left", () => {
    const now = bus.startAt! + 40, then = known({ now, vehicles: vehicles.map((v) => ({ ...v, time: now })) }), on = at(1, true);
    expect(canUndo(on)).toBe(true);
    expect(keepUp(on, then, follow).changes.own).toBeUndefined();
    expect(keepUp(undo(on, now), then, follow).changes.own).toMatchObject({ why: "missed", trip: expect.anything() });
  });
  it("says when to board, what comes next and how many stops are left", () => {
    expect(say(at(0)).small).toMatch(/^Depart \d+:\d\d AM · 5 min walk$/);
    expect(say(at(1, true)).small).toBe(`Then transfer to ${train.destination}`);
    // BART's times are estimates.
    expect(say(at(3)).small).toMatch(/^Board at about \d+:\d\d AM$/);
    expect(say(at(0)).arrive).toMatch(/^Arrive about \d+:\d\d AM$/);
    expect(say(at(3, true), train.startAt! + 60).small).toBe("3 stops to go");
    expect(say(at(3, true), train.endAt! - 30)).toMatchObject({ stage: "last", title: "Next · Balboa Park", small: "Get ready to exit", press: "Getting off" });
  });
  it("has nothing to say about a departure that isn't known, or the arrival after it", () => {
    const { startAt: _, endAt: _e, ...unknown } = train;
    expect(say({ ...at(3), trip: { ...recorded.trip, legs: [walk, bus, over, { ...unknown, vehicleId: "" }] } })).toMatchObject({ small: "No departure confirmed yet", arrive: "Arrival time not known yet" });
  });
  it("starts a walk after a ride when the rider says that they are off it", () => {
    const off = advance(at(1, true), "exit", T + 600) as Active;
    expect(off).toMatchObject({ step: 2, on: false });
    expect(off.trip.legs[2]).toMatchObject({ startAt: T + 600, endAt: T + 600 + over.minutes * 60 });
    // With the way up to the street, where the trip counts one.
    const trip = { ...recorded.trip, legs: recorded.trip.legs.map((l, i) => i === 2 ? { ...l, platform: 1, startAt: T + 500, endAt: T + 788 } : l) };
    expect((advance({ ...at(1, true), trip }, "exit", T + 600) as Active).trip.legs[2]).toMatchObject({ startAt: T + 600, endAt: T + 888 });
  });
  it("is one walk when there is no ride", () => {
    const foot: Active = { ...at(0), trip: { ...recorded.trip, legs: [{ ...walk, to: "Balboa Park" }] } };
    expect(say(foot)).toMatchObject({ stage: "off", title: "Walk to Balboa Park", press: "Finish trip" });
    expect(advance(foot, "finish", T)).toBe("finished");
    expect(keepUp(foot, known(), follow)).toEqual({ active: foot, changes: {} });
  });
});

it("does what the button said, though the clock has boarded the rider since", () => {
  const now = bus.startAt! + 21;
  expect(aboard(at(1), now)).toBe(true);
  expect(advance(at(1), "board", now)).toMatchObject({ step: 1, on: true });
});

it("goes on by the clock without reports", () => {
  const end = over.endAt!;
  expect(byTheClock(at(2), end - 1).step).toBe(2);
  expect(byTheClock(at(2), end).step).toBe(3);
  expect(aboard(byTheClock(at(2), train.startAt! + 300), train.startAt! + 300)).toBe(true);
  // A last walk leads to no ride.
  expect(byTheClock({ ...at(2), trip: { ...recorded.trip, legs: [walk, bus, over] } }, end + 60).step).toBe(2);
});

describe("keeping a trip up to date", () => {
  it("leaves with the rider by the clock, but not while their bus is still on its way", () => {
    const now = bus.startAt! + 30;
    expect(aboard(keepUp(at(0), known({ now, vehicles: [] }), follow).active, now)).toBe(true);
    const held = keepUp(at(1), known({ now, vehicles: late(300).map((v) => ({ ...v, time: now })) }), follow).active;
    expect(held.trip.legs[1]!.startAt).toBe(bus.startAt! + 300);
    expect(aboard(held, now)).toBe(false);
    // They know better.
    expect(aboard({ ...held, on: true }, now)).toBe(true);
  });
  it("goes on walking for as long as the phone is far from the stop", () => {
    const here = { name: "My location", detail: "", ...walk.path[0]! };
    expect(keepUp(at(0), known({ now: bus.startAt! - 20, here }), follow).active.step).toBe(0);
    expect(keepUp(at(0), known({ here: { ...here, ...walk.path.at(-1)! } }), follow).active.step).toBe(1);
  });
  it("keeps the connection that the rider agreed to, and changes it only when they say so", () => {
    expect(keepUp(at(1, true), known(), follow).changes.connection).toBeUndefined();
    const { active, changes: { connection: change } } = keepUp(at(1, true), known({ vehicles: late(480) }), follow);
    expect(active.trip.legs[3]).toMatchObject({ vehicleId: train.vehicleId, startAt: train.startAt });
    expect(change).toMatchObject({ step: 3, why: "missed" });
    const other = change!.trip!.legs[3]!;
    expect(other.startAt!).toBeGreaterThan(change!.arrive!);
    // Asked again, it is still only offered.
    expect(keepUp(active, known({ vehicles: late(480) }), follow).active.trip.legs[3]!.vehicleId).toBe(train.vehicleId);
    const taken = accept(active, change!);
    expect(taken).toMatchObject({ step: 1, on: true });
    const after = keepUp(taken, known({ vehicles: late(480) }), follow);
    expect(after.changes.connection).toBeUndefined();
    expect(after.active.trip.legs[3]!.vehicleId).toBe(other.vehicleId);
  });
  it("keeps the train that a rider is walking to", () => {
    const now = train.startAt! - 60, here = { name: "My location", detail: "", ...walk.path[0]! };
    const { active, changes: { connection: change } } = keepUp(at(2), known({ now, here, vehicles: vehicles.map((v) => ({ ...v, time: now })) }), follow);
    expect(active.trip.legs[3]!.vehicleId).toBe(train.vehicleId);
    expect(change).toMatchObject({ step: 3, why: "missed" });
    expect(change!.arrive!).toBeGreaterThan(now + 600);
  });
  it("calls a connection missed only by reports that are recent and have its train", () => {
    const gone = late(480).filter((v) => v.id !== train.vehicleId);
    expect(keepUp(at(1, true), known({ vehicles: gone }), follow).changes.connection?.why).toBe("unsure");
    expect(keepUp(at(1, true), known({ vehicles: late(480), fresh: (line) => line !== "Green" }), follow).changes.connection?.why).toBe("unsure");
  });
  it("offers the next one to a rider whose own may have left without them", () => {
    const now = bus.startAt! + 40, reported = vehicles.map((v) => ({ ...v, time: now }));
    const { active, changes: { own: change } } = keepUp(at(1), known({ now, vehicles: reported }), follow);
    expect(change).toMatchObject({ step: 1, why: "missed" });
    expect(change!.trip!.legs[1]!.startAt!).toBeGreaterThan(now);
    expect(accept(active, change!)).toMatchObject({ on: false });
    expect(keepUp(at(1, true), known({ now, vehicles: reported }), follow).changes.own).toBeUndefined();
    // Later on they are surely on it.
    expect(keepUp(at(1), known({ now: bus.startAt! + 700, vehicles: reported }), follow).changes.own).toBeUndefined();
  });
});

describe("a trip by the timetable", () => {
  const places = (name: string, line: string) => {
    const s = buses.find((b: { line: string }) => b.line === line).stops.find((s: { name: string }) => s.name.startsWith(name));
    return { name: s.name, detail: "", x: s.x, y: s.y };
  };
  let planned: Active, first: Leg, second: Leg, a: number;
  beforeAll(() => {
    setTimetable(read("../../../shared/data/city-timetable.json") as Timetable);
    const from = places("Divisadero St & Haight", "24"), to = places("Mission St & 24th", "49");
    const trip = journeys(from, to, [], T).find((t) => t.legs.filter((l) => l.kind === "ride").length === 2 && t.legs.every((l) => l.kind === "walk" || l.scheduled))!;
    a = trip.legs.findIndex((l) => l.kind === "ride");
    planned = { id: "t", ask: { from, to }, trip, step: a, on: false };
    [first, second] = trip.legs.filter((l) => l.kind === "ride") as [Leg, Leg];
  });
  const none = (now: number) => known({ now, vehicles: [] });
  it("leaves by the clock on the rider's own bus, and keeps the one after it", () => {
    for (const late of [5, 30, 120]) {
      const { active, changes } = keepUp(planned, none(first.startAt! + late), follow), rides = active.trip.legs.filter((l) => l.kind === "ride");
      expect(rides.map((r) => [r.line, r.startAt])).toEqual([[first.line, first.startAt], [second.line, second.startAt]]);
      expect(aboard(active, first.startAt! + late)).toBe(late > 20);
      expect(changes.connection).toBeUndefined();
    }
  });
  it("doesn't take the next one on a frequent line for the rider's own", () => {
    const from = places("Sacramento St & Fillmore", "1"), to = places("Sacramento St & Kearny", "1"), now = T;
    const trip = journeys(from, to, [], now).find((t) => t.legs.some((l) => l.scheduled && l.later?.some((b) => b.line === l.line && b.startAt - l.startAt! <= 300)))!;
    const step = trip.legs.findIndex((l) => l.scheduled), own = trip.legs[step]!, frequent: Active = { id: "f", ask: { from, to }, trip, step, on: false };
    for (const late of [5, 30, 90]) {
      const { active } = keepUp(frequent, none(own.startAt! + late), follow);
      expect(active.trip.legs[step]!.startAt).toBe(own.startAt);
      expect(aboard(active, own.startAt! + late)).toBe(late > 20);
    }
    // As the connection, with a rider who gets there too late for it.
    const held = { ...own, startAt: own.startAt! - 1200, endAt: own.startAt! + 30, line: "24", calls: [{ name: own.from, at: own.startAt! + 30 }], to: own.from, later: [] };
    const { active, changes } = keepUp({ ...frequent, trip: { ...trip, legs: [held, own] }, step: 0, on: true }, none(own.startAt! - 200), follow);
    expect(active.trip.legs[1]!.startAt).toBe(own.startAt);
    expect(changes.connection!.trip!.legs[1]!.startAt!).toBeGreaterThan(own.startAt!);
  });
  it("offers the next one from the timetable, as scheduled", () => {
    const { changes: { own } } = keepUp(planned, none(first.startAt! + 60), follow), next = own!.trip!.legs[a]!;
    expect(own!.why).toBe("unsure");
    expect(next).toMatchObject({ vehicleId: "", scheduled: true });
    expect(next.startAt!).toBeGreaterThan(first.startAt! + 60);
  });
  it("offers a later second bus when the first is held up, and changes nothing by itself", () => {
    const legs = planned.trip.legs.map((l) => l === first ? { ...l, endAt: l.endAt! + 900, calls: l.calls!.map((c) => ({ ...c, at: c.at + 900 })) } : l);
    for (const on of [true, false]) {
      const { active, changes: { connection, own } } = keepUp({ ...planned, trip: { ...planned.trip, legs }, on }, none(first.startAt! + 60), follow);
      // The clock only thinks that they are on it.
      expect(!own).toBe(on);
      expect(active.trip.legs.filter((l) => l.kind === "ride")[1]!.startAt).toBe(second.startAt);
      expect(connection!.trip!.legs[connection!.step]).toMatchObject({ scheduled: true });
      expect(connection!.trip!.legs[connection!.step]!.startAt!).toBeGreaterThanOrEqual(connection!.arrive!);
    }
  });
});

it("gives a ride link the vehicle and stop of the ride that the rider is on", () => {
  const leg = sharedLeg(at(0), vehicles, buses)!;
  expect(leg).toMatchObject({ vehicle: bus.vehicleId, line: "22", stop: bus.to });
  const stop = buses.find((b: { line: string }) => b.line === "22").stops[leg.stopIndex!];
  expect(stop).toMatchObject({ name: bus.to, direction: leg.direction });
  expect(sharedLeg(at(3), vehicles, buses)).toEqual({ vehicle: train.vehicleId, line: "Green", stop: "Balboa Park" });
  expect(sharedLeg(at(4), vehicles, buses)).toBeUndefined();
  expect(sharedLeg(at(0), [], buses)).toBeUndefined();
});

describe("on this device", () => {
  const store = (value?: string) => {
    const values: Record<string, string> = value === undefined ? {} : { [ACTIVE_TRIP_KEY]: value };
    return { values, getItem: (k: string) => values[k] ?? null, setItem: (k: string, v: string) => void (values[k] = v), removeItem: (k: string) => void delete values[k] };
  };
  it("comes back as it was, until it is over", () => {
    const kept = store();
    keepActive(kept, at(1, true));
    expect(readActive(kept, T)).toEqual(at(1, true));
    expect(readActive(kept, train.endAt! + 3 * 3600)).toBeUndefined();
    keepActive(kept, undefined);
    expect(kept.values).toEqual({});
  });
  it("is none when it can't be read", () => {
    const bad = (change: object) => JSON.stringify({ ...recorded, ...change });
    for (const text of ["{", "null", "[]", bad({ step: 9 }), bad({ trip: { legs: [] } satisfies Partial<Trip> }), bad({ trip: { legs: [{ ...bus, path: [] }] } }), bad({ ask: {} })]) {
      expect(readActive(store(text), T)).toBeUndefined();
    }
  });
  it("goes with the rider's places when they sign out", () => expect(PLACE_KEYS).toContain(ACTIVE_TRIP_KEY));
});
