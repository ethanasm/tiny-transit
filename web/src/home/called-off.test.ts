import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { type Leg, type Vehicle, follow, setBuses } from "@tms/shared/city-planner";
import { packTimes, stopsKey, unpackTimes } from "@tms/shared/city-bus-times";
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
    expect(wayBetween(network, train)).toBe(1);
    expect(wayBetween(network, { ...train, path: [...train.path].reverse() })).toBe(0);
  });
  it("is about that train only", () => {
    expect(said(service([gone()]))).toEqual("off");
    expect(said(service([gone({ time: train.startAt! + 80, direction: null })]))).toEqual("off");
    for (const other of [{ time: train.startAt! + 600 }, { direction: 0, sign: "Berryessa" }, { direction: null, sign: "Berryessa" }, { line: "Blue" }, { station: "24TH" }]) expect(said(service([gone(other)]))).toBe("runs");
  });
  it("is nothing when the answer is old, failed or not whole, but what is called off in it still is", () => {
    const trains = { time: null, known: false, cancelled: [] };
    expect(said(undefined)).toBeUndefined();
    expect(said(service([], { trains }))).toBeUndefined();
    expect(said(service([], { generatedAt: T - 301 }))).toBeUndefined();
    expect(said(service([], { trains: undefined }))).toBeUndefined();
    expect(said(service([gone()], { generatedAt: -Infinity }))).toEqual("off");
  });
  it("is nothing for a ride whose time is a guess", () => {
    expect(said(service([gone()]), { ...train, vehicleId: "" })).toBeUndefined();
  });
  const trip = (at: number, more: object = {}) => ({ tripId: "1", serviceDay: "20261230", line: "22", direction: null, stops: { [bus.from]: at, [bus.to]: at + 600 }, ...more });
  const muni = (trips: object) => service([], { trips: { time: T, known: true, ...trips } });
  const planned: Leg = { ...bus, vehicleId: "", scheduled: true, predicted: false };
  it("tells of a Muni trip for a ride from the timetable alone, as it doesn't say which bus it was for", () => {
    const cancelled = muni({ cancelled: [trip(bus.startAt!)] });
    expect(said(cancelled, planned)).toBe("off");
    expect(said(cancelled, { ...planned, startAt: bus.startAt! + 240 })).toBe("runs");
    expect(said(cancelled, bus)).toBeUndefined();
    // The other way, from the other side of the street.
    expect(said(muni({ cancelled: [trip(bus.startAt!, { stops: { [bus.to]: bus.startAt! - 600, [bus.from]: bus.startAt! } })] }), planned)).toBe("runs");
    // By the stops' places on the line, as the Worker sends them.
    const stops = buses.find((b: { line: string }) => b.line === "22").stops as { name: string }[];
    const index = (name: string) => stops.findIndex((s, i) => s.name === name && packed(i) !== undefined), own = vehicles.find((v) => v.id === bus.vehicleId)!;
    function packed(i: number) { return unpackTimes(stopsKey(stops as never), own.due!)?.find((p) => p.index === i)?.at; }
    expect(packed(index(bus.from))).toBe(bus.startAt);
    expect(said(muni({ cancelled: [trip(0, { stops: undefined, due: own.due })] }), planned)).toBe("off");
    // One that calls at a stop of the same name, but not at the rider's.
    const elsewhere = buses.map((b: { line: string }) => b.line === "22" ? { ...b, stops: [...stops, { ...stops[index(bus.from)], ...bus.path[0], variant: true }].map((s, i) => i === index(bus.from) ? { ...s, x: bus.path[0]!.x + 3 } : s) } : b);
    const line = elsewhere.find((b: { line: string }) => b.line === "22").stops;
    const due = packTimes(stopsKey(line), unpackTimes(stopsKey(stops as never), own.due!)!);
    expect(saidOf(muni({ cancelled: [trip(0, { stops: undefined, due })] }), planned, network, elsewhere, T)).toBe("runs");
    const skipping = muni({ skipping: [{ ...trip(0), stops: [{ stop: bus.from, at: bus.startAt! }] }] });
    expect(said(skipping, bus)).toBeUndefined();
  });
  it("keeps a bus from the timetable that is called off, and offers the live one near its time", () => {
    const first: Active = { ...at(0), trip: { ...recorded.trip, legs: recorded.trip.legs.map((l, i) => i === 1 ? planned : l) } };
    let active = first;
    for (let i = 0; i < 3; i++) {
      const latest = keepUp(active, known(muni({ cancelled: [trip(bus.startAt!)] })), follow);
      expect(latest.active.trip.legs[1]).toMatchObject({ vehicleId: "", startAt: bus.startAt });
      expect(latest.changes.own).toMatchObject({ step: 1, why: "off" });
      expect(latest.changes.own!.trip!.legs[1]!.vehicleId).not.toBe("");
      active = latest.active;
    }
    // Long after it was due, and no longer listed.
    const then = bus.startAt! + 400, late = keepUp(active, known(service([], { generatedAt: then }), { now: then, vehicles: [] }), follow);
    expect(late.changes.own?.why).toBe("off");
    expect(aboard(late.active, then)).toBe(false);
  });
});

describe("a connection that is called off", () => {
  const off = () => keepUp(at(1, true), known(service([gone()]), { vehicles: without(train.vehicleId) }), follow);
  it("is told of, and stays the rider's until they take another", () => {
    const { active, changes: { own, connection } } = off();
    expect(own).toBeUndefined();
    expect(connection).toMatchObject({ step: 3, why: "off" });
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
    // Running, but not to this station.
    const short = vehicles.map((v) => v.id === train.vehicleId ? { ...v, stops: { Embarcadero: train.startAt! } } : v);
    expect(keepUp(off().active, known(service([]), { vehicles: short }), follow).changes.connection?.why).toBe("off");
  });
  it("stays called off while it runs later and later", () => {
    const moved = vehicles.map((v) => v.id === train.vehicleId ? { ...v, stops: Object.fromEntries(Object.entries(v.stops!).map(([k, n]) => [k, n + 120])) } : v);
    const first = keepUp(at(1, true), known(service([gone()])), follow).active;
    const { active, changes } = keepUp(first, known(service([gone({ time: train.startAt! + 120 })]), { vehicles: moved }), follow);
    expect(changes.connection).toMatchObject({ step: 3, why: "off" });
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
  it("becomes theirs without reports too, once they get to it", () => {
    const k = known(service([gone()])), first = keepUp(at(1, true), k, follow);
    expect(first.changes.connection?.why).toBe("off");
    const { changes } = heardOnly({ ...first.active, step: 3, on: false }, k, first.changes);
    expect(changes.connection).toBeUndefined();
    expect(changes.own).toMatchObject({ step: 3, why: "off", trip: first.changes.connection!.trip });
  });
});
