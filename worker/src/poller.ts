// Fetches the three feeds when due and assembles the corridor snapshot.
// Plain TypeScript with its I/O passed in, so it runs under Node tests and inside the Durable Object.
import { normaliseBart } from "../../shared/src/bart";
import type { Snapshot, StaticData, TripPrediction, Vehicle } from "../../shared/src/contract";
import { decodeFeed } from "../../shared/src/gtfsrt";
import type { TripIndex } from "../../shared/src/lines";
import { markOnTrip, muniTrips, muniVehicles } from "../../shared/src/muni";
import { type Feed, type FetchState, INTERVALS, nextFetches } from "./budget";

const BART_URL = "https://api.bart.gov/gtfsrt/tripupdate.aspx";
const MUNI_URL = { muniPositions: "vehiclepositions", muniTrips: "tripupdates" } as const;
const MAX_FEED_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;

export interface PollerState {
  /** Last attempt per feed, so failures are not retried before they are due. */
  attempts: FetchState;
  /** Last success per feed. */
  ok: FetchState;
  /** Whether the last attempt per feed failed. */
  failed: Record<Feed, boolean>;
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
  private inflight: Promise<void> | null = null;

  constructor(private readonly deps: PollerDeps) {}

  async snapshot(now: number): Promise<Snapshot> {
    const state = await this.load();
    const due = nextFetches(state.attempts, now);
    if (due.muniPositions || due.muniTrips || due.bart) {
      // One refresh at a time: a visitor arriving mid-refresh waits for it rather than fetching again.
      if (!this.inflight) this.inflight = this.refresh(state, due, now).finally(() => (this.inflight = null));
      await this.inflight;
    }
    return this.build(state, now);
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

  private async refresh(state: PollerState, due: Record<Feed, boolean>, now: number): Promise<void> {
    const feeds = (Object.keys(due) as Feed[]).filter((f) => due[f]);
    // Persist the attempt before spending the request, so a restart cannot spend it twice.
    for (const f of feeds) state.attempts[f] = now;
    await this.deps.store.save(state);

    const results = await Promise.all(feeds.map(async (f) => [f, await this.fetchFeed(f)] as const));
    for (const [feed, bytes] of results) {
      let ok = false;
      if (bytes) {
        try {
          const decoded = decodeFeed(bytes);
          if (feed === "muniPositions") {
            const v = muniVehicles(decoded, this.deps.staticData, now, this.deps.index);
            state.muniVehicles = v.vehicles;
            state.tripOfVehicle = v.tripOfVehicle;
          } else if (feed === "muniTrips") {
            state.muniTrips = muniTrips(decoded, this.deps.staticData, now, this.deps.index);
          } else {
            state.bartFeed = toBase64(bytes);
          }
          ok = true;
        } catch (err) {
          this.log({ event: "feed_error", feed, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
        }
      }
      state.failed[feed] = !ok;
      if (ok) state.ok[feed] = now;
    }
    await this.deps.store.save(state);
  }

  private async fetchFeed(feed: Feed): Promise<Uint8Array | null> {
    let url: string;
    if (feed === "bart") url = BART_URL;
    else {
      if (!this.deps.token) {
        this.log({ event: "feed_error", feed, error: "API_511_TOKEN is not set" });
        return null;
      }
      url = `https://api.511.org/transit/${MUNI_URL[feed]}?api_key=${encodeURIComponent(this.deps.token)}&agency=SF`;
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
      this.log({ event: "feed_error", feed, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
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
