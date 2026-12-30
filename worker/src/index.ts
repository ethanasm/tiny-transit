// Worker entry and the one Durable Object. A single instance is deliberate: the 511 rate
// limit is per token, so all polling for the corridor has to go through one place.
import { DurableObject, waitUntil } from "cloudflare:workers";
import staticData from "../../shared/data/static.json";
import tripIndex from "../../shared/data/trip-index.json";
import type { Snapshot } from "../../shared/src/contract";
import { handleAccounts } from "./accounts/routes";
import type { BillingEnv } from "./billing/config";
import { accountHooks, handleBilling } from "./billing/routes";
import { initialState, Poller, type PollerState, type PollerStore } from "./poller";
import { handleApi } from "./router";
import { type AxiomEnv, createLog } from "./axiom";

const STATIC_JSON = JSON.stringify(staticData);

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
    // Both are null for every request while the paid app is switched off (no BILLING_MODE), as it
    // is in production. Switched on, the second also turns away live data requests without a pass.
    const paid = env as Env & BillingEnv;
    const log = logTo(env);
    const answer = (await handleAccounts(request, paid, { log, ...accountHooks(paid, { log }) })) ?? (await handleBilling(request, paid, { log }));
    if (answer) return answer;
    const api = await handleApi(request, {
      sfVehicles: (buses) => env.TRANSIT.getByName("corridor").sfVehicles(buses),
      snapshot: () => env.TRANSIT.getByName("corridor").snapshot(),
      health: () => env.TRANSIT.getByName("corridor").health(),
      staticJson: STATIC_JSON,
      log,
    });
    return api ?? env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
