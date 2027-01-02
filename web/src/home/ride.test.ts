import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { type Leg, type Trip, type Vehicle, follow, setBuses } from "@tms/shared/city-planner";
import { ACTIVE_TRIP_KEY, PLACE_KEYS } from "../ui/account-key";
import { type Active, type Known, aboard, accept, advance, keepActive, keepUp, readActive, sharedLeg, wordsOf } from "./ride";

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
      const { stage, title, press } = say(now);
      seen.push(`${stage}: ${title} / ${press}`);
      now = advance(now, T);
    }
    expect(seen).toEqual([
      "depart: Board at Fillmore St & Haight St / I’m on board", "aboard: Get off at 16th St & Mission St / At my stop",
      "transfer: Transfer at 16th Street / Mission / I’m on board", "aboard: Ride toward Balboa Park / At my stop", "off: Get off at Balboa Park / Finish trip",
    ]);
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
    const off = advance(at(1, true), T + 600) as Active;
    expect(off).toMatchObject({ step: 2, on: false });
    expect(off.trip.legs[2]).toMatchObject({ startAt: T + 600, endAt: T + 600 + over.minutes * 60 });
  });
  it("is one walk when there is no ride", () => {
    const foot: Active = { ...at(0), trip: { ...recorded.trip, legs: [{ ...walk, to: "Balboa Park" }] } };
    expect(say(foot)).toMatchObject({ stage: "off", title: "Walk to Balboa Park", press: "Finish trip" });
    expect(advance(foot, T)).toBe("finished");
    expect(keepUp(foot, known(), follow)).toEqual({ active: foot });
  });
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
    expect(keepUp(at(1, true), known(), follow).change).toBeUndefined();
    const { active, change } = keepUp(at(1, true), known({ vehicles: late(480) }), follow);
    expect(active.trip.legs[3]).toMatchObject({ vehicleId: train.vehicleId, startAt: train.startAt });
    expect(change).toMatchObject({ step: 3, why: "missed" });
    const other = change!.trip!.legs[3]!;
    expect(other.startAt!).toBeGreaterThan(change!.arrive!);
    // Asked again, it is still only offered.
    expect(keepUp(active, known({ vehicles: late(480) }), follow).active.trip.legs[3]!.vehicleId).toBe(train.vehicleId);
    const taken = accept(active, change!);
    expect(taken).toMatchObject({ step: 1, on: true });
    const after = keepUp(taken, known({ vehicles: late(480) }), follow);
    expect(after.change).toBeUndefined();
    expect(after.active.trip.legs[3]!.vehicleId).toBe(other.vehicleId);
  });
  it("keeps the train that a rider is walking to", () => {
    const now = train.startAt! - 60, here = { name: "My location", detail: "", ...walk.path[0]! };
    const { active, change } = keepUp(at(2), known({ now, here, vehicles: vehicles.map((v) => ({ ...v, time: now })) }), follow);
    expect(active.trip.legs[3]!.vehicleId).toBe(train.vehicleId);
    expect(change).toMatchObject({ step: 3, why: "missed" });
    expect(change!.arrive!).toBeGreaterThan(now + 600);
  });
  it("calls a connection missed only by reports that are recent and have its train", () => {
    const gone = late(480).filter((v) => v.id !== train.vehicleId);
    expect(keepUp(at(1, true), known({ vehicles: gone }), follow).change?.why).toBe("unsure");
    expect(keepUp(at(1, true), known({ vehicles: late(480), fresh: (line) => line !== "Green" }), follow).change?.why).toBe("unsure");
  });
  it("offers the next one to a rider whose own may have left without them", () => {
    const now = bus.startAt! + 40, reported = vehicles.map((v) => ({ ...v, time: now }));
    const { active, change } = keepUp(at(1), known({ now, vehicles: reported }), follow);
    expect(change).toMatchObject({ step: 1, why: "missed" });
    expect(change!.trip!.legs[1]!.startAt!).toBeGreaterThan(now);
    expect(accept(active, change!)).toMatchObject({ on: false });
    expect(keepUp(at(1, true), known({ now, vehicles: reported }), follow).change).toBeUndefined();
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
