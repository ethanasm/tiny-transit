import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Snapshot } from "@tms/shared";
import { snapshot } from "../test/fixtures";
import { ServerClock } from "./clock";
import { type Visibility, replayFixture, startPolling } from "./client";

function fakeVisibility(): Visibility & { set(hidden: boolean): void } {
  const listeners: (() => void)[] = [];
  const v = {
    hidden: false,
    addEventListener: (_: "visibilitychange", f: () => void) => listeners.push(f),
    removeEventListener: () => {},
    set(hidden: boolean) {
      v.hidden = hidden;
      listeners.forEach((f) => f());
    },
  };
  return v;
}

describe("startPolling", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("keeps the last snapshot when a fetch fails, and says it is reconnecting", async () => {
    const got: Snapshot[] = [];
    const status: string[] = [];
    let call = 0;
    const load = async () => {
      call++;
      if (call === 1) return snapshot;
      throw new Error("network down");
    };
    const stop = startPolling((s) => got.push(s), { url: "/api/snapshot", everyMs: 15_000, load, onStatus: (s) => status.push(s), visibility: fakeVisibility() });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(15_000);
    stop();
    expect(got).toHaveLength(1);
    expect(got[0]!.vehicles.length).toBe(snapshot.vehicles.length);
    expect(status).toEqual(["ok", "reconnecting"]);
  });

  it("syncs the server clock from each snapshot", async () => {
    const clock = new ServerClock(() => 0, () => 0);
    const stop = startPolling(() => {}, { url: "x", everyMs: 15_000, load: async () => snapshot, clock, visibility: fakeVisibility() });
    await vi.advanceTimersByTimeAsync(0);
    stop();
    expect(clock.now()).toBe(snapshot.generatedAt);
  });

  it("stops fetching while the page is hidden and fetches at once when it comes back", async () => {
    const vis = fakeVisibility();
    let calls = 0;
    const stop = startPolling(() => {}, { url: "x", everyMs: 15_000, load: async () => (calls++, snapshot), visibility: vis });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    vis.set(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(1);
    vis.set(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(calls).toBe(3);
    stop();
  });
});

describe("replayFixture", () => {
  it("shifts every time in the fixture so it was generated now", async () => {
    const wall = 2_000_000_000;
    const load = replayFixture(snapshot, { wallNow: () => wall, loopSeconds: 420 });
    const s = await load();
    const shift = wall - snapshot.generatedAt;
    expect(s.generatedAt).toBe(wall);
    expect(s.vehicles[0]!.fixTime).toBe(snapshot.vehicles[0]!.fixTime + shift);
    expect(s.trips[0]!.stops[0]!.arrive).toBe(snapshot.trips[0]!.stops[0]!.arrive + shift);
  });

  it("keeps replaying the same run as the server clock moves on, then starts it again", async () => {
    let wall = 2_000_000_000;
    const load = replayFixture(snapshot, { wallNow: () => wall, loopSeconds: 420 });
    const first = await load();
    wall += 100;
    const later = await load();
    expect(later.generatedAt).toBe(first.generatedAt + 100);
    expect(later.vehicles[0]!.fixTime).toBe(first.vehicles[0]!.fixTime);
    wall += 400; // past the loop length: the run starts over
    const again = await load();
    expect(again.vehicles[0]!.fixTime).toBe(first.vehicles[0]!.fixTime + 420);
  });
});
