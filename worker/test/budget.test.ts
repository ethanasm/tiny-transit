import { describe, expect, it } from "vitest";
import { type FetchState, nextFetches } from "../src/budget";

const T = 1_797_128_000;
const at = (ago: Partial<Record<keyof FetchState, number>>): FetchState => ({
  muniPositions: ago.muniPositions === undefined ? T : T - ago.muniPositions,
  muniTrips: ago.muniTrips === undefined ? T : T - ago.muniTrips,
  bart: ago.bart === undefined ? T : T - ago.bart,
});

describe("nextFetches", () => {
  it("fetches everything the first time", () => {
    expect(nextFetches({ muniPositions: null, muniTrips: null, bart: null }, T)).toEqual({
      muniPositions: true,
      muniTrips: true,
      bart: true,
    });
  });

  it("fetches Muni positions every 90 s", () => {
    expect(nextFetches(at({ muniPositions: 89 }), T).muniPositions).toBe(false);
    expect(nextFetches(at({ muniPositions: 90 }), T).muniPositions).toBe(true);
  });

  it("fetches Muni trip updates every 240 s", () => {
    expect(nextFetches(at({ muniTrips: 239 }), T).muniTrips).toBe(false);
    expect(nextFetches(at({ muniTrips: 240 }), T).muniTrips).toBe(true);
  });

  it("fetches BART every 20 s", () => {
    expect(nextFetches(at({ bart: 19 }), T).bart).toBe(false);
    expect(nextFetches(at({ bart: 20 }), T).bart).toBe(true);
  });

  it("spends at most 55 requests to 511 in an hour of a request every second", () => {
    const state: FetchState = { muniPositions: null, muniTrips: null, bart: null };
    let spent = 0;
    for (let now = T; now < T + 3600; now++) {
      const due = nextFetches(state, now);
      if (due.muniPositions) ((state.muniPositions = now), spent++);
      if (due.muniTrips) ((state.muniTrips = now), spent++);
      if (due.bart) state.bart = now;
    }
    expect(spent).toBeLessThanOrEqual(55);
  });
});
