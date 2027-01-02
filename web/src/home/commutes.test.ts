import { describe, expect, it } from "vitest";
import type { CommuteNow, Leg } from "@tms/shared/city-planner";
import { linesOf, timesOf } from "./commutes";

// 9:41 AM in San Francisco.
const now = Date.parse("2027-01-04T09:41:00-08:00") / 1000;
type Going = Extract<CommuteNow, { state: "trip" }>;
const ride = (line: string, over: Partial<Leg> = {}) => ({ kind: "ride", line, startAt: now + 240, ...over }) as Leg;
const walk = { kind: "walk", line: "" } as Leg;
const going = (legs: Leg[], over: Partial<Going> = {}) =>
  ({ state: "trip", trip: { legs }, arriveAt: now + 36 * 60, confidence: { leave: "live", arrive: "live" }, updated: now - 16, ...over }) as Going;

describe("a saved commute on Home", () => {
  it("names the lines, or the walk", () => {
    expect(linesOf(going([walk, ride("22"), walk, ride("Yellow"), walk]).trip)).toBe("22 → Yellow");
    expect(linesOf(going([walk]).trip)).toBe("Walk");
  });

  it("says when to board and arrive, each no surer than it is", () => {
    expect(timesOf(going([walk, ride("22")]), now)).toBe("Board 9:45 · Arrive 10:17 · 16s ago");
    expect(timesOf(going([ride("22")], { confidence: { leave: "live", arrive: "estimated" }, updated: now - 130 }), now)).toBe("Board 9:45 · Arrive ~10:17 · 2 min ago");
    expect(timesOf(going([ride("Yellow")], { confidence: { leave: "estimated", arrive: "guess" } }), now)).toBe("Board ~9:45 · Arrive ~10:17 · 16s ago");
    expect(timesOf(going([ride("7", { scheduled: true })], { confidence: { leave: "estimated", arrive: "estimated" }, updated: undefined }), now)).toBe("Board 9:45 scheduled · Arrive ~10:17");
    expect(timesOf(going([walk], { confidence: undefined, updated: undefined }), now)).toBe("Arrive 10:17");
  });

  it("never gives a boarding time for a vehicle that nobody sees, or one that has gone", () => {
    expect(timesOf(going([ride("N")], { confidence: { leave: "guess", arrive: "guess" } }), now)).toBe("No vehicle in sight yet · Arrive ~10:17");
    expect(timesOf(going([ride("22")]), now + 241)).toBeUndefined();
  });
});
