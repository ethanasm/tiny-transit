// Shared rides, as the page sees them: making a link, ending it, and watching the vehicle that one is for. The
// server is in worker/src/share.ts, switched off, and no screen uses this yet. A link opens /r#<link>: what comes
// after the # stays in the browser, so it is never in an address that the server or Cloudflare keeps.
import { RIDES_KEY } from "../ui/account-key";
import type { KeyValue } from "../ui/places";

const PATH = "/api/ride";
const LINK = /^[\w-]{22}$/;
/** Ten can be open at once. */
const MOST_KEPT = 10;
const TIMEOUT = 20_000;

/** What to share: a vehicle on its way to a stop, as the map has them. `direction` is for Muni, `stopIndex` for buses. */
export interface Ride {
  vehicle: string;
  line: string;
  stop: string;
  direction?: 0 | 1;
  stopIndex?: number;
}

/** One that this browser made. The key ends it, and is for nobody else. */
export interface Shared {
  link: string;
  key: string;
  expiresAt: number;
  line: string;
  stop: string;
}

/** Why there is no link. `passed`: that vehicle isn't on its way there, or has been. `unsure`: it can't be known whether one was made. */
export type RideProblem = "signed out" | "no subscription" | "passed" | "too many" | "unavailable" | "unsure";

/** The vehicle as the free map has it. */
export interface Watched {
  id: string;
  line: string;
  x: number;
  y: number;
  angle: number;
  /** When it was there, in Unix seconds. */
  time: number;
  lat?: number;
  lon?: number;
  destination?: string;
  direction?: 0 | 1;
  /** A BART train, placed by its predictions. */
  estimated?: true;
}

/**
 * What to show someone with a link. `waiting`: nothing is known yet. `live` and `unavailable` are the server's word,
 * the second when the vehicle can't be told to be on that trip. `offline`: this browser can't reach the server, so
 * `vehicle` is the last that it heard of. `ended`: for good, and the same for a link that never was.
 */
export type Watching =
  | { state: "waiting" | "ended" }
  | { state: "live" | "offline"; line: string; stop: string; vehicle: Watched; stale: boolean; expiresAt: number }
  | { state: "unavailable"; line: string; stop: string; stale: boolean; expiresAt: number };

export const rideAddress = (origin: string, link: string) => `${origin}/r#${link}`;
/** The link in an address, or null when there is none to ask the server for. */
export const linkIn = (hash: string): string | null => (LINK.test(hash.slice(1)) ? hash.slice(1) : null);

const problems: Record<number, RideProblem> = { 401: "signed out", 402: "no subscription", 409: "passed", 429: "too many" };

export async function shareRide(ride: Ride, store: KeyValue | null, now: number): Promise<Shared | RideProblem> {
  let made: { link: string; key: string; expiresAt: number };
  try {
    const { vehicle, line, stop, direction, stopIndex } = ride;
    const res = await fetch(PATH, { method: "POST", body: JSON.stringify({ vehicle, line, stop, direction, stopIndex }), signal: AbortSignal.timeout(TIMEOUT) });
    if (!res.ok) return problems[res.status] ?? "unavailable";
    made = await res.json();
  } catch {
    return "unsure";
  }
  const shared = { link: made.link, key: made.key, expiresAt: made.expiresAt, line: ride.line, stop: ride.stop };
  // One that can't be kept still works, and ends by itself. The screen has its key for as long as it is open.
  keep(store, [...sharedRides(store, now), shared]);
  return shared;
}

/** The links made here whose time isn't up, oldest first. They may have ended sooner, by arriving. */
export function sharedRides(store: KeyValue | null, now: number): Shared[] {
  try {
    const kept: unknown = JSON.parse(store?.getItem(RIDES_KEY) ?? "[]");
    return (Array.isArray(kept) ? kept : []).filter((r): r is Shared => {
      const { link, key, expiresAt, line, stop } = Object(r) as Partial<Record<keyof Shared, unknown>>;
      return [link, key].every((s) => typeof s === "string" && LINK.test(s)) && typeof expiresAt === "number" && expiresAt > now && typeof line === "string" && typeof stop === "string";
    });
  } catch {
    return [];
  }
}

function keep(store: KeyValue | null, rides: Shared[]): void {
  try {
    store?.setItem(RIDES_KEY, JSON.stringify(rides.slice(-MOST_KEPT)));
  } catch {
    // Full, or the browser keeps nothing.
  }
}

/** False when the server couldn't be told, so people with the link can still see the vehicle. */
export async function endRide(key: string, store: KeyValue | null, now: number): Promise<boolean> {
  try {
    const res = await fetch(PATH, { method: "DELETE", headers: { "ride-key": key }, signal: AbortSignal.timeout(TIMEOUT) });
    // 410: it had ended already.
    if (!res.ok && res.status !== 410) return false;
  } catch {
    return false;
  }
  keep(store, sharedRides(store, now).filter((r) => r.key !== key));
  return true;
}

/** Asks where the vehicle is once. What was known before is kept through an outage, though never as live. */
export async function look(link: string, before: Watching): Promise<Watching> {
  if (before.state === "ended") return before;
  try {
    const res = await fetch(PATH, { headers: { "ride-token": link }, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT) });
    // 400 is for what can't be a link, and 404 for when sharing is switched off.
    if ([400, 404, 410].includes(res.status)) return { state: "ended" };
    if (!res.ok) throw new Error(`ride: HTTP ${res.status}`);
    const { state, line, stop, stale, expiresAt, vehicle } = await res.json();
    return state === "live" && vehicle ? { state, line, stop, stale, expiresAt, vehicle } : { state: "unavailable", line, stop, stale, expiresAt };
  } catch {
    return before.state === "live" ? { ...before, state: "offline" } : before;
  }
}

/** Seconds between looks, as on the map. */
const EVERY = 15;

/**
 * Watches until the ride ends or the returned function is called, telling `show` of each change. It rests while the
 * page is hidden, and looks at once when it is shown again.
 */
export function watchRide(link: string, show: (watching: Watching) => void, page: Pick<Document, "hidden" | "addEventListener" | "removeEventListener"> = document): () => void {
  let now: Watching = { state: "waiting" }, timer: ReturnType<typeof setTimeout> | undefined, looking = false, stopped = false;
  const next = async () => {
    clearTimeout(timer);
    if (looking || stopped || page.hidden) return;
    looking = true;
    const seen = await look(link, now);
    looking = false;
    // `stopped` can have changed meanwhile.
    if (stopped) return;
    show((now = seen));
    if (seen.state === "ended") stop();
    else timer = setTimeout(next, EVERY * 1000);
  };
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    page.removeEventListener("visibilitychange", next);
  };
  page.addEventListener("visibilitychange", next);
  void next();
  return stop;
}
