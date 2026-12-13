// When each feed is due. 511.org allows 60 requests an hour per token: Muni positions every
// 90 s (40 an hour) and trip updates every 240 s (15 an hour) spend 55 at most. BART's feed is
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
