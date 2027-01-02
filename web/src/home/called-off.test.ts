import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { type Leg, type Vehicle, follow, setBuses } from "@tms/shared/city-planner";
import { packTimes, stopsKey, unpackTimes } from "@tms/shared/city-bus-times";
import type { Network } from "../map/sf";
import { type Active, type Known, aboard, accept, advance, heardOnly, keepUp, offAt, readActive, skipsExit } from "./ride";
import { wayBetween } from "./routes";
import { type Said, type Service, busDue, calledOff, changesAt, saidOf } from "./service";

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
  return { vehicles, now, fresh: () => true, said: (leg) => saidOf(s, leg, network, buses, now), due: (leg) => busDue(leg, more.vehicles ?? vehicles, buses), ...more };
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
    expect(said(cancelled, bus)).toBe("runs");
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
  });
  const stops = buses.find((b: { line: string }) => b.line === "22").stops as { name: string; x: number; y: number }[];
  /** Where a stop is in the line's list: the one of its name nearest to the rider's. */
  const place = (name: string, p = name === bus.from ? bus.path[0]! : bus.path.at(-1)!) => stops.map((s, index) => ({ index, far: s.name === name ? Math.hypot(s.x - p.x, s.y - p.y) : Infinity })).sort((a, b) => a.far - b.far)[0]!.index;
  const skips = (stop: string, more: object = {}, vehicle: string | undefined = bus.vehicleId) =>
    muni({ skipping: [{ tripId: "1", serviceDay: "20261230", line: "22", direction: 0, vehicle, stops: [{ stop, index: place(stop), at: (stop === bus.from ? bus.startAt! : bus.endAt!) - 400, ...more }] }] });
  it("tells of a live bus that skips where the rider gets on or off, by the bus itself", () => {
    expect(said(skips(bus.from), bus)).toEqual({ skips: [bus.from] });
    expect(said(skips(bus.to), bus)).toEqual({ skips: [bus.to] });
    expect(said(skips(bus.from, {}, "muni:1"), bus)).toBe("runs");
    // The trip that the same bus makes after this one, or this one very late. And the stop across the street.
    expect(said(skips(bus.from, { at: bus.startAt! + 3600 }), bus)).toBeUndefined();
    const across = stops.findIndex((s, i) => s.name === bus.from && i !== place(bus.from));
    expect(across).toBeGreaterThan(-1);
    expect(said(skips(bus.from, { index: across }), bus)).toBe("runs");
    expect(said(skips(bus.from, { at: bus.startAt! + 3600 }, undefined), { ...bus, vehicleId: "", scheduled: true })).toBe("runs");
    expect(said(muni({ skipping: [{ ...skips(bus.from).trips!.skipping![0]!, vehicle: undefined }] }), bus)).toBeUndefined();
    expect(said(muni({ skipping: [{ ...skips(bus.from, { at: bus.startAt! + 7200 }).trips!.skipping![0]!, vehicle: undefined }] }), bus)).toBe("runs");
    // Without a time or a place it can't be told whether that is theirs.
    for (const more of [{ at: undefined }, { index: undefined }]) expect(said(skips(bus.from, more), bus)).toBeUndefined();
  });
  it("keeps a skip that the rider was told of while the line's stops haven't loaded, as after a reload", () => {
    const early = (s: Service): Partial<Known> => ({ said: (leg) => saidOf(s, leg, network, [], T), due: (leg) => busDue(leg, vehicles, []) });
    expect(saidOf(skips(bus.to), bus, network, [], T)).toBeUndefined();
    expect(saidOf(skips(bus.to, {}, "muni:1"), bus, network, [], T)).toBe("runs");
    // On board, and still waiting for it.
    for (const [active, stop] of [[at(1, true), bus.to], [at(0), bus.from]] as const) {
      const s = skips(stop), told = keepUp(active, known(s), follow).active;
      expect(told.off?.[0]?.skips).toBe(stop);
      expect(keepUp(told, known(s, early(s)), follow).active.off).toEqual(told.off);
      expect(heardOnly(told, known(s, early(s)), {}).active.off).toEqual(told.off);
      // Muni's own word that it skips nothing clears it on board, with the stops or without.
      if (active.on) for (const more of [{}, early(muni({}))]) expect(keepUp(told, known(muni({}), more), follow).active.off).toBeUndefined();
    }
  });
  it("tells a train's platforms apart by its way", () => {
    const ride: Leg = { ...bus, line: "N", mode: "metro", from: "Duboce Park", to: "Civic Center", vehicleId: "muni:2124", path: [{ x: 745, y: 535 }, { x: 901, y: 463 }] };
    const way = wayBetween(network, ride)!, skip = (direction: number | null) => muni({ skipping: [{ tripId: "1", serviceDay: "20261230", line: "N", direction, vehicle: ride.vehicleId, stops: [{ stop: ride.from, at: ride.startAt! + 60 }] }] });
    expect(said(skip(way), ride)).toEqual({ skips: [ride.from] });
    expect(said(skip(1 - way), ride)).toBe("runs");
    expect(said(skip(null), ride)).toBeUndefined();
  });
  it("tells of a ride from the timetable that skips it, by its time there", () => {
    expect(said(skips(bus.from, { at: bus.startAt }, undefined), planned)).toEqual({ skips: [bus.from] });
    expect(said(skips(bus.from, { at: bus.startAt! - 400 }, undefined), planned)).toBe("runs");
  });
  it("keeps a live bus that skips the rider's stop, offers another, and has it back once Muni says so", () => {
    const { active, changes } = keepUp(at(0), known(skips(bus.from)), follow);
    expect(active.trip.legs[1]!.vehicleId).toBe(bus.vehicleId);
    expect(active.off).toEqual([{ step: 1, vehicleId: bus.vehicleId, at: bus.startAt, skips: bus.from }]);
    expect(changes.own).toMatchObject({ step: 1, why: "off" });
    expect(changes.own!.trip!.legs[1]!.vehicleId).not.toBe(bus.vehicleId);
    expect(keepUp(active, known(undefined), follow).active.off).toHaveLength(1);
    expect(keepUp(active, known(muni({})), follow).active.off).toBeUndefined();
    expect(keepUp(active, known(muni({}), { vehicles: without(bus.vehicleId) }), follow).active.off).toHaveLength(1);
    // Reports from before or after it has that stop again, whatever time the trip had for it.
    const late = vehicles.map((v) => v.id === bus.vehicleId ? { ...v, due: v.due!.map((n, i) => i === 2 ? n! + 400 : n) } : v), past = vehicles.map((v) => v.id === bus.vehicleId ? { ...v, due: packTimes(v.due![0]!, [{ index: place(bus.to), at: bus.endAt! }]) } : v);
    const now = bus.startAt! + 60, then = (vehicles: Vehicle[]) => keepUp(active, known(service([], { generatedAt: now }), { now, vehicles }), follow).active.off;
    expect(then(late)).toBeUndefined();
    expect(then(past)).toHaveLength(1);
    // Still on the trip before the rider's.
    const before = vehicles.map((v) => v.id === bus.vehicleId ? { ...v, due: packTimes(v.due![0]!, [{ index: place(bus.to), at: T + 60 }]), later: { direction: 0, due: v.due! } } : v);
    expect(busDue(bus, before, buses)).toBe(bus.startAt);
  });
  it("keeps a rider on the bus that skips where they get off, whether they said so or the clock did", () => {
    const now = bus.startAt! + 120, past = known(skips(bus.to), { now, vehicles: vehicles.map((v) => v.id === bus.vehicleId ? { ...v, time: now - 20 } : v) });
    for (const on of [true, false]) {
      const { active, changes } = keepUp(at(1, on), past, follow);
      expect(aboard(active, now)).toBe(true);
      expect(skipsExit(active, now)).toBe(bus.to);
      expect(changes.own).toBeUndefined();
      // Kept with the trip, while nothing recent says otherwise.
      const store = { getItem: () => JSON.stringify(active) } as never;
      const again = heardOnly(readActive(store, now)!, { ...past, said: () => undefined }, {}).active;
      expect(skipsExit(again, now)).toBe(bus.to);
      expect(skipsExit(heardOnly(again, { ...past, said: () => "runs" }, {}).active, now)).toBeUndefined();
      expect(advance(active, "exit", now)).toMatchObject({ step: 2 });
    }
    // Heard with no reports yet, on a page that still has them on the walk to it.
    const opened = heardOnly(at(0), past, {}).active;
    expect(offAt(opened, 1)).toBeUndefined();
    expect(skipsExit(keepUp(opened, past, follow).active, now)).toBe(bus.to);
    // Told before it came, so they weren't taken along by the clock, until they say that they got on.
    const told = keepUp(at(1), known(skips(bus.to)), follow).active;
    expect(offAt(told, 1)?.skips).toBe(bus.to);
    expect(aboard(keepUp(told, past, follow).active, now)).toBe(false);
    expect(skipsExit(keepUp({ ...told, on: true }, past, follow).active, now)).toBe(bus.to);
  });
  it("tells of a cancelled bus at a stop off its line's usual way", () => {
    // The 5's last stops at night, which its list has after all the others.
    const five = buses.find((b: { line: string }) => b.line === "5"), list = five.stops as { name: string; x: number; y: number; variant?: boolean }[], i = list.findIndex((s) => s.variant);
    const [from, to] = [list[i]!, list[i + 1]!], leg: Leg = { ...planned, line: "5", from: from.name, to: to.name, path: [from, to] };
    const run = { tripId: "1", serviceDay: "20261230", line: "5", direction: 0 }, branch = [{ index: i, at: bus.startAt! }, { index: i + 1, at: bus.startAt! + 60 }];
    const due = packTimes(stopsKey(list as never), [{ index: 3, at: bus.startAt! - 900 }]);
    expect(said(muni({ cancelled: [{ ...run, due, branch }] }), leg)).toBe("off");
    expect(said(muni({ cancelled: [{ ...run, branch }] }), leg)).toBe("off");
    expect(said(muni({ cancelled: [{ ...run, due, branch }] }), { ...leg, startAt: bus.startAt! + 600 })).toBe("runs");
    // Packed for another list, whose places aren't ours.
    expect(said(muni({ cancelled: [{ ...run, due: [1, 3, bus.startAt!], branch }] }), leg)).toBeUndefined();
    expect(changesAt(muni({ cancelled: [{ ...run, due, branch }] }), from, network, buses, T)).toMatchObject([{ line: "5", at: bus.startAt, skips: false }]);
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

describe("what the trip search leaves out", () => {
  const run = { tripId: "1", serviceDay: "20270105", direction: 1 };
  const trips = { time: T, known: true, cancelled: [{ ...run, line: "N", stops: { Powell: T + 300, Embarcadero: T + 500 } }, { ...run, line: "22" }],
    skipping: [{ ...run, line: "7", vehicle: "8801", stops: [{ stop: "Haight St & Fillmore St", index: 4, at: T + 60 }, { stop: "Somewhere" }] }] };
  it("is every train and stop that is called off with its time", () => {
    expect(calledOff(service([gone()], { trips }), network, T)).toEqual([
      { line: "N", direction: 1, whole: true, calls: [{ name: "Powell", at: T + 300 }, { name: "Embarcadero", at: T + 500 }] },
      { line: "7", direction: 1, whole: false, vehicle: "8801", calls: [{ name: "Haight St & Fillmore St", at: T + 60 }] },
      { line: "Green", direction: 1, whole: true, calls: [{ name: train.from, at: train.startAt! }] },
    ]);
  });
  it("is nothing once the lists are old, or without one", () => {
    expect(calledOff(service([gone()], { trips }), network, T + 601)).toEqual([]);
    expect(calledOff(undefined, network, T)).toEqual([]);
  });
});
