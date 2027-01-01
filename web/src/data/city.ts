// The city planner carries every street and rail stop in San Francisco, so it loads on first use.
export type CityPlanner = typeof import("@tms/shared/city-planner");

/** Goes through the steps of some work while the page has nothing else to do, a few milliseconds at a time. */
export function whileIdle(steps: Iterator<unknown>): void {
  // Safari has no idle callbacks.
  const later = "requestIdleCallback" in globalThis ? () => requestIdleCallback(run, { timeout: 1000 }) : () => setTimeout(() => run(), 50);
  function run(idle?: IdleDeadline) {
    const until = performance.now() + (idle && !idle.didTimeout ? Math.min(5, idle.timeRemaining()) : 5);
    do if (steps.next().done) return;
    while (performance.now() < until);
    later();
  }
  later();
}

let loading: Promise<CityPlanner> | undefined;

/** Rejects when it can't be fetched; the next call tries again. */
export function cityPlanner(): Promise<CityPlanner> {
  loading ??= import("@tms/shared/city-planner").then((planner) => {
    whileIdle(planner.prepare());
    return planner;
  }).catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}
