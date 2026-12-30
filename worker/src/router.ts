// HTTP routes. Anything outside /api/ goes to static assets (null here).
import type { Snapshot } from "../../shared/src/contract";
import type { Log } from "./axiom";
import type { CityFeed, Health } from "./poller";

export interface ApiDeps {
  sfVehicles: (buses: boolean | "regional") => Promise<CityFeed>;
  snapshot: () => Promise<Snapshot>;
  health: () => Promise<Health>;
  /** StaticData, serialised once. */
  staticJson: string;
  /** Defaults to the console alone. */
  log?: Log;
}

/** The only addresses that are logged as they are, so nothing a visitor typed ends up in a log. */
const ROUTES = new Set(["/api/snapshot", "/api/sf-vehicles", "/api/static"]);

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
  }));
  return response;
}

async function answer(request: Request, { pathname, searchParams }: URL, deps: ApiDeps): Promise<Response> {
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
  if (pathname === "/api/health") {
    // For uptime checks, which read the status code.
    try {
      const health = await deps.health();
      return json(JSON.stringify(health), health.status === "down" ? 503 : 200, "no-store");
    } catch (err) {
      (deps.log ?? console.error)(JSON.stringify({ event: "health_failed", error: err instanceof Error ? err.name : "unknown" }));
      return json(JSON.stringify({ status: "down" }), 503, "no-store");
    }
  }
  if (pathname === "/api/static") return json(deps.staticJson, 200, "public, max-age=300");
  return json(JSON.stringify({ error: "not found" }), 404, "no-store");
}
