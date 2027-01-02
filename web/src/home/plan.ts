// Planning a trip: where from and to, the ways to go, and one of them. The page has the map, the history and the feed.
import type { Leg, Place, Trip, Vehicle } from "@tms/shared/city-planner";
import type { tripSearch } from "../data/trip-search";
import type { CityPlanner } from "../data/city";
import type { Network } from "../map/sf";
import { esc, icon } from "./html";
import { TRANSFER_ID, choice, itinerary, legDetails, ridesOf, signOf, transferDetails, transferOf } from "./itinerary";
import { NOTHING, type Scene } from "./map";
import { journeyOf } from "./routes";
import { type Act, field, more, primary, segments } from "./pieces";
import type { Named, Screen, View } from "./screens";
import { type Row, clockAndHalf } from "./times";
import "./plan.css";

/** What says which trip it is, whatever vehicles it takes. */
export type Route = Pick<Leg, "kind" | "line" | "mode" | "from" | "to">[];
/** One end of a trip. "here" is wherever the rider is at the time. */
export type End = Place | "here";
/** `after` is when to set off, in Unix seconds. Without it, or once it has passed, that is now. `direct` lists the ways without a change first. */
export interface Ask { from: End; to: End; after?: number; direct?: true }
type Planned = "plan" | "trips" | "trip";
export type PlanView = View<Planned>;
export const isPlan = (view: { is: string }): view is PlanView => view.is === "plan" || view.is === "trips" || view.is === "trip";

type Found = { from: Place; to: Place; after?: number };
/** What other parts of the page do with a trip. Nothing offers what isn't there. */
export interface Hooks {
  /** `origin` is the id of what was pressed. */
  start?(trip: Trip, ask: Found, origin: string): void;
  save?(ask: Ask, trip: Trip | undefined, origin: string): void;
  saved?(origin: string): void;
}
/** What the home does for this part of it. */
export interface Host {
  city: CityPlanner;
  network: Network;
  /** Once it has the bus lines. */
  search(): Promise<Pick<ReturnType<typeof tripSearch>, "ask">>;
  now(): number;
  vehicles(): Vehicle[];
  stale(): { muni: boolean; bart: boolean } | undefined;
  /** Whether the feed of the vehicles works. */
  answers(): boolean;
  me(): Place | undefined;
  /** Why there is no place for the rider, or undefined while it may still come. */
  lost(): string | undefined;
  locate(): void;
  act: Act;
  view(): { is: string };
  go(view: PlanView, origin: string): void;
  back(): void;
  /** The step before this view. */
  before(): string | undefined;
  pop(title: string, body: string): void;
  update(): void;
  /** Keeps the places of a trip that was asked for. */
  chosen(places: Place[]): void;
  /** Keeps the view as it is now in the browser's history. */
  remember(): void;
  /** The words under a title, and the button for the agencies' notices. */
  status(): string;
  notices(): string;
  hooks: Hooks;
}

/** Milliseconds after which a search that hasn't begun has failed. */
const SLOW = 20_000;
/** Seconds for which a ride goes on without a word of its vehicle, as on today's map. */
const GRACE = 330;
/** Seconds after which an answer is too old to show. */
const OLD = 90;
const SIDES = ["from", "to"] as const;
type Side = typeof SIDES[number];
const other = (side: Side): Side => side === "from" ? "to" : "from";

/** The later time to offer: the next half hour that is a quarter of an hour away or more. */
export const laterFrom = (now: number) => Math.ceil((now + 900) / 1800) * 1800;
const nameOf = (end: End | undefined) => end === "here" ? "My location" : end?.name ?? "";
const fromName = (end: End) => end === "here" ? "your location" : end.name;
const same = (a: Place, b: Place) => Math.hypot(a.x - b.x, a.y - b.y) < 1;
const routeOf = (trip: Trip): Route => ridesOf(trip).map(({ kind, line, mode, from, to }) => ({ kind, line, mode, from, to }));
const here = ({ from, to }: Ask) => from === "here" || to === "here";
/** As it was last known, when nobody can say that it still goes like that. */
const aged = (trip: Trip): Trip => ({ ...trip, legs: trip.legs.map((l) => l.kind === "ride" ? { ...l, predicted: false, ...(l.later && { later: l.later.map((n) => ({ ...n, predicted: false })) }) } : l) });
const idOf = ({ from, to, after, direct }: Ask) => JSON.stringify([from, to, after, direct]);
const changes = (trip: Trip) => ridesOf(trip).length > 1;

export function planning(page: Host) {
  const { city, act } = page;
  /** What was typed and isn't a place yet. */
  let typed: Partial<Record<Side, string>> = {};
  let editing: Side | undefined, offered: End[] = [];
  let hint = "";
  let found: { id: string; trips: Trip[]; at: number } | undefined;
  let failed: string | undefined;
  /** The open trip, as it was last found, and when that was. */
  let open: { id: string; key: string; trip: Trip; at: number; gone: boolean; /** The one vehicle that it stays with, and which way that went. */ on?: string; direction?: number | null } | undefined;
  /** A ride on one vehicle: since when a working feed hasn't had that, and the trip that it was already too late for as it opened. */
  let missing: number | undefined, late: string | undefined;
  /** The page is asking for the feed after a while away. */
  let checking = false;
  /** The rider asked for trips before the page knew where they are. */
  let waiting = false;

  const place = (end: End): Place | undefined => {
    if (end !== "here") return end;
    const me = page.me();
    return me && { ...me, name: "My location" };
  };
  const ends = ({ from, to, after }: Ask): Found | undefined => {
    const a = place(from), b = place(to);
    return a && b && { from: a, to: b, ...(after && after > page.now() ? { after } : {}) };
  };
  const setOff = ({ after }: Partial<Ask>) => after && after > page.now() ? after : undefined;
  const view = () => page.view() as PlanView;
  const answer = (id: string) => found?.id === id && page.now() - found.at < OLD ? found.trips : undefined;
  const keyOf = (legs: Route) => city.routeKey({ legs: legs as Leg[] });
  const openTrip = (v: PlanView) => v.is === "trip" && open?.id === idOf(v.ask) && open.key === keyOf(v.rides) && open.on === v.on ? open : undefined;

  /** Asks for the open view's trips again. The feed, the time and the rider's place change them. */
  async function refresh(): Promise<void> {
    const v = view();
    if (!isPlan(v) || v.is === "plan") return;
    const id = idOf(v.ask), asked = ends(v.ask), now = page.now(), vehicles = page.vehicles(), kept = v.is === "trip" && keyOf(v.rides), keep = v.is === "trip" && v.rides.length ? { legs: v.rides as Leg[] } : undefined;
    if (!asked) {
      // Nobody knows where the rider is, so nothing is being checked either.
      if (page.lost()) checking = false;
      return;
    }
    if (v.is === "trip" && v.on) {
      ridden(v, v.on, now, vehicles);
      return page.update();
    }
    let slow: ReturnType<typeof setTimeout> | undefined;
    try {
      const ready = await Promise.race([page.search(), new Promise<never>((_, no) => { slow = setTimeout(() => no(new Error("The search is slow to start")), SLOW); })]);
      const trips = await ready.ask("plan", "journeys", asked.from, asked.to, vehicles, now, [], city.working(vehicles, now, page.stale()), keep, asked.after);
      // A newer question took its place.
      if (!trips) return;
      found = { id, trips: v.ask.direct ? [...trips.filter((t) => !changes(t)), ...trips.filter(changes)] : trips, at: now };
      failed = undefined;
      checking = false;
    } catch {
      failed = id;
      checking = false;
    } finally {
      clearTimeout(slow);
    }
    const next = view();
    if (next.is === "trip" && idOf(next.ask) === id) {
      const key = keyOf(next.rides), trip = answer(id)?.find((t) => city.routeKey(t) === key), was = openTrip(next);
      if (trip) open = { id, key, trip, at: now, gone: false };
      // Without having been asked to, the planner may leave it out for another stop or a better way.
      else if (!failed && kept !== key) void refresh();
      else if (was && !failed) was.gone = true;
    }
    page.update();
  }

  /** The ride goes on from where its vehicle is now, or ends once that can't be taken. */
  function ridden(v: View<"trip">, on: string, now: number, vehicles: readonly Vehicle[]) {
    checking = false;
    const id = idOf(v.ask), vehicle = vehicles.find((f) => f.id === on), was = openTrip(v);
    if (was?.gone) return;
    const { trip, next, direction } = vehicle ? city.ride(vehicle, v.ask.to as Place, now, was?.direction) : { trip: null, next: null, direction: null };
    if (trip) {
      missing = late = undefined;
      open = { id, key: keyOf(v.rides), trip, at: now, gone: false, on, direction };
      return;
    }
    // Without the feed there is no telling, however long it takes.
    if (!page.answers()) {
      missing = undefined;
      return;
    }
    if (!was) late = id;
    else {
      // One bad report is not the end of the ride.
      missing ??= now;
      was.gone = next !== null || now - missing >= GRACE;
    }
  }

  // ---------- where from and to ----------
  const draft = () => (view() as PlanView & { is: "plan" }).ask;
  const text = (side: Side) => typed[side] ?? nameOf(draft()[side]);
  function offer() {
    if (!editing) return void (offered = []);
    const words = typed[editing]?.trim() ?? "";
    offered = words ? city.search(words).slice(0, 6) : page.me() && draft()[other(editing)] !== "here" && draft()[editing] !== "here" ? ["here"] : [];
  }
  function choose(side: Side, end: End) {
    draft()[side] = end;
    delete typed[side];
    editing = undefined;
    hint = "";
    waiting = false;
    offer();
    page.remember();
    page.update();
    document.getElementById(draft()[other(side)] ? "h-p-find" : `h-p-${other(side)}`)?.focus();
  }
  function swap() {
    const ask = draft();
    [ask.from, ask.to] = [ask.to, ask.from];
    typed = { ...(typed.to !== undefined && { from: typed.to }), ...(typed.from !== undefined && { to: typed.from }) };
    editing = undefined;
    waiting = false;
    offer();
    page.remember();
    page.update();
  }
  function search() {
    const ask = draft();
    hint = "";
    waiting = false;
    editing = undefined;
    for (const side of SIDES) {
      const words = typed[side]?.trim();
      if (words === undefined) continue;
      const [first] = words ? city.search(words) : [];
      if (first) {
        ask[side] = first;
        delete typed[side];
      } else {
        delete ask[side];
        if (words) hint ||= `No place in San Francisco matches “${words}”.`;
      }
    }
    offer();
    const { from, to } = ask;
    if (!hint && (!from || !to)) hint = from ? "Choose where to go." : "Choose where to start.";
    if (!hint && [from, to].includes("here") && !page.me()) {
      page.locate();
      hint = page.lost() ?? "Finding your location…";
      waiting = true;
    }
    const a = from && place(from), b = to && place(to);
    if (!hint && a && b && same(a, b)) hint = "Choose two different places.";
    if (hint || !from || !to) return page.update();
    const after = setOff(ask);
    page.remember();
    page.chosen([to, from].filter((end) => end !== "here"));
    page.go({ is: "trips", ask: { from, to, ...(after && { after }) } }, "h-p-find");
    void refresh();
  }

  function end(side: Side): string {
    const id = `h-p-${side}`, list = editing === side ? offered : [];
    return `${field(id, side === "from" ? "From" : "To", "Stop, place or address")}
      <div class="h-offers" id="${id}-offers" role="group" aria-label="${side === "from" ? "Places to start" : "Places to go"}">${list.map((place, i) => `<button ${act(`${id}-${i}`, () => choose(side, place))}>${icon(place === "here" ? "locate" : "find", 18)}<span>${esc(nameOf(place))}${place === "here" ? "" : `<small>${esc(place.detail)}</small>`}</span></button>`).join("")}</div>`;
  }
  function form(): string {
    const ask = draft(), after = setOff(ask), now = page.now(), { hooks } = page, later = after ?? laterFrom(now);
    const leave = (at?: number) => () => {
      if (at) ask.after = at;
      else delete ask.after;
      page.remember();
      page.update();
    };
    return `${header("Plan a trip", after ? `Leave after ${clockAndHalf(after)}` : `Leave now · ${clockAndHalf(now)}`)}
      ${end("from")}<button class="h-swap" ${act("h-p-swap", swap)}>${icon("change", 20)}Reverse</button>${end("to")}
      ${segments(act, "When to leave", [{ id: "h-p-now", text: "Now", on: !after, press: leave() }, { id: "h-p-later", text: clockAndHalf(later), on: !!after, press: leave(later) }])}
      <p class="h-hint" role="status">${esc(hint)}</p>
      ${primary(act, "h-p-find", "Find trips", search)}
      ${hooks.saved ? more(act, "h-p-saved", "Saved commutes", "save", () => hooks.saved!("h-p-saved")) : ""}`;
  }

  // ---------- the ways to go ----------
  function header(title: string, sub: string, status = ""): string {
    const back = page.before() !== undefined && page.before() !== "home";
    return `<header class="h-head"><div class="h-title"><h1 tabindex="-1">${esc(title)}</h1>${sub && `<p class="h-by">${esc(sub)}</p>`}${status}</div>
      <button class="h-round" ${act("h-back", page.back)} aria-label="${back ? "Back" : "Close"}">${icon(back ? "back" : "close")}</button></header>`;
  }
  const change = (ask: Ask) => more(act, "h-p-edit", "Change the trip", "find", () => page.go({ is: "plan", ask: structuredClone(ask) }, "h-p-edit"));
  /** Where there are no trips to show. */
  function without(ask: Ask, found: readonly Trip[] | undefined): string {
    const again = primary(act, "h-p-again", "Try again", () => {
      failed = found = undefined;
      page.update();
      void refresh();
    });
    const missing = here(ask) && !page.me() && page.lost();
    const edit = change(ask);
    if (missing) return `<p class="h-none">${esc(missing)}</p>${edit}`;
    if (found) return `<p class="h-none">No trips between these places ${setOff(ask) ? "then" : "right now"}.</p>${again}${edit}`;
    if (failed === idOf(ask)) return `<h2 class="h-offline">Trip search offline</h2><p class="h-none">Your places are still here.</p>${again}${edit}`;
    return '<p class="h-none" role="status">Finding trips…</p>';
  }
  function choices(ask: Ask): string {
    const id = idOf(ask), trips = answer(id), after = setOff(ask), { save } = page.hooks;
    const head = header(nameOf(ask.to), `${after ? `After ${clockAndHalf(after)}` : "Leave now"} · From ${fromName(ask.from)}`, trips?.length ? page.status() : "");
    if (!trips?.length) return head + without(ask, trips);
    return `${head}<div class="h-ways">${trips.map((trip) => {
      const key = city.routeKey(trip), own = `h-p-t-${ridesOf(trip).map((l) => l.line).join("-") || "walk"}`;
      return `<button class="h-way-to" ${act(own, () => {
        open = { id, key, trip, at: found!.at, gone: false };
        page.go({ is: "trip", ask, rides: routeOf(trip) }, own);
      })}>${choice(trip)}</button>`;
    }).join("")}</div>
      ${more(act, "h-p-turn", "Reverse trip", "change", () => {
        page.go({ is: "trips", ask: { ...ask, from: ask.to, to: ask.from } }, "h-p-turn");
        void refresh();
      })}${change(ask)}${save ? more(act, "h-p-save", "Save commute", "save", () => save(ask, undefined, "h-p-save")) : ""}${page.notices()}`;
  }
  function one(v: PlanView & { is: "trip" }): string {
    const shown = openTrip(v), { start, save } = page.hooks;
    const others = (from = v.ask.from) => more(act, "h-p-others", "See other trips", "route", () => {
      page.go({ is: "trips", ask: { ...v.ask, from } }, "h-p-others");
      void refresh();
    });
    if (!shown && v.on) return header(nameOf(v.ask.to), `From ${fromName(v.ask.from)}`) + (late === idOf(v.ask) ? `<p class="h-none">That vehicle can no longer take you there.</p>${others()}` : `<p class="h-none" role="status">${page.answers() ? "Finding trips…" : "Live departures are unavailable right now."}</p>`);
    if (!shown) {
      const gone = answer(idOf(v.ask))?.length;
      return header(nameOf(v.ask.to), `From ${fromName(v.ask.from)}`) + (gone
        ? `<p class="h-none">This trip can’t be made right now.</p>${more(act, "h-p-others", "See other trips", "route", () => page.go({ is: "trips", ask: v.ask }, "h-p-others"))}`
        : without(v.ask, answer(idOf(v.ask))));
    }
    const { gone } = shown, old = page.now() - shown.at > OLD, trip = old ? aged(shown.trip) : shown.trip, rides = ridesOf(trip), change = transferOf(trip), [first] = rides;
    const from = v.on && first ? { name: first.from, detail: "Station", ...first.path[0]! } : v.ask.from, asked = ends({ ...v.ask, from });
    rides.forEach((leg, i) => act(`h-p-leg-${i}`, () => { const { title, body } = legDetails(leg); page.pop(title, body); }));
    if (change) act(TRANSFER_ID, () => { const { title, body } = transferDetails(change); page.pop(title, body); });
    const what = change ? "1 transfer" : rides.length ? "No transfers" : "On foot";
    return `${header(nameOf(v.ask.to), `${what} · From ${fromName(from)}`, rides.length && (!old || checking) ? page.status() : "")}
      ${old && !checking && !gone ? `<p class="h-gone" role="status">These times may be out of date. ${esc(v.on ? page.answers() ? "This vehicle isn’t reporting." : "Live departures are unavailable right now." : (here(v.ask) && !page.me() && page.lost()) || "The trip search is offline.")}</p>` : ""}
      ${gone ? `<p class="h-gone" role="status">This trip can’t be made any more. ${v.on ? "" : " Go back for the others."}</p>` : ""}${itinerary(trip, page.now())}
      ${start && asked && !gone && !old ? primary(act, "h-p-start", "Start trip", () => start(trip, asked, "h-p-start"), "east") : ""}
      ${v.on ? others(from) : save ? more(act, "h-p-save", "Save commute", "save", () => save(v.ask, trip, "h-p-save")) : ""}${rides.length ? page.notices() : ""}`;
  }

  const render = (v: PlanView) => `<div class="h-plan">${v.is === "plan" ? form() : v.is === "trips" ? choices(v.ask) : one(v)}</div>`;
  /** The open trip on the map. */
  function picture(v: PlanView): Scene {
    const me = page.me(), plain = { ...NOTHING, ...(me && { me: { at: me, label: "You are here" } }) }, trip = openTrip(v)?.trip;
    if (!trip) return plain;
    const journey = journeyOf(trip, ridesOf(trip)[0], page.network), start = trip.legs[0]!.path[0];
    // The rider's own dot is there otherwise.
    if (start && v.ask.from !== "here") journey.places.unshift({ name: v.is === "trip" && v.on ? trip.legs[0]!.from : nameOf(v.ask.from), x: start.x, y: start.y });
    return { ...plain, journey };
  }
  const screen = <V extends PlanView>(): Screen<V> => ({ html: render, scene: picture, kept: (v) => structuredClone(v) });

  /** The trips on the page. */
  function shown(): Trip[] {
    const v = view();
    return v.is === "trips" ? answer(idOf(v.ask)) ?? [] : [openTrip(v)?.trip ?? []].flat();
  }

  return {
    /** What the home opens for each of its views. */
    screens: { plan: screen<View<"plan">>(), trips: screen<View<"trips">>(), trip: screen<View<"trip">>() },
    refresh,
    /** Opens a new trip's ends, or goes on to the trips where the rider's place is known. */
    plan(origin: string, to?: Place) {
      // The search takes a moment to load, so it starts while the rider types.
      void page.search().catch(() => {});
      if (to && page.me()) {
        page.chosen([to]);
        return this.use({ from: "here", to }, origin);
      }
      page.go({ is: "plan", ask: { ...(page.me() && { from: "here" }), ...(to && { to }) } }, origin);
    },
    /** Opens the ways to go between two places, or one of them. */
    use(ask: Ask, origin: string, trip?: Trip) {
      if (trip) open = { id: idOf(ask), key: city.routeKey(trip), trip, at: page.now(), gone: false };
      page.go(trip ? { is: "trip", ask, rides: routeOf(trip) } : { is: "trips", ask }, origin);
      void refresh();
    },
    /** Opens the ride on a vehicle from its next stop to a later one. */
    ride(on: string, to: Named, origin: string) {
      const vehicle = page.vehicles().find((f) => f.id === on), { trip = null, direction = null } = vehicle ? city.ride(vehicle, to, page.now()) : {};
      if (!trip) return;
      missing = late = undefined;
      const [leg] = trip.legs, place = ({ name, x, y }: Named): Place => ({ name, detail: "Station", x, y }), ask: Ask = { from: place({ ...leg!.path[0]!, name: leg!.from }), to: place(to) }, rides = routeOf(trip);
      open = { id: idOf(ask), key: keyOf(rides), trip, at: page.now(), gone: false, on, direction };
      page.go({ is: "trip", ask, rides, on }, origin);
    },
    /** After the page has the markup: what a field holds isn't part of that. */
    filled() {
      if (view().is !== "plan") return;
      for (const side of SIDES) {
        const input = document.getElementById(`h-p-${side}`) as HTMLInputElement | null;
        if (input && input.value !== text(side)) input.value = text(side);
      }
    },
    /** What was typed in another trip's fields goes, and answers that may be old. */
    clear() {
      typed = {};
      editing = undefined;
      hint = "";
      waiting = false;
      offer();
    },
    /** What was found is old by now, and the feed is asked again. */
    forget() {
      found = undefined;
      if (open) open.at = -Infinity;
      checking = true;
    },
    /** The rider's place is known after a while without, or there is a reason why it isn't, which may come again and again. */
    placed() {
      const v = view(), known = !!page.me();
      if (isPlan(v) && v.is !== "plan") return void (known && here(v.ask) && refresh());
      if (!waiting || v.is !== "plan") return;
      if (known) return search();
      hint = page.lost() ?? hint;
      page.update();
    },
    /** The rides on the page, as rows of departures, for what is said about the lines. */
    rows(): Row[] {
      return shown().flatMap(ridesOf).map((l) => ({
        key: l.line, line: l.line, mode: l.mode, sign: signOf(l), direction: 0,
        times: l.vehicleId || l.scheduled ? [{ id: l.vehicleId, line: l.line, mode: l.mode, destination: l.destination, direction: 0, at: l.startAt!,
          minutes: Math.max(0, Math.floor((l.startAt! - page.now()) / 60)), predicted: !!l.predicted, ...(l.scheduled && { scheduled: true as const }) }] : [],
      }));
    },
    /** Where their rides begin and end, for what is said about the stops. */
    stops(): Named[] {
      const all = shown().flatMap(ridesOf).flatMap((l) => [{ name: l.from, ...l.path[0]! }, { name: l.to, ...l.path.at(-1)! }]);
      return [...new Map(all.map(({ name, x, y }) => [`${name} ${x} ${y}`, { name, x, y }])).values()];
    },
    typing(input: HTMLInputElement) {
      const side = SIDES.find((s) => input.id === `h-p-${s}`);
      if (!side || view().is !== "plan") return;
      typed[side] = input.value;
      editing = side;
      hint = "";
      waiting = false;
      offer();
      page.update();
    },
    /** A field with a place in it is emptied for another, and keeps it if nothing is typed. */
    focused(input: HTMLInputElement) {
      const side = SIDES.find((s) => input.id === `h-p-${s}`);
      if (!side || view().is !== "plan") return;
      editing = side;
      input.select();
      offer();
      page.update();
    },
    enter: search,
  };
}
export type Planning = ReturnType<typeof planning>;
