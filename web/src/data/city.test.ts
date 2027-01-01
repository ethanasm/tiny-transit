import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cityPlanner, whileIdle } from "./city";

const planner = vi.hoisted(() => ({ asked: [] as unknown[][], left: 30 }));
vi.mock("@tms/shared/city-planner", () => ({
  *prepare(...args: unknown[]) {
    planner.asked.push(args);
    while (planner.left--) yield;
  },
}));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Steps of 2 ms each. */
function* work(done: number[], count: number) {
  for (let i = 0; i < count; i++) {
    vi.setSystemTime(Date.now() + 2);
    done.push(i);
    yield;
  }
}

describe("work done while the page is idle", () => {
  for (const idle of [true, false]) it(`goes a little at a time to its end, ${idle ? "with" : "without"} idle callbacks`, () => {
    let waiting = 0;
    vi.stubGlobal("performance", { now: () => Date.now() });
    vi.stubGlobal("requestIdleCallback", idle ? (run: () => void) => (waiting++, setTimeout(run, 1)) : undefined);
    if (!idle) delete (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback;
    const done: number[] = [];
    whileIdle(work(done, 10));
    expect(done).toEqual([]);
    vi.advanceTimersToNextTimer();
    expect(done.length).toBeGreaterThan(0);
    expect(done.length).toBeLessThan(5);
    vi.runAllTimers();
    expect(done).toHaveLength(10);
    expect(waiting > 0).toBe(idle);
  });

  it("leaves the page the time that it needs", () => {
    vi.stubGlobal("performance", { now: () => Date.now() });
    vi.stubGlobal("requestIdleCallback", (run: (idle: object) => void) => setTimeout(() => run({ didTimeout: false, timeRemaining: () => 1 }), 1));
    const done: number[] = [];
    whileIdle(work(done, 10));
    vi.advanceTimersToNextTimer();
    expect(done).toHaveLength(1);
  });

  it("gets the planner ready for train trips once, when it loads", async () => {
    await Promise.all([cityPlanner(), cityPlanner()]);
    vi.runAllTimers();
    expect(planner).toEqual({ asked: [[]], left: -1 });
  });
});
