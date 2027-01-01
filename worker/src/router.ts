// HTTP routes. Anything outside /api/ goes to static assets (null here).
import type { CityContext } from "../../shared/src/city-weather";
import type { Snapshot } from "../../shared/src/contract";
import type { Log } from "./axiom";
import type { BartTrains } from "./bart-details";
import type { MuniSpacing } from "./muni-spacing";
import type { CityFeed, Health } from "./poller";
import type { PublicView } from "./public-data";
import { scheduleDays } from "./upkeep";

export interface ApiDeps {
  /** `patient`: waits for Muni's predictions as well. */
  sfVehicles: (buses: boolean | "regional", patient?: boolean) => Promise<CityFeed>;
  snapshot: () => Promise<Snapshot>;
  health: () => Promise<Health>;
  /** Each BART train's length and lateness. */
  bartTrains?: () => Promise<BartTrains>;
  /** Late, bunched and widely spaced Muni vehicles. */
  muniSpacing?: () => Promise<MuniSpacing>;
  /** The weather by neighborhood. */
  cityContext?: () => Promise<CityContext>;
  /** The free map's data, without times (public-data.ts). */
  publicJson?: (view: PublicView) => Promise<string>;
  /** Shared by everyone at one Cloudflare location. Only the free map's answers go in it. */
  cache?: { match: (key: string) => Promise<Response | undefined>; put: (key: string, response: Response) => Promise<void> };
  /** Lets that finish after the answer. */
  waitUntil?: (work: Promise<unknown>) => void;
  /** StaticData, serialised once. */
  staticJson: string;
  /** The commit that is running, for the health check. */
  revision?: string;
  /** Defaults to the console alone. */
  log?: Log;
}

/** The only addresses that are logged as they are, so nothing a visitor typed ends up in a log. */
const ROUTES = new Set(["/api/bart-trains", "/api/city-context", "/api/muni-spacing", "/api/snapshot", "/api/sf-vehicles", "/api/static", "/api/public/snapshot", "/api/public/sf-vehicles", "/api/public/service"]);
/** Seconds that one answer of the free map serves everyone. */
const SHARED = 5;

function publicView({ pathname, searchParams }: URL): PublicView | null {
  if (pathname === "/api/public/snapshot") return "snapshot";
  if (pathname === "/api/public/service") return "service";
  if (pathname !== "/api/public/sf-vehicles") return null;
  const buses = searchParams.get("buses");
  return buses === "regional" ? "regional" : buses === "1" ? "buses" : "rail";
}

const json = (body: string, status: number, cacheControl: string) =>
  new Response(body, { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": cacheControl } });

export async function handleApi(request: Request, deps: ApiDeps): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/")) return null;
  const started = Date.now();
  const response = await answer(request, url, deps);
  // An uptime check asks every few minutes. The other apps leave theirs out too.
  if (url.pathname === "/api/health") return response;
  // Like the other apps' logs: no address, browser or query, which could say who or where someone is.
  deps.log?.(JSON.stringify({
    event: "http.request",
    method: request.method,
    route: ROUTES.has(url.pathname) ? url.pathname : "unmatched",
    status: response.status,
    duration_ms: Date.now() - started,
    ...(response.headers.has("x-cache") && { cache: response.headers.get("x-cache") }),
  }));
  return response;
}

/** Whether the visitor may have it was settled before this (billing/routes.ts). It is the same for everyone. */
async function shared(view: PublicView, origin: string, deps: ApiDeps): Promise<Response> {
  const fail = (event: string, err: unknown) => (deps.log ?? console.error)(JSON.stringify({ event, view, error: err instanceof Error ? err.name : "unknown" }));
  // Our own address for it, so nothing else a visitor puts in the query makes another copy.
  const key = `${origin}/api/public/${view}?shared=1`;
  const send = (body: string, from: "HIT" | "MISS") => {
    const response = json(body, 200, "no-store");
    response.headers.set("x-cache", from);
    return response;
  };
  try {
    const kept = await deps.cache?.match(key);
    if (kept) return send(await kept.text(), "HIT");
  } catch (err) {
    fail("public_cache_failed", err);
  }
  try {
    const body = await deps.publicJson!(view);
    const put = deps.cache?.put(key, json(body, 200, `public, max-age=${SHARED}`)).catch((err) => fail("public_cache_failed", err));
    if (put) deps.waitUntil?.(put);
    return send(body, "MISS");
  } catch (err) {
    fail("public_data_failed", err);
    return json(JSON.stringify({ error: "public data unavailable" }), 503, "no-store");
  }
}

async function answer(request: Request, url: URL, deps: ApiDeps): Promise<Response> {
  const { pathname, searchParams } = url;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json(JSON.stringify({ error: "method not allowed" }), 405, "no-store");
  }
  if (pathname === "/api/snapshot" || pathname === "/api/sf-vehicles") {
    const city = pathname === "/api/sf-vehicles";
    try {
      // Installed v0.24 apps reserve label space even for an unknown vehicle.
      // Keep their unqualified URL rail-only. Both views share the same poller.
      const buses = searchParams.get("buses");
      const result = city ? await deps.sfVehicles(buses === "regional" ? buses : buses === "1") : await deps.snapshot();
      return json(JSON.stringify(result), 200, "no-store");
    } catch (err) {
      (deps.log ?? console.error)(JSON.stringify({ event: city ? "sf_vehicles_failed" : "snapshot_failed", error: err instanceof Error ? err.name : "unknown" }));
      return json(JSON.stringify({ error: "snapshot unavailable" }), 503, "no-store");
    }
  }
  if (pathname === "/api/bart-trains" && deps.bartTrains) {
    try {
      return json(JSON.stringify(await deps.bartTrains()), 200, "no-store");
    } catch (err) {
      (deps.log ?? console.error)(JSON.stringify({ event: "bart_trains_failed", error: err instanceof Error ? err.name : "unknown" }));
      return json(JSON.stringify({ error: "BART trains unavailable" }), 503, "no-store");
    }
  }
  if (pathname === "/api/muni-spacing" && deps.muniSpacing) {
    try {
      return json(JSON.stringify(await deps.muniSpacing()), 200, "no-store");
    } catch (err) {
      (deps.log ?? console.error)(JSON.stringify({ event: "muni_spacing_failed", error: err instanceof Error ? err.name : "unknown" }));
      return json(JSON.stringify({ error: "Muni spacing unavailable" }), 503, "no-store");
    }
  }
  if (pathname === "/api/city-context" && deps.cityContext) {
    try {
      return json(JSON.stringify(await deps.cityContext()), 200, "no-store");
    } catch (err) {
      (deps.log ?? console.error)(JSON.stringify({ event: "city_context_failed", error: err instanceof Error ? err.name : "unknown" }));
      return json(JSON.stringify({ error: "weather unavailable" }), 503, "no-store");
    }
  }
  const view = publicView(url);
  if (view && deps.publicJson) return shared(view, url.origin, deps);
  if (pathname === "/api/health") {
    // For uptime checks, which read the status code.
    try {
      const health = await deps.health();
      return json(JSON.stringify({ ...health, schedules: scheduleDays(Math.floor(Date.now() / 1000)), revision: deps.revision }), health.status === "down" ? 503 : 200, "no-store");
    } catch (err) {
      (deps.log ?? console.error)(JSON.stringify({ event: "health_failed", error: err instanceof Error ? err.name : "unknown" }));
      return json(JSON.stringify({ status: "down" }), 503, "no-store");
    }
  }
  if (pathname === "/api/static") return json(deps.staticJson, 200, "public, max-age=300");
  return json(JSON.stringify({ error: "not found" }), 404, "no-store");
}
