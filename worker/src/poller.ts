// Shares one set of feed requests between the corridor and city views.
// Plain TypeScript with its I/O passed in, so it runs under Node tests and inside the Durable Object.
import { normaliseBart } from "../../shared/src/bart";
import type { Snapshot, StaticData, TripPrediction, Vehicle } from "../../shared/src/contract";
import { decodeFeed } from "../../shared/src/gtfsrt";
import type { TripIndex } from "../../shared/src/lines";
import { markOnTrip, muniTrips, muniVehicles } from "../../shared/src/muni";
import { type Feed, type FetchState, INTERVALS, type PositionBudget, type RequestFeed, reserve, type Scope } from "./budget";
import { cityBart, cityPositions, regionalPositions, type CityVehicle } from "./sf-vehicles";

const BART_URL = "https://api.bart.gov/gtfsrt/tripupdate.aspx";
const TRANSIT_URL = { regional: "vehiclepositions", muniPositions: "vehiclepositions", muniTrips: "tripupdates" } as const;
const MAX_FEED_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
/** How long a visitor waits for a refresh when there is recent data to show instead. */
const REFRESH_WAIT_MS = 1_000;
/** Seconds after which data is too old to show, so a visitor waits for the refresh itself. */
const TOO_OLD = 600;

interface Refresh {
  done: Promise<void>;
  /** There was nothing recent to show when this began, so visitors wait for it to finish. */
  needed: boolean;
}

export interface PollerState {
  /** Last attempt per feed, so failures are not retried before they are due. */
  attempts: FetchState;
  /** Last success per feed. */
  ok: FetchState;
  /** Whether the last attempt per feed failed. */
  failed: Record<Feed, boolean>;
  positionBudget: PositionBudget;
  cityMuni: CityVehicle[];
  caltrain: CityVehicle[];
  regionalBuses: CityVehicle[];
  directCaltrain: boolean;
  bartTime: number | null;
  muniVehicles: Vehicle[];
  tripOfVehicle: Record<string, string>;
  muniTrips: TripPrediction[];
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
  staticData: StaticData;
  index: TripIndex;
  store: PollerStore;
  log?: (line: string) => void;
}

const empty = (): FetchState => ({ muniPositions: null, muniTrips: null, bart: null });

export function initialState(): PollerState {
  return {
    attempts: empty(),
    ok: empty(),
    failed: { muniPositions: false, muniTrips: false, bart: false },
    positionBudget: { caltrain: null, requests: [] },
    cityMuni: [],
    caltrain: [],
    regionalBuses: [],
    directCaltrain: false,
    bartTime: null,
    muniVehicles: [],
    tripOfVehicle: {},
    muniTrips: [],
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

export class Poller {
  private state: PollerState | null = null;
  private loading: Promise<PollerState> | null = null;
  private readonly inflight = new Map<RequestFeed, Refresh>();
  private writing = Promise.resolve();

  constructor(private readonly deps: PollerDeps) {}

  async snapshot(now: number): Promise<Snapshot> {
    return this.build(await this.update(now, "corridor"), now);
  }

  async sfVehicles(now: number, buses: boolean | "regional" = false): Promise<{ vehicles: CityVehicle[] }> {
    const state = await this.update(now, "city");
    // Market already gets Muni and BART from its own snapshot. Reuse the
    // same regional poll as All SF without rebuilding the rail fleet.
    if (buses === "regional") {
      return { vehicles: state.regionalBuses.filter(v =>
        v.lat != null && v.lon != null && v.bearing != null && now - v.time < 600) };
    }
    // Rows stored before the identity field was added expire on the next poll.
    const vehicles = [...state.cityMuni, ...state.caltrain, ...(buses ? state.regionalBuses : [])].filter(
      (v) => v.id && now - v.time < 600 && (buses || v.mode !== "bus"),
    );
    const time = state.bartTime ?? state.ok.bart;
    if (state.bartFeed && time !== null && now - time < 600) {
      try {
        vehicles.push(...cityBart(fromBase64(state.bartFeed), this.deps.index, now, time));
      } catch (err) {
        this.log({ event: "city_bart_error", error: err instanceof Error ? err.name : "unknown" });
      }
    }
    return { vehicles };
  }

  private async update(now: number, scope: Scope): Promise<PollerState> {
    const state = await this.load();
    const until = Date.now() + REFRESH_WAIT_MS;
    // Share BART and Muni positions. A view never waits for the other
    // view's private feed, even when they began in one refresh.
    const skip = scope === "city" ? "muniTrips" : "regional";
    for (;;) {
      const waiting = [...this.inflight].filter(([feed, r]) => feed !== skip && (r.needed || Date.now() < until));
      if (!waiting.length) break;
      await this.wait(waiting.map(([, r]) => r), until);
    }
    const lastRegional = state.positionBudget.caltrain;
    const feeds = reserve(state.attempts, state.positionBudget, now, scope);
    if (feeds.length) {
      // Publish every promise before yielding, but spend no request until
      // its reservation is durable. A restart must not spend it twice.
      const reserved = this.save(state);
      await this.wait(feeds.map((feed) => {
        // The regional feed keeps no success time, so its last attempt stands in. After a failure
        // there is no reason to expect the next try to be quick, so nobody waits long for it.
        const last = feed === "regional" ? lastRegional : state.ok[feed];
        const failed = feed !== "regional" && state.failed[feed];
        const refresh: Refresh = {
          needed: !failed && (last === null || now - last >= TOO_OLD),
          done: reserved.then(() => this.refresh(state, feed, now)).finally(() => {
            if (this.inflight.get(feed) === refresh) this.inflight.delete(feed);
          }),
        };
        this.inflight.set(feed, refresh);
        return refresh;
      }), until);
    }
    return state;
  }

  // A slow feed must not hold up visitors who can be shown the last good data. It carries on in the
  // background, where pending I/O keeps the Durable Object alive, and the next visit gets the result.
  private async wait(refreshes: Refresh[], until: number): Promise<void> {
    let timer!: ReturnType<typeof setTimeout>;
    const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, Math.max(0, until - Date.now()))));
    try {
      await Promise.all(refreshes.map((r) => (r.needed ? r.done : Promise.race([r.done, late]))));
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
    this.loading ??= this.deps.store.load().then((s) => (this.state = s ?? initialState()));
    return this.loading;
  }

  private log(event: Record<string, unknown>): void {
    let line = JSON.stringify(event);
    if (this.deps.token) line = line.split(this.deps.token).join("[redacted]");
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
        if (feed === "muniPositions") {
          const v = muniVehicles(decoded, this.deps.staticData, now, this.deps.index);
          state.muniVehicles = v.vehicles;
          state.tripOfVehicle = v.tripOfVehicle;
          state.cityMuni = cityPositions(decoded, "muni", now, state.cityMuni);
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
        } else {
          state.bartFeed = toBase64(bytes);
          state.bartTime = Math.min(decoded.timestamp || now, now);
        }
        ok = true;
      } catch (err) {
        this.log({ event: "feed_error", feed, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
      }
    }
    if (feed === "regional") {
      if (direct || !ok) state.directCaltrain = !direct;
    } else {
      state.failed[feed] = !ok;
      if (ok) state.ok[feed] = now;
    }
    await this.save(state);
  }

  private async fetchFeed(feed: RequestFeed, direct: boolean): Promise<Uint8Array | null> {
    let url: string;
    if (feed === "bart") url = BART_URL;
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
      if (feed !== "bart") this.log({ event: "feed_ok", feed, bytes: bytes.length, remaining: res.headers.get("ratelimit-remaining") });
      return bytes;
    } catch (err) {
      // A network exception can include the entire request URL.
      this.log({ event: "feed_error", feed, error: err instanceof Error ? err.name : "unknown" });
      return null;
    }
  }

  private build(state: PollerState, now: number): Snapshot {
    const old = (feed: Feed) => state.ok[feed] === null || now - state.ok[feed]! > 2 * INTERVALS[feed];
    const muniTripsNow = markOnTrip(
      state.muniTrips.map((t) => ({ ...t, stops: t.stops.filter((s) => s.depart >= now) })).filter((t) => t.stops.length > 0),
      state.tripOfVehicle,
    );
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
      vehicles: [...state.muniVehicles, ...bart.vehicles],
      trips: [...muniTripsNow, ...bart.trips],
      stale: {
        muni: state.failed.muniPositions || state.failed.muniTrips || old("muniPositions") || old("muniTrips"),
        bart: state.failed.bart || old("bart"),
      },
      fetchedAt: { ...state.ok },
    };
  }
}
