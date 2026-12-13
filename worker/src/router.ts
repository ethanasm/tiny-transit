// HTTP routes. Anything outside /api/ goes to static assets (null here).
import type { Snapshot } from "../../shared/src/contract";

export interface ApiDeps {
  snapshot: () => Promise<Snapshot>;
  /** StaticData, serialised once. */
  staticJson: string;
}

const json = (body: string, status: number, cacheControl: string) =>
  new Response(body, { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": cacheControl } });

export async function handleApi(request: Request, deps: ApiDeps): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith("/api/")) return null;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json(JSON.stringify({ error: "method not allowed" }), 405, "no-store");
  }
  if (pathname === "/api/snapshot") {
    try {
      return json(JSON.stringify(await deps.snapshot()), 200, "no-store");
    } catch (err) {
      console.error(JSON.stringify({ event: "snapshot_failed", error: err instanceof Error ? err.name : "unknown" }));
      return json(JSON.stringify({ error: "snapshot unavailable" }), 503, "no-store");
    }
  }
  if (pathname === "/api/static") return json(deps.staticJson, 200, "public, max-age=300");
  return json(JSON.stringify({ error: "not found" }), 404, "no-store");
}
