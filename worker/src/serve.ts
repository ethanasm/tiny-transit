// One request, in order: accounts, payment and the pass, the transit data, the closed website's front
// page, then the page's files.
import staticData from "../../shared/data/static.json";
import { handleAccounts } from "./accounts/routes";
import type { Log } from "./axiom";
import { handleBoard } from "./board";
import type { BillingEnv } from "./billing/config";
import { accountHooks, handleBilling } from "./billing/routes";
import { frontDoor } from "./front-door";
import { type ApiDeps, handleApi } from "./router";
import { forgetRides, handleShare, type RideData, ridePage } from "./share";
import { forgetTrips, handleTripPush, type TripData } from "./trip-push";

const STATIC_JSON = JSON.stringify(staticData);

/** Where the transit data comes from: the agencies, by way of the TransitHub. */
export type TransitData = Pick<ApiDeps, "sfVehicles" | "snapshot" | "health" | "bartTrains" | "muniSpacing" | "cityContext" | "publicJson" | "cache"> & RideData & TripData;

export type ServeEnv = BillingEnv & { ASSETS: { fetch: (request: Request) => Promise<Response> } };

export async function serve(request: Request, env: ServeEnv, data: TransitData, log: Log, waitUntil: (work: Promise<unknown>) => void): Promise<Response> {
  const hooks = accountHooks(env, { log, waitUntil });
  const afterDelete = async (userId: string) => {
    await hooks.afterDelete(userId);
    await forgetRides(userId, env, log);
    await forgetTrips(userId, env, data, log);
  };
  // The first two are null for every request while the paid app is switched off (no BILLING_MODE).
  // Switched on, the second also turns away live data requests without a pass.
  return (await handleAccounts(request, env, { log, ...hooks, afterDelete }))
    ?? (await handleBilling(request, env, { log, waitUntil }))
    ?? (await handleShare(request, env, data, { log, waitUntil }))
    ?? (await handleTripPush(request, env, data, { log, waitUntil }))
    ?? (await handleBoard(request, env, data, { log, waitUntil }))
    ?? (await handleApi(request, { ...data, staticJson: STATIC_JSON, log, waitUntil, revision: env.REVISION }))
    ?? (await frontDoor(request, env, log, { waitUntil }))
    ?? (await ridePage(request, env))
    ?? env.ASSETS.fetch(request);
}
