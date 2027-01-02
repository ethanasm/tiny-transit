// "Watch My Train": one link to the ride that the trip is on, to make, copy, look at and end. The trip's screens
// (ride-screen.ts) say which ride that is, and when it is over.
import { type Ride, type RideProblem, type Shared, endOver, endRide, endRides, look, rideAddress, shareRide, sharedRides, sharingIsOn } from "../data/ride-link";
import { RIDES_KEY, whenAway } from "../ui/account-key";
import type { KeyValue } from "../ui/places";
import { esc, icon } from "./html";
import type { RideScreen } from "./ride-screen";
import type { Page, Screen } from "./screens";
import "./share.css";

export interface ShareViews {
  /** The link to the trip's current ride. */
  share: object;
}

const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const PROBLEMS: Record<RideProblem, string> = {
  "signed out": "Sign in again to share a ride.",
  "no subscription": "Sharing a ride needs Commuter Pro.",
  passed: "This vehicle isn’t on its way to your stop any more.",
  "too many": "You have ten open links. End one, or wait until its ride is over.",
  unavailable: "Sharing isn’t available right now.",
  unsure: "We couldn’t create the link. Check your connection, then try again.",
};

export interface ShareHost {
  store: KeyValue | null;
  /** The server's time in Unix seconds, which the links' ends are in. */
  now: () => number;
  /** What tells the trip's current ride from any other. */
  leg: () => string | undefined;
  /** Draws the sheet again. The button `from` is now another, so whoever pressed it goes on from `to`. */
  update: (from?: string, to?: string) => void;
  copy: (text: string) => Promise<void>;
  /** Opens a dialog. */
  pop: (title: string, body: string) => void;
  /** The site's own address. */
  origin: string;
}
/** Gives a button its id, and what pressing it does. */
type Act = (id: string, press: () => void) => string;

/** Links that the browser had no room to keep, for as long as the page is open. */
function inMemory(): KeyValue {
  const values = new Map<string, string>();
  return { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => void values.set(k, v) };
}

export class RideShare {
  private readonly loose = inMemory();
  private readonly stores: (KeyValue | null)[];
  private busy: "making" | "ending" | undefined;
  /** What the last press came to, which is read out. */
  private said = "";
  /** Goes up when the ride is over, so that an answer for the one before changes nothing. */
  private round = 0;
  private telling = false;

  constructor(private readonly host: ShareHost) {
    this.stores = [host.store, this.loose];
    // What is left of rides that ended while no page was open.
    this.endAll((r) => r.leg !== host.leg());
  }

  /** The open link to the trip's current ride, also while there is no word of its vehicle. */
  private link(): Shared | undefined {
    const { leg, now } = this.host, id = leg();
    return this.stores.flatMap((s) => sharedRides(s, now())).filter((s) => s.leg === id).at(-1);
  }

  private endAll(which?: (ride: Shared) => boolean): void {
    for (const s of this.stores) void endRides(s, this.host.now(), which);
  }

  opened(): void {
    this.said = "";
  }

  /** Asked for while the sheet is open: a link whose ride has ended meanwhile isn't offered again. */
  async check(): Promise<void> {
    const shared = this.link();
    if (!shared || (await look(shared.link, { state: "waiting" })).state !== "ended") return;
    for (const s of this.stores) await endRides(s, this.host.now(), (r) => r.key === shared.key);
    this.host.update();
  }

  /** That ride is over, and its links with it. Only its own: another tab may have shared the next one by now. */
  over(leg: string): void {
    this.round++;
    this.busy = undefined;
    this.said = "";
    this.endAll((r) => r.leg === leg);
  }

  /** Tells the server again of what it couldn't be told before, as without a connection. */
  async retry(): Promise<void> {
    if (this.telling) return;
    this.telling = true;
    await Promise.all(this.stores.map((s) => endOver(s, this.host.now())));
    this.telling = false;
  }

  /** The rider has signed out. What the browser kept is ended by then (`forgetPlaces`). */
  away(): void {
    void endRides(this.loose, 0);
  }

  private async make(ride: Ride, leg: string) {
    if (this.busy) return;
    const round = this.round, { store, now, update } = this.host;
    this.busy = "making";
    this.said = "";
    update();
    const made = await shareRide(ride, store, now(), leg);
    if (typeof made !== "string" && !sharedRides(store, now()).some((s) => s.key === made.key)) {
      this.loose.setItem(RIDES_KEY, JSON.stringify([...JSON.parse(this.loose.getItem(RIDES_KEY) ?? "[]"), made]));
    }
    // The trip ended while the server was making it.
    if (round !== this.round) return this.endAll((r) => r.leg === leg && leg !== this.host.leg());
    this.busy = undefined;
    this.said = typeof made === "string" ? PROBLEMS[made] : "Link ready";
    if (typeof made === "string") update();
    else update("h-link", "h-copy");
  }

  private async end(shared: Shared) {
    if (this.busy) return;
    const round = this.round, { now, update } = this.host;
    this.busy = "ending";
    this.said = "";
    update();
    // A rider who was told that it isn't revoked can try again, so it isn't marked as over.
    const done = await endRide(shared.key, this.stores.find((s) => sharedRides(s, now()).some((r) => r.key === shared.key)) ?? null, now());
    if (round !== this.round) return;
    this.busy = undefined;
    if (done) {
      update("h-revoke", "h-link");
      return this.host.pop("Link revoked", `<p>Recipients can no longer follow this trip.</p><a class="h-link" href="${esc(rideAddress(this.host.origin, shared.link))}" target="_blank" rel="noopener">Check ended link</a>`);
    }
    this.said = "We couldn’t revoke the link. Check your connection, then try again.";
    update();
  }

  private async copy(address: string) {
    try {
      await this.host.copy(address);
      this.said = "Link copied";
    } catch {
      // Where the browser won't, it can be copied by hand.
      this.said = address;
    }
    this.host.update();
  }

  /** The sheet under its heading, for the trip's current ride, if it has a vehicle. */
  html(ride: Ride | undefined, active: boolean, act: Act): string {
    const shared = this.link(), { busy } = this, leg = this.host.leg();
    const button = (id: string, words: string, press: () => void, kind = "", waiting = false) =>
      `<button class="h-do ${kind}" ${act(id, press)}${waiting ? ' aria-disabled="true"' : ""}>${words}</button>`;
    // Under the main button, where it is seen on a phone too.
    const said = `<p class="s-said" role="status">${esc(this.said)}</p>`;
    return `<p>Anyone with the link can follow this trip. Your name and location stay private. Sharing ends on arrival, when you revoke it or after two hours, whichever comes first.</p>
      ${shared ? `<p>Sharing to ${esc(shared.stop)} · Ends by ${clock.format(shared.expiresAt * 1000).replace(/\s/, "&nbsp;")}</p>
        ${button("h-copy", "Copy existing link", () => void this.copy(rideAddress(this.host.origin, shared.link)))}${said}
        <a class="h-choice" id="h-recipient" href="${esc(rideAddress(this.host.origin, shared.link))}" target="_blank" rel="noopener">${icon("eye", 21)}<span>View as recipient</span>${icon("chevron", 17)}</a>
        ${button("h-revoke", busy === "ending" ? "Revoking…" : "Revoke link", () => void this.end(shared), "grave", busy === "ending")}`
      : !active ? "<p>Start a trip before creating a link.</p>"
      : ride && leg ? button("h-link", busy === "making" ? "Creating…" : "Create ride link", () => void this.make(ride, leg), "", busy === "making") + said
      : "<p>This ride can’t be shared right now. Sharing is for Muni and BART, once your trip shows a live vehicle.</p>"}`;
  }
}

/** Seconds until the server is asked again whether sharing is on, when it didn't say, or is told again that a ride is over. */
const AGAIN = 60;

export function shareScreen(page: Page, ride: RideScreen): Screen<{ is: "share" } & ShareViews["share"]> {
  const share = new RideShare({
    store: page.store, now: page.now, leg: () => ride.legId, pop: page.pop, origin: location.origin,
    copy: (text) => navigator.clipboard.writeText(text),
    update(from, to) {
      const held = !!from && document.activeElement?.id === from;
      page.update();
      if (held) document.getElementById(to!)?.focus({ preventScroll: true });
    },
  });
  ride.onLegEnd((leg) => share.over(leg));
  whenAway(() => share.away());
  const retry = () => {
    if (!document.hidden) void share.retry();
  };
  addEventListener("online", retry);
  document.addEventListener("visibilitychange", retry);
  setInterval(retry, AGAIN * 1000);
  // Asked only once there is a trip. While sharing is switched off, no rider hears of it.
  let on = false, askAt = -Infinity;
  ride.shareWith({
    isOn() {
      const now = page.now();
      if (!on && now >= askAt) {
        askAt = now + AGAIN;
        void sharingIsOn().then((answer) => {
          if (answer === undefined) return;
          [on, askAt] = [answer, Infinity];
          if (on) page.update();
        });
      }
      return on;
    },
    open(origin) {
      share.opened();
      page.go({ is: "share" }, origin);
    },
  });
  return {
    html: () => `<div class="h-trip s-share"><header class="h-head"><div class="h-title"><h1 tabindex="-1">Watch My Train</h1><span class="h-fresh">One read-only link for this ride.</span></div><button class="h-round" ${page.act("h-back", page.back)} aria-label="Close sharing">${icon("close")}</button></header>
      ${share.html(ride.leg(), !!ride.active, page.act)}</div>`,
    scene: () => ride.screens.ride.scene({ is: "ride" }),
    asks: [{ ask: () => share.check(), every: 60_000, answered() {} }],
  };
}
