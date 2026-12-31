// The private test copy, for trying sign-in and payment with the providers' test modes. It plays
// recorded trains in place of live ones, so it has no 511 token and takes nothing from the live
// site's allowance. Deployed with worker/wrangler.test.jsonc; delete both once payment is live.
import recording from "../../web/public/demo/sf.json";
import recorded from "../../shared/fixtures/snapshot.recorded.json";
import type { Snapshot } from "../../shared/src/contract";
import { type DemoRecording, playDemo, shifted } from "../../shared/src/demo";
import { createLog } from "./axiom";
import type { CityFeed, Health } from "./poller";
import { serve, type ServeEnv, type TransitData } from "./serve";

/** The Market Street recording is one moment, so it starts again before its trains look old. */
const REPEAT = 60;

export function replay(now: () => number): TransitData {
  const city = playDemo(recording as unknown as DemoRecording, 0);
  return {
    async sfVehicles(buses) {
      const { vehicles, upcoming } = city(now()) as unknown as Required<Pick<CityFeed, "vehicles" | "upcoming">>;
      if (buses === "regional") return { vehicles: vehicles.filter((v) => v.lat != null && v.lon != null && v.bearing != null) };
      return { vehicles: buses ? vehicles : vehicles.filter((v) => v.mode !== "bus"), upcoming, stale: { muni: false, bart: false } };
    },
    async snapshot() {
      const at = now();
      const snapshot = recorded as unknown as Snapshot;
      return { ...(shifted(snapshot, at - (at % REPEAT) - snapshot.generatedAt) as Snapshot), generatedAt: at };
    },
    health: async () => ({ status: "ok", feeds: {} }) as unknown as Health,
  };
}

/** It has no Axiom key and gets none here, so its lines stay on the console, less the ones kept off it. */
export const log = createLog({}, { fetch: (url, init) => fetch(url, init), waitUntil: () => {} });

export default {
  fetch: (request: Request, env: ServeEnv, ctx: { waitUntil: (work: Promise<unknown>) => void }) => serve(request, env, replay(() => Math.floor(Date.now() / 1000)), log, (work) => ctx.waitUntil(work)),
};
