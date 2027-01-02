// The trip under way on the page: what to do next, a connection that may have to change, and the row on the home
// that leads back to it. ride.ts works out what they say.
import type { Leg, Trip } from "@tms/shared/city-planner";
import type { CityPlanner } from "../data/city";
import type { Ride } from "../data/ride-link";
import type { BusRoute, Fix, Network } from "../map/sf";
import { ACTIVE_TRIP_KEY, FORGOTTEN_KEY } from "../ui/account-key";
import { shortSign } from "../ui/departures";
import { rideOf, trainNow } from "../ui/sf-guide";
import { esc, icon } from "./html";
import { type Scene, NOTHING } from "./map";
import { type Active, type Ask, type Changes, type Does, type Known, accept, advance, aboard, begin, byTheClock, canUndo, currentRide, heardOnly, keepActive, keepUp, offAt, readActive, sharedLeg, skipsExit, undo, wordsOf } from "./ride";
import { journeyOf } from "./routes";
import type { Screen } from "./screens";
import { type Fresh, type Row, clockAndHalf } from "./times";

export interface RideViews {
  /** What to do next on it. */
  ride: object;
  /** Another vehicle for the rider's own ride or for the connection after it. `next` shows the trip as it would be on that. */
  change: { of: keyof Changes; next: boolean };
  /** It is over. */
  finished: object;
}
type Name = keyof RideViews;
type RideView<K extends Name = Name> = { [N in K]: { is: N } & RideViews[N] }[K];

/** What the page does for this part of it. */
export interface Host {
  store: Storage | null;
  follow: CityPlanner["follow"];
  known(): Known & { fixes: readonly Fix[]; buses: readonly BusRoute[]; checking: boolean; answers: boolean; times: Fresh;
    /** The bus lines and the timetable have loaded. Without them a trip by bus would lose its times. */
    ready: boolean };
  network: Network;
  /** The stops ahead of a vehicle that the map has, nearest first. */
  ahead?(vehicle: string): readonly { name: string }[];
  act(id: string, press: () => void): string;
  badge(leg: Pick<Leg, "line" | "mode">): string;
  ago(seconds: number): string;
  /** Opens a view, with a way back to the one before. */
  go(view: RideView, origin: string): void;
  /** Opens a view that there is no way back from. */
  leave(view: RideView | { is: "home" }): void;
  back(): void;
  update(): void;
  /** Asks for live times at once. `follow` runs with the answer, or without one. */
  reconnect(): void;
  /** Once the page has been drawn again, if `from` has the focus now. */
  focus(from: string, to: string): void;
  /** Asks first. `press` is the button's own words. What it gives back takes the question away again. */
  confirm(title: string, body: string, press: string, then: () => void, grave?: boolean): () => void;
}

/** Seconds for which the page says that a trip is live again. */
const RESTORED = 60;
/** Milliseconds that a finger needs to see that a button has changed. */
const SETTLES = 1200;
/** Milliseconds in which a second press is a slip, as the button already says something else. */
const TWICE = 500;
const noun = ({ mode }: Pick<Leg, "mode">) => mode === "bus" ? "bus" : mode === "f" ? "streetcar" : mode === "cable" ? "cable car" : "train";
const signOf = (destination: string) => shortSign(destination).replaceAll("`", "'");

export type RideScreen = ReturnType<typeof rideScreen>;

export function rideScreen(host: Host) {
  const { store, act } = host;
  const raw = () => {
    try {
      return store?.getItem(ACTIVE_TRIP_KEY) ?? null;
    } catch {
      return null;
    }
  };
  let active = readActive(store, host.known().now);
  let changes: Changes = {};
  /** The reports stopped while the trip was under way, and when they came back. */
  let wasLost = false, restoredAt = -Infinity;
  let reconnecting = false, failed = false;
  /** What the rider's button said last, and when the clock changed that under their finger. */
  let said: Does | undefined, turned = -Infinity, pressedAt = -Infinity;
  /** This trip is in the browser, so without it there, another tab has ended it. */
  let stored = !!active;
  /** What the browser had when this tab last looked or wrote. */
  let seen = raw();
  /** The trips that were ended here. A tab that was busy just then can still put one back. */
  const over = new Set<string>();
  const ended: ((leg: string) => void)[] = [];
  /** What the rider was asked about a trip, which goes with that trip. */
  let asked: { id: string; drop(): void } | undefined;
  let share: { isOn(): boolean; open(origin: string): void } | undefined;
  let shared: string | undefined;
  // One that is over or can't be read has the rider's places all the same.
  if (!active) keepActive(store, undefined);

  /** `keep` is not for what another tab has kept: each would go on answering the other. */
  function set(next: Active | undefined, keep = true) {
    if (next?.id !== active?.id) [changes, wasLost, restoredAt, reconnecting, failed, said] = [{}, false, -Infinity, false, false, undefined];
    if (keep && active && next?.id !== active.id) over.add(active.id);
    active = next;
    stored = keep ? keepActive(store, next) && !!next : !!next;
    seen = raw();
    if (asked && asked.id !== active?.id) asked.drop();
    legMayHaveEnded();
  }
  /** Takes what another tab has made of the trip, or the end of it there. */
  const reread = () => {
    const theirs = readActive(store, host.known().now);
    if (theirs && over.has(theirs.id)) set(undefined);
    else set(theirs, false);
  };
  /** Whether trip `id` is still the one under way. Another tab may have put its own in place, and this one not have heard yet. */
  function isStill(id: string): boolean {
    if (raw() !== seen && readActive(store, host.known().now)?.id !== id) reread();
    return active?.id === id;
  }
  /** Asks about the trip under way. Once that is over or another, the question goes, and `then` can't be for the new one. */
  function askFirst(title: string, body: string, press: string, then: (isStill: boolean) => void, grave?: boolean) {
    const { id } = active!;
    const drop = host.confirm(title, body, press, () => {
      asked = undefined;
      then(isStill(id));
    }, grave);
    asked = { id, drop: () => { asked = undefined; drop(); } };
  }
  /** A link is for one vehicle to one stop, so it ends as soon as the rider has another or none. */
  function legMayHaveEnded() {
    const ride = active && currentRide(active), before = shared;
    shared = ride?.vehicleId ? `${active!.id} ${ride.vehicleId} ${ride.to}` : undefined;
    if (before !== undefined && before !== shared) for (const tell of ended) tell(before);
  }
  legMayHaveEnded();
  // The same trip in another tab, or the end of it there.
  addEventListener("storage", ({ key }) => {
    // Signed out elsewhere. This page is on its way out too, but may have kept the trip once more since.
    if (key === FORGOTTEN_KEY) store?.removeItem(ACTIVE_TRIP_KEY);
    if (key !== ACTIVE_TRIP_KEY && key !== null) return;
    reread();
    follow(false);
    host.update();
  });

  /** What there is to change for a ride, until the rider is aboard it or past it, or the other one has gone as well. Reports may be lost by then. */
  const change = (of: keyof Changes) => {
    const it = changes[of];
    if (!it || !active || it.step < active.step || (it.step === active.step && active.on)) return;
    if ((it.trip?.legs[it.step]?.startAt ?? Infinity) > host.known().now) return it;
    // One that is called off stays so when the one after it has left too.
    return it.why === "off" ? { ...it, trip: undefined } : undefined;
  };
  /** "8:52 AM train canceled", or "8:52 AM bus skips Haight St & Pierce St" */
  const offWords = (step: number) => {
    const ride = active!.trip.legs[step]!, skips = offAt(active!, step)?.skips;
    return `${clockAndHalf(ride.startAt!)} ${noun(ride)} ${skips ? `skips ${skips}` : "canceled"}`;
  };

  /** On board one that skips where the rider gets off: "This bus skips 16th St & Mission St" */
  const passWords = (stop: string) => `This ${noun(currentRide(active!)!)} skips ${stop}`;

  /** Where the rider's vehicle is. The planner says it of trains, and a bus has its next stop. */
  function position(ride: Leg | undefined, on: boolean, now: number) {
    const fix = ride?.mode === "bus" ? host.known().fixes.find((f) => f.id === ride.vehicleId) : undefined, calls = fix && host.ahead?.(fix.id);
    if (!ride || !fix || !calls?.length) return trainNow(ride, on, now);
    const away = calls.findIndex((c) => c.name === ride.from) + 1;
    const next = `Next stop ${calls[0]!.name}`, seen = `seen ${host.ago(Math.max(0, now - fix.time))}`;
    return on ? { where: next, detail: `You’re on the ${ride.line} · ${seen}` }
      : { where: away ? `${ride.line} is ${away} stop${away === 1 ? "" : "s"} away` : `Where the ${ride.line} is`, detail: `${next} · ${seen}` };
  }

  const isLost = (ride: Leg | undefined) => {
    const { checking, fresh } = host.known();
    return !!ride && !ride.scheduled && !checking && !fresh(ride.line);
  };

  /** Goes with every report, and with every failure to get one. Without any, a trip runs on the clock. */
  function follow(keep = true) {
    if (!active) return;
    if (keep && stored && raw() !== seen) reread();
    if (!active) return;
    const known = host.known(), ride = currentRide(active), lost = isLost(ride);
    if (known.checking) return;
    if (reconnecting) {
      [reconnecting, failed] = [false, lost];
      if (!lost) host.focus("h-reconnect", "h-onward");
    }
    const byClock = (next: Active) => {
      const latest = heardOnly(next, known, changes);
      changes = latest.changes;
      set(latest.active, keep);
    };
    if (lost) {
      wasLost = true;
      return byClock(byTheClock(active, known.now));
    }
    failed = false;
    if (wasLost) [wasLost, restoredAt] = [false, known.now];
    if (!known.ready && active.trip.legs.some((l) => l.mode === "bus")) return byClock(active);
    const latest = keepUp(active, known, host.follow);
    changes = latest.changes;
    set(latest.active, keep);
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
  const button = (id: string, words: string, press: () => void, kind = "", waits = false) => `<button class="h-do ${kind}" ${act(id, press)}${waits ? ' aria-disabled="true"' : ""}>${words}</button>`;
  const row = (id: string, mark: Parameters<typeof icon>[0], words: string, sub: string, press: () => void) =>
    `<button class="h-choice" ${act(id, press)}>${icon(mark, 21)}<span>${esc(words)}${sub && `<small>${esc(sub)}</small>`}</span>${icon("chevron", 17)}</button>`;

  /** Does what the button said when it was drawn. Just after the clock has changed that, what it said before. */
  function press(id: string, does: Does) {
    const at = performance.now();
    if (at - pressedAt < TWICE) return;
    if (!isStill(id)) return host.update();
    const { now } = host.known(), next = advance(active!, does === "exit" && at - turned < SETTLES ? "board" : does, now);
    [pressedAt, turned, said] = [at, -Infinity, undefined];
    if (next === "finished") {
      set(undefined);
      return host.leave({ is: "finished" });
    }
    set(next);
    follow();
    host.update();
  }
  const stop = () => active && askFirst("Stop tracking?", "Trip updates and ride links will end.", "Stop trip", (isStill) => {
    if (!isStill) return host.update();
    set(undefined);
    host.leave({ is: "home" });
  }, true);

  const none = () => `${head("No active trip", '<span class="h-fresh">Tracking has ended.</span>')}${button("h-done", "Back to map", () => host.leave({ is: "home" }))}`;

  function trip(): string {
    if (!active) return none();
    const { id } = active, { now } = host.known(), words = wordsOf(active, now, signOf), { ride } = words, lost = isLost(currentRide(active));
    if (said === "board" && words.does === "exit") turned = performance.now();
    said = words.does;
    const seen = position(currentRide(active), aboard(active, now), now);
    const own = change("own"), connection = change("connection"), next = own?.trip && rideOf(own.trip, own.step);
    const off = own?.why === "off" ? own : undefined, later = connection?.why === "off" ? connection : undefined, after = later?.trip?.legs[later.step];
    const passes = skipsExit(active, now);
    const which = passes ? box("warn", passWords(passes), ["Ask the driver for the closest stop", lost ? "Using saved times" : "Tracking this trip"])
      : off ? box("warn", lost ? "Using saved times" : offWords(off.step), [lost ? offWords(off.step) : next ? `Arrival depends on another ${noun(ride!)}` : `No later ${noun(ride!)} in sight yet`, lost ? "Check station displays" : "Tracking this trip"])
      : lost ? box("warn", "Using saved times", [words.title, later ? `Connecting ${offWords(later.step)}` : "", "Last confirmed · Check station displays"])
      : later ? box("warn", words.title, [`Connecting ${offWords(later.step)}`, "Arrival depends on your connection"])
      : box("good", words.title, [connection ? "Arrival depends on your connection" : words.arrive, "Tracking this trip"]);
    return `${head(active.ask.to.name, status(ride))}
      <div class="h-identity">${ride ? host.badge(ride) : `<span class="h-onfoot">${icon("walk", 24)}</span>`}<div class="h-copy"><b class="h-dest">${esc(ride ? signOf(ride.destination) : active.ask.to.name)}</b><span class="h-sub">${esc(off ? `From ${ride!.from}` : words.small)}</span></div></div>
      ${seen && !off ? `<p class="h-seen">${icon("signal", 18)}<span>${esc(seen.where)}<small>${esc(seen.detail)}</small></span></p>` : ""}
      <div aria-live="polite">${which}</div>
      ${lost ? `<p class="h-tried" role="status">${reconnecting ? "Reconnecting…" : failed ? "Still no live times. Your trip goes on by the saved ones." : ""}</p>${button("h-reconnect", "Reconnect", () => {
        if (reconnecting) return;
        reconnecting = true;
        host.reconnect();
        host.update();
      }, "", reconnecting)}` : ""}${button("h-onward", words.press, () => press(id, words.does), lost || off ? "soft" : "")}
      ${own && next ? row("h-own", "both", off ? `Take another ${noun(ride!)}` : `Missed the ${noun(ride!)}?`, `Next ${noun(next)} · ${clockAndHalf(next.startAt!)}`, () => host.go({ is: "change", of: "own", next: false }, "h-own")) : ""}
      ${connection ? row("h-change", "both", "Check my connection", !later ? `New arrival · ${clockAndHalf(connection.arrive!)}` : after ? `Next ${noun(after)} · ${clockAndHalf(after.startAt!)}` : "No later one in sight yet", () => host.go({ is: "change", of: "connection", next: false }, "h-change")) : ""}
      ${words.stage !== "off" && !off && share?.isOn() ? row("h-share", "share", "Watch My Train", "", () => share!.open("h-share")) : ""}
      ${canUndo(active, now) ? row("h-undo", "back", "Undo last step", "", () => {
        if (performance.now() - pressedAt < TWICE) return;
        if (!isStill(id) || !active) return host.update();
        [pressedAt, turned, said] = [performance.now(), -Infinity, undefined];
        changes = {};
        set(undo(active, host.known().now));
        follow();
        host.update();
      }) : ""}
      ${button("h-stop-trip", "Stop trip", stop, "grave")}`;
  }

  const leg = (ride: Leg, under: string) => `<div class="h-leg">${host.badge(ride)}<div class="h-copy"><b class="h-dest">${esc(signOf(ride.destination))}</b><span class="h-sub">${esc(under)}</span></div>${ride.startAt === undefined ? "" : `<strong>${clockAndHalf(ride.startAt)}</strong>`}</div>`;

  /** A ride that may have gone, or the trip on the one after it. Nothing changes until the rider says so. */
  function changed({ of, next: isNext }: RideView<"change">): string {
    if (!active) return none();
    const { id } = active, now = change(of), other = now?.trip, next = isNext && (!now || !!other), off = now?.why === "off";
    const shown: Trip = next && other ? other : active.trip;
    const ride = now && active.trip.legs[now.step]!, taken = now && shown.legs[now.step]!;
    if (!now || !ride || !taken) {
      const lost = isLost(currentRide(active));
      return `${head(active.ask.to.name, status(currentRide(active)))}${lost ? box("warn", "Using saved times", ["Check station displays"]) : box("good", "Nothing to change now", ["Your trip has the latest times."])}${button("h-keep", "Back to your trip", host.back)}`;
    }
    const before = shown.legs.slice(0, now.step).filter((l) => l.kind === "ride").at(-1), at = clockAndHalf(ride.startAt!), by = other?.legs[now.step]!;
    const skipped = offAt(active, now.step)?.skips;
    const aboardFirst = before && active.trip.legs.indexOf(currentRide(active)!) < now.step && aboard(active, host.known().now);
    const title = next ? `Board at ${clockAndHalf(taken.startAt!)}` : off ? offWords(now.step) : now.why === "missed" ? now.arrive !== undefined ? "Connection missed" : `The ${at} has left` : now.arrive !== undefined ? "Connection unconfirmed" : `The ${at} may have left`;
    const why = next ? "Your trip changes only if you use this one." : off ? skipped ? `This ${noun(ride)} won’t stop at ${skipped}.` : `This ${noun(ride)} won’t run.` : now.why === "unsure" ? "Check departures at the station."
      : before && now.arrive !== undefined ? `The ${at} ${noun(ride)} leaves before you arrive.` : `It was due to leave ${ride.from} at ${at}.`;
    const end = shown.legs.at(-1)!.endAt;
    return `${head(active.ask.to.name, status(currentRide(active)))}
      <div class="h-legs">${before ? leg(before, `${aboardFirst ? "Boarded at" : "From"} ${before.from}`) : ""}
      <section class="h-change" data-why="${next ? "next" : now.why}"><div><b>${esc(ride.from)}</b>${now.arrive ? `<strong>${clockAndHalf(now.arrive)}</strong>` : ""}</div><p>${icon(next ? "both" : now.why === "unsure" ? "info" : "warn", 18)} ${esc(title)}</p><span class="h-sub">${esc(why)}</span></section>
      ${leg(taken, next ? `From ${taken.from}${taken.scheduled ? " · Scheduled" : ""}` : off ? skipped ? `Skips ${skipped}` : `Canceled · ${ride.from}` : now.why === "missed" ? ride.startAt! < host.known().now ? `Departed · ${ride.from}` : "Leaves too soon" : `Not confirmed · ${ride.from}`)}
      ${next ? `<div class="h-arrival"><i></i><span>Arrive at ${esc(active.ask.to.name)}</span><strong>${clockAndHalf(end!)}</strong></div>` : ""}</div>
      ${!other ? `<p class="h-none">No later ${noun(ride)} is in sight yet.</p>` : next ? button("h-use", `Use the ${clockAndHalf(by!.startAt!)} ${noun(by!)}`, () => {
        if (!isStill(id)) return host.update();
        set(accept(active!, now));
        changes = {};
        follow();
        host.leave({ is: "ride" });
      }) : button("h-see", `See next ${noun(by!)} · ${clockAndHalf(by!.startAt!)} ${icon("east", 19)}`, () => host.go({ is: "change", of, next: true }, "h-see"))}`;
  }

  const wrap = (html: string) => `<div class="h-trip">${html}</div>`;
  const scene = (shown: Trip | undefined): Scene => {
    const { here } = host.known();
    return { ...NOTHING, ...(shown && { journey: journeyOf(shown, active && currentRide(active), host.network) }), ...(here && { me: { at: here, label: "You are here" } }) };
  };

  return {
    get active() { return active; },
    follow,
    /** Goes with every word from the agencies, which doesn't answer the rider's "Reconnect". */
    heard() { if (!reconnecting) follow(); },
    /** Opens over the map like any other. */
    screens: {
      ride: { html: () => wrap(trip()), scene: () => scene(active?.trip) },
      change: { html: (view) => wrap(changed(view)), scene: ({ of, next }) => scene(next && change(of)?.trip || active?.trip) },
      finished: { html: () => wrap(`${head("Trip complete", '<span class="h-fresh">Tracking, live updates and sharing have ended.</span>')}${button("h-done", "Back to map", () => host.leave({ is: "home" }))}`),
        scene: () => scene(undefined) },
    } satisfies { [K in Name]: Screen<RideView<K>> } as { [K in Name]: Screen<RideView<K>> },
    /** The way back to the trip, over the nearby stops. */
    homeRow(): string {
      if (!active) return "";
      const off = active.trip.legs.findIndex((_, i) => offAt(active!, i)), passes = skipsExit(active, host.known().now);
      return row("h-trip", "route", "Return to your trip", `${active.ask.to.name} · ${off >= 0 ? offWords(off) : passes ? passWords(passes) : isLost(currentRide(active)) ? "Offline" : "In progress"}`, () => host.go({ is: "ride" }, "h-trip"));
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
      const startOrAsk = () => active ? askFirst("Replace active trip?", "Your current updates and ride link will end.", "Start this trip", (isStill) => isStill ? go() : startOrAsk()) : go();
      if (!active && raw() !== seen) reread();
      startOrAsk();
    },
    /** What a ride link made now would be for. */
    leg(): Ride | undefined {
      const { fixes, buses } = host.known();
      return active && sharedLeg(active, fixes, buses);
    },
    /** What tells this leg from any other, for as long as its vehicle is known, with or without reports. */
    get legId() { return shared; },
    /** Runs when the leg that a link was for is over, with its id: the trip has ended or is another, or the rider has another vehicle. */
    onLegEnd(tell: (leg: string) => void) { ended.push(tell); },
    /** The way to the sheet that shares the ride, on the trip for as long as sharing is on. */
    shareWith(sheet: { isOn(): boolean; open(origin: string): void }) { share = sheet; },
  };
}
