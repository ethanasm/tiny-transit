import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { commuteEnd, commuteNow, type CommuteNow, locate, routeKey, search, setBuses, setTimetable, type Vehicle } from "./city-planner";
import { network, point, project, unproject } from "./city-places";
import { type Commute, leaveAfter } from "./commutes";

const now = 1000;
const here = locate(37.7675, -122.431)!;
const ferry = search("Ferry Building")[0]!;
const train = (id: string, x: number, y: number, time = now): Vehicle => ({ id, line: "M", x, y, angle: 58, time });
const first = train("first", 665.21, 609.74), second = train("second", 589.38, 650.29);
const work: Commute = { id: "a", name: "Work", from: "here", to: commuteEnd(ferry) as Exclude<Commute["from"], "here">, avoid: [] };
type Going = Extract<CommuteNow, { state: "trip" }>;
const going = (c: CommuteNow) => {
  expect(c.state).toBe("trip");
  return c as Going;
};
const vehicle = (w?: { trip: Going["trip"] }) => w?.trip.legs.find(l => l.kind === "ride")?.vehicleId;

const json = (path: string) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));
const demo = json("web/public/demo/sf.json"), morning: number = demo.recordedAt;
const fleet: Vehicle[] = demo.frames[0].changed.concat(demo.frames[0].upcoming);
const known = { muni: true, bart: true };
const names = ["Powell", "Church", "Glen Park", "Balboa Park", "22nd Street", "Ferry Building", "Chase Center", "Golden Gate Park", "Pier 39", "West Portal"];
const vista = { ...locate(37.759, -122.453)!, name: "Cole Valley" };
// Its first bus is one from the timetable.
const cliffs = { ...locate(37.7802, -122.5116)!, name: "Lands End" };
const pairs: Commute[] = names.flatMap(a => names.filter(b => b !== a).map(b => ({
  id: "a", name: b, from: commuteEnd(search(a)[0]!), to: commuteEnd(search(b)[0]!) as Exclude<Commute["from"], "here">, avoid: [],
}))).concat({ id: "a", name: "Caltrain", from: commuteEnd(vista), to: commuteEnd(search("22nd Street")[0]!) as Exclude<Commute["from"], "here">, avoid: [] },
  { id: "a", name: "Balboa Park", from: commuteEnd(cliffs), to: commuteEnd(search("Balboa Park")[0]!) as Exclude<Commute["from"], "here">, avoid: [] });
const ridden = (trip: Going["trip"]) => trip.legs.filter(l => l.kind === "ride");

describe.each([false, true])("commutes across a recorded morning, with buses: %s", buses => {
  let all: Going[];
  beforeAll(() => {
    setBuses(json("web/public/sf/bus.json").routes);
    setTimetable(json("shared/data/city-timetable.json"));
    all = pairs.map(c => commuteNow(c, null, fleet, morning, { known, buses })).filter((c): c is Going => c.state === "trip");
  });

  it("is no surer of when it arrives than of any ride on the way", () => {
    const changes = all.filter(c => ridden(c.trip).length > 1);
    expect(changes.length).toBeGreaterThan(5);
    for (const c of all) {
      const arrive = c.confidence?.arrive;
      if (ridden(c.trip).some(r => !r.vehicleId && !r.scheduled)) expect(arrive).toBe("guess");
      else if (ridden(c.trip).some(r => !r.predicted || r.mode === "bart")) expect(arrive).toBe("estimated");
    }
    expect(changes.some(c => c.confidence!.leave === "live" && c.confidence!.arrive !== "live")).toBe(true);
  });

  it("offers a next option on another vehicle that leaves later", () => {
    const answers = all.filter(c => c.next && c.leaveAt !== undefined);
    expect(answers.length).toBeGreaterThan(20);
    for (const { trip, leaveAt, next } of answers) {
      expect(next!.leaveAt! - leaveAt!).toBeGreaterThanOrEqual(60);
      const own = ridden(trip)[0]!.vehicleId;
      if (own) expect(ridden(next!.trip)[0]!.vehicleId).not.toBe(own);
      next!.trip.legs.forEach((l, i, legs) => i && expect(l.startAt).toBeGreaterThanOrEqual(legs[i - 1]!.endAt! - 1));
    }
  });

  it("puts a way without a change first for a rider who prefers one, and leaves no sooner than they say", () => {
    const changed = all.filter(c => ridden(c.trip).length > 1), after = 9 * 60 + 30, earliest = leaveAfter({ after }, morning)!;
    const direct = changed.map(c => commuteNow({ ...c.commute, direct: true }, null, fleet, morning, { known, buses })).map(going);
    expect(direct.some(c => ridden(c.trip).length === 1)).toBe(true);
    if (!buses) return;
    const later = all.slice(0, 20).map(c => commuteNow({ ...c.commute, after }, null, fleet, morning, { known, buses })).filter((c): c is Going => c.state === "trip");
    expect(later.length).toBeGreaterThan(10);
    for (const c of later) expect(c.leaveAt ?? c.trip.legs[0]!.startAt ?? earliest).toBeGreaterThanOrEqual(earliest);
  });

  it("offers a later vehicle whose change isn't in sight, but not where BART would list it", () => {
    const unseen = all.flatMap(c => c.next ? [c.next] : []).filter(n => n.confidence!.arrive === "guess");
    expect(unseen.length).toBeGreaterThan(0);
    for (const c of all) {
      // Ways of `trips` own know about BART. Only the later vehicles of the same way are in question.
      const way = c.next && ridden(c.next.trip);
      if (way && routeKey(c.next!.trip) === routeKey(c.trip)) expect(way.some(l => l.mode === "bart" && !l.vehicleId)).toBe(false);
    }
  });

  it("keeps every time through an outage, timetable buses included", () => {
    const soon = morning + 20, held = all.filter(c => (c.leaveAt ?? 0) >= soon);
    expect(held.length).toBeGreaterThan(20);
    if (buses) expect(held.some(c => ridden(c.trip)[0]!.scheduled)).toBe(true);
    for (const c of held) {
      const now = going(commuteNow(c.commute, null, [], soon, { known, buses, down: true, before: c }));
      expect([now.leaveAt, now.arriveAt, now.next?.leaveAt, now.next?.arriveAt, now.updated])
        .toEqual([c.leaveAt, c.arriveAt, c.next?.leaveAt, c.next?.arriveAt, c.updated]);
      expect(now.trip.minutes).toBe(Math.round((c.arriveAt - soon) / 60));
      expect([now.confidence!.leave, now.confidence!.arrive]).not.toContain("live");
    }
  });
});

describe("a commute's ends", () => {
  it("come back to the same point of the map, wherever they are in the city", () => {
    let worst = 0;
    for (const p of network.points.map(point)) {
      const { lat, lon } = unproject(p), back = project(lat, lon);
      worst = Math.max(worst, Math.hypot(back.x - p.x, back.y - p.y));
    }
    expect(worst).toBeLessThan(0.01);
    const { lat, lon } = unproject(ferry);
    expect(Math.hypot((lat - 37.7955) * 111_000, (lon + 122.3937) * 87_800)).toBeLessThan(5);
  });

  it("keep the rider's place as a word, and a station without the services shown that day", () => {
    expect(commuteEnd(here)).toBe("here");
    expect(commuteEnd(search("Powell")[0]!)).toMatchObject({ name: "Powell", detail: "Station" });
  });
});

describe("a commute now", () => {
  it("says what to take, when to leave and what comes after it", () => {
    const c = going(commuteNow(work, here, [first, second], now));
    expect(vehicle(c)).toBe("first");
    const [walk, ride] = c.trip.legs;
    expect(c.leaveAt).toBe(walk!.startAt);
    expect(c.leaveAt).toBe(Math.max(now, ride!.startAt! - (walk!.minutes + (ride!.platform ?? 0)) * 60));
    expect(c).toMatchObject({ confidence: { leave: "estimated", arrive: "estimated" }, updated: now });
    expect(vehicle(c.next)).toBe("second");
    expect(c.next!.leaveAt).toBeGreaterThan(c.leaveAt!);
    expect(c.next!.arriveAt).toBeGreaterThan(c.arriveAt);
    // All of it, ready to start.
    expect(c.next!.trip.legs.at(-1)!.endAt).toBe(c.next!.arriveAt);
  });

  it("plans from a chosen station with no location, both ways", () => {
    const castro = commuteEnd(search("Castro")[0]!) as Exclude<Commute["from"], "here">;
    const c = going(commuteNow({ ...work, from: castro }, null, [first, second], now));
    expect(vehicle(c)).toBe("first");
    expect(commuteNow({ ...work, from: work.to, to: castro }, null, [first, second], now).state).toBe("trip");
  });

  it("goes by the services that the rider left out", () => {
    const c = going(commuteNow({ ...work, avoid: ["metro"] }, here, [first, second], now));
    expect(c.trip.legs.some(l => l.mode === "metro")).toBe(false);
  });

  it("keeps a short walk first for a rider who prefers no transfers", () => {
    const near: Commute = { ...work, from: commuteEnd(search("Embarcadero")[0]!) };
    for (const direct of [undefined, true as const]) {
      expect(going(commuteNow({ ...near, direct }, null, [first, second], now)).trip.legs.every(l => l.kind === "walk")).toBe(true);
    }
  });

  it("asks for a place, or says that the rider is there", () => {
    expect(commuteNow(work, null, [first], now)).toEqual({ state: "locate" });
    expect(commuteNow(work, { ...ferry, name: "My location" }, [first], now)).toEqual({ state: "there" });
  });

  it("never takes two saved places for one, however close a slope draws them", () => {
    const [a, b] = [{ name: "A", detail: "", lat: 37.76, lon: -122.44 }, { name: "B", detail: "", lat: 37.76, lon: -122.44 + 41 / 87_800 }];
    for (let lat = 37.75; lat < 37.765; lat += 0.001) {
      const near: Commute = { ...work, from: { ...a!, lat }, to: { ...b!, lat: lat + 0.0002 } };
      expect(commuteNow(near, null, [], now).state).not.toBe("there");
    }
  });

  it("calls a vehicle nobody can see a guess, with no time to leave", () => {
    const c = going(commuteNow(work, here, [], now));
    expect(c.confidence).toEqual({ leave: "guess", arrive: "guess" });
    expect(c.leaveAt).toBeUndefined();
    expect(c.updated).toBeUndefined();
  });

  it("stands while the reports are gone, for as long as its train can be caught", () => {
    const before = going(commuteNow(work, here, [first, second], now));
    const soon = going(commuteNow(work, here, [first, second], now + 30, { down: true, before }));
    expect(vehicle(soon)).toBe("first");
    expect(soon).toMatchObject({ confidence: { leave: "estimated" }, updated: now, arriveAt: before.arriveAt });
    // Too late to walk to the first, so the one after it takes its place.
    const missed = before.leaveAt! + 1;
    const then = going(commuteNow(work, here, [first, second], missed, { down: true, before: soon }));
    expect(vehicle(then)).toBe("second");
    // Another day there is nothing of it left.
    const tomorrow = going(commuteNow(work, here, [first, second], now + 86_400, { down: true, before: then }));
    expect(vehicle(tomorrow)).toBe("");
    // Losing the phone's place, as in a station, doesn't lose it.
    expect(vehicle(going(commuteNow(work, null, [], now + 30, { down: true, before })))).toBe("first");
    // It is gone once the commute is another one.
    const edited = { ...work, avoid: ["bart"] };
    expect(going(commuteNow(edited, here, [], now + 30, { down: true, before })).confidence!.leave).toBe("guess");
  });

  it("is as old as the report of the train it takes, not the newest of any", () => {
    const bus = { ...first, id: "other", line: "5", time: now };
    expect(going(commuteNow(work, here, [{ ...second, time: now - 60 }, bus], now)).updated).toBe(now - 60);
  });

  it("measures the walk again while the reports are gone", () => {
    const before = going(commuteNow(work, here, [first, second], now)), church = search("Church")[0]!;
    const closer = { ...here, x: (here.x + church.x) / 2, y: (here.y + church.y) / 2 };
    const c = going(commuteNow(work, closer, [], now + 30, { down: true, before }));
    expect(c.leaveAt).toBeGreaterThan(before.leaveAt!);
    expect(c.arriveAt).toBe(before.arriveAt);
  });

  it("calls only Muni's own predictions live, and only while reports come in", () => {
    const stops = { Castro: now + 400, Church: now + 500, "Van Ness": now + 620, "Civic Center": now + 700, Powell: now + 800, Montgomery: now + 900, Embarcadero: now + 1000 };
    const predicted = { ...first, direction: 1, destination: "Embarcadero", stops };
    const c = going(commuteNow(work, here, [predicted], now));
    expect(c).toMatchObject({ confidence: { leave: "live", arrive: "live" } });
    expect(going(commuteNow(work, here, [predicted], now, { down: true })).confidence).toEqual({ leave: "estimated", arrive: "estimated" });
  });
});
