// Updates for a trip that someone started on iPhone, sent to its card on the Lock Screen while the phone is
// locked. The phone counts down by itself and turns to each part of the trip with no signal, so an update only
// ever corrects it: a push that never arrives leaves the card as it was. The TransitHub keeps the trips and
// sends the updates, from the feeds that it fetches anyway. Nothing here logs a token, a key or a trip.
import type { Leg, Trip, Vehicle } from "../../shared/src/city-planner";
import { accountsConfig, BUNDLE_ID } from "./accounts/config";
import { appleToken, mac, sha256 } from "./accounts/crypto";
import { json, readText, reason } from "./accounts/http";
import type { Log } from "./axiom";
import type { BillingEnv } from "./billing/config";
import { type BillingDeps, defaults } from "./billing/routes";
import { accountId, readBody, subscriber } from "./share";
import type { Badges, Card, Progress } from "./trip-card";

/** What is kept of a trip, until it is over. */
export interface TrackedTrip {
  /** A hash of the key that the phone made for it. */
  key: string;
  /** A keyed hash of the account or App Store subscription, to limit how many one has. */
  maker: string;
  /** Where Apple delivers to. It opens nothing without our key. */
  token: string;
  /** From a build that Xcode put on the phone. */
  sandbox: boolean;
  /** Seconds that the phone's clock is ahead of ours. */
  skew: number;
  trip: Trip;
  progress: Progress;
  badges: Badges;
  /** When the phone last sent it. */
  at: number;
  /** When the phone first sent it, which the longest time counts from. */
  since?: number;
  /** New each time that the phone sends it. */
  revision: string;
  expiresAt: number;
  /** The card that the phone has. Left out until the first look at the trip, which works it out. */
  card?: Card;
  /** Updates sent so far. */
  sent: number;
  /** When it ends if the train that the rider waits for doesn't come into sight. */
  giveUp?: number;
}

/** When it ends, or why it isn't followed. */
export type Tracked = number | "too many" | "full";
export interface TripData {
  trackTrip: (trip: TrackedTrip) => Promise<Tracked>;
  /** By the hash of its key. */
  dropTrip: (key: string) => Promise<void>;
  dropTripsOf: (maker: string) => Promise<void>;
}

const PATH = "/api/trip-updates";
/** The longest that a trip is followed. */
export const TRIP_SECONDS = 10_800;
/** Trips that one subscriber can have followed at a time, and everyone together. */
export const MOST_EACH = 3;
export const MOST = 200;
const WARN_AT = 0.8;
/** An App Store record is most of it. */
const MAX_BODY = 65_536;
/** Seconds between two looks at the trips. */
export const TICK = 30;
/** Cloudflare's Free plan lets one run ask others 50 times, and the feeds and the log need some of those. */
export const MOST_PUSHES = 40;
/** Six connections can be open at a time. */
const AT_ONCE = 6;
/** Updates for one trip after which only what the rider acts on is sent, and at the priority that Apple doesn't ration. */
const PLENTY = 40;
/** Apple refuses a key's token that is over an hour old, and a new one within 20 minutes. */
const AUTH_SECONDS = 3_000;
const TIMEOUT_MS = 10_000;
/** Seconds that Apple keeps the last update for a phone without a signal. An old one of the others says nothing any more. */
const KEEP_END = 3_600;

const KEY = /^[\w-]{43}$/;
const on = (env: BillingEnv) => env.TRIP_UPDATES === "on";

interface Sender { teamId: string; keyId: string; privateKey: string }
const senderOf = (env: BillingEnv): Sender | null =>
  on(env) && env.APPLE_TEAM_ID && env.APNS_KEY_ID && env.APNS_PRIVATE_KEY ? { teamId: env.APPLE_TEAM_ID, keyId: env.APNS_KEY_ID, privateKey: env.APNS_PRIVATE_KEY } : null;

/** Null while it is switched off or has no key, and then the address answers as any that doesn't exist. */
export async function handleTripPush(request: Request, env: BillingEnv, data: TripData, overrides: Partial<BillingDeps> = {}): Promise<Response | null> {
  if (new URL(request.url).pathname !== PATH || !senderOf(env)) return null;
  const deps = { ...defaults, ...overrides };
  const started = Date.now();
  let response: Response | null;
  try {
    response = await route(request, env, data, deps);
  } catch (err) {
    deps.log(JSON.stringify({ event: "trip_updates_failed", error: reason(err) }));
    response = json({ error: "trip updates unavailable" }, 503);
  }
  if (response) deps.log(JSON.stringify({ event: "http.request", method: request.method, route: PATH, status: response.status, duration_ms: Date.now() - started }));
  return response;
}

async function route(request: Request, env: BillingEnv, data: TripData, deps: BillingDeps): Promise<Response | null> {
  const accounts = accountsConfig(env);
  if (!accounts) return null;
  if (request.method !== "PUT" && request.method !== "DELETE") return json({ error: "method not allowed" }, 405);
  const given = request.headers.get("trip-key") ?? "";
  if (!KEY.test(given)) return json({ error: "bad request" }, 400);
  const key = await sha256(given);
  // Needs no subscription: it may have run out since, and only the phone has the key.
  if (request.method === "DELETE") {
    await data.dropTrip(key);
    return json({ ended: true });
  }
  const text = await readText(request, MAX_BODY);
  if (text === null) return json({ error: "too large" }, 413);
  const body = readBody(text), asked = body && readTrip(body);
  if (!asked) return json({ error: "bad request" }, 400);
  const now = deps.now();
  const who = await subscriber(request, body, env, accounts, deps, now);
  if (who instanceof Response) return who;
  const expiresAt = Math.min(now + TRIP_SECONDS, who.until);
  const kept = await data.trackTrip({ ...asked, key, maker: await makerOf(accounts.secret, who.id), at: now, revision: crypto.randomUUID(), expiresAt, sent: 0 });
  if (kept === "too many") return json({ error: "too many trips" }, 429);
  return kept === "full" ? json({ error: "trip updates unavailable" }, 503) : json({ expiresAt: kept });
}

const makerOf = (secret: string, id: string) => mac(secret, "trip updates", id);

/** Ends the updates of an account that was just deleted. It never fails the deletion: what it leaves ends by itself. */
export async function forgetTrips(userId: string, env: BillingEnv, data: TripData, log: Log): Promise<void> {
  if (!on(env)) return;
  try {
    const accounts = accountsConfig(env);
    if (accounts) await data.dropTripsOf(await makerOf(accounts.secret, accountId(userId)));
  } catch (err) {
    log(JSON.stringify({ event: "trip_updates_forget_failed", error: reason(err) }));
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown, most = 80): v is string => typeof v === "string" && v.length <= most;
const isCount = (v: unknown, most: number): v is number => typeof v === "number" && v >= 0 && v <= most;
const isTime = (v: unknown): v is number => isCount(v, 1e11);
const MODES = new Set(["metro", "f", "cable", "bart", "train"]);

/** Copies named fields only, so nothing else that a phone sends is kept. Null when it isn't a trip. */
export function readTrip({ token, sandbox, skew, legs, step, aboard, on: said, underway, badges }: Record<string, unknown>): Pick<TrackedTrip, "token" | "sandbox" | "skew" | "trip" | "progress" | "badges"> | null {
  if (!isText(token, 400) || !/^(?:[0-9a-f]{2}){32,}$/.test(token)) return null;
  if (typeof skew !== "number" || !(Math.abs(skew) <= 86_400)) return null;
  if (!Array.isArray(legs) || !legs.length || legs.length > 9 || !Number.isInteger(step) || !isCount(step, legs.length - 1)) return null;
  const read = legs.map(readLeg);
  if (!read.every((l) => l !== null) || !read.some((l) => l.kind === "ride")) return null;
  if (!isObject(badges) || Object.keys(badges).length > 40) return null;
  const drawn: Badges = {};
  for (const [line, badge] of Object.entries(badges)) {
    if (!isText(line) || !isObject(badge) || !isText(badge.text, 8)) return null;
    const background = readColor(badge.background), foreground = readColor(badge.foreground);
    if (!background || !foreground) return null;
    drawn[line] = { text: badge.text, background, foreground };
  }
  const walking = read[step]!.kind === "walk";
  return {
    token, sandbox: sandbox === true, skew: Math.round(skew), badges: drawn,
    trip: { legs: read, minutes: 0, walking: 0, live: false },
    progress: { step, aboard: !walking && aboard === true, ...(!walking && aboard === true && said === true && { on: true }), ...(underway === true && { underway: true }) },
  };
}

function readColor(c: unknown) {
  return isObject(c) && isCount(c.r, 1) && isCount(c.g, 1) && isCount(c.b, 1) ? { r: c.r, g: c.g, b: c.b } : null;
}

/** A walk's ends and both paths are left out: one can start or end at somebody's home. */
function readLeg(leg: unknown): Leg | null {
  if (!isObject(leg)) return null;
  const { kind, from, to, line, mode, destination, vehicleId, minutes, metres, stops, wait, startAt, endAt, platform, predicted, calls } = leg;
  if (!isCount(minutes, 600) || !isCount(metres, 200_000)) return null;
  if ((startAt !== undefined && !isTime(startAt)) || (endAt !== undefined && !isTime(endAt))) return null;
  const times = { ...(startAt !== undefined && { startAt }), ...(endAt !== undefined && { endAt }) };
  const bare = { from: "", to: "", path: [], minutes, metres, line: "", mode: "", destination: "", stops: 0, wait: 0, vehicleId: "", ...times };
  if (platform !== undefined && !isCount(platform, 60)) return null;
  const access = platform !== undefined && { platform };
  if (kind === "walk") return { ...bare, kind, ...access };
  if (kind !== "ride" || !isText(from) || !isText(to) || !isText(line) || !isText(mode) || !MODES.has(mode) || !isText(destination) || !isText(vehicleId)) return null;
  if (!isCount(stops, 100) || !isCount(wait, 600)) return null;
  const list: NonNullable<Leg["calls"]> = [];
  if (calls !== undefined) {
    if (!Array.isArray(calls) || calls.length > 100) return null;
    for (const c of calls as unknown[]) {
      if (!isObject(c) || !isText(c.name) || !isTime(c.at) || (c.by !== undefined && !isTime(c.by))) return null;
      list.push({ name: c.name, at: c.at, ...(c.by !== undefined && { by: c.by }) });
    }
  }
  return { ...bare, kind, from, to, line, mode, destination, vehicleId, stops, wait, predicted: predicted === true, ...access, ...(list.length && { calls: list }) };
}

/** Where the trips are kept: a table in the TransitHub. */
export interface TripStore {
  all(): TrackedTrip[];
  get(key: string): TrackedTrip | null;
  put(trip: TrackedTrip): void;
  remove(key: string): void;
  /** Apple's token for our key, kept so that a restart doesn't ask for a new one too soon. */
  auth(): { token: string; at: number; keyId: string } | null;
  saveAuth(auth: { token: string; at: number; keyId: string } | null): void;
}

interface PushDeps {
  store: TripStore;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  log: Log;
  /** Every train in the city, and whose data is behind. Caltrain only when asked for, as it takes one more feed. */
  trains: (now: number, caltrain: boolean) => Promise<{ vehicles: Vehicle[]; stale?: { muni: boolean; bart: boolean } }>;
}

/** What came of one push. */
type Outcome = { kind: "sent" } | { kind: "gone" } | { kind: "failed"; reason: string };

export class TripPushes {
  constructor(private readonly env: BillingEnv, private readonly deps: PushDeps) {}

  track(trip: TrackedTrip): Tracked {
    const { store, log } = this.deps;
    const others = store.all().filter((t) => t.key !== trip.key && t.expiresAt > trip.at);
    const before = store.get(trip.key);
    if (others.filter((t) => t.maker === trip.maker).length >= MOST_EACH) return "too many";
    const all = others.length + 1, usage = { limit: "trip_updates", used: all, cap: MOST, pct: Math.round(all / MOST * 100), window: "open now", scope: "app" };
    if (all > MOST) {
      log(JSON.stringify({ event: "trip_updates_full", ...usage, alert: "action" }));
      return "full";
    }
    if (!before && all === MOST * WARN_AT) log(JSON.stringify({ event: "limit.warning", ...usage, threshold: WARN_AT * 100 }));
    const since = before?.since ?? trip.at, expiresAt = Math.min(trip.expiresAt, since + TRIP_SECONDS);
    store.put({ ...trip, since, expiresAt, sent: before?.sent ?? 0 });
    return expiresAt;
  }

  drop(key: string): void {
    this.deps.store.remove(key);
  }

  dropOf(maker: string): void {
    for (const t of this.deps.store.all()) if (t.maker === maker) this.deps.store.remove(t.key);
  }

  /** Looks at every trip and sends what its phone should hear. Returns the seconds until the next look, or null when no trip is left. */
  async tick(now: number): Promise<number | null> {
    const { store, log } = this.deps;
    const sender = senderOf(this.env);
    for (const t of store.all()) if (!sender || t.expiresAt <= now) store.remove(t.key);
    const trips = store.all();
    if (!sender || !trips.length) return null;
    const counts = { sent: 0, ended: 0, gone: 0, failed: 0 };
    let why: string | undefined, waiting = false;
    try {
      const { vehicles, stale } = await this.deps.trains(now, trips.some((t) => t.trip.legs.some((l) => l.mode === "train")));
      const { advance, cardOf, contentState, finished, giveUp, waitsBlind, worthTelling } = await import("./trip-card");
      const due: { trip: TrackedTrip; urgent: boolean; over: boolean }[] = [];
      for (const was of trips) {
        try {
          const has = was.card ?? cardOf(was.trip, was.progress, was.badges, was.at);
          // Old reports are no reason to change what the phone shows. It knows as much by itself.
          const behind = was.trip.legs.slice(was.progress.step).some((l) => l.kind === "ride" && l.mode !== "train" && stale?.[l.mode === "bart" ? "bart" : "muni"]);
          const { trip, progress } = advance(was.trip, was.progress, behind ? [] : vehicles, now);
          const card = cardOf(trip, progress, was.badges, now);
          if (!card || !has) {
            if (store.get(was.key)?.revision === was.revision) store.remove(was.key);
            continue;
          }
          const next: TrackedTrip = { ...was, trip: behind ? was.trip : bare(trip), progress, card };
          // Only while the ride that the rider waits for now is the one out of sight.
          if (!waitsBlind(card)) delete next.giveUp;
          else if (!behind) next.giveUp ??= giveUp(card);
          const over = finished(trip, progress, vehicles, now) || now >= (next.giveUp ?? Infinity);
          const tell = behind ? null : worthTelling(has, card, now);
          if (over || tell === "now" || (tell && was.sent < PLENTY)) due.push({ trip: next, urgent: over || (tell === "now" && was.sent < PLENTY), over });
          // Without news for the phone, only what the next look needs. Most looks find nothing, and a day's writes are limited.
          else if (!was.card || progress.step !== was.progress.step || progress.aboard !== was.progress.aboard || next.giveUp !== was.giveUp) this.replace(was, { ...next, card: has });
        } catch (err) {
          // One trip's failure doesn't stop the rest.
          counts.failed++;
          why = reason(err);
        }
      }
      due.sort((a, b) => Number(b.urgent) - Number(a.urgent));
      waiting = due.length > MOST_PUSHES;
      const auth = due.length ? await this.auth(sender, now) : "";
      const send = async ({ trip: t, urgent, over }: (typeof due)[number]) => {
        // The phone has sent the trip again, or ended it, since this look began.
        if (store.get(t.key)?.revision !== t.revision) return;
        const card = t.card!;
        const aps = {
          timestamp: now, event: over ? "end" : "update", "content-state": contentState(card, t.skew),
          ...(over ? { "dismissal-date": now + t.skew } : { "stale-date": card.turn + t.skew }),
        };
        const outcome = await this.push(t, { aps }, auth, urgent, over ? now + KEEP_END : Math.max(now + TICK, Math.min(t.expiresAt, card.arrive + 600)));
        if (outcome.kind === "failed") {
          // The phone still has the old card, so the next look tries again.
          counts.failed++;
          why = outcome.reason;
          return;
        }
        const latest = store.get(t.key);
        if (!latest) return;
        if (latest.revision !== t.revision) {
          // Sent again meanwhile. The phone shows this card now, so the next look has to go by it.
          if (latest.token === t.token && outcome.kind === "sent") store.put({ ...latest, card });
          return;
        }
        if (outcome.kind === "gone") counts.gone++;
        else if (over) counts.ended++;
        else counts.sent++;
        if (over || outcome.kind === "gone") store.remove(t.key);
        else store.put({ ...t, sent: t.sent + 1 });
      };
      const queue = due.slice(0, MOST_PUSHES);
      await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        for (let one = queue.shift(); one; one = queue.shift()) await send(one);
      }));
    } catch (err) {
      counts.failed++;
      why = reason(err);
    }
    if (Object.values(counts).some(Boolean)) log(JSON.stringify({ event: counts.failed ? "trip_updates.push_failed" : "trip_updates.pushed", trips: trips.length, ...counts, ...(why && { error: why }) }));
    return store.all().length ? (waiting ? 5 : TICK) : null;
  }

  /** Unless the phone has sent the trip again, or ended it, since `was` was read. */
  private replace(was: TrackedTrip, next: TrackedTrip): void {
    if (this.deps.store.get(was.key)?.revision === was.revision) this.deps.store.put(next);
  }

  private async auth(sender: Sender, now: number): Promise<string> {
    const kept = this.deps.store.auth();
    if (kept && kept.keyId === sender.keyId && now - kept.at < AUTH_SECONDS) return kept.token;
    const token = await appleToken(sender, { iss: sender.teamId, iat: now });
    this.deps.store.saveAuth({ token, at: now, keyId: sender.keyId });
    return token;
  }

  private async push(t: TrackedTrip, payload: object, auth: string, urgent: boolean, expires: number): Promise<Outcome> {
    try {
      const response = await this.deps.fetch(`https://api.${t.sandbox ? "sandbox." : ""}push.apple.com/3/device/${t.token}`, {
        method: "POST",
        headers: {
          authorization: `bearer ${auth}`, "apns-push-type": "liveactivity", "apns-topic": `${BUNDLE_ID}.push-type.liveactivity`,
          "apns-priority": urgent ? "10" : "5", "apns-expiration": String(expires),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) {
        await response.body?.cancel();
        return { kind: "sent" };
      }
      const answer: unknown = await response.json().catch(() => null);
      const said = isObject(answer) && typeof answer.reason === "string" && /^\w{1,60}$/.test(answer.reason) ? answer.reason : "no reason";
      // The card is gone from the phone, or the token was never one of ours.
      if (response.status === 410 || ["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered", "ExpiredToken"].includes(said)) return { kind: "gone" };
      if (said === "ExpiredProviderToken") this.deps.store.saveAuth(null);
      return { kind: "failed", reason: `${response.status} ${said}` };
    } catch (err) {
      // Not its message, which can have the address in it, and so the phone's token.
      return { kind: "failed", reason: err instanceof Error ? err.name : "no answer" };
    }
  }
}

/** The trip without what the next look works out again. */
const bare = (trip: Trip): Trip => ({ ...trip, legs: trip.legs.map(({ later: _l, train: _t, ...leg }) => ({ ...leg, path: [] })) });
