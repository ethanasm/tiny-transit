// "Watch My Train": one link to the ride that the trip is on, to make, copy, look at and end. The trip's screens
// (ride-screen.ts) say which ride that is, and when it is over.
import { type Ride, type RideProblem, type Shared, endRide, endRides, look, rideAddress, shareRide, sharedRides, sharingIsOn } from "../data/ride-link";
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
  /** Draws the sheet again. */
  update: () => void;
  copy: (text: string) => Promise<void>;
  /** Opens a dialog. */
  pop: (title: string, body: string) => void;
  /** The site's own address. */
  origin: string;
}
/** Gives a button its id, and what pressing it does. */
type Act = (id: string, press: () => void) => string;

export class RideShare {
  /** A link that the browser had no room to keep. */
  private loose: Shared | undefined;
  private busy: "making" | "ending" | undefined;
  /** What the last press came to, which is read out. */
  private said = "";
  /** Goes up when the ride is over, so that an answer for the one before changes nothing. */
  private round = 0;

  constructor(private readonly host: ShareHost) {}

  /** The open link to this ride. While the vehicle isn't known, as without a connection, the last one is still it: a ride that is over has none. */
  private link(ride: Ride | undefined): Shared | undefined {
    const now = this.host.now();
    return [...sharedRides(this.host.store, now), ...(this.loose && this.loose.expiresAt > now ? [this.loose] : [])]
      .filter((s) => !ride || (s.vehicle === ride.vehicle && s.line === ride.line && s.stop === ride.stop)).at(-1);
  }

  opened(): void {
    this.said = "";
  }

  /** Asked for while the sheet is open: a link whose ride has ended meanwhile isn't offered again. */
  async check(ride: Ride | undefined): Promise<void> {
    const shared = this.link(ride);
    if (!shared || (await look(shared.link, { state: "waiting" })).state !== "ended") return;
    await endRide(shared.key, this.host.store, this.host.now());
    if (this.loose === shared) this.loose = undefined;
    this.host.update();
  }

  /** The trip was stopped, or goes on with another ride. Its links end with it. */
  over(): void {
    this.round++;
    this.busy = undefined;
    this.said = "";
    const { store, now } = this.host, loose = this.loose;
    this.loose = undefined;
    void endRides(store, now());
    if (loose) void endRide(loose.key, null, now());
  }

  private async make(ride: Ride) {
    if (this.busy) return;
    const round = this.round, { store, now, update } = this.host;
    this.busy = "making";
    this.said = "";
    update();
    const made = await shareRide(ride, store, now());
    if (round !== this.round) {
      // The trip ended while the server was making it.
      if (typeof made !== "string") void endRide(made.key, store, now());
      return;
    }
    this.busy = undefined;
    if (typeof made === "string") this.said = PROBLEMS[made];
    else {
      if (!sharedRides(store, now()).some((s) => s.key === made.key)) this.loose = made;
      this.said = "Link ready";
    }
    update();
  }

  private async end(shared: Shared) {
    if (this.busy) return;
    const round = this.round, { store, now, update } = this.host;
    this.busy = "ending";
    this.said = "";
    update();
    const done = await endRide(shared.key, store, now());
    if (round !== this.round) return;
    this.busy = undefined;
    if (done) {
      if (this.loose === shared) this.loose = undefined;
      update();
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
    const shared = active ? this.link(ride) : undefined, { busy } = this;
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
      : ride ? button("h-link", busy === "making" ? "Creating…" : "Create ride link", () => void this.make(ride), "", busy === "making") + said
      : "<p>This ride can’t be shared right now. Sharing is for Muni and BART, once your trip shows a live vehicle.</p>"}`;
  }
}

/** Seconds until the server is asked again whether sharing is on, when it didn't say. */
const AGAIN = 60;

export function shareScreen(page: Page, ride: RideScreen): Screen<{ is: "share" } & ShareViews["share"]> {
  const share = new RideShare({
    store: page.store, now: page.now, update: page.update, pop: page.pop, origin: location.origin,
    copy: (text) => navigator.clipboard.writeText(text),
  });
  ride.onLegEnd(() => share.over());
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
    asks: [{ ask: () => share.check(ride.leg()), every: 60_000, answered() {} }],
  };
}
