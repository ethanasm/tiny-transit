import type { Leg, Trip } from "@tms/shared/city-planner";
import { describe, expect, it, vi } from "vitest";
import { choice, itinerary, kindOf, legDetails, transferDetails, transferOf, transferTitle } from "./itinerary";

vi.mock("./map", () => ({ badgeOf: (line: string) => ({ text: line, bg: "#000", fg: "#fff" }) }));

/** 9:45 AM in San Francisco, on a winter day. */
const T = Date.UTC(2027, 0, 5, 17, 45) / 1000;
const ride = (line: string, mode: string, from: string, to: string, start: number, end: number, more: Partial<Leg> = {}): Leg => ({
  kind: "ride", from, to, path: [], minutes: (end - start) / 60, metres: 900, line, mode, destination: `${line} end`, stops: 3, wait: 0,
  vehicleId: line, predicted: true, startAt: T + start, endAt: T + end, ...more,
});
const walk = (to: string, start: number, metres: number): Leg => ({ kind: "walk", from: "", to, path: [], minutes: Math.ceil(metres / 78), metres, line: "", mode: "", destination: "", stops: 0, wait: 0, vehicleId: "", startAt: T + start, endAt: T + start + metres / 78 * 60 });
const trip = (...legs: Leg[]): Trip => ({ legs, minutes: 30, walking: 0, live: true });
const bus = (more?: Partial<Leg>) => ride("22", "bus", "Fillmore & Haight", "16th St Mission", 0, 780, more);
/** The approved example: in at 9:58, two minutes on foot, and out at 10:09. */
const train = (more: Partial<Leg> = {}) => ride("Yellow", "bart", "16th St Mission", "Embarcadero", 1440, 1920, { margin: 360, ...more });

describe("the change", () => {
  it("has the planner's own time to spare, and what it allows for", () => {
    const change = transferOf(trip(bus(), walk("16th St Mission", 780, 156), train()))!;
    expect(change).toMatchObject({ is: "safe", spare: 360, allow: 300, walk: 120 });
    expect(transferTitle(change)).toBe("6 min to spare");
    expect(transferDetails(change).body).toContain("2 min walk<br>3 min to reach the platform");
  });
  it("is tight under two minutes, and never rounds up", () => {
    const title = (margin: number) => transferTitle(transferOf(trip(bus(), train({ margin })))!);
    expect([120, 119, 59, -1].map(title)).toEqual(["2 min to spare", "Tight · 1 min to spare", "Tight · under 1 min to spare", "Tight · no time to spare"]);
  });
  it("works out a change between trains, which the planner gives no time for", () => {
    const n = ride("N", "metro", "Church", "Civic Center", 0, 600), y = ride("Yellow", "bart", "Civic Center", "Embarcadero", 900, 1200);
    expect(transferOf(trip(n, walk("Civic Center", 600, 78), y))).toMatchObject({ is: "safe", spare: 120, allow: 180 });
  });
  it("can't be confirmed without both vehicles' own times", () => {
    const text = (a: Leg, b: Leg) => itinerary(trip(a, b), T).replace(/<[^>]+>/g, " ");
    expect(text(bus(), train({ vehicleId: "", predicted: false }))).toMatch(/Connection unconfirmed.*No live time for the Yellow Line yet/s);
    expect(text(bus({ vehicleId: "", predicted: false, scheduled: true }), train())).toMatch(/Connection unconfirmed.*About 6 min to spare, by the timetable/s);
    expect(text(bus({ predicted: false }), train())).toMatch(/Connection unconfirmed.*by estimated times/s);
  });
});

it("tells live times, estimates, the timetable and guesses apart", () => {
  expect([bus(), train(), bus({ vehicleId: "", scheduled: true }), bus({ vehicleId: "", predicted: false })].map(kindOf)).toEqual(["live", "estimated", "scheduled", "guess"]);
  expect(legDetails(bus({ vehicleId: "", scheduled: true })).body).toContain("from the timetable");
  expect(itinerary(trip(bus({ vehicleId: "", scheduled: true })), T)).toContain("Scheduled arrival");
});

it("marks each later vehicle by what its own time is", () => {
  const next = (at: number, more: object) => ({ line: "22", vehicleId: "b", startAt: T + at, endAt: T + at + 60, predicted: true, ...more }) as NonNullable<Leg["later"]>[number];
  expect(legDetails(bus({ later: [next(600, {}), next(1200, { predicted: false }), next(1800, { predicted: false, vehicleId: "" })] })).body)
    .toContain("After that: 9:55 AM, ~10:05 AM, 10:15 AM scheduled");
  expect(choice(trip(train()))).toContain("~10:09 – 10:17 AM");
  expect(choice(trip(bus()))).not.toContain("~");
});

it("sums a way up, and says when to set off", () => {
  const first = walk("Fillmore & Haight", -240, 312), text = (t: Trip) => choice(t).replace(/<[^>]+>/g, "|");
  expect(text(trip(first, bus(), walk("Mission", 780, 300)))).toMatch(/9:41 – 10:01 AM.*22 · No transfers.*Includes an 8 min walk/);
  expect(text(trip(walk("there", 0, 780)))).toMatch(/On foot all the way.*10 minutes/);
  expect(itinerary(trip(first, bus()), T - 600)).toContain("Leave 9:41");
  expect(itinerary(trip(first, bus()), T - 240)).toContain("Leave now");
});

it("leaves the agencies' words as text", () => {
  const bad = bus({ destination: "<img>", to: "<b>", from: "<i>" });
  expect(itinerary(trip(bad, train()), T) + choice(trip(bad, train())) + legDetails(bad).body + transferDetails(transferOf(trip(bad, train()))!).body).not.toMatch(/<img>|<b><b>|<i>&?[^<]/);
});
