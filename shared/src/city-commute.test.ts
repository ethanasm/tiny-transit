import { describe, expect, it } from "vitest";
import { commuteEnd, commuteNow, type CommuteNow, locate, search, type Vehicle } from "./city-planner";
import { network, point, project, unproject } from "./city-places";
import type { Commute } from "./commutes";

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
    expect(c).toMatchObject({ confidence: "estimated", updated: now });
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

  it("asks for a place, or says that the rider is there", () => {
    expect(commuteNow(work, null, [first], now)).toEqual({ state: "locate" });
    expect(commuteNow(work, { ...ferry, name: "My location" }, [first], now)).toEqual({ state: "there" });
  });

  it("calls a vehicle nobody can see a guess, with no time to leave", () => {
    const c = going(commuteNow(work, here, [], now));
    expect(c.confidence).toBe("guess");
    expect(c.leaveAt).toBeUndefined();
    expect(c.updated).toBeUndefined();
  });

  it("stands while the reports are gone, for as long as its train can be caught", () => {
    const before = going(commuteNow(work, here, [first, second], now));
    const soon = going(commuteNow(work, here, [first, second], now + 30, { down: true, before }));
    expect(vehicle(soon)).toBe("first");
    expect(soon).toMatchObject({ confidence: "estimated", updated: now, arriveAt: before.arriveAt });
    // Too late to walk to the first, so the one after it takes its place.
    const missed = before.leaveAt! + 1;
    const then = going(commuteNow(work, here, [first, second], missed, { down: true, before: soon }));
    expect(vehicle(then)).toBe("second");
    // Another day there is nothing of it left.
    const tomorrow = going(commuteNow(work, here, [first, second], now + 86_400, { down: true, before: then }));
    expect(vehicle(tomorrow)).toBe("");
    // Nor once the commute is another one.
    const edited = { ...work, avoid: ["bart"] };
    expect(going(commuteNow(edited, here, [], now + 30, { down: true, before })).confidence).toBe("guess");
  });

  it("calls only Muni's own predictions live, and only while reports come in", () => {
    const stops = { Castro: now + 400, Church: now + 500, "Van Ness": now + 620, "Civic Center": now + 700, Powell: now + 800, Montgomery: now + 900, Embarcadero: now + 1000 };
    const predicted = { ...first, direction: 1, destination: "Embarcadero", stops };
    const c = going(commuteNow(work, here, [predicted], now));
    expect(c).toMatchObject({ confidence: "live" });
    expect(going(commuteNow(work, here, [predicted], now, { down: true })).confidence).toBe("estimated");
  });
});
