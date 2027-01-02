// Planning a trip: where from and to, the ways to go, and one of them. The page has the map, the history and the feed.
import type { CalledOff, Kind, Leg, Place, Timed, Trip, Vehicle, When } from "@tms/shared/city-planner";
import type { tripSearch } from "../data/trip-search";
import type { CityPlanner } from "../data/city";
import type { Network } from "../map/sf";
import { esc, icon } from "./html";
import { TRANSFER_ID, choice, itinerary, kindOf, legDetails, ridesOf, sets, signOf, transferDetails, transferOf } from "./itinerary";
import { NOTHING, type Scene } from "./map";
import { journeyOf } from "./routes";
import { type Act, field, more, primary, segments } from "./pieces";
import type { Named, Screen, View } from "./screens";
import { timedChoice, timedItinerary } from "./timed";
import { type Row, clockAndHalf } from "./times";
import { type Choice, MODES, addDays, choiceOf, clock, dayName, dayOf, problem, real, said, whenOf } from "./when";
import "./plan.css";

/** What says which trip it is, whatever vehicles it takes. */
export type Route = Pick<Leg, "kind" | "line" | "mode" | "from" | "to">[];
/** One end of a trip. "here" is wherever the rider is at the time. */
export type End = Place | "here";
/** `after` is when to set off, in Unix seconds. Without it, or once it has passed, that is now. `direct` lists the ways without a change first.
 * `when` is a time that the rider chose, in place of `after`, and `kind` leaves out the other ways. */
export interface Ask { from: End; to: End; after?: number; direct?: true; when?: When; kind?: Exclude<Kind, "all"> }
type Planned = "plan" | "trips" | "trip" | "when";
export type PlanView = View<Planned>;
export const isPlan = (view: { is: string }): view is PlanView => ["plan", "trips", "trip", "when"].includes(view.is);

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
  /** The trips and stops that the agencies have called off. */
  off(): CalledOff[];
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
  pop(title: string, body: string): HTMLElement;
  update(): void;
  /** Keeps the places of a trip that was asked for. */
  chosen(places: Place[]): void;
  /** Keeps the view as it is now in the browser's history. */
  remember(): void;
  /** The words under a title, and the button for the agencies' notices. */
  status(): string;
  notices(): string;
  /** The rider can pick a time to leave by or to be there by, and which routes. Without it the page offers now and the next half hour. */
  timed: boolean;
  hooks: Hooks;
}

/** Milliseconds after which a search that hasn't begun has failed. */
const SLOW = 20_000;
/** Seconds for which a ride goes on without a word of its vehicle, as on today's map. */
const GRACE = 330;
/** Seconds after which an answer is too old to show. */
const OLD = 90;
/** A view that was kept while the rider could pick a time and routes, as it is without that. */
export function untimed<V extends { is: string }>(view: V): V {
  if (!("ask" in view)) return view;
  const { when: _, kind: __, ...ask } = view.ask as Partial<Ask>, { starts: ___, ...rest } = view as V & { starts?: number };
  return { ...rest, ask } as unknown as V;
}
/** The later time to offer: the next half hour that is a quarter of an hour away or more. */
export const laterFrom = (now: number) => Math.ceil((now + 900) / 1800) * 1800;
const SIDES = ["from", "to"] as const;
type Side = typeof SIDES[number];
const other = (side: Side): Side => side === "from" ? "to" : "from";

/** Seconds ahead from which live times say nothing, so that a trip then is looked for less often. */
const FAR = 2 * 3600;
/** Seconds that a trip at a chosen time can move by and still be the same one. */
const MOVED = 300;
/** Seconds before it starts from which a trip at a chosen time can be started. */
const SOON = 1800;
const KINDS: [Kind, string][] = [["all", "All routes"], ["direct", "Direct only"], ["mixed", "Bus + rail"]];
const AGENCIES = { bus: "Muni bus", muni: "Muni rail", bart: "BART", caltrain: "Caltrain" };
const nameOf = (end: End | undefined) => end === "here" ? "My location" : end?.name ?? "";
const fromName = (end: End) => end === "here" ? "your location" : end.name;
const same = (a: Place, b: Place) => Math.hypot(a.x - b.x, a.y - b.y) < 1;
const routeOf = (trip: Trip): Route => ridesOf(trip).map(({ kind, line, mode, from, to }) => ({ kind, line, mode, from, to }));
const here = ({ from, to }: Ask) => from === "here" || to === "here";
/** As it was last known, when nobody can say that it still goes like that. */
const aged = (trip: Trip): Trip => ({ ...trip, legs: trip.legs.map((l) => l.kind === "ride" ? { ...l, predicted: false, ...(l.later && { later: l.later.map((n) => ({ ...n, predicted: false })) }) } : l) });
const idOf = ({ from, to, after, direct, when, kind }: Ask) => JSON.stringify([from, to, after, direct, when, kind]);
const changes = (trip: Trip) => ridesOf(trip).length > 1;
const andAll = (names: string[]) => names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names[0] ?? "";

export function planning(page: Host) {
  const { city, act } = page;
  /** What was typed and isn't a place yet. */
  let typed: Partial<Record<Side, string>> = {};
  /** The same, while the editor of the time is open. */
  let aside: typeof typed = {};
  let editing: Side | undefined, offered: End[] = [];
  let hint = "";
  let found: { id: string; from: Place; to: Place; trips: Trip[]; at: number; missing: Timed["missing"] } | undefined;
  let failed: string | undefined;
  /** The open trip, as it was last found, and when that was. */
  let open: { id: string; key: string; trip: Trip; at: number; gone: boolean; /** The one vehicle that it stays with, and which way that went. */ on?: string; direction?: number | null } | undefined;
  /** A ride on one vehicle: since when a working feed hasn't had that, and the trip that it was already too late for as it opened. */
  let missing: number | undefined, late: string | undefined;
  /** The page is asking for the feed after a while away. */
  let checking = false;
  /** The time that was chosen, on its way to the view that it is for. */
  let chosen: { when?: When } | undefined;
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
  const tripKey = (v: { rides: Route; starts?: number }) => `${keyOf(v.rides)}${v.starts ?? ""}`;
  const openTrip = (v: PlanView) => v.is === "trip" && open?.id === idOf(v.ask) && open.key === tripKey(v) && open.on === v.on ? open : undefined;
  /** The one that a view is of. At a chosen time its route can be there more than once. */
  function matching(trips: Trip[] | undefined, { rides, starts }: { rides: Route; starts?: number }): Trip | undefined {
    const key = keyOf(rides), all = trips?.filter((t) => city.routeKey(t) === key) ?? [];
    if (starts === undefined) return all[0];
    const off = (t: Trip) => Math.abs(sets(t) - starts);
    return all.filter((t) => off(t) <= MOVED).sort((a, b) => off(a) - off(b))[0];
  }
  async function timed(asked: Found, when: When, kind: Ask["kind"], vehicles: Vehicle[], now: number): Promise<Timed | undefined> {
    return (await search()).ask("plan", "timed", asked.from, asked.to, when, vehicles, now, kind, [], city.working(vehicles, now, page.stale()), page.off());
  }

  /** The thread that looks, once it is there. */
  async function search() {
    let slow: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([page.search(), new Promise<never>((_, no) => { slow = setTimeout(() => no(new Error("The search is slow to start")), SLOW); })]);
    } finally {
      clearTimeout(slow);
    }
  }
  /** Whether the page has gone on to other trips since these were asked for. They may have needed no question of their own. */
  const elsewhere = (id: string) => {
    const v = view();
    return (v.is === "trips" || v.is === "trip") && idOf(v.ask) !== id;
  };
  /** Asks for the open view's trips again. The feed, the time and the rider's place change them. */
  async function refresh(): Promise<void> {
    const v = view();
    if (!isPlan(v) || v.is === "plan" || v.is === "when") return;
    const { when, kind, direct } = v.ask, id = idOf(v.ask), asked = ends(v.ask), now = page.now(), vehicles = page.vehicles();
    const kept = v.is === "trip" && tripKey(v), keep = v.is === "trip" && v.rides.length ? { legs: v.rides as Leg[] } : undefined;
    if (!asked) {
      // Nobody knows where the rider is, so nothing is being checked either.
      if (page.lost()) checking = false;
      return;
    }
    if (v.is === "trip" && v.on) {
      ridden(v, v.on, now, vehicles);
      return page.update();
    }
    // The timetable of another day is no different a few seconds later.
    if (when && when.at > now + FAR * 2 && !checking && failed !== id && found?.id === id && same(found.from, asked.from) && same(found.to, asked.to) && now - found.at < OLD / 2) return;
    try {
      const answer = when ? await timed(asked, when, kind, vehicles, now) : await (await search()).ask("plan", "journeys", asked.from, asked.to, vehicles, now, [], city.working(vehicles, now, page.stale()), keep, asked.after, kind);
      // A newer question took its place.
      if (!answer || elsewhere(id)) return;
      const trips = "trips" in answer ? answer.trips : answer;
      found = { id, from: asked.from, to: asked.to, trips: direct ? [...trips.filter((t) => !changes(t)), ...trips.filter(changes)] : trips, at: now, missing: "trips" in answer ? answer.missing : [] };
      failed = undefined;
      checking = false;
    } catch {
      if (elsewhere(id)) return;
      failed = id;
      checking = false;
    }
    const next = view();
    if (next.is === "trip" && idOf(next.ask) === id) {
      const key = tripKey(next), trip = matching(answer(id), next), was = openTrip(next);
      if (trip) open = { id, key, trip, at: now, gone: false };
      // Without having been asked to, the planner may leave it out for another stop or a better way.
      else if (!failed && !when && kept !== key) void refresh();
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
  /** Takes what was typed for the first place that matches. Gives the words that no place does. */
  function settle(ask: Partial<Ask>): string | undefined {
    let unknown: string | undefined;
    for (const side of SIDES) {
      const words = typed[side]?.trim();
      if (words === undefined) continue;
      const [first] = words ? city.search(words) : [];
      if (first) {
        ask[side] = first;
        delete typed[side];
      } else {
        delete ask[side];
        unknown ??= words || undefined;
      }
    }
    return unknown;
  }
  function find() {
    const ask = draft();
    waiting = false;
    editing = undefined;
    const unknown = settle(ask);
    hint = unknown ? `No place in San Francisco matches “${unknown}”.` : "";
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
    const after = setOff(ask), { when, kind } = ask;
    page.remember();
    page.chosen([to, from].filter((end) => end !== "here"));
    page.go({ is: "trips", ask: { from, to, ...(after && !when && { after }), ...(when && { when }), ...(kind && { kind }) } }, "h-p-find");
    void refresh();
  }

  function end(side: Side): string {
    const id = `h-p-${side}`, name = side === "from" ? "From" : "To";
    if (!page.timed) return field(id, name, "Stop, place or address");
    return `<div class="h-end-of"><i></i><input type="text" id="${id}" aria-label="${name}" autocomplete="off" spellcheck="false" enterkeyhint="search" placeholder="${name}: stop, place or address"></div>`;
  }
  const offers = (side: Side) => `<div class="h-offers" id="h-p-${side}-offers" role="group" aria-label="${side === "from" ? "Places to start" : "Places to go"}">${(editing === side ? offered : []).map((place, i) => `<button ${act(`h-p-${side}-${i}`, () => choose(side, place))}>${icon(place === "here" ? "locate" : "find", 18)}<span>${esc(nameOf(place))}${place === "here" ? "" : `<small>${esc(place.detail)}</small>`}</span></button>`).join("")}</div>`;
  const turner = (press: () => void, id: string) => `<button class="h-turn" ${act(id, press)} aria-label="Reverse trip">${icon("change", 21)}</button>`;
  /** What the trip is set to, which opens the editor. */
  function control(ask: Partial<Ask>): string {
    const { when } = ask, after = when ? undefined : setOff(ask), at = when?.at ?? after, now = page.now();
    const words = when ? said(when) : after ? `Leave after ${clockAndHalf(after)}` : MODES.now, day = at ? dayName(dayOf(at), now) : "";
    return `<button class="h-set-time" ${act("h-p-when", () => {
      const v = view();
      if (v.is === "plan") settle(v.ask);
      const left = typed;
      page.go({ is: "when", choice: choiceOf(when, now) }, "h-p-when");
      aside = left;
    })} aria-label="Trip time, ${esc(words)}${at ? `, ${esc(day)}, San Francisco time` : ""}">${icon("clock", 21)}<span>${esc(words)}${at ? `<small>${esc(day)} · San Francisco time</small>` : ""}</span>${icon("chevron", 16)}</button>`;
  }
  const filter = (kind: Ask["kind"]) => `<label class="h-kind">${icon("layers", 18)}<select id="h-p-kind" aria-label="Routes">${KINDS.map(([id, name]) => `<option value="${id}"${id === (kind ?? "all") ? " selected" : ""}>${name}</option>`).join("")}</select></label>`;
  /** Where from and to, and now or the next half hour. */
  function plainForm(ask: Partial<Ask>): string {
    const after = setOff(ask), now = page.now(), later = after ?? laterFrom(now);
    const leave = (at?: number) => () => {
      if (at) ask.after = at;
      else delete ask.after;
      page.remember();
      page.update();
    };
    return `${header("Plan a trip", after ? `Leave after ${clockAndHalf(after)}` : `Leave now · ${clockAndHalf(now)}`)}
      ${end("from")}${offers("from")}<button class="h-swap" ${act("h-p-swap", swap)}>${icon("change", 20)}Reverse</button>${end("to")}${offers("to")}
      ${segments(act, "When to leave", [{ id: "h-p-now", text: "Now", on: !after, press: leave() }, { id: "h-p-later", text: clockAndHalf(later), on: !!after, press: leave(later) }])}`;
  }
  function form(): string {
    const ask = draft(), { hooks } = page;
    return `${page.timed ? `${header("Plan a trip", "")}
      <div class="h-ends"><div>${end("from")}${end("to")}</div>${turner(swap, "h-p-swap")}</div>${offers("from")}${offers("to")}
      <div class="h-set">${control(ask)}${filter(ask.kind)}</div>` : plainForm(ask)}
      <p class="h-hint" role="status">${esc(hint)}</p>
      ${primary(act, "h-p-find", "Find trips", find, page.timed ? "east" : undefined)}
      ${hooks.saved ? more(act, "h-p-saved", "Saved commutes", "save", () => hooks.saved!("h-p-saved")) : ""}`;
  }

  // ---------- when ----------
  const draftTime = () => (view() as PlanView & { is: "when" }).choice;
  function chooseTime(next: Partial<Choice>) {
    Object.assign(draftTime(), next);
    page.remember();
    page.update();
  }
  function apply() {
    const choice = draftTime(), now = page.now(), when = whenOf(choice, now);
    if (problem(choice, now)) return page.update();
    chosen = { ...(when && { when }) };
    page.back();
  }
  function timeEditor(choice: Choice): string {
    const now = page.now(), wrong = problem(choice, now), { hour, minute, half } = clock.of(choice.minute);
    const pick = (id: string, label: string, options: [number, string][], value: number) =>
      `<select id="h-w-${id}" aria-label="${label}">${options.map(([v, name]) => `<option value="${v}"${v === value ? " selected" : ""}>${name}</option>`).join("")}</select>`;
    const step = (id: string, label: string, days: number) => `<button class="h-turn" ${act(id, () => chooseTime({ day: addDays(real(choice.day) ? choice.day : dayOf(now), days) }))} aria-label="${label}">${icon(days < 0 ? "back" : "chevron", 20)}</button>`;
    const about = { now: `Start from your door at ${clockAndHalf(now)}, San Francisco time. Walking time is included.`, leave: "Leave your starting point by this time. The walk to your first stop is included.", arrive: "Reach your destination by this time, including the final walk." };
    return `<header class="h-head"><div class="h-title"><h1 tabindex="-1">Trip time</h1></div><button class="h-cancel" ${act("h-w-cancel", page.back)}>Cancel</button></header>
      ${segments(act, "When to travel", (["now", "leave", "arrive"] as const).map((mode) => ({ id: `h-w-${mode}`, text: MODES[mode], on: choice.mode === mode, press: () => chooseTime({ mode }) })))}
      ${choice.mode === "now" ? "" : `<div class="h-day">${step("h-w-before", "Previous day", -1)}<label><span>${esc(dayName(choice.day, now))}</span><input type="date" id="h-w-day" aria-label="Travel date" min="${dayOf(now)}" max="9999-12-31"></label>${step("h-w-next", "Next day", 1)}</div>
      <div class="h-clock">${pick("hour", "Hour", clock.hours(), hour)}<b aria-hidden="true">:</b>${pick("minute", "Minute", clock.minutes(), minute)}${half === undefined ? "" : pick("half", "AM or PM", [[0, "AM"], [1, "PM"]], half)}</div>
      <p class="h-zone">San Francisco time</p>`}
      <p class="h-about">${about[choice.mode]}</p><p class="h-wrong" role="alert">${esc(wrong)}</p>
      <button class="h-do" ${act("h-w-apply", apply)}${wrong ? " disabled" : ""}>Apply</button>`;
  }

  // ---------- the ways to go ----------
  function header(title: string, sub: string, status = ""): string {
    const back = page.before() !== undefined && page.before() !== "home";
    return `<header class="h-head"><div class="h-title"><h1 tabindex="-1">${esc(title)}</h1>${sub && `<p class="h-by">${esc(sub)}</p>`}${status}</div>
      <button class="h-round" ${act("h-back", page.back)} aria-label="${back ? "Back" : "Close"}">${icon(back ? "back" : "close")}</button></header>`;
  }
  const change = (ask: Ask) => more(act, "h-p-edit", "Change the trip", "find", () => page.go({ is: "plan", ask: structuredClone(ask) }, "h-p-edit"));
  /** The lists of some agencies end before the chosen day, or start after it. */
  const gaps = () => andAll((found?.missing ?? []).map((m) => AGENCIES[m]));
  const info = (title: string, text: string) => `<div class="h-told">${icon("info", 20)}<div><b>${esc(title)}</b><p>${esc(text)}</p></div></div>`;
  /** Where there are no trips to show. */
  function without(ask: Ask, trips: readonly Trip[] | undefined): string {
    const again = primary(act, "h-p-again", "Try again", () => {
      failed = found = undefined;
      page.update();
      void refresh();
    });
    const missing = here(ask) && !page.me() && page.lost(), { when } = ask, now = page.now();
    const edit = change(ask);
    const another = primary(act, "h-p-retime", "Change time", () => page.go({ is: "when", choice: choiceOf(when, now) }, "h-p-retime"));
    if (missing) return `<p class="h-none">${esc(missing)}</p>${edit}`;
    if (when && when.at < now) return info("Choose a different time", `${said(when)} has passed.`) + another + edit;
    if (when && trips) {
      const unknown = gaps();
      return (unknown ? info("Timetable unavailable", `There is no ${unknown} timetable for this time yet, so these trips can’t be checked. Try another date or route.`)
        : info("No matching service", `No trips ${when.mode === "leave" ? "leave in the 75 minutes before this time" : "get there by this time"}. Try another time${ask.kind ? " or all routes" : ""}.`)) + another + edit;
    }
    if (trips) return `<p class="h-none">No ${ask.kind === "direct" ? "direct trips" : ask.kind ? "trips by bus and rail" : "trips"} between these places ${setOff(ask) ? "then" : "right now"}.</p>${again}${edit}`;
    if (failed === idOf(ask)) return `<h2 class="h-offline">Trip search offline</h2><p class="h-none">Your places${when ? " and time" : ""} are still here.</p>${again}${edit}`;
    return '<p class="h-none" role="status">Finding trips…</p>';
  }
  function choices(ask: Ask): string {
    const id = idOf(ask), trips = when(ask) ? answer(id) : undefined, { save } = page.hooks;
    const turn = () => {
      page.go({ is: "trips", ask: { ...ask, from: ask.to, to: ask.from } }, "h-p-turn");
      void refresh();
    };
    const after = setOff(ask), head = !page.timed ? header(nameOf(ask.to), `${after ? `After ${clockAndHalf(after)}` : "Leave now"} · From ${fromName(ask.from)}`, trips?.length ? page.status() : "")
      : `${header(nameOf(ask.to), `From ${fromName(ask.from)}`)}<div class="h-set h-asked">${control(ask)}${turner(turn, "h-p-turn")}</div><div class="h-set h-meta">${trips?.length ? ask.when && !trips.some((t) => t.live) ? "<span>Scheduled · Door to door</span>" : page.status() : "<span>Trip options</span>"}${filter(ask.kind)}</div>`;
    if (!trips?.length) return head + without(ask, trips);
    const unknown = ask.when ? gaps() : "";
    return `${head}${unknown ? info("Some trips may be missing", `There is no ${unknown} timetable for this time yet.`) : ""}<div class="h-ways">${trips.map((trip) => {
      const starts = ask.when && sets(trip), rides = routeOf(trip), own = `h-p-t-${rides.map((l) => l.line).join("-") || "walk"}${starts ? `-${starts}` : ""}`;
      return `<button class="h-way-to" ${act(own, () => {
        open = { id, key: tripKey({ rides, starts }), trip, at: found!.at, gone: false };
        page.go({ is: "trip", ask, rides, ...(starts && { starts }) }, own);
      })}>${ask.when ? timedChoice(trip, ask.when) : choice(trip)}</button>`;
    }).join("")}</div>
      ${page.timed ? "" : more(act, "h-p-turn", "Reverse trip", "change", turn)}${change(ask)}${save ? more(act, "h-p-save", "Save commute", "save", () => save(ask, undefined, "h-p-save"), ask.when ? "The chosen time isn’t saved" : "") : ""}${page.notices()}`;
  }
  /** An answer for a deadline that has passed says nothing any more. */
  const when = ({ when }: Ask) => !when || when.at >= page.now();
  function one(v: PlanView & { is: "trip" }): string {
    const shown = openTrip(v), { start, save } = page.hooks, { when } = v.ask;
    const others = (from = v.ask.from) => more(act, "h-p-others", "See other trips", "route", () => {
      page.go({ is: "trips", ask: { ...v.ask, from } }, "h-p-others");
      void refresh();
    });
    if (!shown && v.on) return header(nameOf(v.ask.to), `From ${fromName(v.ask.from)}`) + (late === idOf(v.ask) ? `<p class="h-none">That vehicle can no longer take you there.</p>${others()}` : `<p class="h-none" role="status">${page.answers() ? "Finding trips…" : "Live departures are unavailable right now."}</p>`);
    if (!shown) {
      const gone = answer(idOf(v.ask))?.length;
      return header(nameOf(v.ask.to), `From ${fromName(v.ask.from)}`) + (gone
        ? `<p class="h-none">This trip can’t be made ${when ? "by then any more" : "right now"}.</p>${more(act, "h-p-others", "See other trips", "route", () => page.go({ is: "trips", ask: v.ask }, "h-p-others"))}`
        : without(v.ask, answer(idOf(v.ask))));
    }
    const now = page.now(), { gone } = shown, old = now - shown.at > OLD, trip = old ? aged(shown.trip) : shown.trip, rides = ridesOf(trip), change = transferOf(trip), [first] = rides;
    const from = v.on && first ? { name: first.from, detail: "Station", ...first.path[0]! } : v.ask.from, asked = ends({ ...v.ask, from });
    // A timetable says the same for longer.
    const stale = old && (!when || trip.live);
    rides.forEach((leg, i) => act(`h-p-leg-${i}`, () => { const { title, body } = legDetails(leg); page.pop(title, body); }));
    if (change) act(TRANSFER_ID, () => { const { title, body } = transferDetails(change); page.pop(title, body); });
    const what = change ? "1 transfer" : rides.length ? "No transfers" : "On foot";
    const head = when ? header("Trip details", `${trip.live ? "" : "Scheduled · "}${said(when)} · ${dayName(dayOf(when.at), now)}`, trip.live && (!old || checking) ? page.status() : "")
      : header(nameOf(v.ask.to), `${what} · From ${fromName(from)}`, rides.length && (!old || checking) ? page.status() : "");
    // One that is a while away, or that no vehicle is on yet, has to be looked at again when it is time to go.
    const ready = !when || (sets(trip) < now + SOON && rides.length > 0 && rides.every((l) => l.mode === "bus" ? l === rides[1] || l.vehicleId : l.vehicleId));
    const begin = !start || !asked || gone || stale ? "" : ready && !old ? primary(act, "h-p-start", "Start trip", () => start(trip, asked, "h-p-start"), "east")
      : when ? primary(act, "h-p-check", "Check before starting", () => check(trip, v.ask)) : "";
    return `${head}
      ${stale && !checking && !gone ? `<p class="h-gone" role="status">These times may be out of date. ${esc(v.on ? page.answers() ? "This vehicle isn’t reporting." : "Live departures are unavailable right now." : (here(v.ask) && !page.me() && page.lost()) || "The trip search is offline.")}</p>` : ""}
      ${gone ? `<p class="h-gone" role="status">${when ? `This trip no longer fits “${said(when)}”, or can’t be made. Go back and choose another.` : `This trip can’t be made any more.${v.on ? "" : " Go back for the others."}`}</p>` : ""}${when ? timedItinerary(trip, when, nameOf(v.ask.from), nameOf(v.ask.to)) : itinerary(trip, now)}
      ${begin}
      ${v.on ? others(from) : save ? more(act, "h-p-save", "Save commute", "save", () => save(v.ask, trip, "h-p-save"), when ? "The chosen time isn’t saved" : "") : ""}${rides.length ? page.notices() : ""}`;
  }
  /** Nothing follows a trip until the rider starts it. */
  function check(trip: Trip, ask: Ask) {
    const now = page.now(), day = dayName(dayOf(sets(trip)), now), { when: _, ...rest } = ask;
    const body = page.pop(trip.live ? "Planned trip" : "Scheduled trip", `<p>Leave ${esc(/^To/.test(day) ? day.toLowerCase() : day)} at ${clockAndHalf(sets(trip))}, San Francisco time. Check again when you’re ready to go.</p><p>Tracking hasn’t started.</p><button type="button" class="h-do soft" data-leave-now>Find trips leaving now</button>`);
    body.querySelector("[data-leave-now]")!.addEventListener("click", () => {
      body.closest("dialog")!.close();
      page.go({ is: "trips", ask: rest }, "h-p-check");
      void refresh();
    });
  }

  const render = (v: PlanView) => `<div class="h-plan">${v.is === "plan" ? form() : v.is === "when" ? timeEditor(v.choice) : v.is === "trips" ? choices(v.ask) : one(v)}</div>`;
  /** The open trip on the map. */
  function picture(v: PlanView): Scene {
    const me = page.me(), plain = { ...NOTHING, ...(me && { me: { at: me, label: "You are here" } }) }, trip = openTrip(v)?.trip;
    if (!trip || v.is !== "trip") return plain;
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
    screens: { plan: screen<View<"plan">>(), trips: screen<View<"trips">>(), trip: screen<View<"trip">>(), when: screen<View<"when">>() },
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
      if (trip) open = { id: idOf(ask), key: tripKey({ rides: routeOf(trip) }), trip, at: page.now(), gone: false };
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
      const v = view(), put = (id: string, value: string) => {
        const input = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
        if (input && input.value !== value) input.value = value;
      };
      if (v.is === "when") {
        const { hour, minute, half } = clock.of(v.choice.minute);
        put("h-w-day", v.choice.day);
        for (const [id, value] of [["hour", hour], ["minute", minute], ["half", half]] as const) put(`h-w-${id}`, String(value));
      }
      if (v.is === "plan" || v.is === "trips") put("h-p-kind", v.ask.kind ?? "all");
      if (v.is !== "plan") return;
      for (const side of SIDES) {
        const input = document.getElementById(`h-p-${side}`) as HTMLInputElement | null;
        if (input && input.value !== text(side)) input.value = text(side);
      }
    },
    /** What was typed in another trip's fields goes, and answers that may be old. */
    clear() {
      typed = view().is === "plan" ? aside : {};
      aside = {};
      editing = undefined;
      hint = "";
      waiting = false;
      offer();
    },
    /** The page is back at a view. A time that was chosen is for it. */
    returned() {
      const v = view(), now = chosen;
      chosen = undefined;
      if (!now || !isPlan(v) || v.is === "when") return;
      const { when: _, after: __, ...rest } = v.ask, ask = { ...rest, ...now } as Ask;
      if (v.is === "trip") return page.go({ is: "trips", ask }, "");
      v.ask = ask;
      page.remember();
      page.update();
      if (v.is === "plan" && v.ask.from && v.ask.to) find();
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
      if (isPlan(v) && v.is !== "plan" && v.is !== "when") return void (known && here(v.ask) && refresh());
      if (!waiting || v.is !== "plan") return;
      if (known) return find();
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
    typing(input: HTMLInputElement | HTMLSelectElement) {
      const v = view(), number = (id: string) => { const from = document.getElementById(`h-w-${id}`) as HTMLSelectElement | null; return from ? Number(from.value) : undefined; };
      if (v.is === "when") return chooseTime(input.id === "h-w-day" ? { day: input.value } : { minute: clock.at(number("hour")!, number("minute")!, number("half")) });
      if (input.id === "h-p-kind" && (v.is === "plan" || v.is === "trips")) {
        const { kind: _, ...rest } = v.ask;
        v.ask = { ...rest, ...(input.value !== "all" && { kind: input.value }) } as Ask;
        page.remember();
        page.update();
        return void refresh();
      }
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
    enter: () => view().is === "when" ? apply() : find(),
  };
}
export type Planning = ReturnType<typeof planning>;
