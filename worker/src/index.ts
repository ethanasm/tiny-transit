// Worker entry and the one Durable Object. A single instance is deliberate: the 511 rate
// limit is per token, so all polling for the corridor has to go through one place.
import { DurableObject, waitUntil } from "cloudflare:workers";
import staticData from "../../shared/data/static.json";
import tripIndex from "../../shared/data/trip-index.json";
import type { Snapshot } from "../../shared/src/contract";
import type { BillingEnv } from "./billing/config";
import { runJobs } from "./billing/jobs";
import { initialState, Poller, type PollerState, type PollerStore } from "./poller";
import { serve } from "./serve";
import { setupCheckOnce } from "./setup-check";
import { type AxiomEnv, createLog } from "./axiom";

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

export class TransitHub extends DurableObject<Env> {
  private readonly poller: Poller;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.poller = new Poller({
      fetch: (url, init) => fetch(url, init),
      token: env.API_511_TOKEN ?? "",
      staticData,
      index: tripIndex,
      store: sqlStore(ctx.storage),
      log: logTo(env),
    });
    // Temporary, and nobody waits for it: see setup-check.ts.
    ctx.waitUntil(setupCheckOnce(env as Env & BillingEnv, ctx.storage, { fetch: (url, init) => fetch(url, init), log: logTo(env) }));
  }

  async sfVehicles(buses: boolean | "regional") {
    return this.poller.sfVehicles(Math.floor(Date.now() / 1000), buses);
  }

  async health() {
    return this.poller.health(Math.floor(Date.now() / 1000));
  }

  async snapshot(): Promise<Snapshot> {
    return this.poller.snapshot(Math.floor(Date.now() / 1000));
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    const hub = env.TRANSIT.getByName("corridor");
    return serve(request, env as Env & BillingEnv, {
      sfVehicles: (buses) => hub.sfVehicles(buses),
      snapshot: () => hub.snapshot(),
      health: () => hub.health(),
    }, logTo(env), waitUntil);
  },
  async scheduled(_event, env): Promise<void> {
    await runJobs(env as Env & BillingEnv, { log: logTo(env), waitUntil });
  },
} satisfies ExportedHandler<Env>;
