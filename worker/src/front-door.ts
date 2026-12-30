// Until the live website opens (SITE_OPEN in accounts/config.ts), the map's page is only for people with
// access. Everyone else gets web/public/closed.html in its place. The live data has its own check.
import { accountsConfig } from "./accounts/config";
import { reason } from "./accounts/http";
import type { Log } from "./axiom";
import { type BillingDeps, hasAccess } from "./billing/routes";
import type { ServeEnv } from "./serve";

/** What the page says about the sign-in that led back to it, by the result in the address. */
const SAID: Record<string, string> = {
  uninvited: "That account isn’t on the invited list. Tiny Transit isn’t open to everyone yet.",
  expired: "That sign-in took too long. Please sign in again.",
  failed: "We couldn’t sign you in. Please try again.",
  cancelled: "Sign-in was cancelled.",
};
const SLOT = "<!-- said -->";

/** Null leaves the request to the usual files. */
export async function frontDoor(request: Request, env: ServeEnv, log: Log, overrides: Partial<BillingDeps> = {}): Promise<Response | null> {
  const url = new URL(request.url);
  const worker = url.pathname === "/sw.js";
  if ((url.pathname !== "/" && !worker) || (request.method !== "GET" && request.method !== "HEAD")) return null;
  let known = false;
  try {
    const accounts = accountsConfig(env);
    if (!accounts || accounts.open) return null;
    known = !worker && await hasAccess(request, env, accounts, { log, ...overrides });
  } catch (err) {
    // Closed stays closed when the database can't be asked.
    log(JSON.stringify({ event: "front_door_failed", error: reason(err) }));
  }
  if (known) return null;
  const file = await env.ASSETS.fetch(new Request(new URL(worker ? "/closed-sw.js" : "/closed", url)));
  const headers = new Headers(file.headers);
  headers.delete("etag");
  headers.delete("content-length");
  headers.set("cache-control", "no-store");
  const result = url.searchParams.get("signin") ?? "";
  const said = !worker && Object.hasOwn(SAID, result) ? `<p class="note" role="alert">${SAID[result]}</p>` : "";
  return new Response(request.method === "HEAD" ? null : (await file.text()).replace(SLOT, said), { status: file.status, headers });
}
