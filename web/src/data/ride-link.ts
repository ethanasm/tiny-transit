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

/** Why there is no link. `passed`: that vehicle isn't on its way there, or has been. `unsure`: it can't be known whether one was made.
 * `no room`: this browser can't keep it, so nobody could end it from another tab. `revoked`: another tab ended it meanwhile. */
export type RideProblem = "signed out" | "no subscription" | "passed" | "too many" | "unavailable" | "unsure" | "no room" | "revoked";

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

/** Seconds to wait for another tab to finish with the rider's links. One that a phone has put to sleep may never do. */
const PATIENCE = 25;

/**
 * Milliseconds for which a tab keeps its turn once it is done. What it stored takes a moment to reach the others, as
 * each may run in a process of its own. One that had its turn at once would miss the new link, and store over it.
 */
const SETTLE = 500;

/** Runs `work` once no other tab is making or ending a link. Not one turn per ride, as all are stored in one list. */
function alone<T>(work: () => Promise<T>): Promise<T> {
  // Not in an old browser. Then, as when the wait is over, what `shareRide` checks at its end has to do.
  if (!globalThis.navigator?.locks) return work();
  const signal = AbortSignal.timeout(PATIENCE * 1000);
  return new Promise((done) => {
    let begun = false;
    navigator.locks.request("tiny-transit:shared-rides", { signal }, async () => {
      begun = true;
      const working = work();
      done(working);
      await working.catch(() => {});
      await new Promise((settled) => setTimeout(settled, SETTLE));
    }).catch(() => {
      if (!begun) done(work());
    });
  });
}

/**
 * The link to a ride: the one there is, in whichever tab it was made, or else a new one. `leg` tells the ride from
 * any other. There is never a second, as ending the one that a tab knows of would leave the other open.
 */
export async function shareRide(ride: Ride, store: KeyValue | null, now: number, leg: string): Promise<Shared | RideProblem> {
  const known = valueOf(store, ACCOUNT_KEY), forgotten = valueOf(store, FORGOTTEN_KEY);
  // The stamp tells it too when the rider's links were cleared and there are new ones.
  const left = () => isAway() || (known && !valueOf(store, ACCOUNT_KEY)) || valueOf(store, FORGOTTEN_KEY) !== forgotten;
  const open = () => sharedRides(store, now).find((r) => r.leg === leg);
  return alone(async () => {
    if (left()) return "signed out";
    const before = open();
    if (before) return before;
    // First, so that whoever revokes the ride's links from here on cancels this one too.
    const mark = hold(store, now, leg);
    if (!mark) return "no room";
    const lift = () => keep(store, read(store).filter((r) => isLink(r) || r.mark !== mark));
    // One that the server has yet to hear the end of could still be followed.
    // Another tab that is making one goes on, if this one couldn't wait for it.
    if (!(await endNow(store, now, (r) => "key" in r && r.leg === leg))) return lift(), "unsure";
    const made = await ask(ride);
    const marked = holds(store, mark);
    if (marked) lift();
    if (typeof made === "string") return made;
    // Nobody has seen it yet, so that one which isn't given can't be followed, even if the server doesn't hear of this.
    const never = <T>(instead: T): T => {
      void endRide(made.key, null, now);
      return instead;
    };
    // Made for someone who has left since. Whoever is here now can't be shown it, and nobody else could end it.
    if (left()) return never("signed out");
    // Another tab didn't wait any longer.
    const other = open();
    if (other) return never(other);
    if (!marked) return never("revoked");
    const shared: Shared = { ...made, line: ride.line, stop: ride.stop, leg };
    keep(store, [...read(store), shared]);
    return open() ? shared : never("no room");
  });
}

/** Ends every link to a ride, also one that a tab is still making. False while any of them could still be followed. */
export const endLeg = (leg: string, store: KeyValue | null, now: number): Promise<boolean> => alone(async () => {
  keep(store, read(store).filter((r) => isLink(r) || r.leg !== leg));
  const links = read(store).filter(isLink).filter((r) => r.leg === leg && r.expiresAt > now);
  return (await Promise.all(links.map((r) => endRide(r.key, store, now)))).every(Boolean);
});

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
 * Stands among the rider's links while one is being made. It goes when the ride is over, when its links are revoked
 * and when the rider signs out, in this tab or another, and then the link isn't to be had any more.
 */
interface Mark {
  mark: string;
  at: number;
  leg: string;
}
type Kept = Shared | Mark;
const isLink = (r: Kept): r is Shared => !("mark" in r);

function valueOf(store: KeyValue | null, key: string): string | null {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Null in a browser that keeps nothing, or has no room. */
function hold(store: KeyValue | null, now: number, leg: string): string | null {
  const mark = crypto.randomUUID();
  // A page that is closed while it asks leaves its mark. A phone can sleep for long while it asks, though.
  keep(store, [...read(store).filter((r) => (isLink(r) ? r.expiresAt > now : now - r.at < 3600)), { mark, at: now, leg }]);
  return holds(store, mark) ? mark : null;
}

const holds = (store: KeyValue | null, mark: string) => read(store).some((r) => !isLink(r) && r.mark === mark);

/** The links made here whose time isn't up, oldest first. They may have ended sooner, by arriving. */
export const sharedRides = (store: KeyValue | null, now: number): Shared[] => read(store).filter(isLink).filter((r) => !r.over && r.expiresAt > now);

function read(store: KeyValue | null): Kept[] {
  try {
    const kept: unknown = JSON.parse(store?.getItem(RIDES_KEY) ?? "[]");
    return (Array.isArray(kept) ? kept : []).filter((r): r is Kept => {
      const { link, key, expiresAt, line, stop, leg, mark, at } = Object(r) as Partial<Record<keyof Shared | keyof Mark, unknown>>;
      if (typeof mark === "string") return typeof at === "number" && typeof leg === "string";
      return [link, key].every((x) => typeof x === "string" && LINK.test(x)) && typeof expiresAt === "number" && [line, stop, leg].every((x) => typeof x === "string");
    });
  } catch {
    return [];
  }
}

function keep(store: KeyValue | null, rides: readonly Kept[]): void {
  // A page that is on its way out would leave the last rider's for the next.
  if (isAway()) return;
  try {
    store?.setItem(RIDES_KEY, JSON.stringify(rides.slice(-MOST_KEPT)));
  } catch {
    // Full, or the browser keeps nothing.
  }
}

/** False when the server couldn't be told, so people with the link can still see the vehicle. */
export async function endRide(key: string, store: KeyValue | null, now: number, told = tell(key)): Promise<boolean> {
  if (!(await told)) return false;
  const left = read(store).filter((r) => !isLink(r) || (r.key !== key && r.expiresAt > now));
  if (left.length < read(store).length) keep(store, left);
  return true;
}

/** Whether the server has heard that the link is over. */
async function tell(key: string): Promise<boolean> {
  try {
    const res = await fetch(PATH, { method: "DELETE", headers: { "ride-key": key }, keepalive: true, signal: AbortSignal.timeout(TIMEOUT) });
    // 410: it had ended already.
    return res.ok || res.status === 410;
  } catch {
    return false;
  }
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
 * Ends the links kept here that `which` picks, or all of them, and those that are still being made. One that the
 * server couldn't be told of stays, marked as over, so that it isn't offered any more and `endOver` can tell of it later.
 * It doesn't wait its turn, which is for when the page is about to go.
 */
export async function endNow(store: KeyValue | null, now: number, which: (ride: Partial<Shared>) => boolean = () => true, told?: Map<string, Promise<boolean>>): Promise<boolean> {
  const mine = read(store).filter((r) => which(r)), links = mine.filter(isLink).filter((r) => r.expiresAt > now);
  if (mine.some((r) => !isLink(r) || !r.over)) keep(store, read(store).flatMap((r) => !which(r) ? r : isLink(r) ? { ...r, over: true as const } : []));
  return (await Promise.all(links.map((r) => endRide(r.key, store, now, told?.get(r.key))))).every(Boolean);
}

/** The same, but what is stored changes once no other tab is making or ending a link. The server is told at once. */
export async function endRides(store: KeyValue | null, now: number, which: (ride: Partial<Shared>) => boolean = () => true): Promise<boolean> {
  const mine = read(store).filter((r) => which(r));
  // Mostly there is nothing to end, and nobody has to wait for that.
  if (!mine.length) return true;
  const told = new Map(mine.filter(isLink).filter((r) => r.expiresAt > now).map((r) => [r.key, tell(r.key)]));
  return alone(() => endNow(store, now, which, told));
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
