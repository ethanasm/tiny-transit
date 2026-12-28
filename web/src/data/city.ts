// The city planner carries every street and rail stop in San Francisco, so it loads on first use.
export type CityPlanner = typeof import("@tms/shared/city-planner");

let loading: Promise<CityPlanner> | undefined;

/** Rejects when it can't be fetched; the next call tries again. */
export function cityPlanner(): Promise<CityPlanner> {
  loading ??= import("@tms/shared/city-planner").catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}
