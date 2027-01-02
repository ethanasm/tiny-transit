import { ridersClock } from "./times";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Choice, addDays, choiceOf, clock, dayName, problem, whenOf } from "./when";

/** 9:40 AM on a Tuesday in San Francisco. */
const T = Date.UTC(2027, 0, 5, 17, 40) / 1000;
const leave = (day: string, minute: number): Choice => ({ mode: "leave", day, minute });
afterEach(() => void vi.restoreAllMocks());

describe("a chosen time", () => {
  it("is San Francisco's to the second, in winter and in summer", () => {
    expect(whenOf(leave("2027-01-06", 8 * 60 + 17), T)).toEqual({ mode: "leave", at: Date.UTC(2027, 0, 6, 16, 17) / 1000 });
    expect(whenOf({ ...leave("2027-07-06", 17 * 60 + 43), mode: "arrive" }, T)).toEqual({ mode: "arrive", at: Date.UTC(2027, 6, 7, 0, 43) / 1000 });
    expect(whenOf({ ...leave("2027-01-06", 0), mode: "now" }, T)).toBeUndefined();
  });
  it("can't be one that the clocks skip or show twice", () => {
    expect(problem(leave("2027-03-14", 150), T)).toContain("skip");
    expect(problem(leave("2027-11-07", 90), T)).toContain("twice");
    expect([problem(leave("2027-03-14", 119), T), problem(leave("2027-03-14", 180), T), problem(leave("2027-11-07", 120), T)]).toEqual(["", "", ""]);
  });
  it("can't have passed, and needs a day", () => {
    expect(problem(leave("2027-01-05", 9 * 60 + 39), T)).toContain("passed");
    expect(problem(leave("2027-01-05", 9 * 60 + 40), T)).toBe("");
    for (const day of ["", "2027-13-40", "27-1-5"]) expect(problem(leave(day, 600), T)).toBe("Choose a date.");
  });
  it("starts at the next quarter of an hour that is some way off, on the day that it falls", () => {
    expect(choiceOf(undefined, T)).toEqual({ mode: "now", day: "2027-01-05", minute: 10 * 60 });
    expect(choiceOf(undefined, Date.UTC(2027, 0, 6, 7, 50) / 1000)).toEqual({ mode: "now", day: "2027-01-06", minute: 15 });
    expect(choiceOf({ mode: "arrive", at: T }, 0)).toEqual({ mode: "arrive", day: "2027-01-05", minute: 580 });
  });
  it("names days from San Francisco's today", () => {
    const late = Date.UTC(2027, 0, 6, 7, 50) / 1000;
    expect(["2027-01-05", "2027-01-06", "2027-01-13", "2028-01-13"].map((d) => dayName(d, late))).toEqual(["Today", "Tomorrow", "Wed, Jan 13", "Thu, Jan 13, 2028"]);
    expect([addDays("2027-12-31", 1), addDays("9999-12-31", 1)]).toEqual(["2028-01-01", "9999-12-31"]);
  });
  it("reads each minute of the day back from the rider's own clock", () => {
    const { resolvedOptions } = Intl.DateTimeFormat.prototype;
    ridersClock(true);
    for (const hour12 of [true, false]) {
      vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (this: Intl.DateTimeFormat) { return { ...resolvedOptions.call(this), hour12 }; });
      for (let m = 0; m < 1440; m++) {
        const { hour, minute, half } = clock.of(m);
        expect(half === undefined).toBe(!hour12);
        expect(clock.hours().map(([v]) => v)).toContain(hour);
        expect(clock.at(hour, minute, half)).toBe(m);
      }
      vi.restoreAllMocks();
    }
    ridersClock(false);
  });
});

it("has words for a day that there isn't, and stays on it", () => {
  for (const day of ["", "20275-01-13", "2027-13-40"]) {
    expect(dayName(day, 1799000000)).toBe("Choose a date");
    expect(addDays(day, 1)).toBe(day);
    expect(problem({ mode: "leave", day, minute: 500 }, 1799000000)).toBe("Choose a date.");
  }
});
