// When each feed is due. 511.org allows 60 requests an hour per token. In corridor-only use,
// Muni positions every 90 s (40 an hour) and trip updates every 240 s (15 an hour) spend 55 at most. BART's feed is
// keyless and cheap, so it is polled every 20 s. Polling is lazy: nothing is fetched unless a
// visitor asks for a snapshot and the feed is due.

/** Unix seconds of the last attempt to fetch each feed, successful or not. */
export interface FetchState {
  muniPositions: number | null;
  muniTrips: number | null;
  bart: number | null;
}

export type Feed = keyof FetchState;

export const INTERVALS: Record<Feed, number> = { muniPositions: 90, muniTrips: 240, bart: 20 };

export function nextFetches(state: FetchState, now: number): Record<Feed, boolean> {
  const due = (feed: Feed) => {
    const last = state[feed];
    return last === null || now - last >= INTERVALS[feed];
  };
  return { muniPositions: due("muniPositions"), muniTrips: due("muniTrips"), bart: due("bart") };
}

export type Scope = "corridor" | "city";
export type RequestFeed = Feed | "regional";

export interface PositionBudget {
  // Persisted timestamp of the shared regional slot, formerly Caltrain only.
  caltrain: number | null;
  requests: number[];
}

// When both views are busy, 24 Muni and 20 regional position requests plus
// 15 Muni trip updates spend 59/h. Switching between schedules can create
// bursts, so reserve at most 45 position requests in any rolling hour.
// The existing Muni trip interval independently limits updates to 15/h.
// A feed still being fetched (`busy`) is never reserved again, so an old answer cannot land on a newer one.
export function reserve(attempts: FetchState, budget: PositionBudget, now: number, scope: Scope, busy: { has(feed: RequestFeed): boolean } = new Set()): RequestFeed[] {
  const due = nextFetches(attempts, now);
  const feeds: RequestFeed[] = [];
  if (due.bart && !busy.has("bart")) feeds.push("bart");
  if (scope === "corridor" && due.muniTrips && !busy.has("muniTrips")) feeds.push("muniTrips");
  // Older stored rows have only the last attempt. Bound their prior usage
  // by assuming the fastest corridor cadence until those requests age out.
  if (!budget.requests.length && attempts.muniPositions !== null) {
    for (let t = attempts.muniPositions; now - t < 3600; t -= INTERVALS.muniPositions) budget.requests.push(t);
  }
  budget.requests = budget.requests.filter((t) => now - t < 3600);
  const regionDue = budget.caltrain === null || now - budget.caltrain >= 180;
  const cityActive = scope === "city" || !regionDue;
  const muniReady = !cityActive || attempts.muniPositions === null || now - attempts.muniPositions >= 150;
  if (due.muniPositions && muniReady && !busy.has("muniPositions") && budget.requests.length < 45) {
    feeds.push("muniPositions");
    budget.requests.push(now);
  }
  if (scope === "city" && regionDue && !busy.has("regional") && budget.requests.length < 45) {
    feeds.push("regional");
    budget.caltrain = now;
    budget.requests.push(now);
  }
  for (const feed of feeds) if (feed !== "regional") attempts[feed] = now;
  return feeds;
}
