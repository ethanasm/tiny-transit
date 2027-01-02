import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StaticData } from "../../shared/src/contract";
import { unpackTimes } from "../../shared/src/city-bus-times";
import { type BusRoute, type CancelledBuses, setBuses, setCancelled, setTimetable, type Timetable } from "../../shared/src/city-planner";
import { scheduledTrips } from "../../shared/src/city-timetable";
import { decodeFeed } from "../../shared/src/gtfsrt";
import type { TripIndex } from "../../shared/src/lines";
import { encodeFeed, type EncTripUpdate } from "../../shared/src/testing/rt-encode";
import { cancelledNow, dated, matchCancelled } from "../src/muni-cancelled";
import { MuniSchedule, type ScheduleData } from "../src/muni-schedule";
import { memoryStore, Poller } from "../src/poller";
import { muniChanges } from "../src/service-facts";
import { dailyLine } from "../src/upkeep";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const busMap = read<{ routes: { line: string; stops?: { name: string; direction: number; variant?: boolean }[] }[] }>("../../web/public/sf/bus.json"), busCodes = read<Record<string, string[]>>("../src/sf-bus-stops.json");
const schedule = new MuniSchedule(read<ScheduleData>("../src/muni-schedule.json"));
const timetable = read<Timetable>("../../shared/data/city-timetable.json");
const VP = fixture("muni_vp.pb"), TU = fixture("muni_tu.pb"), BART = fixture("bart_tu.pb");
/** Saturday December 12, 2026, 6:23 PM. */
const T = decodeFeed(VP).timestamp + 5;
const live = decodeFeed(TU).entities.flatMap((e) => e.tripUpdate?.trip ?? []);
/** Trips that Muni really had out or about to leave that evening, as it would cancel them. */
const cancel = (trips: typeof live): EncTripUpdate[] => trips.map(({ tripId, routeId, startDate }) => ({ trip: { tripId, routeId, startDate, relationship: 3 }, stops: [] }));
const listed = (updates: EncTripUpdate[]) => muniChanges(decodeFeed(encodeFeed(T, { tripUpdates: updates }))).cancelled;

describe("Muni's cancelled buses", () => {
  it("are each exactly one bus of the trip planner's timetable", () => {
    setBuses(read<{ routes: BusRoute[] }>("../../web/public/sf/bus.json").routes);
    setTimetable(timetable);
    const { trips, unknown } = matchCancelled({ time: T, cancelled: listed(cancel(live)) }, schedule);
    expect(unknown).toBe(0);
    expect(trips.length).toBeGreaterThan(800);
    const from = Math.min(...trips.map((t) => t.start)) - 1, until = Math.max(...trips.map((t) => t.start));
    const before = scheduledTrips(from, until).length;
    setCancelled({ expires: until, trips });
    const after = scheduledTrips(from, until).length;
    setCancelled(null);
    setTimetable(null);
    setBuses([]);
    expect(before - after).toBe(trips.length);
  });

  it("leaves out trains, and counts what the schedule doesn't have", () => {
    const train = live.find((t) => t.routeId === "N")!, bus = live.find((t) => t.routeId === "38R")!;
    const { trips, unknown, over } = matchCancelled({ time: T, cancelled: listed(cancel([train, bus, { ...bus, tripId: "1" }, { ...bus, startDate: "" }, { ...bus, startDate: "20270601" }])) }, schedule);
    expect(trips).toMatchObject([{ line: "38R", direction: bus.directionId }]);
    expect([unknown, over]).toEqual([3, 0]);
    // The night before's, still on the list.
    expect(matchCancelled({ time: T + 86_400, cancelled: listed(cancel([train])) }, schedule)).toEqual({ trips: [], unknown: 0, over: 1 });
  });

  it("are told from two hours ahead until they would be over, while Muni's list is recent", () => {
    const changes = { time: T, cancelled: [], skipping: [] }, one = { line: "9", direction: 0, start: T + 7200, end: T + 9000 };
    const now = (at: number, trip = one) => cancelledNow({ ...changes, time: at }, { trips: [trip], unknown: 0, over: 0 }, at, 600)?.trips.length ?? 0;
    expect([now(T - 1), now(T), now(T + 8999), now(T + 9000)]).toEqual([0, 1, 1, 0]);
    const told = (at: number) => cancelledNow(changes, { trips: [one], unknown: 0, over: 0 }, at, 600);
    expect(told(T + 599)).toEqual({ expires: T + 600, trips: [one] });
    expect(told(T + 600)).toBeUndefined();
    expect(cancelledNow({ ...changes, time: null }, { trips: [one], unknown: 0, over: 0 }, T, 600)).toBeUndefined();
  });
});

describe("the notice at a stop", () => {
  const train = live.find((t) => t.routeId === "N")!, bus = live.find((t) => t.routeId === "38R")!;
  it("says when a cancelled trip was due at each stop, as the schedule has it", () => {
    const { cancelled: [n, b, ...others] } = dated({ cancelled: listed(cancel([train, bus, { ...bus, tripId: "1" }])), skipping: [] }, schedule, T);
    const on = ({ routeId, tripId, startDate }: typeof bus) => schedule.on(routeId, tripId, startDate)!;
    const times = Object.values(n!.stops!);
    expect(times.length).toBeGreaterThan(10);
    expect(Math.min(...times)).toBeGreaterThanOrEqual(on(train).start);
    expect(n!.due).toBeUndefined();
    const due = unpackTimes(b!.due![0]!, b!.due!)!;
    expect(due[0]!.at).toBe(on(bus).start);
    expect(due.at(-1)!.at).toBe(on(bus).start + on(bus).trip.offsets.at(-1)!);
    expect(others).toEqual([expect.not.objectContaining({ due: expect.anything() })]);
    // Nobody waits for it yet, or any more.
    for (const t of [on(bus).start - 7201, due.at(-1)!.at + 600]) expect(dated({ cancelled: listed(cancel([bus])), skipping: [] }, schedule, t).cancelled[0]!.due, String(t)).toBeUndefined();
  });
  it("has the stops off a line's usual way apart, each with its time", () => {
    const line = busMap.routes.find((r) => r.line === "5")!, index = line.stops!.findIndex((s) => s.variant), stopId = busCodes["5"]![index]!, direction = line.stops![index]!.direction;
    const trip = { start: T, trip: { pattern: { direction, stops: ["nowhere", stopId], twice: [], offsets: [] }, offsets: [0, 300], start: 0, services: [] } };
    const only = { on: () => trip } as unknown as typeof schedule, run = { tripId: "1", line: "5", direction: direction as 0 | 1, serviceDay: "" };
    const { cancelled: [c], skipping: [s] } = dated({ cancelled: [run], skipping: [{ ...run, vehicle: "muni:1", stops: [{ stopId }] }] }, only, T);
    expect(c).toEqual({ ...run, branch: [{ index, at: T + 300 }] });
    expect(s).toEqual({ ...run, vehicle: "muni:1", stops: [{ stopId, stop: line.stops![index]!.name, index, at: T + 300 }] });
  });
  it("names a skipped stop as the map does, with its time", () => {
    const run = schedule.on(bus.routeId, bus.tripId, bus.startDate)!, stopId = run.trip.pattern.stops[3]!;
    const skip = (sequence: number | undefined, id = stopId) => dated({ cancelled: [], skipping: [{ tripId: bus.tripId, line: "38R", direction: 0, serviceDay: bus.startDate, stops: [{ stopId: id, ...(sequence && { sequence }) }] }] }, schedule, T).skipping[0]!.stops[0]!;
    for (const sequence of [4, undefined, 9]) expect(skip(sequence)).toMatchObject({ stopId, stop: expect.any(String), index: expect.any(Number), at: run.start + run.trip.offsets[3]! });
    expect(skip(4, "nowhere")).toEqual({ stopId: "nowhere", sequence: 4 });
  });
});

describe("the live map's answer", () => {
  const bus = live.find((t) => t.routeId === "38R")!;
  let updates: EncTripUpdate[] = [], calls: string[] = [];
  const store = memoryStore();
  const make = (given: MuniSchedule | undefined = schedule) => new Poller({
    token: "tok", staticData: read<StaticData>("../../shared/data/static.json"), index: read<TripIndex>("../../shared/data/trip-index.json"), schedule: given, store,
    log: (l) => void calls.push(l),
    fetch: async (url) => new Response((new URL(url).hostname === "api.bart.gov" ? BART : url.includes("tripupdates") ? new Uint8Array([...TU, ...encodeFeed(T - 5, { tripUpdates: updates })]) : VP).slice()),
  });

  it("has them with the buses only, also after a restart, and not in the free one", async () => {
    updates = cancel([bus]);
    const poller = make();
    await poller.sfVehicles(T, true);
    for (const p of [poller, make()]) {
      const { cancelled } = await p.sfVehicles(T + 1, true) as { cancelled?: CancelledBuses };
      expect(cancelled!.trips).toMatchObject([{ line: "38R", direction: bus.directionId }]);
      expect(cancelled!.expires).toBeGreaterThan(T);
      expect(await p.sfVehicles(T + 1)).not.toHaveProperty("cancelled");
      expect(await p.sfVehicles(T + 1, "regional")).not.toHaveProperty("cancelled");
      expect(JSON.parse(await p.publicJson(T + 1, "buses"))).not.toHaveProperty("cancelled");
    }
    // A schedule that can't be read costs the map nothing.
    const broken = { on: () => { throw new TypeError("x"); } } as unknown as MuniSchedule;
    const without = await make(broken).sfVehicles(T + 1, true);
    expect(without.vehicles.length).toBeGreaterThan(0);
    expect(without).not.toHaveProperty("cancelled");
    expect(calls.some((l) => l.includes('"muni_cancelled_error"'))).toBe(true);
  });

  it("clears once Muni takes the cancellation back, and the day's line keeps the most there were", async () => {
    updates = [];
    const p = make();
    await p.sfVehicles(T + 400, true);
    expect(await p.sfVehicles(T + 401, true)).not.toHaveProperty("cancelled");
    const morning = Date.parse("2026-12-13T16:17:00Z") / 1000, lines: Record<string, unknown>[] = [];
    await dailyLine(morning, () => p.health(morning), (l) => void lines.push(JSON.parse(l)));
    expect(lines).toMatchObject([{ event: "feeds.daily", muni_changes: { cancelled: 1, skipping: 0, unknown: 0, over: 0 } }]);
  });

  it("starts the count again each day after the log line, and says when it is short", async () => {
    let made = Date.parse("2026-12-13T16:00:00Z") / 1000;
    const quiet = { trip: { tripId: "x", routeId: "N" }, vehicleId: "v", stops: [] };
    const p = new Poller({
      token: "tok", staticData: read<StaticData>("../../shared/data/static.json"), index: read<TripIndex>("../../shared/data/trip-index.json"), schedule, store: memoryStore(), log: () => {},
      fetch: async (url) => new Response((new URL(url).hostname === "api.bart.gov" ? BART : url.includes("tripupdates") ? encodeFeed(made, { tripUpdates: [quiet, ...updates] }) : VP).slice()),
    });
    const most = async (at: number, trips: EncTripUpdate[]) => {
      [made, updates] = [at, trips];
      await p.sfVehicles(at, true);
      await p.sfVehicles(at + 1, true);
      return (await p.health(at + 1)).changes.most;
    };
    const lots = Array.from({ length: 6000 }, (_, i): EncTripUpdate => ({ trip: { tripId: `t${i}`, routeId: "N", relationship: 3 }, stops: [] }));
    expect(await most(made, cancel([bus]))).toMatchObject({ cancelled: 1 });
    expect(await most(made + 600, [])).toMatchObject({ cancelled: 1 });
    expect(await most(made + 1800, [])).toEqual({ cancelled: 0, skipping: 0, unknown: 0, over: 0 });
    expect(await most(made + 600, lots)).toMatchObject({ cut: true });
  });
});
