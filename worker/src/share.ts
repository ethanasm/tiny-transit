// A link that lets anyone watch one vehicle on one trip, until it gets to the rider's stop. Making one
// needs a subscription. Watching needs only the link, and shows what the free map would: no arrival times, and
// nothing about who made it. The link and its key travel in headers and bodies, never in an address,
// because Cloudflare keeps the addresses of some requests, and they are never logged. The headers have
// "token" and "key" in their names, which makes Cloudflare leave them out of its live log as well.
import { accountsConfig, type AccountsConfig } from "./accounts/config";
import { base64url, mac, sha256 } from "./accounts/crypto";
import type { Database } from "./accounts/d1";
import { bearer, cookie, json, readText, reason, SESSION } from "./accounts/http";
import { AccountStore } from "./accounts/store";
import type { Log } from "./axiom";
import { Billing } from "./billing/access";
import { appleSubscription } from "./billing/apple";
import { type BillingEnv, billingConfig } from "./billing/config";
import { type BillingDeps, defaults } from "./billing/routes";
import { callAt, headway, progress, type Ride, type Sighting } from "./ride";
import type { ServeEnv } from "./serve";

export interface RideData {
  /** One vehicle on `trip`, or on whichever trip it is making. */
  ride: (vehicle: string, trip?: string) => Promise<Sighting>;
}

interface ShareDeps extends BillingDeps {
  /** Takes no link, key, vehicle or stop, and nothing about who made it. */
  log: Log;
}

const PATH = "/api/ride";
/** The longest that a link lasts. */
export const LINK_SECONDS = 7_200;
/** Links that one subscriber can have open at a time. */
export const MOST_EACH = 10;
/** Links that can be open at a time in all. */
export const MOST = 1_000;
const WARN_AT = 0.8;
/** An App Store record is most of it. */
const MAX_BODY = 65_536;
/** Seconds that the expected time has to change by before it is written down. */
const WORTH_SAVING = 120;

const LINK = /^[\w-]{22}$/;
/** The agencies that say which trip a vehicle is on and when it will be at each stop. */
const VEHICLE = /^(?:muni|bart):[\w.:-]{1,64}$/;

const usage = (used: number) => ({ limit: "ride_links", used, cap: MOST, pct: Math.round(used / MOST * 100), window: "open now", scope: "app" });

/** 128 random bits. */
const secret = () => base64url(crypto.getRandomValues(new Uint8Array(16)));

const on = (env: BillingEnv) => env.RIDE_LINKS === "on";

/** Null while it is switched off, and then the address answers as any that doesn't exist. */
export async function handleShare(request: Request, env: BillingEnv, data: RideData, overrides: Partial<ShareDeps> = {}): Promise<Response | null> {
  if (new URL(request.url).pathname !== PATH || !on(env)) return null;
  const deps = { ...defaults, ...overrides };
  const started = Date.now();
  let response: Response | null;
  try {
    response = await route(request, env, data, deps);
  } catch (err) {
    deps.log(JSON.stringify({ event: "ride_link_failed", error: reason(err) }));
    response = json({ error: "ride links unavailable" }, 503);
  }
  if (response) deps.log(JSON.stringify({ event: "http.request", method: request.method, route: PATH, status: response.status, duration_ms: Date.now() - started }));
  return response;
}

/** The page that a link opens, web/r.html, which is as missing as any other while sharing is switched off. */
export function ridePage(request: Request, env: ServeEnv): Promise<Response> | null {
  const url = new URL(request.url);
  return /^\/r(\.html)?$/.test(url.pathname) && !on(env) ? env.ASSETS.fetch(new Request(new URL("/404-ride", url), { method: request.method })) : null;
}

async function route(request: Request, env: BillingEnv, data: RideData, deps: ShareDeps): Promise<Response | null> {
  const accounts = accountsConfig(env);
  if (!accounts) return null;
  const links = new Links(accounts.db), now = deps.now();
  if (request.method === "GET") return watch(request, links, data, now);
  if (request.method === "DELETE") return end(request, links, now);
  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);

  const text = await readText(request, MAX_BODY);
  if (text === null) return json({ error: "too large" }, 413);
  const body = readBody(text);
  const asked = body && readAsked(body);
  if (!asked) return json({ error: "bad request" }, 400);
  const who = await subscriber(request, body, env, accounts, deps, now);
  return who instanceof Response ? who : make(asked, await makerOf(accounts, who.id), links, data, deps, now);
}

export function readBody(text: string): Record<string, unknown> | null {
  try {
    return Object(JSON.parse(text)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Who is asking and until when they have access, or why they get nothing. It goes by what a pass is given for
 * (billing/routes.ts) and not by the pass, which says nothing about whose it is, so nobody gets more
 * by asking for more passes. Keep only a keyed hash of `id`.
 */
export async function subscriber(request: Request, body: Record<string, unknown>, env: BillingEnv, accounts: AccountsConfig, deps: BillingDeps, now: number): Promise<{ id: string; until: number } | Response> {
  const unpaid = () => json({ error: "subscription needed" }, 402);
  // It stands on its own, from an iPhone that may never have signed in.
  if (typeof body.transaction === "string") {
    let bought;
    try {
      bought = await appleSubscription(body.transaction, now, deps.appleRoot);
    } catch {
      return json({ error: "not a purchase record" }, 400);
    }
    return bought ? { id: `apple ${bought.originalTransactionId}`, until: bought.accessUntil } : unpaid();
  }
  const app = bearer(request);
  // A browser sends its cookie for other sites too.
  if (!app && request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "wrong origin" }, 403);
  const token = app ?? cookie(request, SESSION);
  // Not `session`, which extends it: the app's next request does that.
  const session = token ? await new AccountStore(accounts.db).sessionRow(await sha256(token), now) : null;
  if (!session) return json({ error: "signed out" }, 401);
  const { until } = await new Billing(accounts, billingConfig(env, accounts), deps).access(session.user_id, now);
  return until === null ? unpaid() : { id: accountId(session.user_id), until };
}

export const accountId = (userId: string) => `account ${userId}`;
const makerOf = (accounts: AccountsConfig, id: string) => mac(accounts.secret, "ride link", id);

interface Asked {
  vehicle: string;
  line: string;
  direction?: number;
  stop: string;
  stopIndex?: number;
}

function readAsked({ vehicle, line, direction, stop, stopIndex }: Record<string, unknown>): Asked | null {
  if (typeof vehicle !== "string" || !VEHICLE.test(vehicle) || typeof line !== "string" || typeof stop !== "string") return null;
  // Which way a Muni vehicle is meant to be going, as it makes one trip after another.
  if (vehicle.startsWith("muni:") ? direction !== 0 && direction !== 1 : direction !== undefined) return null;
  if (stopIndex !== undefined && !Number.isInteger(stopIndex)) return null;
  return { vehicle, line, stop, direction: direction as number | undefined, stopIndex: stopIndex as number | undefined };
}

async function make(asked: Asked, maker: string, links: Links, data: RideData, deps: ShareDeps, now: number): Promise<Response> {
  const sighting = await data.ride(asked.vehicle), { trip, line, direction, calls } = sighting;
  const call = calls && callAt(calls, asked.stop, asked.stopIndex);
  // The app's picture can be a little old: the vehicle may have turned around, or passed the stop.
  if (!trip || !call || line !== asked.line || (asked.direction !== undefined && direction !== asked.direction)) return json({ error: "not on its way there" }, 409);
  const ride: Ride = { vehicle: asked.vehicle, trip, line, stop: call.name, stopIndex: call.index ?? null, arrives: call.at };
  // The vehicle can say that it has been there before Muni takes the stop off its list.
  if (progress(ride, sighting, now).over) return json({ error: "not on its way there" }, 409);

  await links.clear(now);
  const link = secret(), key = secret(), keyHash = await sha256(key), expiresAt = now + LINK_SECONDS;
  if (!(await links.add(await sha256(link), keyHash, maker, ride, expiresAt))) {
    const { all, own } = await links.count(maker);
    // With room in all, it was the maker's own limit, though one of theirs may have ended since.
    if (own >= MOST_EACH || all < MOST) return json({ error: "too many links" }, 429);
    deps.log(JSON.stringify({ event: "ride_links_full", ...usage(all), alert: "action" }));
    return json({ error: "ride links unavailable" }, 503);
  }
  // The link is made by now, so a count that fails costs only the warning.
  try {
    const { all } = await links.count(maker);
    if (all === MOST * WARN_AT) deps.log(JSON.stringify({ event: "limit.warning", ...usage(all), threshold: WARN_AT * 100 }));
  } catch (err) {
    deps.log(JSON.stringify({ event: "ride_links_count_failed", error: reason(err) }));
  }
  return json({ link, key, expiresAt }, 201);
}

/**
 * One answer for a link that ended, by its maker or by time, and for one that never was. Whoever is watching as the
 * vehicle arrives hears that it did. Its row goes at once, so nobody does later.
 */
const gone = (error: "ended" | "arrived" = "ended") => json({ error }, 410);

async function watch(request: Request, links: Links, data: RideData, now: number): Promise<Response> {
  const link = request.headers.get("ride-token") ?? "";
  if (!LINK.test(link)) return json({ error: "bad request" }, 400);
  const hash = await sha256(link);
  // Before anything is asked of the agencies, so that a made-up link costs them nothing.
  const found = await links.find(hash, now);
  if (!found) return gone();
  const sighting = await data.ride(found.vehicle, found.trip);
  const { over, arrived, due, arrives } = progress(found, sighting, now);
  if (over) {
    await links.remove("link_hash", hash);
    return gone(arrived ? "arrived" : "ended");
  }
  if (Math.abs(arrives - found.arrives) >= WORTH_SAVING) await links.expect(hash, arrives);
  // The line is checked too, as the vehicle could be seen on the trip with another.
  // And with no predictions, nobody can say that it hasn't been at the stop, so it is no longer shown.
  const vehicle = !due && sighting.vehicle?.line === found.line ? sighting.vehicle : null;
  // A BART train has times before the map draws it, on its way into the city.
  const coming = !vehicle && !due && found.vehicle.startsWith("bart:") && sighting.calls?.some((c) => c.name === found.stop);
  // It may have been ended while the agencies were asked.
  if (!(await links.find(hash, now))) return gone();
  return json({ generatedAt: now, expiresAt: found.expiresAt, state: vehicle ? "live" : coming ? "coming" : "unavailable", line: found.line, stop: found.stop, stale: sighting.stale, vehicle, way: vehicle && headway(found, sighting) });
}

/** Needs no subscription: it may have run out since, and the key is known only to whoever made the link. */
async function end(request: Request, links: Links, now: number): Promise<Response> {
  const key = request.headers.get("ride-key") ?? "";
  if (!LINK.test(key)) return json({ error: "bad request" }, 400);
  const hash = await sha256(key);
  if (!(await links.has(hash, now))) return gone();
  await links.remove("key_hash", hash);
  return json({ ended: true });
}

/** Without its table, a feature that is switched off has nothing to delete. */
export const isMissing = (err: unknown) => /no such table/.test(String(err));

/** Ends the links of an account that was just deleted, also while sharing is switched off. It never fails the deletion: what it leaves ends by itself. */
export async function forgetRides(userId: string, env: BillingEnv, log: Log): Promise<void> {
  try {
    const accounts = accountsConfig(env);
    if (accounts) await new Links(accounts.db).remove("maker", await makerOf(accounts, accountId(userId)));
  } catch (err) {
    if (on(env) || !isMissing(err)) log(JSON.stringify({ event: "ride_links_forget_failed", error: reason(err) }));
  }
}

/** Once an hour: deletes the links that nobody opened again after their time, also once sharing is switched off, and logs how many are open. */
export async function clearRides(env: BillingEnv, overrides: Partial<ShareDeps> = {}): Promise<void> {
  const { now, log } = { ...defaults, ...overrides };
  try {
    const accounts = accountsConfig(env);
    if (!accounts) return;
    const links = new Links(accounts.db);
    await links.clear(now());
    if (!on(env)) return;
    const { all } = await links.count("");
    // One line either way, as the hourly run has few to spare (billing/jobs.ts).
    log(JSON.stringify(all >= MOST * WARN_AT ? { event: "limit.warning", ...usage(all), threshold: WARN_AT * 100 } : { event: "limit.usage", ...usage(all) }));
  } catch (err) {
    if (on(env) || !isMissing(err)) log(JSON.stringify({ event: "ride_links_clear_failed", error: reason(err) }));
  }
}

class Links {
  constructor(private readonly db: Database) {}

  /** Whether it was added, which it isn't once a limit is reached. Counted in the same statement, so a burst of requests can't get past it. */
  async add(linkHash: string, keyHash: string, maker: string, r: Ride, expiresAt: number): Promise<boolean> {
    return (await this.db.prepare(
      `INSERT INTO ride_links (link_hash, key_hash, maker, vehicle, trip, line, stop, stop_index, arrives, expires_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM ride_links WHERE maker = ?) < ? AND (SELECT COUNT(*) FROM ride_links) < ?
       RETURNING 1 AS made`,
    ).bind(linkHash, keyHash, maker, r.vehicle, r.trip, r.line, r.stop, r.stopIndex, r.arrives, expiresAt, maker, MOST_EACH, MOST).first()) !== null;
  }

  find(hash: string, now: number): Promise<(Ride & { expiresAt: number }) | null> {
    return this.db.prepare("SELECT vehicle, trip, line, stop, stop_index AS stopIndex, arrives, expires_at AS expiresAt FROM ride_links WHERE link_hash = ? AND expires_at > ?")
      .bind(hash, now).first();
  }

  async has(keyHash: string, now: number): Promise<boolean> {
    return (await this.db.prepare("SELECT 1 AS yes FROM ride_links WHERE key_hash = ? AND expires_at > ?").bind(keyHash, now).first()) !== null;
  }

  async expect(hash: string, arrives: number): Promise<void> {
    await this.db.prepare("UPDATE ride_links SET arrives = ? WHERE link_hash = ?").bind(arrives, hash).run();
  }

  async remove(by: "link_hash" | "key_hash" | "maker", hash: string): Promise<void> {
    await this.db.prepare(`DELETE FROM ride_links WHERE ${by} = ?`).bind(hash).run();
  }

  async count(maker: string): Promise<{ all: number; own: number }> {
    return (await this.db.prepare("SELECT COUNT(*) AS 'all', COUNT(CASE WHEN maker = ? THEN 1 END) AS own FROM ride_links").bind(maker).first<{ all: number; own: number }>())!;
  }

  async clear(now: number): Promise<void> {
    await this.db.prepare("DELETE FROM ride_links WHERE expires_at <= ?").bind(now).run();
  }
}
