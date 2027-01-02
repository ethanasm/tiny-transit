// Worker entry and the one Durable Object. A single instance is deliberate: the 511 rate
// limit is per token, so all polling for the corridor has to go through one place.
import { DurableObject, waitUntil } from "cloudflare:workers";
import staticData from "../../shared/data/static.json";
import tripIndex from "../../shared/data/trip-index.json";
import type { Snapshot } from "../../shared/src/contract";
import type { BillingEnv } from "./billing/config";
import { runJobs } from "./billing/jobs";
import muniSchedule from "./muni-schedule.json";
import { CityWeather, type WeatherState, type WeatherStore } from "./context";
import { MuniSchedule } from "./muni-schedule";
import { initialState, Poller, type PollerState, type PollerStore } from "./poller";
import type { PublicView } from "./public-data";
import { serve } from "./serve";
import { clearRides } from "./share";
import { type AxiomEnv, createLog } from "./axiom";
import { clearBoards } from "./board";
import { TICK, type TrackedTrip, TripPushes, type TripStore } from "./trip-push";
import { dailyLine } from "./upkeep";

interface BartEnv {
  /** Our own key for BART's older API. Without it the one BART prints for everyone is used. */
  BART_API_KEY?: string;
  BART_PUBLIC_KEY?: string;
}

const logTo = (env: AxiomEnv) => createLog(env, { fetch: (url, init) => fetch(url, init), waitUntil });

/** Keeps the poller state in one SQLite row of the Durable Object. */
function sqlStore(storage: DurableObjectStorage): PollerStore {
  storage.sql.exec("CREATE TABLE IF NOT EXISTS poller_state (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)");
  return {
    async load() {
      const row = storage.sql.exec<{ json: string }>("SELECT json FROM poller_state WHERE id = 1").toArray()[0];
      return row ? ({ ...initialState(), ...(JSON.parse(row.json) as Partial<PollerState>) } as PollerState) : null;
    },
    async save(state) {
      storage.sql.exec("INSERT OR REPLACE INTO poller_state (id, json) VALUES (1, ?)", JSON.stringify(state));
    },
  };
}

/** The trips that iPhones are told about, and Apple's token for our key. */
function tripStore({ sql }: DurableObjectStorage): TripStore {
  sql.exec("CREATE TABLE IF NOT EXISTS trip_updates (key TEXT PRIMARY KEY, json TEXT NOT NULL)");
  sql.exec("CREATE TABLE IF NOT EXISTS push_auth (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)");
  const read = <T>(rows: { json: string }[]) => rows.map((r) => JSON.parse(r.json) as T);
  return {
    all: () => read<TrackedTrip>(sql.exec<{ json: string }>("SELECT json FROM trip_updates ORDER BY key").toArray()),
    get: (key) => read<TrackedTrip>(sql.exec<{ json: string }>("SELECT json FROM trip_updates WHERE key = ?", key).toArray())[0] ?? null,
    put: (trip) => void sql.exec("INSERT OR REPLACE INTO trip_updates (key, json) VALUES (?, ?)", trip.key, JSON.stringify(trip)),
    remove: (key) => void sql.exec("DELETE FROM trip_updates WHERE key = ?", key),
    auth: () => read<ReturnType<TripStore["auth"]>>(sql.exec<{ json: string }>("SELECT json FROM push_auth").toArray())[0] ?? null,
    saveAuth: (auth) => void (auth ? sql.exec("INSERT OR REPLACE INTO push_auth (id, json) VALUES (1, ?)", JSON.stringify(auth)) : sql.exec("DELETE FROM push_auth")),
  };
}

/** A row of its own, so the weather can't crowd the poller's state. */
function weatherStore(storage: DurableObjectStorage): WeatherStore {
  storage.sql.exec("CREATE TABLE IF NOT EXISTS weather_state (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)");
  return {
    load() {
      const row = storage.sql.exec<{ json: string }>("SELECT json FROM weather_state WHERE id = 1").toArray()[0];
      return row ? (JSON.parse(row.json) as WeatherState) : null;
    },
    save(state) {
      storage.sql.exec("INSERT OR REPLACE INTO weather_state (id, json) VALUES (1, ?)", JSON.stringify(state));
    },
  };
}

export class TransitHub extends DurableObject<Env> {
  private readonly poller: Poller;
  /** Made only once it is needed, so that nothing is written while it is switched off. */
  private pushes: TripPushes | null = null;
  private readonly weather: CityWeather;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.poller = new Poller({
      fetch: (url, init) => fetch(url, init),
      token: env.API_511_TOKEN ?? "",
      bartKey: (env as Env & BartEnv).BART_API_KEY || (env as Env & BartEnv).BART_PUBLIC_KEY,
      staticData,
      index: tripIndex,
      schedule: new MuniSchedule(muniSchedule),
      store: sqlStore(ctx.storage),
      log: logTo(env),
    });
    this.weather = new CityWeather({ fetch: (url, init) => fetch(url, init), store: weatherStore(ctx.storage), log: logTo(env) });
  }

  async sfVehicles(buses: boolean | "regional", patient = false) {
    return this.poller.sfVehicles(Math.floor(Date.now() / 1000), buses, patient);
  }

  async health() {
    const now = Math.floor(Date.now() / 1000);
    return { ...(await this.poller.health(now)), weather: this.weather.health(now) };
  }

  async cityContext() {
    return this.weather.context(Math.floor(Date.now() / 1000));
  }

  async publicJson(view: PublicView) {
    return this.poller.publicJson(Math.floor(Date.now() / 1000), view);
  }

  async bartTrains() {
    return this.poller.bartTrains(Math.floor(Date.now() / 1000));
  }

  async muniSpacing() {
    return this.poller.muniSpacing(Math.floor(Date.now() / 1000));
  }

  async ride(vehicle: string, trip?: string) {
    return this.poller.ride(Math.floor(Date.now() / 1000), vehicle, trip);
  }

  private trips(): TripPushes {
    return (this.pushes ??= new TripPushes(this.env as Env & BillingEnv, {
      store: tripStore(this.ctx.storage),
      fetch: (url, init) => fetch(url, init),
      log: logTo(this.env),
      trains: (now, caltrain) => this.poller.sfVehicles(now, false, false, caltrain ? "city" : "corridor"),
    }));
  }

  async trackTrip(trip: TrackedTrip) {
    const kept = this.trips().track(trip);
    if (typeof kept === "number" && (await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + TICK * 1000);
    return kept;
  }

  async dropTrip(key: string) {
    this.trips().drop(key);
  }

  async dropTripsOf(maker: string) {
    this.trips().dropOf(maker);
  }

  /** Runs while anyone has a trip under way, and then no more. */
  async alarm(): Promise<void> {
    const next = await this.trips().tick(Math.floor(Date.now() / 1000));
    if (next !== null) await this.ctx.storage.setAlarm(Date.now() + next * 1000);
  }

  async snapshot(): Promise<Snapshot> {
    return this.poller.snapshot(Math.floor(Date.now() / 1000));
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    const hub = env.TRANSIT.getByName("corridor");
    return serve(request, env as Env & BillingEnv, {
      sfVehicles: (buses, patient) => hub.sfVehicles(buses, patient),
      snapshot: () => hub.snapshot(),
      health: () => hub.health(),
      bartTrains: () => hub.bartTrains(),
      muniSpacing: () => hub.muniSpacing(),
      cityContext: () => hub.cityContext(),
      publicJson: (view) => hub.publicJson(view),
      ride: (vehicle, trip) => hub.ride(vehicle, trip),
      trackTrip: (trip) => hub.trackTrip(trip),
      dropTrip: (key) => hub.dropTrip(key),
      dropTripsOf: (maker) => hub.dropTripsOf(maker),
      cache: caches.default,
    }, logTo(env), waitUntil);
  },
  async scheduled(_event, env): Promise<void> {
    const log = logTo(env);
    await dailyLine(Math.floor(Date.now() / 1000), () => env.TRANSIT.getByName("corridor").health(), log, (env as Env & BillingEnv).REVISION);
    await clearRides(env as Env & BillingEnv, { log });
    await clearBoards(env as Env & BillingEnv, { log });
    await runJobs(env as Env & BillingEnv, { log, waitUntil });
  },
} satisfies ExportedHandler<Env>;
