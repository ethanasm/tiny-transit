// The trip under way on the page: what to do next, a connection that may have to change, and the row on the home
// that leads back to it. ride.ts works out what they say.
import type { Leg, Trip } from "@tms/shared/city-planner";
import type { CityPlanner } from "../data/city";
import type { Ride } from "../data/ride-link";
import type { BusRoute, Fix } from "../map/sf";
import { ACTIVE_TRIP_KEY } from "../ui/account-key";
import { shortSign } from "../ui/departures";
import { rideOf } from "../ui/sf-guide";
import { esc, icon } from "./html";
import { type Active, type Ask, type Change, type Known, accept, advance, aboard, begin, currentRide, keepActive, keepUp, readActive, sharedLeg, wordsOf } from "./ride";
import { type Fresh, type Row, clockAndHalf } from "./times";

/** `next` shows the trip as it would be on the other vehicle. */
export type RideView = { is: "ride" } | { is: "change"; next: boolean } | { is: "finished" };

/** What the page does for this part of it. */
export interface Host {
  store: Storage | null;
  follow: CityPlanner["follow"];
  known(): Known & { fixes: readonly Fix[]; buses: readonly BusRoute[]; checking: boolean; answers: boolean; times: Fresh };
  act(id: string, press: () => void): string;
  badge(leg: Pick<Leg, "line" | "mode">): string;
  ago(seconds: number): string;
  /** Opens a view, with a way back to the one before. */
  go(view: RideView, origin: string): void;
  /** Opens a view that there is no way back from. */
  leave(view: RideView | { is: "home" }): void;
  back(): void;
  update(): void;
  reconnect(): void;
  /** Asks first. `press` is the button's own words. */
  confirm(title: string, body: string, press: string, then: () => void, grave?: boolean): void;
}

/** Seconds for which the page says that a trip is live again. */
const RESTORED = 60;
const noun = ({ mode }: Pick<Leg, "mode">) => mode === "bus" ? "bus" : mode === "f" ? "streetcar" : mode === "cable" ? "cable car" : "train";
const signOf = (destination: string) => shortSign(destination).replaceAll("`", "'");

export function rideScreen(host: Host) {
  const { store, act } = host;
  let active = readActive(store, host.known().now);
  let change: Change | undefined;
  /** The reports stopped while the trip was under way, and when they came back. */
  let wasLost = false, restoredAt = -Infinity;
  const ended: (() => void)[] = [];
  let shared: string | undefined;

  function set(next: Active | undefined, keep = true) {
    active = next;
    if (!next) [change, wasLost, restoredAt] = [undefined, false, -Infinity];
    if (keep) keepActive(store, next);
    legMayHaveEnded();
  }
  /** A link is for one vehicle to one stop, so it ends as soon as the rider has another or none. */
  function legMayHaveEnded() {
    const ride = active && currentRide(active), now = ride?.vehicleId ? `${active!.id} ${ride.vehicleId} ${ride.to}` : undefined;
    if (shared !== undefined && shared !== now) for (const tell of ended) tell();
    shared = now;
  }
  legMayHaveEnded();
  // The same trip in another tab, or the end of it there.
  addEventListener("storage", ({ key }) => {
    if (key !== ACTIVE_TRIP_KEY && key !== null) return;
    set(readActive(store, host.known().now), false);
    follow();
    host.update();
  });

  const isLost = (ride: Leg | undefined) => {
    const { checking, fresh } = host.known();
    return !!ride && !ride.scheduled && !checking && !fresh(ride.line);
  };

  /** Goes with every report. In between, and without any, a trip runs on the clock. */
  function follow() {
    if (!active) return;
    const known = host.known(), ride = currentRide(active);
    if (isLost(ride)) return void (wasLost = true);
    if (known.checking) return;
    if (wasLost) [wasLost, restoredAt] = [false, known.now];
    const latest = keepUp(active, known, host.follow);
    change = latest.change;
    set(latest.active);
  }

  function status(ride: Leg | undefined): string {
    const { checking, answers, now, times } = host.known();
    const say = (text: string) => `<span class="h-fresh">${text}</span>`;
    if (!ride || !active) return say("On foot");
    if (checking) return say("Checking live times…");
    if (ride.scheduled) return say("From the timetable · Local guidance");
    const row: Row = { key: "", line: ride.line, mode: ride.mode, sign: "", direction: 0, times: [{ id: ride.vehicleId, line: ride.line, mode: ride.mode, destination: "", direction: 0, minutes: 0, at: now, predicted: !!ride.predicted && !!ride.vehicleId }] };
    const s = times.status([row]);
    if (s.is === "old") return say(`${answers ? "Live times unavailable" : "Offline"}${s.last ? ` · Last update ${host.ago(now - s.last)}` : ""}`);
    if (s.is === "quiet") return say("Local guidance");
    const live = `${s.is === "live" ? `<b>${icon("signal", 17, 2.4)} Live</b>` : "Estimated"} · ${host.ago(s.age)}`;
    return say(now - restoredAt < RESTORED ? `Trip restored · ${live}` : `${live} · Local guidance`);
  }
  const head = (title: string, under: string) => `<header class="h-head"><div class="h-title"><h1 tabindex="-1">${esc(title)}</h1>${under}</div><button class="h-round" ${act("h-back", host.back)} aria-label="Close trip">${icon("close")}</button></header>`;
  const box = (kind: "good" | "warn", title: string, lines: string[]) => {
    const [first, ...rest] = lines.filter(Boolean);
    return `<section class="h-fact ${kind}">${icon(kind === "good" ? "check" : "warn")}<div><b>${esc(title)}</b>${first ? `<span>${esc(first)}</span>` : ""}${rest.map((l) => `<small>${esc(l)}</small>`).join("")}</div></section>`;
  };
  const button = (id: string, words: string, press: () => void, kind = "") => `<button class="h-do ${kind}" ${act(id, press)}>${words}</button>`;
  const row = (id: string, mark: Parameters<typeof icon>[0], words: string, sub: string, press: () => void) =>
    `<button class="h-choice" ${act(id, press)}>${icon(mark, 21)}<span>${esc(words)}<small>${esc(sub)}</small></span>${icon("chevron", 17)}</button>`;

  function press() {
    const { now } = host.known(), next = advance(active!, now);
    if (next === "finished") {
      set(undefined);
      return host.leave({ is: "finished" });
    }
    set(next);
    follow();
    host.update();
  }
  const stop = () => host.confirm("Stop tracking?", "Trip updates and ride links will end.", "Stop trip", () => {
    set(undefined);
    host.leave({ is: "home" });
  }, true);

  const none = () => `${head("No active trip", '<span class="h-fresh">Tracking has ended.</span>')}${button("h-done", "Back to map", () => host.leave({ is: "home" }))}`;

  function trip(): string {
    if (!active) return none();
    const { now } = host.known(), words = wordsOf(active, now, signOf), { ride } = words, lost = isLost(currentRide(active));
    const mine = change && change.arrive === undefined;
    const other = change?.trip && rideOf(change.trip, change.step);
    return `${head(active.ask.to.name, status(ride))}
      <div class="h-identity">${ride ? host.badge(ride) : `<span class="h-onfoot">${icon("walk", 24)}</span>`}<div class="h-copy"><b class="h-dest">${esc(ride ? signOf(ride.destination) : active.ask.to.name)}</b><span class="h-sub">${esc(words.small)}</span></div></div>
      <div aria-live="polite">${lost ? box("warn", "Using saved times", [words.title, "Last confirmed · Check station displays"]) : box("good", words.title, [change && !mine ? "Arrival depends on your connection" : words.arrive, "Tracking this trip"])}</div>
      ${lost ? button("h-reconnect", "Reconnect", host.reconnect) : ""}${button("h-onward", words.press, press, lost ? "soft" : "")}
      ${!lost && change ? mine ? row("h-change", "both", `Missed the ${noun(ride!)}?`, `Next ${noun(other ?? ride!)} · ${clockAndHalf(other!.startAt!)}`, () => host.go({ is: "change", next: false }, "h-change"))
        : row("h-change", "both", "Check my connection", change.arrive === undefined ? "" : `New arrival · ${clockAndHalf(change.arrive)}`, () => host.go({ is: "change", next: false }, "h-change")) : ""}
      ${button("h-stop-trip", "Stop trip", stop, "grave")}`;
  }

  const leg = (ride: Leg, under: string) => `<div class="h-leg">${host.badge(ride)}<div class="h-copy"><b class="h-dest">${esc(signOf(ride.destination))}</b><span class="h-sub">${esc(under)}</span></div>${ride.startAt === undefined ? "" : `<strong>${clockAndHalf(ride.startAt)}</strong>`}</div>`;

  /** A ride that may have gone, or the trip on the one after it. Nothing changes until the rider says so. */
  function changed(next: boolean): string {
    if (!active) return none();
    const now = change, other = now?.trip;
    const shown: Trip = next && other ? other : active.trip;
    const ride = now && active.trip.legs[now.step]!, taken = now && shown.legs[now.step]!;
    if (!now || !ride || !taken) {
      return `${head(active.ask.to.name, status(currentRide(active)))}${box("good", "Your trip hasn’t changed", ["Your times still work."])}${button("h-keep", "Back to your trip", host.back)}`;
    }
    const before = shown.legs.slice(0, now.step).filter((l) => l.kind === "ride").at(-1), at = clockAndHalf(ride.startAt!), by = other?.legs[now.step]!;
    const aboardFirst = before && active.trip.legs.indexOf(currentRide(active)!) < now.step && aboard(active, host.known().now);
    const title = next ? `Board at ${clockAndHalf(taken.startAt!)}` : now.why === "missed" ? now.arrive !== undefined ? "Connection missed" : `The ${at} has left` : now.arrive !== undefined ? "Connection unconfirmed" : `The ${at} may have left`;
    const why = next ? "Your trip changes only if you use this one." : now.why === "unsure" ? "Check departures at the station."
      : before && now.arrive !== undefined ? `The ${at} ${noun(ride)} leaves before you arrive.` : `It was due to leave ${ride.from} at ${at}.`;
    const end = shown.legs.at(-1)!.endAt;
    return `${head(active.ask.to.name, status(currentRide(active)))}
      <div class="h-legs">${before ? leg(before, `${aboardFirst ? "Boarded at" : "From"} ${before.from}`) : ""}
      <section class="h-change" data-why="${next ? "next" : now.why}"><div><b>${esc(ride.from)}</b>${now.arrive ? `<strong>${clockAndHalf(now.arrive)}</strong>` : ""}</div><p>${icon(next ? "both" : now.why === "missed" ? "warn" : "info", 18)} ${esc(title)}</p><span class="h-sub">${esc(why)}</span></section>
      ${leg(taken, next ? `From ${taken.from}` : now.why === "missed" ? ride.startAt! < host.known().now ? `Departed · ${ride.from}` : "Leaves too soon" : `Not confirmed · ${ride.from}`)}
      ${next ? `<div class="h-arrival"><i></i><span>Arrive at ${esc(active.ask.to.name)}</span><strong>${clockAndHalf(end!)}</strong></div>` : ""}</div>
      ${!other ? `<p class="h-none">No later ${noun(ride)} is in sight yet.</p>` : next ? button("h-use", `Use the ${clockAndHalf(by!.startAt!)} ${noun(by!)}`, () => {
        set(accept(active!, now));
        change = undefined;
        follow();
        host.leave({ is: "ride" });
      }) : button("h-see", `See next ${noun(by!)} · ${clockAndHalf(by!.startAt!)} ${icon("east", 19)}`, () => host.go({ is: "change", next: true }, "h-see"))}`;
  }

  return {
    get active() { return active; },
    follow,
    panel: (view: RideView) => view.is === "ride" ? trip() : view.is === "change" ? changed(view.next)
      : `${head("Trip complete", '<span class="h-fresh">Tracking, live updates and sharing have ended.</span>')}${button("h-done", "Back to map", () => host.leave({ is: "home" }))}`,
    /** The trip that the map shows with a view, and the ride that the rider is on or waits for. */
    picture(view: RideView): { trip: Trip; now?: Leg } | undefined {
      if (!active || view.is === "finished") return;
      return { trip: view.is === "change" && view.next && change?.trip || active.trip, now: currentRide(active) };
    },
    /** The way back to the trip, over the nearby stops. */
    homeRow(): string {
      if (!active) return "";
      return row("h-trip", "route", "Return to your trip", `${active.ask.to.name} · ${isLost(currentRide(active)) ? "Offline" : "In progress"}`, () => host.go({ is: "ride" }, "h-trip"));
    },
    /**
     * Starts the planner's own trip, once the rider has pressed Start. With one under way, they are asked first.
     * `origin` is the id of what they pressed.
     */
    start(trip: Trip, ask: Ask, origin: string) {
      const go = () => {
        set(begin(trip, ask));
        follow();
        host.go({ is: "ride" }, origin);
      };
      if (active) host.confirm("Replace active trip?", "Your current updates and ride link will end.", "Start this trip", go);
      else go();
    },
    /** What a ride link made now would be for. */
    leg(): Ride | undefined {
      const { fixes, buses } = host.known();
      return active && sharedLeg(active, fixes, buses);
    },
    /** Runs when the leg that a link was for is over: the trip has ended or is another, or the rider has another vehicle. */
    onLegEnd(tell: () => void) { ended.push(tell); },
  };
}
