// Until the live website opens (SITE_OPEN in accounts/config.ts), the map's page is only for people with
// access, or on the SIGN_IN_PEOPLE list. Everyone else gets web/public/closed.html in its place. Once it is open, someone who isn't
// signed in gets web/public/open.html, which leads to signing in and to the demo. The live data has its
// own check.
import { priceText } from "../../shared/src/prices";
import { accountsConfig } from "./accounts/config";
import { cookie, reason, SESSION } from "./accounts/http";
import type { Log } from "./axiom";
import { on as boardOn } from "./board";
import { type BillingDeps, currencyFor, mayEnter } from "./billing/routes";
import type { ServeEnv } from "./serve";

/** What the page says about the sign-in that led back to it, by the result in the address. */
const SAID: Record<string, string> = {
  uninvited: "That account isn’t on the invited list. Tiny Transit isn’t open to everyone yet.",
  expired: "That sign-in took too long. Please sign in again.",
  failed: "We couldn’t sign you in. Please try again.",
  cancelled: "Sign-in was cancelled.",
};
/** Once it is open, only test mode has a list. */
const SAID_OPEN: Record<string, string> = { ...SAID, uninvited: "That account can’t sign in here. Please use a different one." };
/** An address with one of these is for the map: the demo, or a trip someone shared. */
const FOR_THE_MAP = ["demo", "from", "to"];
/** A screen that shows Metro Board is never signed in itself. It gets the page, and its data has its own check. */
const FOR_A_SCREEN = "board";
/** In web/public/open.html, and what it says while sales are stopped. */
const UNSOLD = "Not sold on our website in your country yet.";
const STOPPED = "Subscriptions aren’t on sale here right now.";
const SLOT = "<!-- said -->";

/** Null leaves the request to the usual files. */
export async function frontDoor(request: Request, env: ServeEnv, log: Log, overrides: Partial<BillingDeps> = {}): Promise<Response | null> {
  const url = new URL(request.url);
  // The open website's front page has prices, so it is only ever seen at /, once that is so.
  if (url.pathname === "/open" || url.pathname === "/open.html") return Response.redirect(new URL("/", url).href, 302);
  const worker = url.pathname === "/sw.js";
  if ((url.pathname !== "/" && !worker) || (request.method !== "GET" && request.method !== "HEAD")) return null;
  let known = false;
  let open = false;
  let edit = (html: string) => html;
  try {
    const accounts = accountsConfig(env);
    if (!accounts) return null;
    open = accounts.open;
    if (!worker && boardOn(env) && url.searchParams.has(FOR_A_SCREEN)) return null;
    if (open) {
      if (worker || cookie(request, SESSION) || FOR_THE_MAP.some((name) => url.searchParams.has(name))) return null;
      const currency = currencyFor(request, env, accounts);
      edit = (html) => !accounts.selling ? html.replace("<html", "<html data-unsold").replace(UNSOLD, STOPPED)
        : !currency ? html.replace("<html", "<html data-unsold")
        : (["monthly", "yearly"] as const).reduce((page, plan) => page.replaceAll(priceText("usd", plan), priceText(currency, plan)), currency === "usd" ? html : html.replace("Plus tax where it applies", "VAT included"));
    } else known = !worker && await mayEnter(request, env, accounts, { log, ...overrides });
  } catch (err) {
    // Closed stays closed when the database can't be asked.
    log(JSON.stringify({ event: "front_door_failed", error: reason(err) }));
  }
  if (known) return null;
  const file = await env.ASSETS.fetch(new Request(new URL(worker ? "/closed-sw.js" : open ? "/open" : "/closed", url)));
  const headers = new Headers(file.headers);
  headers.delete("etag");
  headers.delete("content-length");
  headers.set("cache-control", "no-store");
  const result = url.searchParams.get("signin") ?? "";
  const said = !worker && Object.hasOwn(SAID, result) ? `<p class="note" role="alert">${(open ? SAID_OPEN : SAID)[result]}</p>` : "";
  return new Response(request.method === "HEAD" ? null : edit((await file.text()).replace(SLOT, said)), { status: file.status, headers });
}
