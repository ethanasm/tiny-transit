// Shares one set of feed requests between the corridor and city views.
// Plain TypeScript with its I/O passed in, so it runs under Node tests and inside the Durable Object.
import { normaliseBart } from "../../shared/src/bart";
import type { Snapshot, StaticData, TripPrediction, Vehicle } from "../../shared/src/contract";
import { decodeFeed, type RtFeed } from "../../shared/src/gtfsrt";
import type { CancelledBuses } from "../../shared/src/city-bus-times";
import type { TripIndex } from "../../shared/src/lines";
import { corridorVehicles, markOnTrip, muniTrips, muniVehicles, overdueStops } from "../../shared/src/muni";
import { ALERT_INTERVALS, callsInHour, type Feed, type FetchState, INTERVALS, type PositionBudget, type RequestFeed, reserve, type Scope } from "./budget";
import type { WeatherHealth } from "./context";
import { publicCity, type PublicService, publicSnapshot, publicVehicle, type PublicView } from "./public-data";
import { callsOf, namedCalls, type Sighting } from "./ride";
import { BartDetails, type BartTrains, cancelledOf, type Departure, joinTrains, platformsOf } from "./bart-details";
import { type Changes, inForce, muniChanges, type NoticeAgency, type Notices, noticesOf } from "./service-facts";
import { cancelledNow, dated, matchCancelled, type Matched, type MostChanges, mostChanges, noChanges } from "./muni-cancelled";
import { along, type Places, placesOf } from "./muni-place";
import type { MuniSchedule } from "./muni-schedule";
import { follow, type Kind, logDay, type MuniSpacing, nothingObserved, type Observed, restored, told } from "./muni-spacing";
import { type CityTrip, cityTrips, PREDICTIONS_LAST, withPredictions } from "./sf-predictions";
import { cityBart, cityPositions, muniSign, regionalPositions, type CityVehicle, type UpcomingTrain } from "./sf-vehicles";

const BART_URL = "https://api.bart.gov/gtfsrt/tripupdate.aspx";
const BART_ALERTS_URL = "https://api.bart.gov/gtfsrt/alerts.aspx";
const TRANSIT_URL = { muniAlerts: "servicealerts", regional: "vehiclepositions", muniPositions: "vehiclepositions", muniTrips: "tripupdates" } as const;
const MAX_FEED_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
/** How long a visitor waits for a refresh when there is recent data to show instead. */
const REFRESH_WAIT_MS = 1_000;
/** Seconds after which data is too old to show, so a visitor waits for the refresh itself. */
const TOO_OLD = 600;
/**
 * Seconds after which a feed's own timestamp is behind, however recently it was fetched: an agency's
 * server can go on answering with the same old feed. Longer than the gap between fetches plus the
 * minute or two that a healthy feed already lags.
 */
const DATA_OLD: Record<Feed, number> = { muniPositions: 300, muniTrips: 600, bart: 300 };

export interface CityFeed {
  vehicles: CityVehicle[];
  /** BART trains with times to list but no place on the map yet. Left out of the regional answer. */
  upcoming?: UpcomingTrain[];
  /** Agencies whose data is behind. Left out of the regional answer, which has neither. */
  stale?: Snapshot["stale"];
  /** Muni's buses that it has cancelled, for the trip planner. Only with the buses, and only when there are any. */
  cancelled?: CancelledBuses;
}

/** A feed is failing once its fetches have failed for this many seconds with no good one between. */
const FAILING_AFTER = 900;
/** Seconds for which a vehicle's word on how far it has come goes before the predictions. They are made anew within that time. */
const REPORT_LASTS = INTERVALS.muniTrips;
/** Seconds without a fetch after which nobody is using the app, so a feed's state is unknown. */
const IDLE_AFTER = 1800;

export type FeedHealth = "ok" | "failing" | "idle";
interface FeedState {
  status: FeedHealth;
  /** How the last fetch went, however long ago, so a feed that broke and then went idle doesn't pass for a quiet one. */
  lastTry: "ok" | "failed" | null;
  lastGood: number | null;
  /** When the agency made what we have, where that is kept. */
  sourceTime?: number | null;
}
export interface Health {
  /** down: no feed works, so there is nothing live to show. degraded: one or two are failing. */
  status: "ok" | "degraded" | "down";
  feeds: Record<Feed, FeedState>;
  /** Nobody has used the map for half an hour, so `status` only says that nothing was failing then. */
  idle: boolean;
  /** Calls to 511 in the past hour, of the 60 it allows. */
  calls511: number;
  /** Not part of `status`: the map is live without them. Notices are idle until someone asks for them. */
  others: Record<"regional" | "muniAlerts" | "bartAlerts", FeedState>;
  /** The most late, bunched and widely spaced Muni vehicles told at once since the last day's log line, and as of when. */
  spacing: { time: number | null; known: boolean; most: Record<Kind, number> };
  /** The most Muni trips at once that it said were cancelled or skip stops, and of the first how many its schedule doesn't have or were over. */
  changes: { time: number | null; most: MostChanges };
  /** Not part of `status` either. Idle until someone asks for the weather. */
  weather?: WeatherHealth;
}

type OtherFeed = Exclude<RequestFeed, Feed>;
const isMain = (feed: RequestFeed): feed is Feed => feed in INTERVALS;

interface Refresh {
  feed: RequestFeed;
  done: Promise<void>;
  /** There was nothing recent to show when this began, so visitors wait for it to finish. */
  needed: boolean;
  /** A visitor has already been answered without it. */
  slow: boolean;
}

export interface PollerState {
  /** Last attempt per feed, so failures are not retried before they are due. */
  attempts: FetchState;
  /** Last success per feed. */
  ok: FetchState;
  /** Whether the last attempt per feed failed. */
  failed: Record<Feed, boolean>;
  /** The first and last of the failures since the last good fetch, for the health check. */
  failures: Record<Feed, { first: number; last: number } | null>;
  positionBudget: PositionBudget;
  cityMuni: CityVehicle[];
  caltrain: CityVehicle[];
  regionalBuses: CityVehicle[];
  directCaltrain: boolean;
  bartTime: number | null;
  /** When Muni made the vehicle positions. */
  muniTime: number | null;
  muniVehicles: Vehicle[];
  tripOfVehicle: Record<string, string>;
  /** Where on those trips they are. Not there when a version from before it saved this. */
  places?: Places;
  muniTrips: TripPrediction[];
  /** The same feed's rail trips over the whole city, for All SF. */
  cityTrips: CityTrip[];
  /** When Muni made them, which can be long before they were fetched. */
  cityTripsTime: number | null;
  /** From the same feed as `cityTrips`, with a time of its own: a version from before this fetches the one without the other. */
  changes: Changes;
  /** Late, bunched and widely spaced vehicles in the last few of the same feed. */
  spacing: Observed;
  /** Each agency's last good list of notices. */
  notices: Record<NoticeAgency, Notices>;
  /** The same as `ok` and `failures`, for the feeds that the map can do without. */
  otherOk: Partial<Record<OtherFeed, number>>;
  otherFailures: Partial<Record<OtherFeed, { first: number; last: number } | null>>;
  /** Last good BART trip updates, base64. Positions are estimated afresh for every snapshot. */
  bartFeed: string | null;
}

export interface PollerStore {
  load(): Promise<PollerState | null>;
  save(state: PollerState): Promise<void>;
}

export interface PollerDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  token: string;
  /** For BART's older API. Without it nothing is known of train lengths and elevators. */
  bartKey?: string;
  staticData: StaticData;
  index: TripIndex;
  /** Without it nothing is said of late or bunched Muni vehicles. */
  schedule?: MuniSchedule;
  store: PollerStore;
  log?: (line: string) => void;
}

const empty = (): FetchState => ({ muniPositions: null, muniTrips: null, bart: null });

export function initialState(): PollerState {
  return {
    attempts: empty(),
    ok: empty(),
    failed: { muniPositions: false, muniTrips: false, bart: false },
    failures: { muniPositions: null, muniTrips: null, bart: null },
    positionBudget: { caltrain: null, requests: [] },
    cityMuni: [],
    caltrain: [],
    regionalBuses: [],
    directCaltrain: false,
    bartTime: null,
    muniTime: null,
    muniVehicles: [],
    tripOfVehicle: {},
    muniTrips: [],
    cityTrips: [],
    cityTripsTime: null,
    changes: { time: null, cancelled: [], skipping: [] },
    spacing: nothingObserved(),
    notices: { muni: { time: null, items: [] }, bart: { time: null, items: [] } },
    otherOk: {},
    otherFailures: {},
    bartFeed: null,
  };
}

/** A store that keeps state in memory as JSON (tests, and a fallback). */
export function memoryStore(): PollerStore & { peek(): PollerState | null } {
  let json: string | null = null;
  return {
    async load() {
      return json === null ? null : (JSON.parse(json) as PollerState);
    },
    async save(state) {
      json = JSON.stringify(state);
    },
    peek() {
      return json === null ? null : (JSON.parse(json) as PollerState);
    },
  };
}

/** Seconds after which an agency's list of notices is too old to be called complete. */
const NOTICES_LAST = 3600;

/**
 * When a feed was made: its own time, or its newest vehicle's if that is older, for a server that puts a
 * new time on old positions. Its clock can be ahead of ours, and it can leave the time out.
 */
function madeAt(feed: RtFeed, now: number): number {
  const newest = feed.entities.reduce((t, e) => Math.max(t, e.vehicle?.timestamp ?? 0), 0);
  return Math.min(feed.timestamp || now, newest || now, now);
}

const clockInSF = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short", hour: "numeric", hourCycle: "h23" });

/**
 * Whether BART must have trains. It opens at 5 am, 6 am on Saturdays and 8 am on Sundays, and always
 * does from an hour after that until midnight. At other hours it does while the last good feed still has
 * trains to come. On a holiday with Sunday's hours this starts early.
 */
function bartRunning(lastBart: string | null, now: number): boolean {
  const clock = Object.fromEntries(clockInSF.formatToParts(now * 1000).map((p) => [p.type, p.value]));
  if (Number(clock.hour) >= ({ Sat: 7, Sun: 9 }[clock.weekday!] ?? 6)) return true;
  return !!lastBart && decodeFeed(fromBase64(lastBart)).entities.some((e) =>
    e.tripUpdate?.stopTimeUpdates.some((s) => (s.departure ?? s.arrival ?? 0) > now));
}

/**
 * An empty answer is a fault, not a city with no transit, so it must not replace good data. Muni runs
 * all night. BART doesn't, so an empty BART feed is a fault only while its trains run.
 */
function wronglyEmpty(feed: RtFeed, name: RequestFeed, lastBart: string | null, now: number): boolean {
  if (name === "muniPositions") return !feed.entities.some((e) => e.vehicle);
  const hasTrips = feed.entities.some((e) => e.tripUpdate);
  if (name === "muniTrips") return !hasTrips;
  return name === "bart" && !hasTrips && bartRunning(lastBart, now);
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/**
 * The last fetch failed or is overdue, or what it brought was already old. A fetch still under way
 * (`fetching`), as on the first visit in a while, isn't overdue: then only the data's age counts.
 */
function behind(state: PollerState, feed: Feed, now: number, fetching: boolean): boolean {
  const fetched = state.ok[feed];
  if (state.failed[feed] || fetched === null || (!fetching && now - fetched > 2 * INTERVALS[feed])) return true;
  const made = { muniPositions: state.muniTime, muniTrips: state.cityTripsTime, bart: state.bartTime }[feed] ?? fetched;
  // BART's feed may stand still overnight, when it has nothing to say.
  return now - made > DATA_OLD[feed] && (feed !== "bart" || bartRunning(state.bartFeed, now));
}

export class Poller {
  private state: PollerState | null = null;
  private loading: Promise<PollerState> | null = null;
  private readonly inflight = new Map<RequestFeed, Refresh>();
  private writing = Promise.resolve();

  /** Keeps the stops that a late Muni vehicle is still short of. */
  private readonly putOff: ReturnType<typeof overdueStops>;
  private readonly bartDetails: BartDetails;
  private boarding: { feed: string; platforms: BartTrains["platforms"] } | null = null;
  /** The last match of BART's trains, good until either list changes. */
  private joined: { feed: string; items: Departure[]; trains: BartTrains["trains"] } | null = null;

  /** The cancelled trips of the last changes, found in the schedule. */
  private cancelled: { of: Changes; found: Matched } | null = null;

  constructor(private readonly deps: PollerDeps) {
    this.putOff = overdueStops(deps.staticData);
    this.bartDetails = new BartDetails({ fetch: deps.fetch, key: deps.bartKey ?? "", log: (event) => this.log(event), stations: new Set(Object.values(deps.index.bart.platforms)) });
  }

  async snapshot(now: number): Promise<Snapshot> {
    return this.build(await this.update(now, "corridor"), now);
  }

  /** `patient`: waits for Muni's predictions too, a second as for the others unless they are long out of date, for a screen that won't ask again soon (board.ts). `scope` "corridor" leaves the regional feed alone, and Caltrain with it. */
  async sfVehicles(now: number, buses: boolean | "regional" = false, patient = false, scope: Scope = "city"): Promise<CityFeed> {
    const state = await this.update(now, scope, patient ? ["muniPositions", "muniTrips", "bart", "regional"] : undefined);
    // Market already gets Muni and BART from its own snapshot. Reuse the
    // same regional poll as All SF without rebuilding the rail fleet.
    if (buses === "regional") {
      return { vehicles: state.regionalBuses.filter(v =>
        v.lat != null && v.lon != null && v.bearing != null && now - v.time < 600) };
    }
    // Rows stored before the identity field was added expire on the next poll.
    const predicted = state.cityTripsTime !== null && now - state.cityTripsTime < PREDICTIONS_LAST;
    const muni = predicted ? withPredictions(state.cityMuni, state.cityTrips, state.tripOfVehicle, muniSign, now) : state.cityMuni;
    const vehicles = [...muni, ...state.caltrain, ...(buses ? state.regionalBuses : [])].filter(
      (v) => v.id && now - v.time < 600 && (buses || v.mode !== "bus"),
    );
    let upcoming: UpcomingTrain[] = [];
    const time = state.bartTime ?? state.ok.bart;
    if (state.bartFeed && time !== null && now - time < 600) {
      try {
        const bart = cityBart(fromBase64(state.bartFeed), this.deps.index, now, time);
        vehicles.push(...bart.vehicles);
        upcoming = bart.upcoming;
      } catch (err) {
        this.log({ event: "city_bart_error", error: err instanceof Error ? err.name : "unknown" });
      }
    }
    // Without Muni's predictions the times are marked as estimates, so only its positions count here.
    const cancelled = buses ? cancelledNow(state.changes, this.matched(state.changes), now, PREDICTIONS_LAST) : undefined;
    return { vehicles, upcoming, ...(cancelled && { cancelled }), stale: { muni: this.behind(state, "muniPositions", now), bart: this.behind(state, "bart", now) } };
  }

  /** What the last fetches found. It never fetches, so an uptime check spends none of the 511 limit. */
  async health(now: number): Promise<Health> {
    const state = await this.load();
    const feed = (tried: number | null, lastGood: number | null, failures: { first: number; last: number } | null, sourceTime?: number | null): FeedState => {
      // Failures from before a quiet spell say nothing about the fetch under way now.
      const failing = failures !== null && failures.last - failures.first >= FAILING_AFTER && now - failures.last <= IDLE_AFTER;
      const status: FeedHealth = tried === null || now - tried > IDLE_AFTER ? "idle" : failing ? "failing" : "ok";
      const lastTry = tried === null ? null : failures ? "failed" : "ok";
      return { status, lastTry, lastGood, ...(sourceTime !== undefined && { sourceTime }) };
    };
    const main = (name: Feed, time: number | null) => feed(state.attempts[name], state.ok[name], state.failures[name], time);
    const other = (name: OtherFeed, tried: number | null, time?: number | null) => feed(tried, state.otherOk[name] ?? null, state.otherFailures[name] ?? null, time);
    const { caltrain, tried } = state.positionBudget;
    const feeds = { muniPositions: main("muniPositions", state.muniTime), muniTrips: main("muniTrips", state.cityTripsTime), bart: main("bart", state.bartTime) };
    const others = {
      regional: other("regional", caltrain),
      muniAlerts: other("muniAlerts", tried?.muniAlerts ?? null, state.notices.muni.time),
      bartAlerts: other("bartAlerts", tried?.bartAlerts ?? null, state.notices.bart.time),
    };
    const all = Object.values(feeds);
    const failing = all.filter((f) => f.status === "failing").length;
    return { status: failing === 0 ? "ok" : failing === all.length ? "down" : "degraded", idle: all.every((f) => f.status === "idle"), calls511: callsInHour(state.positionBudget, now), feeds, others, spacing: { time: state.spacing.time, known: state.spacing.known, most: state.spacing.most }, changes: { time: state.changes.time, most: state.changes.most ?? noChanges() } };
  }

  /** The free map's answers, as JSON: one fewer copy on the way out of the Durable Object. */
  async publicJson(now: number, view: PublicView): Promise<string> {
    if (view === "service") return JSON.stringify(await this.service(now));
    if (view === "snapshot") return JSON.stringify(publicSnapshot(await this.snapshot(now)));
    return JSON.stringify(publicCity(await this.sfVehicles(now, view === "regional" ? view : view === "buses"), now));
  }

  /** What the agencies say about service now. Asking is what starts fetching their notices. */
  async service(now: number): Promise<PublicService> {
    const before = await this.load();
    before.positionBudget.wanted = now;
    const [state, elevators, departures] = await Promise.all([this.update(now, "corridor"), this.bartDetails.elevators(now), this.bartDetails.trains(now)]);
    // Notices hold for hours, so nobody is held up for a newer list, only for the first.
    const first = [...this.inflight.values()].filter((r) => (r.feed === "muniAlerts" && state.notices.muni.time === null) || (r.feed === "bartAlerts" && state.notices.bart.time === null));
    await this.wait(first.map((r) => ({ ...r, needed: false, slow: true })));
    const notices = (agency: NoticeAgency) => {
      const feed = `${agency}Alerts` as const, got = state.otherOk[feed];
      const { time, items, cut } = state.notices[agency];
      // A list goes on being shown when it is old: a closed station stays closed. It just can't be called complete.
      const fresh = got !== undefined && now - got <= 2 * ALERT_INTERVALS[feed] && time !== null && now - time < NOTICES_LAST;
      return { time, known: fresh && !cut, items: inForce(items, now) };
    };
    const { time, cancelled, skipping, cut } = state.changes, recent = time !== null && now - time < PREDICTIONS_LAST;
    const trips = !recent ? { cancelled: [], skipping: [] } : this.deps.schedule ? dated({ cancelled, skipping }, this.deps.schedule, now) : { cancelled, skipping };
    return {
      generatedAt: now,
      notices: { muni: notices("muni"), bart: notices("bart") },
      elevators,
      trips: { time, known: recent && !cut, ...trips },
      trains: { time: departures.time, known: departures.known, cancelled: cancelledOf(departures.items) },
    };
  }

  /** One vehicle on `trip`, or on whichever trip it is making. Another trip's times or place are never given for it. */
  async ride(now: number, id: string, trip?: string): Promise<Sighting> {
    const bart = id.startsWith("bart:");
    // Not "city", which also fetches the buses of other agencies.
    const state = await this.update(now, "corridor", bart ? ["bart"] : ["muniPositions", "muniTrips"]);
    const recent = (time: number | null) => time !== null && now - time < PREDICTIONS_LAST;
    if (bart) {
      const own = id.slice("bart:".length), time = state.bartTime ?? state.ok.bart;
      const none: Sighting = { trip: own, line: null, direction: null, calls: null, known: false, along: null, unnamed: false, vehicle: null, stale: this.behind(state, "bart", now) };
      if (!state.bartFeed || !recent(time)) return none;
      const bytes = fromBase64(state.bartFeed), mine = (v: { id: string }) => v.id === id;
      const vehicle = cityBart(bytes, this.deps.index, now, time!).vehicles.find(mine);
      // Its stops as of when BART made the list. By our clock, one would be gone once its time is past, though the train may be late.
      const then = cityBart(bytes, this.deps.index, time!, time!), listed = then.vehicles.find(mine) ?? then.upcoming.find(mine), found = listed ?? vehicle;
      // One that has made its last stop in the city is still drawn for a while, with no stops.
      return { ...none, line: found?.line ?? null, known: true, calls: found ? namedCalls(listed?.stops ?? {}) : null, vehicle: vehicle ? publicVehicle(vehicle) : null };
    }
    const reported = Object.hasOwn(state.tripOfVehicle, id) ? state.tripOfVehicle[id]! : null;
    const asked = trip ?? reported;
    const known = recent(state.cityTripsTime);
    const planned = known ? state.cityTrips.find((t) => t.vehicleId === id && t.tripId === asked) : undefined;
    const seen = asked === reported ? state.cityMuni.find((v) => v.id === id && recent(v.time)) : undefined;
    const calls = planned ? callsOf(planned) : null;
    const line = seen?.line ?? planned?.line ?? null, direction = seen?.direction ?? planned?.direction ?? null;
    return {
      trip: asked, line, direction,
      along: seen && asked && now - seen.time < REPORT_LASTS && this.deps.schedule ? along(state.places?.[id] ?? null, seen.line, direction, asked, this.deps.schedule) : null,
      unnamed: state.places?.[id] === null,
      calls, known: known && !(planned && !calls), vehicle: seen ? publicVehicle(seen) : null, stale: this.behind(state, "muniPositions", now),
    };
  }

  /** Each BART train's length and lateness, where a departure can be told to be that train. */
  async bartTrains(now: number): Promise<BartTrains> {
    const [state, { time, known, items }] = await Promise.all([this.update(now, "corridor", ["bart"]), this.bartDetails.trains(now)]);
    const { bartFeed: feed, bartTime: made } = state;
    let trains: BartTrains["trains"] | null = null;
    // Of two lists made minutes apart, one train's time can pass for the next one's.
    if (known && feed && made !== null && time !== null && Math.abs(made - time) <= 60) {
      try {
        if (this.joined?.feed !== feed || this.joined.items !== items) this.joined = { feed, items, trains: joinTrains(decodeFeed(fromBase64(feed)), items, this.deps.index) };
        trains = this.joined.trains;
      } catch (err) {
        this.log({ event: "bart_trains_error", error: err instanceof Error ? err.name : "unknown" });
      }
    }
    return { generatedAt: now, time, known: trains !== null, trains: trains ?? {}, cancelled: cancelledOf(items), platforms: this.platforms(feed, made, now) };
  }

  /** Read once for each live feed. */
  private platforms(feed: string | null | undefined, made: number | null | undefined, now: number): BartTrains["platforms"] {
    if (!feed || made == null || now - made >= PREDICTIONS_LAST) return {};
    try {
      if (this.boarding?.feed !== feed) this.boarding = { feed, platforms: platformsOf(decodeFeed(fromBase64(feed)), this.deps.index) };
      return this.boarding.platforms;
    } catch {
      return {};
    }
  }

  /** Late, bunched and widely spaced Muni vehicles. */
  async muniSpacing(now: number): Promise<MuniSpacing> {
    return told((await this.update(now, "corridor", ["muniTrips"])).spacing, now, PREDICTIONS_LAST);
  }

  private behind(state: PollerState, feed: Feed, now: number): boolean {
    return behind(state, feed, now, this.inflight.has(feed));
  }

  /** `only`: the feeds that this visitor has to wait for. */
  private async update(now: number, scope: Scope, only?: readonly RequestFeed[]): Promise<PollerState> {
    const state = await this.load();
    const last: Record<RequestFeed, number | null> = { ...state.attempts, regional: state.positionBudget.caltrain, muniAlerts: null, bartAlerts: null };
    const feeds = reserve(state.attempts, state.positionBudget, now, scope, this.inflight);
    if (feeds.length) {
      // Publish every promise before yielding, but spend no request until
      // its reservation is durable. A restart must not spend it twice.
      const reserved = this.save(state);
      for (const feed of feeds) this.start(state, feed, now, last[feed], reserved);
    }
    // Share BART and Muni positions. All SF can estimate until Muni's predictions land, so it never
    // waits for them, and the corridor never waits for the regional feed.
    // Nobody here waits for notices.
    const skip = new Set<RequestFeed>([scope === "city" ? "muniTrips" : "regional", "muniAlerts", "bartAlerts"]);
    await this.wait([...this.inflight.values()].filter((r) => (only ? only.includes(r.feed) : !skip.has(r.feed))));
    return state;
  }

  private start(state: PollerState, feed: RequestFeed, now: number, last: number | null, reserved: Promise<void>): void {
    const done = reserved
      .then(() => this.refresh(state, feed, now))
      .catch((err) => {
        this.count(state, feed, false, now);
        // By now the visitors may have been answered, so nobody else would report this.
        this.log({ event: "refresh_failed", feed, error: err instanceof Error ? err.name : "unknown" });
        throw err;
      })
      .finally(() => this.inflight.delete(feed));
    // Whoever waits for it still hears of the failure. All SF doesn't wait for Muni's predictions.
    done.catch(() => {});
    // A recent attempt means there is recent data, or a feed that is down and not worth a long wait.
    this.inflight.set(feed, { feed, done, needed: last === null || now - last >= TOO_OLD, slow: false });
  }

  /** Failures either side of a quiet spell don't add up: nobody knows what happened between them. */
  private count(state: PollerState, feed: RequestFeed, ok: boolean, now: number): void {
    const before = isMain(feed) ? state.failures[feed] : state.otherFailures[feed];
    const failures = ok ? null : { first: before && now - before.last <= IDLE_AFTER ? before.first : now, last: now };
    if (isMain(feed)) state.failures[feed] = failures;
    else state.otherFailures[feed] = failures;
  }

  // A slow feed must not hold up visitors who can be shown the last good data. It carries on in the
  // background, where pending I/O keeps the Durable Object alive, and the next visit gets the result.
  private async wait(refreshes: Refresh[]): Promise<void> {
    if (!refreshes.length) return;
    let timer!: ReturnType<typeof setTimeout>;
    const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), REFRESH_WAIT_MS)));
    try {
      await Promise.all(refreshes.map(async (r) => {
        if (r.needed) return r.done;
        if ((await Promise.race([r.done, late])) !== "late" || r.slow) return;
        r.slow = true;
        this.log({ event: "feed_slow", feed: r.feed });
      }));
    } finally {
      clearTimeout(timer);
    }
  }

  // Keep the shared row ordered when separate feeds finish concurrently.
  private save(state: PollerState) {
    const write = this.writing.then(() => this.deps.store.save(state));
    this.writing = write.catch(() => {});
    return write;
  }

  private load(): Promise<PollerState> {
    if (this.state) return Promise.resolve(this.state);
    this.loading ??= this.deps.store.load().then((s) => (this.state = s ? { ...s, spacing: restored(s.spacing) } : initialState()));
    return this.loading;
  }

  private log(event: Record<string, unknown>): void {
    let line = JSON.stringify(event);
    for (const secret of [this.deps.token, this.deps.bartKey]) if (secret) line = line.split(secret).join("[redacted]");
    (this.deps.log ?? console.log)(line);
  }

  private async refresh(state: PollerState, feed: RequestFeed, now: number): Promise<void> {
    // Reuse the Caltrain budget slot. A failed or incompatible regional
    // response gets a CT-only poll next time, never an extra 511 request.
    const direct = feed === "regional" && state.directCaltrain;
    const bytes = await this.fetchFeed(feed, direct);
    let ok = false;
    if (bytes) {
      try {
        const decoded = decodeFeed(bytes);
        if (wronglyEmpty(decoded, feed, state.bartFeed, now)) throw new Error("empty feed");
        if (feed === "muniPositions") {
          const v = muniVehicles(decoded, now, this.deps.index);
          state.muniVehicles = v.vehicles;
          state.tripOfVehicle = v.tripOfVehicle;
          state.places = placesOf(decoded);
          state.muniTime = madeAt(decoded, now);
          state.cityMuni = cityPositions(decoded, "muni", now, state.cityMuni);
        } else if (feed === "muniAlerts" || feed === "bartAlerts") {
          // An empty list is good news, not a fault.
          const agency = feed === "muniAlerts" ? "muni" : "bart";
          state.notices[agency] = { time: madeAt(decoded, now), ...noticesOf(decoded, agency, now) };
        } else if (feed === "regional") {
          if (direct) {
            state.caltrain = cityPositions(decoded, "caltrain", now, state.caltrain);
          } else {
            const city = regionalPositions(decoded, now, state.caltrain, state.regionalBuses);
            state.regionalBuses = city.buses;
            if (city.hasCaltrain) state.caltrain = city.trains;
            state.directCaltrain = !city.hasCaltrain;
          }
        } else if (feed === "muniTrips") {
          state.muniTrips = muniTrips(decoded, this.deps.staticData, now, this.deps.index);
          state.cityTrips = cityTrips(decoded);
          state.cityTripsTime = madeAt(decoded, now);
          this.change(state, decoded, state.cityTripsTime);
          this.space(state, decoded, state.cityTripsTime);
        } else {
          state.bartFeed = toBase64(bytes);
          state.bartTime = madeAt(decoded, now);
        }
        ok = true;
      } catch (err) {
        this.log({ event: "feed_error", feed, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
      }
    }
    if (feed === "regional") {
      if (direct || !ok) state.directCaltrain = !direct;
    }
    this.count(state, feed, ok, now);
    if (isMain(feed)) {
      state.failed[feed] = !ok;
      if (ok) state.ok[feed] = now;
    } else if (ok) state.otherOk[feed] = now;
    await this.save(state);
  }

  private change(state: PollerState, feed: RtFeed, time: number): void {
    const before = state.changes, changes: Changes = { time, ...muniChanges(feed) };
    state.changes = changes;
    const { unknown, over } = this.matched(changes);
    const now: MostChanges = { cancelled: changes.cancelled.length, skipping: changes.skipping.length, unknown, over, ...(changes.cut && { cut: true }) };
    changes.most = before.time !== null && logDay(before.time) === logDay(time) ? mostChanges(before.most ?? noChanges(), now) : now;
  }

  /** The map must go on without this, whatever the feed holds. */
  private matched(changes: Changes): Matched {
    if (this.cancelled?.of === changes) return this.cancelled.found;
    let found: Matched = { trips: [], unknown: 0, over: 0 };
    try {
      if (this.deps.schedule) found = matchCancelled(changes, this.deps.schedule);
    } catch (err) {
      this.log({ event: "muni_cancelled_error", error: err instanceof Error ? err.name : "unknown" });
    }
    this.cancelled = { of: changes, found };
    return found;
  }

  /** The same goes for this. */
  private space(state: PollerState, feed: RtFeed, made: number): void {
    if (!this.deps.schedule) return;
    try {
      state.spacing = follow(state.spacing, feed, made, this.deps.schedule);
    } catch (err) {
      state.spacing = nothingObserved();
      this.log({ event: "muni_spacing_error", error: err instanceof Error ? err.name : "unknown" });
    }
  }

  private async fetchFeed(feed: RequestFeed, direct: boolean): Promise<Uint8Array | null> {
    let url: string;
    if (feed === "bart") url = BART_URL;
    else if (feed === "bartAlerts") url = BART_ALERTS_URL;
    else {
      if (!this.deps.token) {
        this.log({ event: "feed_error", feed, error: "API_511_TOKEN is not set" });
        return null;
      }
      url = `https://api.511.org/transit/${TRANSIT_URL[feed]}?api_key=${encodeURIComponent(this.deps.token)}&agency=${feed === "regional" ? (direct ? "CT" : "RG") : "SF"}`;
    }
    try {
      const res = await this.deps.fetch(url, {
        headers: { accept: "application/x-protobuf, application/octet-stream" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        await res.body?.cancel();
        this.log({ event: "feed_error", feed, status: res.status, remaining: res.headers.get("ratelimit-remaining") });
        return null;
      }
      const length = Number(res.headers.get("content-length") ?? 0);
      if (length > MAX_FEED_BYTES) {
        await res.body?.cancel();
        this.log({ event: "feed_error", feed, error: `too large: ${length} bytes` });
        return null;
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > MAX_FEED_BYTES) {
        this.log({ event: "feed_error", feed, error: `too large: ${bytes.length} bytes` });
        return null;
      }
      if (feed !== "bart" && feed !== "bartAlerts") this.log({ event: "feed_ok", feed, bytes: bytes.length, remaining: res.headers.get("ratelimit-remaining") });
      return bytes;
    } catch (err) {
      // A network exception can include the entire request URL.
      this.log({ event: "feed_error", feed, error: err instanceof Error ? err.name : "unknown" });
      return null;
    }
  }

  private build(state: PollerState, now: number): Snapshot {
    const muniTripsNow = this.putOff(markOnTrip(state.muniTrips, state.tripOfVehicle), state.muniVehicles, now)
      .map((t) => ({ ...t, stops: t.stops.filter((s) => s.depart >= now) })).filter((t) => t.stops.length > 0);
    let bart: { vehicles: Vehicle[]; trips: TripPrediction[] } = { vehicles: [], trips: [] };
    if (state.bartFeed) {
      try {
        bart = normaliseBart(fromBase64(state.bartFeed), this.deps.staticData, now, this.deps.index);
      } catch (err) {
        this.log({ event: "bart_estimate_error", error: err instanceof Error ? err.name : String(err) });
      }
    }
    return {
      generatedAt: now,
      vehicles: [...corridorVehicles(state.muniVehicles, muniTripsNow, this.deps.staticData.bounds), ...bart.vehicles],
      trips: [...muniTripsNow, ...bart.trips],
      stale: {
        muni: this.behind(state, "muniPositions", now) || this.behind(state, "muniTrips", now),
        bart: this.behind(state, "bart", now),
      },
      fetchedAt: { ...state.ok },
    };
  }
}
