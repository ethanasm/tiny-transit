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

/** Every call to 511 that still counts against its hourly limit. */
export const callsInHour = ({ requests, trips = [] }: PositionBudget, now: number) =>
  [...requests, ...trips].filter((t) => now - t < HOUR).length;

export function nextFetches(state: FetchState, now: number): Record<Feed, boolean> {
  const due = (feed: Feed) => {
    const last = state[feed];
    return last === null || now - last >= INTERVALS[feed];
  };
  return { muniPositions: due("muniPositions"), muniTrips: due("muniTrips"), bart: due("bart") };
}

export type Scope = "corridor" | "city";
export type AlertFeed = "muniAlerts" | "bartAlerts";
export type RequestFeed = Feed | "regional" | AlertFeed;

/** What 511 allows one token in any hour. */
const LIMIT = 60;
const HOUR = 3600;
/** Muni's notices come from 511 and share its limit. BART's are its own and cost nothing there. */
export const ALERT_INTERVALS: Record<AlertFeed, number> = { muniAlerts: 1200, bartAlerts: 120 };
/** Seconds between the two feeds that make room for Muni's notices: 3 an hour, for one trip update and two regional. */
const USUAL = { trips: INTERVALS.muniTrips, regional: 180 };
const WITH_ALERTS = { trips: 260, regional: 200 };
/** Requests for positions and Muni's notices, together, in any hour. */
const MOST_REQUESTS = 45;

export interface PositionBudget {
  // Persisted timestamp of the shared regional slot, formerly Caltrain only.
  caltrain: number | null;
  /** The calls for positions in the past hour, and for Muni's notices, so that a version from before notices counts those too. */
  requests: number[];
  /** The calls for trip updates. Rows from before notices have none. */
  trips?: number[];
  /** When notices were last asked for, and the last attempt at each list. */
  wanted?: number | null;
  tried?: Partial<Record<AlertFeed, number>>;
}

// All SF, alone or with the corridor, spends 24 Muni and 20 regional position
// requests plus 15 Muni trip updates, 59/h. Switching between schedules can create
// bursts, so reserve at most 45 position requests in any rolling hour.
// The existing Muni trip interval independently limits updates to 15/h.
// Muni's notices need 3 more, so for an hour after anyone asks for them trip updates go to every 260 s (14/h) and
// regional positions to every 200 s (18/h), with the notices among the 45 requests: 59/h again. Nothing changes until someone asks.
// Every call to 511 is also counted, and none is made that would be the 61st in an hour.
// A feed still being fetched (`busy`) is never reserved again, so an old answer cannot land on a newer one.
export function reserve(attempts: FetchState, budget: PositionBudget, now: number, scope: Scope, busy: { has(feed: RequestFeed): boolean } = new Set()): RequestFeed[] {
  const due = nextFetches(attempts, now);
  const feeds: RequestFeed[] = [];
  if (due.bart && !busy.has("bart")) feeds.push("bart");
  // Older stored rows have only the last attempt. Bound their prior usage
  // by assuming the fastest corridor cadence until those requests age out.
  if (!budget.requests.length && attempts.muniPositions !== null) {
    for (let t = attempts.muniPositions; now - t < 3600; t -= INTERVALS.muniPositions) budget.requests.push(t);
  }
  // The same for trip updates, back to the last one counted: an older version, put back for a while, counts none.
  const counted = (budget.trips ??= []), newest = counted.at(-1) ?? -Infinity;
  if (attempts.muniTrips !== null) for (let t = attempts.muniTrips; t > newest && now - t < HOUR; t -= INTERVALS.muniTrips) counted.push(t);
  counted.sort((a, b) => a - b);
  const lately = (calls: number[]) => calls.filter((t) => now - t < HOUR);
  budget.requests = lately(budget.requests);
  const trips = (budget.trips = lately(budget.trips));
  const room = () => callsInHour(budget, now) < LIMIT;
  const spare = () => budget.requests.length < MOST_REQUESTS && room();
  const wanted = budget.wanted != null && now - budget.wanted < HOUR;
  const pace = wanted ? WITH_ALERTS : USUAL;
  const alertDue = (feed: AlertFeed) => wanted && !busy.has(feed) && now - (budget.tried?.[feed] ?? -Infinity) >= ALERT_INTERVALS[feed];
  if (alertDue("bartAlerts")) {
    feeds.push("bartAlerts");
    budget.tried = { ...budget.tried, bartAlerts: now };
  }
  // First in line for the room there is, or a busy map would never leave any.
  if (alertDue("muniAlerts") && spare()) {
    feeds.push("muniAlerts");
    budget.requests.push(now);
    budget.tried = { ...budget.tried, muniAlerts: now };
  }
  if ((attempts.muniTrips === null || now - attempts.muniTrips >= pace.trips) && !busy.has("muniTrips") && room()) {
    feeds.push("muniTrips");
    trips.push(now);
  }
  const regionDue = budget.caltrain === null || now - budget.caltrain >= pace.regional;
  const cityActive = scope === "city" || !regionDue;
  const muniReady = !cityActive || attempts.muniPositions === null || now - attempts.muniPositions >= 150;
  if (due.muniPositions && muniReady && !busy.has("muniPositions") && spare()) {
    feeds.push("muniPositions");
    budget.requests.push(now);
  }
  if (scope === "city" && regionDue && !busy.has("regional") && spare()) {
    feeds.push("regional");
    budget.caltrain = now;
    budget.requests.push(now);
  }
  for (const feed of feeds) if (feed === "bart" || feed === "muniTrips" || feed === "muniPositions") attempts[feed] = now;
  return feeds;
}
