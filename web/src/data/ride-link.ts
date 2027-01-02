// Shared rides, as the page sees them: making a link, ending it, and watching the vehicle that one is for. The
// server is in worker/src/share.ts, switched off. The new home makes them (home/share.ts), and ride/page.ts shows them. A link opens /r#<link>: what comes
// after the # stays in the browser, so it is never in an address that the server or Cloudflare keeps.
import { ACCOUNT_KEY, FORGOTTEN_KEY, isAway, RIDES_KEY } from "../ui/account-key";
import type { KeyValue } from "../ui/places";

const PATH = "/api/ride";
const LINK = /^[\w-]{22}$/;
/** Ten can be open at once, and some of those kept have ended without this browser hearing of it. */
const MOST_KEPT = 50;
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
  /** Which ride of which trip it is for, as the trip's screen names it. */
  leg: string;
  /** That ride is over, or the rider left it, and the server has yet to hear of it. */
  over?: true;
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
  /** When it was there, in Unix seconds. In `Known`, by this device's clock. */
  time: number;
  lat?: number;
  lon?: number;
  destination?: string;
  direction?: 0 | 1;
  /** A BART train, placed by its predictions. */
  estimated?: true;
}

/**
 * What to show someone with a link. `waiting`: nothing is known yet. `live`, `coming` and `unavailable` are the
 * server's word: `coming` for a BART train that isn't on the map yet, and `unavailable` when the vehicle can't be told to be on that trip. `offline`: this browser can't reach the server.
 * `known` is then the last that it heard, without the vehicle once that is too old to show. `ended`: for good, and
 * the same for a link that never was. `why` is there if the server said that the vehicle has come, or the time is up.
 */
export type Watching =
  | { state: "waiting" }
  | { state: "ended"; why?: "arrived" | "expired" }
  | { state: "live"; known: Known & { vehicle: Watched } }
  | { state: "coming" | "unavailable"; known: Known }
  | { state: "offline"; known?: Known };

export interface Known {
  line: string;
  stop: string;
  vehicle?: Watched;
  /** How far the vehicle has come, as a share of the way from `from`, the first stop that its trip makes in the city. */
  way?: { from: string; done: number };
  /** The agency's positions are behind. */
  stale: boolean;
  /**
   * When the server was asked and when the link's time is up, both by this device's clock, in Unix seconds. An answer
   * can be held up, or the device can sleep before it is read, so neither counts from when it came.
   */
  heard: number;
  until: number;
}

export const rideAddress = (origin: string, link: string) => `${origin}/r#${link}`;
/** The link in an address, or null when there is none to ask the server for. */
export const linkIn = (hash: string): string | null => (LINK.test(hash.slice(1)) ? hash.slice(1) : null);

const problems: Record<number, RideProblem> = { 401: "signed out", 402: "no subscription", 409: "passed", 429: "too many" };

export async function shareRide(ride: Ride, store: KeyValue | null, now: number, leg = ""): Promise<Shared | RideProblem> {
  const mark = hold(store, now), known = valueOf(store, ACCOUNT_KEY), forgotten = valueOf(store, FORGOTTEN_KEY);
  try {
    const made = await ask(ride);
    if (typeof made === "string") return made;
    const shared = { ...made, line: ride.line, stop: ride.stop, leg };
    // Made for someone who has left since. Whoever is here now can't be shown it, and nobody else could end it.
    // The stamp tells it too when there was no room for a mark.
    if (isAway() || (mark && !holds(store, mark)) || (known && !valueOf(store, ACCOUNT_KEY)) || valueOf(store, FORGOTTEN_KEY) !== forgotten) {
      void endRide(made.key, null, now);
      return "signed out";
    }
    // One that can't be kept still works, and ends by itself. The screen has its key for as long as it is open.
    // Without a mark it can't be told who is here by now, though there may be room again.
    if (mark) keep(store, [...read(store), shared]);
    return shared;
  } finally {
    if (mark && holds(store, mark)) keep(store, read(store).filter((r) => !("mark" in r && r.mark === mark)));
  }
}

async function ask({ vehicle, line, stop, direction, stopIndex }: Ride): Promise<Pick<Shared, "link" | "key" | "expiresAt"> | RideProblem> {
  try {
    const res = await fetch(PATH, { method: "POST", body: JSON.stringify({ vehicle, line, stop, direction, stopIndex }), signal: AbortSignal.timeout(TIMEOUT) });
    // A server in trouble may have made one first.
    if (!res.ok) return problems[res.status] ?? (res.status < 500 ? "unavailable" : "unsure");
    const { link, key, expiresAt } = Object(await res.json());
    return LINK.test(link) && LINK.test(key) && Number.isFinite(expiresAt) ? { link, key, expiresAt } : "unsure";
  } catch {
    return "unsure";
  }
}

/**
 * Stands among the rider's links while one is being made. Everything kept for a rider goes when they sign out or
 * change, in this tab or another, so a mark that is gone means that the link isn't for whoever is here by now.
 */
interface Mark {
  mark: string;
  at: number;
}

function valueOf(store: KeyValue | null, key: string): string | null {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Null in a browser that keeps nothing, or has no room. */
function hold(store: KeyValue | null, now: number): string | null {
  const mark = crypto.randomUUID();
  // A page that is closed while it asks leaves its mark. A phone can sleep for long while it asks, though.
  keep(store, [...read(store).filter((r) => ("mark" in r ? now - r.at < 3600 : r.expiresAt > now)), { mark, at: now }]);
  return holds(store, mark) ? mark : null;
}

const holds = (store: KeyValue | null, mark: string) => read(store).some((r) => "mark" in r && r.mark === mark);

/** The links made here whose time isn't up, oldest first. They may have ended sooner, by arriving. */
export const sharedRides = (store: KeyValue | null, now: number): Shared[] => read(store).filter((r): r is Shared => !("mark" in r) && !r.over && r.expiresAt > now);

function read(store: KeyValue | null): (Shared | Mark)[] {
  try {
    const kept: unknown = JSON.parse(store?.getItem(RIDES_KEY) ?? "[]");
    return (Array.isArray(kept) ? kept : []).filter((r): r is Shared | Mark => {
      const { link, key, expiresAt, line, stop, leg, mark, at } = Object(r) as Partial<Record<keyof Shared | keyof Mark, unknown>>;
      if (typeof mark === "string" && typeof at === "number") return true;
      return [link, key].every((x) => typeof x === "string" && LINK.test(x)) && typeof expiresAt === "number" && [line, stop, leg].every((x) => typeof x === "string");
    });
  } catch {
    return [];
  }
}

function keep(store: KeyValue | null, rides: (Shared | Mark)[]): void {
  // A page that is on its way out would leave the last rider's for the next.
  if (isAway()) return;
  try {
    store?.setItem(RIDES_KEY, JSON.stringify(rides.slice(-MOST_KEPT)));
  } catch {
    // Full, or the browser keeps nothing.
  }
}

/** False when the server couldn't be told, so people with the link can still see the vehicle. */
export async function endRide(key: string, store: KeyValue | null, now: number): Promise<boolean> {
  try {
    const res = await fetch(PATH, { method: "DELETE", headers: { "ride-key": key }, keepalive: true, signal: AbortSignal.timeout(TIMEOUT) });
    // 410: it had ended already.
    if (!res.ok && res.status !== 410) return false;
  } catch {
    return false;
  }
  const left = read(store).filter((r) => "mark" in r || (r.key !== key && r.expiresAt > now));
  if (left.length < read(store).length) keep(store, left);
  return true;
}

/** Whether the server makes ride links. While that is switched off, the address doesn't exist. Undefined when it doesn't say. */
export async function sharingIsOn(): Promise<boolean | undefined> {
  try {
    const { status } = await fetch(PATH, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT) });
    // 400, as no link was named.
    return status === 400 || (status >= 500 ? undefined : false);
  } catch {
    return undefined;
  }
}

/**
 * Ends the links kept here that `which` picks, or all of them. One that the server couldn't be told of stays, marked
 * as over, so that it isn't offered any more and `endOver` can tell of it later.
 */
export async function endRides(store: KeyValue | null, now: number, which: (ride: Shared) => boolean = () => true): Promise<boolean> {
  const mine = read(store).filter((r): r is Shared => !("mark" in r) && r.expiresAt > now && which(r));
  if (!mine.length) return true;
  const keys = new Set(mine.map((r) => r.key));
  if (!mine.every((r) => r.over)) keep(store, read(store).map((r) => ("mark" in r || !keys.has(r.key) ? r : { ...r, over: true })));
  return (await Promise.all(mine.map((r) => endRide(r.key, store, now)))).every(Boolean);
}
export const endOver = (store: KeyValue | null, now: number): Promise<boolean> => endRides(store, now, (r) => !!r.over);

/** Seconds for which a vehicle is still shown after the server was last heard. */
const SHOWN_FOR = 180;

/** What is left of what was known, when there is no word from the server. */
export function offline(before: Watching, now: number): Watching {
  if (before.state === "ended") return before;
  if (before.state === "waiting" || !before.known) return { state: "offline" };
  const { vehicle, ...known } = before.known;
  if (now >= known.until) return { state: "ended", why: "expired" };
  return { state: "offline", known: vehicle && now - known.heard < SHOWN_FOR ? { ...known, vehicle } : known };
}

const seconds = () => Math.floor(Date.now() / 1000);

/** Seconds after asking for which an answer still says how things are now. */
const PROMPT = 10;

/** Asks where the vehicle is once. An answer that was long in coming, as when the device slept meanwhile, isn't live. */
export async function look(link: string, before: Watching): Promise<Watching> {
  if (before.state === "ended") return before;
  const asked = seconds();
  try {
    const res = await fetch(PATH, { headers: { "ride-token": link }, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT) });
    // 400 is for what can't be a link, and 404 for when sharing is switched off.
    if ([400, 404].includes(res.status)) return { state: "ended" };
    if (res.status === 410) {
      if ((await res.json().catch(() => null))?.error === "arrived") return { state: "ended", why: "arrived" };
      return "known" in before && before.known && seconds() >= before.known.until ? { state: "ended", why: "expired" } : { state: "ended" };
    }
    if (!res.ok) throw new Error(`ride: HTTP ${res.status}`);
    const { state, line, stop, stale, expiresAt, generatedAt, vehicle, way } = await res.json();
    const now = seconds(), slow = now - asked > PROMPT;
    // It can't be told how long ago the server wrote a slow one, so neither that its time is up. The next answer says.
    const latest = (slow ? now : asked) + expiresAt - generatedAt;
    // What an answer in time has said before is surer.
    const until = slow && "known" in before && before.known ? Math.min(latest, before.known.until) : latest;
    if (!Number.isFinite(until)) throw new Error("ride: no end");
    const known = { line, stop, stale, heard: asked, until };
    const seen: Watching = state === "live" && vehicle ? { state, known: { ...known, vehicle: { ...vehicle, time: vehicle.time + asked - generatedAt }, ...(way && { way }) } } : { state: state === "coming" ? state : "unavailable", known };
    return slow || now >= until ? offline(seen, now) : seen;
  } catch {
    return offline(before, seconds());
  }
}

/** Seconds between looks, as on the map. */
const EVERY = 15;

/**
 * Watches until the ride ends or `stop` is called, telling `show` of each look. It rests while the page is hidden,
 * and looks at once when it is shown again or `again` is called. When the link's time is up, it ends by the clock, and
 * doesn't wait for a look or listen to one that is under way.
 */
export function watchRide(link: string, show: (watching: Watching) => void, page: Pick<Document, "hidden" | "addEventListener" | "removeEventListener"> = document): { stop: () => void; again: () => void } {
  let last: Watching = { state: "waiting" }, timer: ReturnType<typeof setTimeout> | undefined, looking = false, hurried = false, stopped = false;
  const expire = () => {
    if ("known" in last && last.known && seconds() >= last.known.until) tell({ state: "ended", why: "expired" });
  };
  const next = async () => {
    clearTimeout(timer);
    expire();
    if (stopped || page.hidden) return;
    // What was live before a long rest isn't any more, and the answer can take a while.
    // Told only if it changes something, or it would look like the answer.
    if ("known" in last && last.known && seconds() - last.known.heard > 3 * EVERY) {
      const now = offline(last, seconds());
      if (JSON.stringify(now) !== JSON.stringify(last)) tell(now);
    }
    if (looking || stopped) return;
    looking = true;
    const asked = seconds(), seen = await look(link, last);
    looking = false;
    // `stopped` can have changed meanwhile.
    if (stopped) return;
    // At once after a slow answer, but not time after time, as when the server is in trouble.
    hurried = !hurried && seconds() - asked > PROMPT;
    if (seen.state !== "ended") timer = setTimeout(next, hurried ? 0 : EVERY * 1000);
    tell(seen);
  };
  const tell = (seen: Watching) => {
    last = seen;
    if (seen.state === "ended") stop();
    try {
      show(seen);
    } catch (err) {
      // A mistake in drawing one answer doesn't stop the next.
      console.error(err);
    }
  };
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    clearInterval(clock);
    page.removeEventListener("visibilitychange", next);
  };
  page.addEventListener("visibilitychange", next);
  // Not one long timer, which stands still while the device sleeps.
  const clock = setInterval(expire, 1000);
  void next();
  return { stop, again: () => void next() };
}
