import { describe, expect, it } from "vitest";
import { initialState } from "../src/poller";
import { callsInHour, type RequestFeed, type Scope, type FetchState, nextFetches, reserve } from "../src/budget";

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

describe("shared 511 budget", () => {
  it("polls regional positions only on city requests and reserves 511 calls across both views", () => {
    const state = initialState();
    const calls: number[] = [];
    const fetch = (scope: Scope, now: number) => {
      const feeds = reserve(state.attempts, state.positionBudget, now, scope);
      for (const feed of feeds) if (feed !== "bart") calls.push(now);
      return feeds;
    };
    for (let t = T; t < T + 3600; t++) {
      fetch("city", t);
      fetch("corridor", t);
    }
    expect(calls).toHaveLength(59);
    for (let t = T + 3600; t < T + 10800; t++) {
      const feeds = fetch("corridor", t);
      if (feeds.includes("regional")) throw new Error("corridor polled regional positions");
      if (t % 189 === 0) fetch("city", t);
    }
    for (let i = 60; i < calls.length; i++) expect(calls[i]! - calls[i - 60]!).toBeGreaterThanOrEqual(3600);
  });

  it("keeps All SF alone, with its trip updates, inside 511's 60 requests an hour", () => {
    const state = initialState();
    const calls: number[] = [];
    for (let t = T; t < T + 10800; t++) {
      for (const feed of reserve(state.attempts, state.positionBudget, t, "city")) if (feed !== "bart") calls.push(t);
    }
    expect(calls.filter((t) => t < T + 3600).length).toBeLessThanOrEqual(60);
    for (let i = 60; i < calls.length; i++) expect(calls[i]! - calls[i - 60]!).toBeGreaterThanOrEqual(3600);
  });

  it("allows for Muni usage from a pre-city persisted row", () => {
    const state = initialState();
    state.attempts.muniPositions = T - 1;
    expect(reserve(state.attempts, state.positionBudget, T, "city")).toContain("regional");
    expect(state.positionBudget.requests).toHaveLength(41);
  });

  it.each<Scope>(["corridor", "city"])("reserves nothing for a %s visit while every feed is still being fetched", (scope) => {
    const state = initialState();
    const busy = new Set<RequestFeed>(["bart", "muniPositions", "muniTrips", "regional"]);
    expect(reserve(state.attempts, state.positionBudget, T, scope, busy)).toEqual([]);
    expect(state.positionBudget.requests).toEqual([]);
    expect(reserve(state.attempts, state.positionBudget, T, scope)).toHaveLength(scope === "city" ? 4 : 3);
  });

  describe("with Muni's notices", () => {
    /** Visits every second from `from` to `to`, asking for notices from `asking` on. */
    const hours = (state: ReturnType<typeof initialState>, from: number, to: number, asking: number, scope: (t: number) => Scope) => {
      const calls: { t: number; feed: RequestFeed }[] = [];
      for (let t = from; t < to; t++) {
        if (t >= asking && t % 15 === 0) state.positionBudget.wanted = t;
        for (const feed of reserve(state.attempts, state.positionBudget, t, scope(t))) if (feed !== "bart" && feed !== "bartAlerts") calls.push({ t, feed });
      }
      return calls;
    };
    const most = (calls: { t: number }[]) => Math.max(...calls.map(({ t }) => calls.filter((c) => c.t > t - 3600 && c.t <= t).length));

    it("asks for none until someone wants them", () => {
      expect(hours(initialState(), T, T + 3600, Infinity, () => "city").some((c) => c.feed === "muniAlerts")).toBe(false);
    });

    it.each<[string, (t: number) => Scope]>([["All SF", () => "city"], ["Market Street", () => "corridor"], ["both by turns", (t) => (Math.floor(t / 1700) % 2 ? "city" : "corridor")]])
    ("stays inside 511's limit on %s, from before they are wanted to well after", (_, scope) => {
      const calls = hours(initialState(), T, T + 4 * 3600, T + 5000, scope);
      expect(most(calls)).toBeLessThanOrEqual(60);
      // They do arrive, and the other feeds aren't starved.
      const last = calls.filter((c) => c.t >= T + 3 * 3600);
      expect(last.filter((c) => c.feed === "muniAlerts")).toHaveLength(3);
      expect(last.filter((c) => c.feed === "muniTrips").length).toBeGreaterThanOrEqual(13);
      expect(last.filter((c) => c.feed === "muniPositions").length).toBeGreaterThanOrEqual(23);
    });

    it("stays inside it when someone on Market Street opens All SF every four minutes", () => {
      // The Coordinator's case, which reached 64 on a slower regional feed with nothing counting the total.
      const calls: number[] = [], state = initialState();
      for (let s = 0; s < 4 * 3600; s += 15) {
        state.positionBudget.wanted = T + s;
        for (const feed of reserve(state.attempts, state.positionBudget, T + s, s % 255 === 0 ? "city" : "corridor")) if (!feed.startsWith("bart")) calls.push(T + s);
      }
      expect(Math.max(...calls.map((t) => calls.filter((c) => c > t - 3600 && c <= t).length))).toBeLessThanOrEqual(60);
    });

    it("counts what an older version, put back for a while, leaves uncounted", () => {
      const state = initialState();
      hours(state, T, T + 1800, T, () => "city");
      // Notices are among the requests that it does count.
      expect(state.positionBudget.requests.length + state.positionBudget.trips!.length).toBe(callsInHour(state.positionBudget, T + 1800));
      state.attempts.muniTrips = T + 3000;
      const before = state.positionBudget.trips!.length;
      reserve(state.attempts, state.positionBudget, T + 3010, "corridor");
      expect(state.positionBudget.trips!.length).toBeGreaterThanOrEqual(before + 4);
      expect([...state.positionBudget.trips!]).toEqual([...state.positionBudget.trips!].sort((a, b) => a - b));
    });

    it("goes back to the usual pace an hour after the last person asked", () => {
      const state = initialState();
      state.positionBudget.wanted = T;
      hours(state, T, T + 3600, Infinity, () => "city");
      expect(hours(state, T + 7200, T + 10800, Infinity, () => "city")).toHaveLength(59);
    });

    it("counts the trip updates of a row stored before they were counted", () => {
      const state = initialState();
      state.attempts.muniTrips = T - 1;
      reserve(state.attempts, state.positionBudget, T, "corridor");
      expect(state.positionBudget.trips).toHaveLength(15);
    });
  });
});
