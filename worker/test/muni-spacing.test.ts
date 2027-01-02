import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeFeed } from "../../shared/src/gtfsrt";
import { encodeFeed, type EncTripUpdate } from "../../shared/src/testing/rt-encode";
import { memoryStore, Poller } from "../src/poller";
import { handleApi } from "../src/router";
import { dailyLine } from "../src/upkeep";
import { at, MuniSchedule, type ScheduleData } from "../src/muni-schedule";
import { follow, nothingObserved, observe, type Observed, told } from "../src/muni-spacing";

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const real = read<ScheduleData>("../src/muni-schedule.json");

/** As timetable.py packs them. */
const pack = (numbers: number[]) => numbers.map((n) => {
  let out = "";
  const digit = (d: number) => String.fromCharCode(d + (d + 35 >= 92 ? 36 : 35));
  for (; n >= 45; n = Math.floor(n / 45)) out += digit(45 + (n % 45));
  return out + digit(n);
}).join("");

const DAY = 1_797_062_400, MIN = 60;
const STOPS = [..."abcdefghij"];
/** A line that leaves every `every` minutes from 8:00, from trip 100, with ten stops five minutes apart. */
const line = (every: number, count = 24, extra: number[] = []): ScheduleData => ({
  version: "v", days: [[DAY, [0]], [DAY + 86_400, [1]]], sets: [[0], [1]],
  lines: { "9": { stops: STOPS, runs: [[0, pack(STOPS.map((_, i) => i)), [pack(Array(9).fill(30))],
    pack([...Array.from({ length: count }, (_, i) => i * every), ...extra].sort((a, b) => a - b).flatMap((m, i) => [i ? 1 : 100, (480 + m) * 6, 0, 0]))]] } },
});
const START = DAY + 480 * MIN;
/** Trip 100 + n, `late` minutes behind, as predicted at `now`. */
const trip = (n: number, now: number, { every = 10, late = 0, vehicleId = `v${n}`, skip = "", id = `${100 + n}_M1`, hide = "" } = {}): EncTripUpdate => ({
  trip: { tripId: id, routeId: "9", directionId: 0 }, vehicleId, timestamp: now,
  stops: STOPS.flatMap((stopId, i) => {
    const arrival = START + (n * every + late + i * 5) * MIN;
    return arrival < now || stopId === hide ? [] : [{ stopId, sequence: i + 1, ...(stopId === skip ? { relationship: 1 } : { arrival }) }];
  }),
});
/** 8:52: trips 1 to 5 are out and 6 to 9 are to come. */
const T = START + 52 * MIN;
const schedule = new MuniSchedule(line(10));
const feed = (trips: EncTripUpdate[], now = T) => decodeFeed(encodeFeed(now, { tripUpdates: trips }));
type Change = Parameters<typeof trip>[2];
const service = (now: number, changes: Record<number, Change | null> = {}) =>
  [1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => (changes[n] === null ? [] : [trip(n, now, changes[n])])).filter((t) => t.stops.length);
/** The service as it was predicted at T with trip 104 eight minutes late, in a feed made at `now`. Every vehicle was last heard from at T but those in `heard`. */
const unchanged = (now: number, heard: Record<string, number | undefined> = {}, changes: Record<number, Change | null> = { 4: { late: 8 } }) =>
  feed(service(T, changes).map((t) => ({ ...t, timestamp: t.vehicleId! in heard ? heard[t.vehicleId!] : T })), now);
const see = (trips: EncTripUpdate[], with_ = schedule) => observe(feed(trips), T, with_)!;
const ids = (list: { first: { tripId: string }; second: { tripId: string } }[]) => list.map((x) => `${parseInt(x.first.tripId)} ${parseInt(x.second.tripId)}`);

describe("Muni's schedule by trip", () => {
  it("finds a trip with or without the service's ending, on the day whose times are nearest", () => {
    for (const id of ["104", "104_M1", "104_M77"]) expect(schedule.find("9", id, "c", 3, START + 55 * MIN)!.start).toBe(START + 40 * MIN);
    expect(schedule.find("9", "999", "c", 3, T)).toBeNull();
    expect(schedule.find("9", "x104", "c", 3, T)).toBeNull();
    expect(schedule.find("10", "104", "c", 3, T)).toBeNull();
    expect(schedule.find("constructor", "104", "c", 3, T)).toBeNull();
    // It doesn't run the day after, nor three hours later.
    expect(schedule.find("9", "104", "c", 3, T + 86_400)).toBeNull();
    expect(schedule.find("9", "104", "c", 3, T + 3 * 3600)).toBeNull();
  });

  it("counts a trip after midnight with the day before", () => {
    const night = new MuniSchedule(line(10, 120));
    // Trip 100 + 98 leaves at 24:20.
    expect(night.find("9", "198", "a", 1, DAY + 86_400 + 20 * MIN)!.start).toBe(DAY + 86_400 + 20 * MIN);
  });

  it("finds the trip that a date is for, by the day on which it leaves", () => {
    const night = new MuniSchedule(line(10, 120));
    expect(schedule.on("9", "104_M1", "20261212")!.start).toBe(START + 40 * MIN);
    for (const [name, id, date] of [["9", "104", "20261214"], ["9", "104", ""], ["9", "999", "20261212"], ["9", "", "20261212"], ["10", "104", "20261212"]] as const) expect(schedule.on(name, id, date)).toBeNull();
    // Trip 100 + 98 leaves at 24:20 and runs on both days.
    expect(night.on("9", "198", "20261213")!.start).toBe(DAY + 86_400 + 20 * MIN);
    expect(night.on("9", "198", "20261212")).toBeNull();
  });

  it("knows every trip that Muni predicted one Saturday evening", () => {
    const all = new MuniSchedule(real);
    const trips = decodeFeed(new Uint8Array(readFileSync(new URL("./fixtures/muni_tu.pb", import.meta.url)))).entities.flatMap(({ tripUpdate: t }) => (t?.stopTimeUpdates.length ? [t] : []));
    expect(trips.length).toBeGreaterThan(1000);
    const waiting: number[] = [];
    for (const t of trips) {
      const u = t.stopTimeUpdates[0]!, time = (u.departure ?? u.arrival)!, run = all.find(t.trip.routeId, t.trip.tripId, u.stopId, u.stopSequence, time);
      expect(run, t.trip.tripId).not.toBeNull();
      expect(all.on(t.trip.routeId, t.trip.tripId, t.trip.startDate)?.start, t.trip.tripId).toBe(run!.start);
      if (u.stopSequence === 1) waiting.push(time - at(run!, u.stopId)!);
    }
    // Muni predicts a trip that is an hour off to leave when it is due, so the times line up to the second.
    expect(waiting.filter((s) => s === 0).length).toBeGreaterThan(waiting.length / 2);
  });

  it("is from the same file as the trip planner's timetable", () => {
    expect(real.version).toBe(read<{ version: string }>("../../shared/data/city-timetable.json").version);
  });
});

describe("one feed", () => {
  it("says nothing of a service that runs as it should", () => {
    expect(see(service(T))).toMatchObject({ late: [], bunches: [], gaps: [] });
    // Two minutes either way is usual.
    expect(see(service(T, { 4: { late: 2 }, 5: { late: -1 } }))).toMatchObject({ late: [], bunches: [], gaps: [] });
  });

  it("finds two that run together and the gap ahead of them", () => {
    const { late, bunches, gaps } = see(service(T, { 4: { late: 8 } }));
    expect(bunches).toEqual([{ line: "9", direction: 0, stopId: "b", first: { tripId: "104_M1", vehicleId: "muni:v4" }, second: { tripId: "105_M1", vehicleId: "muni:v5" }, at: START + 53 * MIN, seconds: 120, usual: 600, starts: true, heard: [T, T] }]);
    expect(ids(gaps)).toEqual(["103 104"]);
    expect(gaps[0]).toMatchObject({ seconds: 1080, usual: 600, starts: true });
    expect(late).toMatchObject([{ tripId: "104_M1", seconds: 480, starts: true }]);
  });

  it("finds them when the one behind has overtaken", () => {
    const { bunches } = see(service(T, { 4: { late: 11 } }));
    expect(ids(bunches)).toEqual(["105 104"]);
  });

  it("leaves a gap unsaid when a trip that should be in it isn't reported", () => {
    expect(see(service(T, { 5: null })).gaps).toEqual([]);
    expect(see([...service(T, { 5: null }), { trip: { tripId: "105", routeId: "9", directionId: 0, relationship: 3 }, stops: [] }]).gaps).toMatchObject([{ seconds: 1200 }]);
    // Reported without a time there is no better, unless it says that it skips the stop.
    expect(see(service(T, { 5: { hide: "c" } })).gaps).toEqual([]);
  });

  it("looks for one that isn't reported as far as the predictions reach", () => {
    // 104 comes after 105 was due, and nobody knows where 105 is.
    expect(see(service(T, { 4: { late: 12 }, 5: null })).gaps).toEqual([]);
    // The one behind is so late that the next, due before it, isn't accounted for.
    expect(see(service(T, { 4: null, 5: { late: 12 }, 6: null })).gaps).toEqual([]);
    // 103 was due just before 104, and may be late behind it.
    const cancelled = { trip: { tripId: "105", routeId: "9", directionId: 0, relationship: 3 }, stops: [] };
    expect(see([...service(T, { 5: null }), cancelled]).gaps).toHaveLength(1);
    expect(see([...service(T, { 3: null, 5: null }), cancelled]).gaps).toEqual([]);
  });

  it("takes a cancellation for its own day only", () => {
    const cancelled = (startDate: string) => see([...service(T, { 5: null }), { trip: { tripId: "105", routeId: "9", directionId: 0, startDate, relationship: 3 }, stops: [] }]).gaps.length;
    expect([cancelled("20261212"), cancelled("20261213"), cancelled("")]).toEqual([1, 0, 1]);
  });

  it("doesn't count on a vehicle that hasn't been heard of", () => {
    const old = { ...trip(5, T, { hide: "b" }), timestamp: T - 3000 };
    expect(see([...service(T, { 4: { late: 8 }, 5: null }), old]).bunches).toEqual([]);
    expect(see([...service(T, { 5: null }), { ...trip(5, T), timestamp: T - 3000 }]).gaps).toEqual([]);
  });

  it("doesn't bunch a vehicle with itself", () => {
    expect(see(service(T, { 4: { late: 8, vehicleId: "v5" } })).bunches).toEqual([]);
  });

  it("says which lines it could judge", () => {
    expect([...see(service(T)).judged]).toEqual(["9"]);
    expect(told(follow(nothingObserved(), feed(service(T)), T, schedule), T, 600).judged).toEqual(["9"]);
    expect(told(nothingObserved(), T, 600).judged).toEqual([]);
  });
  it("lists a trip once that is in the feed under both directions", () => {
    const trips = service(T, { 4: { late: 8 } }), twin = trips.map((t) => ({ ...t, trip: { ...t.trip, directionId: 1 } }));
    expect(see([...trips, ...twin])).toEqual(see(trips));
  });
  it("measures a loop by the call it is at", () => {
    const loop = line(10), run = loop.lines["9"]!.runs[0]!;
    // It calls at b again in place of g.
    run[1] = pack([0, 1, 2, 3, 4, 5, 1, 7, 8, 9]);
    const trips = service(T).map((t) => ({ ...t, stops: t.stops.map((s) => ({ ...s, stopId: s.stopId === "g" ? "b" : s.stopId })) }));
    expect(see(trips, new MuniSchedule(loop))).toMatchObject({ late: [], bunches: [], gaps: [] });
  });

  it("leaves vehicles that wait at the end of a line together out of the bunches", () => {
    expect(see(service(T, { 6: { late: 9 } })).bunches).toEqual([]);
  });

  it("says nothing of two that are scheduled as a pair, or of a line that runs every two hours", () => {
    const paired = new MuniSchedule(line(20, 12, [41]));
    const t = (n: number, m: number): EncTripUpdate => ({ ...trip(0, T, { late: m, id: `${100 + n}`, vehicleId: `p${n}` }) });
    // The one in front is two minutes late, so they swap places.
    expect(see([t(1, 20), t(2, 42), t(3, 41), t(4, 60)], paired).bunches).toEqual([]);
    const { bunches, gaps } = see([t(1, 20), t(2, 40), t(3, 41), t(4, 60), t(5, 80)].filter((x) => x.stops.length), paired);
    expect([bunches, gaps]).toEqual([[], []]);
    expect(see([trip(0, T, { every: 120, late: 40 }), trip(1, T, { every: 120 })], new MuniSchedule(line(120, 4)))?.gaps ?? []).toEqual([]);
  });

  it("stays silent when little of the service is in the feed, and after the schedule ends", () => {
    expect(observe(feed([trip(4, T, { late: 8 })]), T, schedule)).toBeNull();
    expect(observe(feed([]), T, schedule)).toBeNull();
    const later = T + 90 * 86_400;
    expect(observe(feed(service(T), later), later, schedule)).toBeNull();
  });
});

describe("feed after feed", () => {
  const run = (steps: [number, Record<number, Change | null>][]) => {
    let state: Observed = nothingObserved();
    for (const [now, changes] of steps) state = follow(JSON.parse(JSON.stringify(state)), feed(service(now, changes), now), now, schedule);
    return state;
  };
  const LATE = { 4: { late: 8 } };

  it("tells only what two different feeds have shown, and since when", () => {
    expect(told(run([[T, LATE]]), T, 600)).toMatchObject({ known: true, late: [], bunches: [], gaps: [] });
    // The same one again is no second opinion.
    expect(told(run([[T, LATE], [T + 10, LATE]]), T + 10, 600).bunches).toEqual([]);
    const got = told(run([[T, LATE], [T + 240, LATE]]), T + 250, 600);
    expect(got).toMatchObject({ generatedAt: T + 250, time: T + 240, expires: T + 840, known: true });
    expect(got.bunches).toMatchObject([{ since: T, seconds: 120 }]);
    expect(got.bunches[0]).not.toHaveProperty("sure");
    expect(got.late).toMatchObject([{ tripId: "104_M1", since: T, at: expect.any(Number) }]);
  });

  it("takes old predictions with a new time on them for the same ones", () => {
    const old = (now: number) => decodeFeed(encodeFeed(now, { tripUpdates: service(T, LATE).map((t) => ({ ...t, timestamp: T })) }));
    const state = follow(follow(nothingObserved(), old(T), T, schedule), old(T + 240), T + 240, schedule);
    expect(told(state, T + 240, 600)).toMatchObject({ time: T, late: [], bunches: [], gaps: [] });
  });

  it("starts again after a silence", () => {
    expect(told(run([[T, LATE], [T + 1000, LATE]]), T + 1000, 600).late).toEqual([]);
  });

  it("holds on until it is clearly over", () => {
    const eased = { 4: { late: 5.5 } }, over = { 4: { late: 3 } };
    expect(run([[T, eased], [T + 240, eased]]).bunches).toEqual([]);
    expect(run([[T, LATE], [T + 240, LATE], [T + 480, eased]]).bunches).toMatchObject([{ sure: true, since: T, seconds: 270 }]);
    expect(run([[T, LATE], [T + 240, LATE], [T + 480, over]])).toMatchObject({ bunches: [], late: [] });
  });

  it("expires", () => {
    const state = run([[T, LATE], [T + 240, LATE]]);
    expect(told(state, T + 839, 600).late).toHaveLength(1);
    expect(told(state, T + 840, 600)).toMatchObject({ known: false, late: [], bunches: [], gaps: [] });
  });

  it("drops everything when the feed breaks, and keeps the day's count", () => {
    const state = run([[T, LATE], [T + 240, LATE]]);
    expect(state.most).toEqual({ late: 1, bunches: 1, gaps: 1 });
    const broken = follow(state, feed([trip(9, T + 480)], T + 480), T + 480, schedule);
    expect(broken).toEqual({ ...nothingObserved(), time: T + 480, heard: state.heard, most: state.most });
    expect(told(broken, T + 480, 600).known).toBe(false);
    expect(follow(state, feed([], T + 86_400), T + 86_400, schedule).most).toEqual({ late: 0, bunches: 0, gaps: 0 });
  });
});

describe("news of some vehicles and not of others", () => {
  const PAIRS = { v3: T, v4: T, v5: T };
  /** What each feed leaves to tell, with the server restarted in between. */
  const after = (steps: [number, Parameters<typeof unchanged>[1], Parameters<typeof unchanged>[2]?][], from: Observed = nothingObserved()) =>
    steps.reduce((state, [now, heard, changes]) => follow(JSON.parse(JSON.stringify(state)) as Observed, unchanged(now, heard, changes), now, schedule), from);
  const all = (time: number) => Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [`v${n}`, time]));
  const brief = (state: Observed, now: number) => {
    const { late, bunches, gaps } = told(state, now, 600);
    return [late, bunches, gaps].map((list) => list.map((x) => [x.time - T, x.expires - T]));
  };
  const NOTHING = [[], [], []];

  it("isn't made surer by news of a vehicle that it isn't about", () => {
    for (const seconds of [59, 60, 240, 599]) expect(brief(after([[T, {}], [T + seconds, { v1: T + seconds }]]), T + seconds)).toEqual(NOTHING);
    // Nor by any number of them.
    expect(brief(after([[T, {}], [T + 240, { v1: T + 240 }], [T + 480, { ...all(T + 480), ...PAIRS }]]), T + 480)).toEqual(NOTHING);
  });

  it("is told once its own vehicles have been heard from again, each a minute later", () => {
    const at = (seconds: number) => brief(after([[T, {}], [T + 240, { v3: T + seconds, v4: T + seconds, v5: T + seconds }]]), T + 240);
    expect(at(59)).toEqual(NOTHING);
    expect(at(60)).toEqual([[[60, 660]], [[60, 660]], [[60, 660]]]);
  });

  it("needs news of both of two", () => {
    // 104 and 105 are bunched, with a gap from 103 to 104.
    expect(brief(after([[T, {}], [T + 240, { v5: T + 240 }]]), T + 240)).toEqual(NOTHING);
    expect(brief(after([[T, {}], [T + 240, { v4: T + 240 }]]), T + 240)).toEqual([[[240, 840]], [], []]);
    expect(brief(after([[T, {}], [T + 240, { v4: T + 240, v5: T + 200 }]]), T + 240)).toEqual([[[240, 840]], [[200, 800]], []]);
    // The one that was behind catches up with the other, which hasn't been heard from since.
    expect(brief(after([[T, { v5: T - 300 }], [T + 240, { v5: T + 240 }]]), T + 240)).toEqual(NOTHING);
  });

  it("is told of one when the other is heard from in a later feed", () => {
    const state = after([[T, {}], [T + 240, { v5: T + 240 }], [T + 480, { v4: T + 480, v5: T + 240 }]]);
    expect(brief(state, T + 480)).toEqual([[[480, 1080]], [[240, 840]], []]);
    expect(told(state, T + 480, 600).bunches[0]!.since).toBe(T);
  });

  it("keeps its time and expiry while only others are heard from", () => {
    const sure = after([[T, {}], [T + 240, all(T + 240)]]);
    const later = after([[T + 480, { ...all(T + 480), v3: T + 240, v4: T + 240, v5: T + 240 }]], sure);
    expect(told(later, T + 480, 600)).toMatchObject({ known: true, time: T + 480, expires: T + 1080 });
    expect(brief(later, T + 839)).toEqual([[[240, 840]], [[240, 840]], [[240, 840]]]);
    expect(brief(later, T + 840)).toEqual(NOTHING);
    // News of one of two doesn't renew what is said of both.
    const one = after([[T + 480, { ...all(T + 480), v3: T + 240, v5: T + 240 }]], sure);
    expect(brief(one, T + 480)).toEqual([[[480, 1080]], [[240, 840]], [[240, 840]]]);
    expect(brief(one, T + 840)).toEqual([[[480, 1080]], [], []]);
  });

  it("learns nothing from the same feed again, or from an older one", () => {
    const first = after([[T, {}]]), sure = after([[T + 240, all(T + 240)]], first);
    expect(after([[T, {}], [T + 240, {}], [T + 480, {}]], first)).toEqual(first);
    expect(after([[T + 240, all(T + 240)], [T + 480, all(T + 240)]], sure)).toEqual(sure);
    expect(after([[T + 100, all(T + 100)]], sure)).toEqual(sure);
  });

  it("doesn't let older news end what newer news has shown, or bring it back", () => {
    const sure = after([[T, {}], [T + 240, all(T + 240)]]), fine = { 4: { late: 0 } };
    // A whole feed of it, under a new time or an old one.
    expect(after([[T + 300, all(T - 60), fine]], sure)).toEqual(sure);
    expect(after([[T + 200, all(T + 240), fine]], sure)).toEqual(sure);
    expect(brief(after([[T + 300, all(T - 60), fine], [T + 480, all(T + 480)]], sure), T + 480)[0]).toEqual([[480, 1080]]);
    // Of one vehicle.
    const old = after([[T + 300, { ...all(T + 300), v3: T + 240, v4: T + 100, v5: T + 240 }, fine]], sure);
    expect(brief(old, T + 300)).toEqual([[[240, 840]], [[240, 840]], [[240, 840]]]);
    expect(after([[T + 840, { ...all(T + 840), v4: T + 100 }, fine]], old).late).toEqual([]);
    expect(old.heard["104_M1"]).toBe(T + 240);
    // Times as new as those we had do end it.
    expect(brief(after([[T + 300, all(T + 240), fine]], sure), T + 300)).toEqual(NOTHING);
    // Of others, or of all but one. They are still out there, so they leave no gap in doubt and the service is known.
    const others = after([[T + 300, { ...all(T + 300), v2: T + 239 }]], sure);
    expect(brief(others, T + 300)).toEqual([[[300, 900]], [[300, 900]], [[300, 900]]]);
    const most = after([[T + 300, { ...all(T + 239), v6: T + 300 }]], sure);
    expect(told(most, T + 300, 600).known).toBe(true);
    expect(brief(most, T + 300)).toEqual([[[240, 840]], [[240, 840]], [[240, 840]]]);
    // What is known of two is out of date once there is news of one and the other can't be judged.
    expect(brief(after([[T + 300, { ...all(T + 300), v4: T + 100 }, fine]], sure), T + 300)).toEqual([[[240, 840]], [], []]);
    // Older news of either of two says nothing of them, neither that they are close nor that they aren't.
    for (const v of ["v4", "v5"]) {
      const shown = (changes?: Record<number, Change | null>) => observe(unchanged(T + 300, { ...all(T + 300), [v]: T + 100 }, changes), T + 300, schedule, sure.heard)!.bunches;
      expect([shown(), shown(fine)], v).toEqual([[], []]);
    }
    const over = after([[T + 480, all(T + 480), fine]], sure);
    expect(brief(after([[T + 500, { ...all(T + 500), v4: T + 100 }], [T + 520, { ...all(T + 520), v4: T + 240 }]], over), T + 520)).toEqual(NOTHING);
  });

  it("starts again when a trip changes vehicles", () => {
    const swapped = (now: number) => feed(service(now, { 4: { late: 8, vehicleId: "v99" } }), now);
    const state = follow(after([[T, {}], [T + 240, all(T + 240)]]), swapped(T + 480), T + 480, schedule);
    expect(brief(state, T + 480)).toEqual(NOTHING);
    expect(told(follow(state, swapped(T + 720), T + 720, schedule), T + 720, 600).late).toMatchObject([{ vehicleId: "muni:v99", since: T + 480 }]);
  });

  it("goes by the vehicle's own time, and by the feed's if that is a little behind", () => {
    const state = after([[T, { v4: T - 100 }], [T + 240, all(T + 240)]]);
    expect(told(state, T + 240, 600).late).toMatchObject([{ since: T - 100, time: T + 240 }]);
    // Once told, any newer news renews it.
    expect(brief(after([[T + 270, all(T + 270)]], state), T + 270)[0]).toEqual([[270, 870]]);
    const ahead = (seconds: number) => brief(after([[T, {}], [T + 240, { ...all(T + 240), v4: T + 240 + seconds }]]), T + 240)[0];
    expect(ahead(30)).toEqual([[240, 840]]);
    expect(ahead(31)).toEqual([]);
  });

  it("remembers when it heard from a trip for 15 minutes", () => {
    const state = after([[T, {}]]);
    expect(state.heard["104_M1"]).toBe(T);
    const later = (seconds: number) => after([[T + seconds, { ...all(T + seconds), v4: T }]], state).heard;
    expect(later(900)).toMatchObject({ "104_M1": T, "105_M1": T + 900 });
    expect(later(901)).not.toHaveProperty("104_M1");
  });

  it("says nothing of a vehicle whose news has no time, or one still to come", () => {
    for (const time of [undefined, T + 5000]) {
      const heard = (now: number) => ({ ...all(now), v4: time });
      expect(brief(after([[T, heard(T)], [T + 240, heard(T + 240)]]), T + 240)).toEqual(NOTHING);
    }
    // With a time on none of them, nothing is known.
    const none = Object.fromEntries(Object.keys(all(T)).map((v) => [v, undefined]));
    expect(told(after([[T, none], [T + 240, none]]), T + 240, 600)).toMatchObject({ known: false, late: [], bunches: [], gaps: [] });
  });

  it("knows nothing once most of the service hasn't been heard from", () => {
    expect(told(after([[T, {}], [T + 599, { v1: T + 599 }]]), T + 599, 600).known).toBe(true);
    expect(told(after([[T, {}], [T + 600, { v1: T + 600 }]]), T + 600, 600).known).toBe(false);
  });

  it("ends when the trip is cancelled or back on time, whoever else is heard from", () => {
    const sure = after([[T, {}], [T + 240, all(T + 240)]]);
    expect(brief(after([[T + 480, all(T + 480), { 4: { late: 1 } }]], sure), T + 480)).toEqual(NOTHING);
    const cancelled = (heard: number) => feed([...service(T, { 4: null }).map((t) => ({ ...t, timestamp: heard })), { trip: { tripId: "104", routeId: "9", directionId: 0, relationship: 3 }, stops: [] }], T + 480);
    // The gap is now between 103 and 105, and has to be seen twice itself. The time on the others can be the old one.
    for (const heard of [T + 480, T + 240]) expect(brief(follow(sure, cancelled(heard), T + 480, schedule), T + 480)).toEqual(NOTHING);
  });

  it("starts again after more than 15 minutes without its vehicle", () => {
    const sure = after([[T, {}], [T + 240, all(T + 240)]]);
    expect(brief(after([[T + 1140, all(T + 1140), { 4: { late: 30 } }]], sure), T + 1140)[0]).toEqual([[1140, 1740]]);
    expect(brief(after([[T + 1141, all(T + 1141), { 4: { late: 30 } }]], sure), T + 1141)[0]).toEqual([]);
  });

  it("counts for the day only what was told", () => {
    const first = after([[T, {}], [T + 240, { v1: T + 240 }]]);
    expect(first.most).toEqual({ late: 0, bunches: 0, gaps: 0 });
    const one = after([[T + 480, { v1: T + 480, v4: T + 480 }]], first);
    expect(one.most).toEqual({ late: 1, bunches: 0, gaps: 0 });
    expect(after([[T + 500, { v1: T + 500, v4: T + 480 }]], one).most).toEqual(one.most);
  });
});

describe("on the server", () => {
  const make = (store = memoryStore(), using: MuniSchedule = schedule, predictions = (now: number) => encodeFeed(now, { tripUpdates: service(now, { 4: { late: 8 } }) })) => {
    let now = T;
    const logs: Record<string, unknown>[] = [], calls: string[] = [];
    const poller = new Poller({
      token: "tok", staticData: read("../../shared/data/static.json"), index: read("../../shared/data/trip-index.json"), store, schedule: using,
      log: (l) => void logs.push(JSON.parse(l)),
      fetch: async (url) => {
        calls.push(url);
        return new Response((url.includes("tripupdates") ? predictions(now)
          : encodeFeed(now, { vehicles: [{ vehicleId: "v4", lat: 37.77, lon: -122.42, timestamp: now, trip: { tripId: "104_M1", routeId: "9", directionId: 0 } }] })).slice());
      },
    });
    return { poller, logs, calls, store, go: (to: number) => void (now = to) };
  };

  it("answers from the predictions that it has anyway, and goes on after a restart", async () => {
    const first = make();
    expect(await first.poller.muniSpacing(T)).toMatchObject({ known: true, bunches: [] });
    const { poller, calls, go } = make(first.store);
    go(T + 240);
    const response = await handleApi(new Request("https://x/api/muni-spacing"), { muniSpacing: () => poller.muniSpacing(T + 240), staticJson: "{}", log: () => {} } as never);
    expect(await response!.json()).toMatchObject({ known: true, time: T + 240, bunches: [{ since: T }], gaps: [{ since: T }], late: [{ tripId: "104_M1" }] });
    expect(calls.filter((c) => c.includes("tripupdates"))).toHaveLength(1);
    expect((await poller.health(T + 241)).spacing).toEqual({ time: T + 240, known: true, most: { late: 1, bunches: 1, gaps: 1 } });
  });

  it("keeps old predictions as old as they are through a restart", async () => {
    const at = (fresh: string[]) => (now: number) => encodeFeed(now, { tripUpdates: service(T, { 4: { late: 8 } }).map((t) => ({ ...t, timestamp: fresh.includes(t.vehicleId!) ? now : T })) });
    for (const [fresh, late, bunches] of [[["v1"], [], []], [["v1", "v4"], [T + 840], []], [["v1", "v4", "v5"], [T + 840], [T + 840]]] as const) {
      const first = make(undefined, undefined, at([...fresh]));
      await first.poller.muniSpacing(T);
      const second = make(first.store, undefined, at([...fresh]));
      second.go(T + 240);
      const got = await second.poller.muniSpacing(T + 240), again = await make(first.store).poller.muniSpacing(T + 300);
      for (const answer of [got, again]) expect([answer.late.map((x) => x.expires), answer.bunches.map((x) => x.expires), answer.gaps]).toEqual([late, bunches, []]);
      expect(second.calls.filter((c) => c.includes("tripupdates"))).toHaveLength(1);
    }
  });

  it("starts over with what an earlier version stored", async () => {
    const first = make();
    await first.poller.muniSpacing(T);
    const state = first.store.peek()!;
    for (const list of [state.spacing.late, state.spacing.bunches, state.spacing.gaps]) for (const x of list) Object.assign(x, { sure: true, heard: undefined });
    Object.assign(state.spacing, { heard: undefined });
    await first.store.save(state);
    const { poller, go, logs } = make(first.store);
    expect(await poller.muniSpacing(T + 10)).toMatchObject({ known: true, late: [], bunches: [], gaps: [] });
    go(T + 240);
    expect(await poller.muniSpacing(T + 240)).toMatchObject({ known: true, late: [], bunches: [], gaps: [] });
    go(T + 480);
    expect((await poller.muniSpacing(T + 480)).late).toMatchObject([{ since: T + 240 }]);
    expect(logs.filter((l) => l.event === "muni_spacing_error")).toEqual([]);
  });

  it("puts the day's highest counts on the daily line, and nothing older", async () => {
    const { poller, go } = make(), lines: Record<string, unknown>[] = [];
    await poller.muniSpacing(T);
    go(T + 240);
    await poller.muniSpacing(T + 240);
    const daily = (now: number) => dailyLine(now, () => poller.health(now), (l) => void lines.push(JSON.parse(l)));
    const next = Math.ceil((T + 240 - 16 * 3600) / 86_400) * 86_400 + 16 * 3600 + 17 * MIN;
    await daily(next);
    await daily(next + 86_400);
    expect(lines[0]).toMatchObject({ event: "feeds.daily", muni_spacing: { late: 1, bunches: 1, gaps: 1 } });
    expect(lines[1]).not.toHaveProperty("muni_spacing");
  });

  it("never stops the map", async () => {
    const broken = new MuniSchedule(line(10));
    broken.names = () => { throw new TypeError("x"); };
    const { poller, logs } = make(undefined, broken);
    expect(await poller.muniSpacing(T)).toMatchObject({ known: false, bunches: [] });
    expect((await poller.health(T)).feeds.muniTrips).toMatchObject({ status: "ok", lastTry: "ok" });
    expect(logs).toContainEqual({ event: "muni_spacing_error", error: "TypeError" });
    const failed = await handleApi(new Request("https://x/api/muni-spacing"), { muniSpacing: async () => { throw new Error("down"); }, staticJson: "{}", log: () => {} } as never);
    expect(failed!.status).toBe(503);
  });
});
