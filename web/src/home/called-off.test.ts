import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { type Leg, type Vehicle, follow, setBuses } from "@tms/shared/city-planner";
import type { Network } from "../map/sf";
import { type Active, type Known, aboard, accept, advance, heardOnly, keepUp, offAt, readActive } from "./ride";
import { wayBetween } from "./routes";
import { type Said, type Service, saidOf } from "./service";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const recording = read("../../public/demo/sf.json"), buses = read("../../public/sf/bus.json").routes, network: Network = read("../../public/sf/rail.json");
/** The 22 and then BART's Green Line from 16th Street to Balboa Park. */
const recorded: Active = read("../../e2e/active-trip.json");
const T = recording.recordedAt + 5, [frame] = recording.frames;
const vehicles: Vehicle[] = [...frame.changed, ...frame.upcoming.map((t: object) => ({ ...t, x: 0, y: 0, angle: 0 }))];
const [, bus, , train] = recorded.trip.legs as [Leg, Leg, Leg, Leg];
const without = (...ids: string[]) => vehicles.filter((v) => !ids.includes(v.id));
const at = (step: number, on = false): Active => ({ ...recorded, step, on });

type Cancelled = NonNullable<Service["trains"]>["cancelled"];
const gone = (more: object = {}): Cancelled[number] => ({ station: "16TH", sign: "Daly City", line: "Green", direction: 1, time: train.startAt!, ...more });
const service = (cancelled: Cancelled, more: Partial<Service> = {}): Service => {
  const feed = { time: T, known: true, items: [] };
  return { generatedAt: T, notices: { muni: feed, bart: feed }, elevators: { ...feed, text: "", stations: [] }, trips: { time: T, known: true }, trains: { time: T, known: true, cancelled }, ...more };
};
const known = (s: Service | undefined, more: Partial<Known> = {}): Known => {
  const now = more.now ?? T;
  return { vehicles, now, fresh: () => true, said: (leg) => saidOf(s, leg, network, buses, now), ...more };
};

beforeAll(() => setBuses(buses));

describe("what an agency says of a ride", () => {
  const said = (s: Service | undefined, leg: Leg = train, now = T): Said => saidOf(s, leg, network, buses, now);
  it("tells which way a ride goes", () => {
    expect(wayBetween(network, buses, train)).toBe(1);
    expect(wayBetween(network, buses, { ...train, from: train.to, to: train.from, path: [...train.path].reverse() })).toBe(0);
    const way = wayBetween(network, buses, bus)!;
    expect(vehicles.find((v) => v.id === bus.vehicleId)!.direction).toBe(way);
  });
  it("is about that train only", () => {
    expect(said(service([gone()]))).toEqual({ skips: false });
    expect(said(service([gone({ time: train.startAt! + 80, direction: null })]))).toEqual({ skips: false });
    for (const other of [{ time: train.startAt! + 600 }, { direction: 0, sign: "Berryessa" }, { direction: null, sign: "Berryessa" }, { line: "Blue" }, { station: "24TH" }]) expect(said(service([gone(other)]))).toBe("runs");
  });
  it("is nothing when the answer is old, failed or not whole, but what is called off in it still is", () => {
    const trains = { time: null, known: false, cancelled: [] };
    expect(said(undefined)).toBeUndefined();
    expect(said(service([], { trains }))).toBeUndefined();
    expect(said(service([], { generatedAt: T - 301 }))).toBeUndefined();
    expect(said(service([], { trains: undefined }))).toBeUndefined();
    expect(said(service([gone()], { generatedAt: -Infinity }))).toEqual({ skips: false });
  });
  it("takes a Muni trip that is called off for the rider's only where no bus is known to run it", () => {
    const way = wayBetween(network, buses, bus)!, trip = { tripId: "1", serviceDay: "20261230", line: "22", direction: way };
    const cancelled = service([], { trips: { time: T, known: true, cancelled: [{ ...trip, stops: { [bus.from]: bus.startAt! } }] } });
    // A trip given by stop names has no times by the stops of the route, so those come from there.
    expect(said(cancelled)).toBe("runs");
    expect(said(cancelled, bus)).toBe("runs");
    expect(said(cancelled, { ...bus, vehicleId: "", scheduled: true })).toEqual({ skips: false });
    const index = buses.find((b: { line: string }) => b.line === "22").stops.findIndex((s: { name: string; direction: number }) => s.name === bus.from && s.direction === way);
    expect(said(service([], { trips: { time: T, known: true, skipping: [{ ...trip, stops: [{ index, at: bus.startAt! }] }] } }), bus)).toEqual({ skips: true });
  });
});

describe("a connection that is called off", () => {
  const off = () => keepUp(at(1, true), known(service([gone()]), { vehicles: without(train.vehicleId) }), follow);
  it("is told of, and stays the rider's until they take another", () => {
    const { active, changes: { own, connection } } = off();
    expect(own).toBeUndefined();
    expect(connection).toMatchObject({ step: 3, why: "off", skips: false });
    expect(active.trip.legs[3]).toMatchObject({ vehicleId: train.vehicleId, startAt: train.startAt });
    const next = connection!.trip!.legs[3]!;
    expect(next.vehicleId).not.toBe(train.vehicleId);
    const taken = keepUp(accept(active, connection!), known(service([gone()]), { vehicles: without(train.vehicleId) }), follow);
    expect(taken.active.trip.legs[3]!.vehicleId).toBe(next.vehicleId);
    expect(taken.active).toMatchObject({ step: 1, on: true });
    expect(taken.active.off).toBeUndefined();
    expect(taken.changes.connection).toBeUndefined();
  });
  it("has the soonest that the rider can make in its place, whatever its line", () => {
    const { trip } = off().changes.connection!, next = trip!.legs[3]!, there = trip!.legs[2]!.endAt!;
    const all = vehicles.filter((v) => v.id.startsWith("bart:") && v.id !== train.vehicleId).flatMap((v) => {
      const from = v.stops?.[train.from], to = v.stops?.[train.to];
      return from && to && from < to && from >= there + 180 ? [from] : [];
    });
    expect(next.line).not.toBe("Green");
    expect(next.startAt).toBe(Math.min(...all));
    expect(trip!.legs[1]!.vehicleId).toBe(bus.vehicleId);
    expect(trip!.legs.at(-1)!.endAt).toBe(next.endAt);
  });
  it("is told of while the train is still in the live feed, which isn't offered again", () => {
    const { connection } = keepUp(at(1, true), known(service([gone()])), follow).changes;
    expect(connection).toMatchObject({ step: 3, why: "off" });
    expect(connection!.trip!.legs[3]!.vehicleId).not.toBe(train.vehicleId);
  });
  it("offers none that is called off too, and none when there is no other", () => {
    const seen: string[] = [], called = [gone()];
    for (;;) {
      const next = keepUp(at(1, true), known(service(called)), follow).changes.connection!.trip?.legs[3];
      if (!next) break;
      expect(seen).not.toContain(next.vehicleId);
      seen.push(next.vehicleId);
      called.push(gone({ line: next.line, sign: next.destination, time: next.startAt }));
    }
    expect(seen.length).toBeGreaterThan(1);
    const none = keepUp(at(1, true), known(service([gone()]), { vehicles: vehicles.filter((v) => !v.id.startsWith("bart:")) }), follow).changes.connection!;
    expect(none).toMatchObject({ why: "off" });
    expect(none.trip).toBeUndefined();
  });
  it("isn't back because an answer is missing, old, or leaves it out", () => {
    const { active } = off();
    for (const k of [known(undefined), known(service([], { trains: { time: null, known: false, cancelled: [] } })), known(service([], { generatedAt: T - 400 })),
      // Nobody lists it, but nobody has seen it either.
      known(service([]), { vehicles: without(train.vehicleId) }), known(service([]), { fresh: () => false })]) {
      expect(keepUp(active, k, follow).changes.connection?.why).toBe("off");
      expect(heardOnly(active, k, {}).changes.connection).toMatchObject({ step: 3, why: "off" });
    }
  });
  it("is back once BART's whole answer leaves it out and the train is seen again", () => {
    const { active, changes } = keepUp(off().active, known(service([])), follow);
    expect(changes.connection).toBeUndefined();
    expect(active.off).toBeUndefined();
    expect(active.trip.legs[3]!.vehicleId).toBe(train.vehicleId);
  });
  it("is kept with the trip", () => {
    const { active } = off(), read = (kept: object) => readActive({ getItem: () => JSON.stringify(kept), setItem() {} }, T)!;
    expect(read(active).off).toEqual(active.off);
    expect(read({ ...active, off: [{ step: "3" }, null] }).off).toBeUndefined();
    expect(read({ ...active, off: "x" }).off).toBeUndefined();
  });
});

describe("the ride that the rider waits for, called off", () => {
  const now = train.startAt! - 60, later = vehicles.map((v) => ({ ...v, time: now }));
  const wait = () => keepUp(at(3), known(service([gone()], { generatedAt: now }), { now, vehicles: later }), follow);
  it("is their own to change", () => {
    const { connection, own } = wait().changes;
    expect(connection).toBeUndefined();
    expect(own).toMatchObject({ step: 3, why: "off" });
    expect(own!.arrive).toBeUndefined();
    expect(own!.trip!.legs[3]!.vehicleId).not.toBe(train.vehicleId);
  });
  it("doesn't leave with them by the clock, long after the agency has stopped listing it", () => {
    const { active } = wait(), then = train.startAt! + 400;
    expect(aboard({ ...active, off: undefined }, then)).toBe(true);
    expect(aboard(active, then)).toBe(false);
    const after = keepUp(active, known(service([], { generatedAt: then }), { now: then, vehicles: later.filter((v) => v.id !== train.vehicleId) }), follow);
    expect(aboard(after.active, then)).toBe(false);
    expect(after.changes.own?.why).toBe("off");
  });
  it("is over once they say that they are on board", () => {
    const on = advance(wait().active, "board", now) as Active;
    expect(aboard(on, now)).toBe(true);
    const { active, changes } = keepUp(on, known(service([gone()], { generatedAt: now }), { now, vehicles: later }), follow);
    expect(offAt(active, 3)).toBeUndefined();
    expect(changes.own).toBeUndefined();
  });
  it("is the same for the first ride of a trip", () => {
    const skips = (leg: Leg): Said => leg.vehicleId === bus.vehicleId ? { skips: true } : "runs";
    const { active, changes: { own } } = keepUp(at(0), known(undefined, { said: skips }), follow);
    expect(active.trip.legs[1]!.vehicleId).toBe(bus.vehicleId);
    expect(own).toMatchObject({ step: 1, why: "off", skips: true });
    expect(own!.trip!.legs[1]!.vehicleId).not.toBe(bus.vehicleId);
  });
});
