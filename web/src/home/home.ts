// The signed-in home: what leaves near the rider, both ways from a stop, and one way from it, beside one map.
// Everyone who has signed in gets it, and /?home=old is the one before it.
import type { Arrival, Place } from "@tms/shared/city-planner";
import { liveFetch, whenClosed } from "../data/access";
import { type CityPlanner, cityPlanner } from "../data/city";
import { tripSearch } from "../data/trip-search";
import { clock, serverNow } from "../data/clock";
import type { BusNetwork, BusRoute, Fix, Network } from "../map/sf";
import { CityFleet, POLL_MS } from "../map/sf-fleet";
import { endsAt } from "../ui/city-board";
import { creditList, CORNER_CREDIT, CORNER_OSM } from "../ui/credits";
import { badgeShape } from "../ui/format";
import { HANDED_OVER, type Outcome, leaveWhenForgotten, openSession } from "../ui/session";
import { type Word, card, rowFacts, whole as wholeFact, wordFor } from "./alerts";
import { Access } from "./account/access";
import type { Spot } from "./camera";
import { Commutes } from "./commutes";
import { Finder, type Stop, allStops } from "./finder";
import { STEP } from "./gestures";
import { esc, icon, put } from "./html";
import { HomeMap, NOTHING, badgeOf, titleOf } from "./map";
import { moreScreens } from "./more";
import { isPlan, planning } from "./plan";
import { openAccount, setAccess } from "./offer";
import { Asking, Poll } from "./poll";
import { rideScreen } from "./ride-screen";
import { busCalls, railHeading, routesFor } from "./routes";
import type { Named, Page, RowId, Screen, Screens, View } from "./screens";
import { type Service, type Summary, busDue, changesAt, countOf, current, linesAt, saidOf, summaryText } from "./service";
import { summaryAt } from "./service-screen";
import { Fresh, PATIENCE, type ListedStop, type Row, type Way, ago, bound, clockAndHalf, feedOf, heading, large, listStops, note, routeDirection, rowsFor, spoken, spokenLeave, tone, wayFor } from "./times";
import { TrainDetails } from "./trains";
import "./home.css";
import "./alerts.css";
import "./ride.css";

const SERVICE_MS = 60_000;
/** The longest that the nearby list waits for the buses and the timetable. After that it shows the trains alone. */
const GATHER_MS = 2500;
/** Map units that the rider moves before the list is worked out again. */
const MOVED = 1;

/** A view as it was left, and what was pressed there, which gets the focus back. */
interface Step { view: View; spot: Spot; scale: number; touches: number; framed: boolean; scroll: [number, number]; expanded: boolean; origin: string }
/** What the browser's history has for each view. `forgotten` is when it was last cleared of a rider's places. */
interface Saved { forgotten: string; home?: { now: Step; steps: Step[] } }

interface Feed {
  vehicles: Fix[];
  upcoming?: Omit<Fix, "x" | "y" | "angle">[];
  stale?: { muni: boolean; bart: boolean };
  cancelled?: Parameters<CityPlanner["setCancelled"]>[0];
}

const getJson = async <T>(path: string): Promise<T> => {
  const res = await fetch(import.meta.env.BASE_URL + path, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return await res.json() as T;
};
async function live<T>(url: string): Promise<T> {
  const res = await liveFetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const sent = Date.parse(res.headers.get("date") ?? "");
  if (sent) clock.sync(sent / 1000);
  return await res.json() as T;
}

const SHELL = `
  <div class="h-dock">
    <nav class="h-nav" aria-label="Search and account">
      <div class="h-brand"><img alt="" src="${import.meta.env.BASE_URL}front/mark.svg">Tiny Transit</div>
      <button type="button" class="h-find" id="h-find" aria-label="Search stops or lines">${icon("find", 22, 2.3)}<span>Search stops or lines</span></button>
      <button type="button" class="h-account" id="h-account" aria-label="Account">${icon("person", 23)}</button>
    </nav>
    <section class="h-sheet" aria-label="Departures"><div class="h-panel"></div><div class="h-foot"></div></section>
  </div>
  <section class="h-map" aria-label="San Francisco transit map">
    <canvas class="h-art" aria-hidden="true"></canvas><canvas class="h-net" aria-hidden="true"></canvas><canvas class="h-lines" aria-hidden="true"></canvas>
    <div class="h-marks"></div>
    <div class="h-controls">
      <button type="button" id="h-layers" aria-label="Map menu and layers">${icon("layers", 23)}</button>
      <button type="button" id="h-locate" aria-label="Center on my location">${icon("locate", 23)}</button>
    </div>
    <div class="h-scale">
      <button type="button" id="h-in" aria-label="Zoom in">${icon("plus", 23)}</button>
      <button type="button" id="h-out" aria-label="Zoom out">${icon("minus", 23)}</button>
    </div>
  </section>
  <dialog class="h-dialog" aria-labelledby="h-heading"></dialog>`;

function badge({ line, mode }: Pick<RowId, "line" | "mode">) {
  const { text, bg, fg } = badgeOf(line, mode);
  return `<span class="h-badge" data-shape="${badgeShape(text)}" style="background:${esc(bg)};color:${esc(fg)}">${esc(text)}</span>`;
}
function when(a: Arrival | undefined) {
  if (!a) return "";
  const { number, unit, clock: byClock } = large(a);
  return `<span class="h-when${byClock ? " clock" : ""}">${number}${unit && ` <small>${unit}</small>`}</span>`;
}
const walk = (minutes: number) => `<span class="h-walk">${icon("walk", 16)} ${Math.max(1, Math.round(minutes))} min</span>`;
const walking = (minutes: number) => `${Math.max(1, Math.round(minutes))} minute walk`;
const times = (row: Row, none: string) => row.times.length ? row.times.slice(0, 2).map(spoken).join(", then ") : none;
const byName = (stop: Named) => `${stop.name}@${stop.x},${stop.y}`;
const link = ({ text, href }: { text: string; href: string }) => `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}</a>`;

export async function start(app: HTMLElement, outcome: Outcome): Promise<void> {
  const store = (() => {
    try {
      return localStorage;
    } catch {
      return null;
    }
  })();
  const forgotten = openSession(store, outcome);
  leaveWhenForgotten(store, forgotten);
  // Without a subscription there is only the demo, on the page that everyone has.
  let leaving = false;
  whenClosed(() => {
    leaving = true;
    const url = new URL(location.href);
    url.searchParams.set("home", HANDED_OVER);
    location.replace(url);
  });

  // ---------- data ----------
  let fixes: Fix[] = [], upcoming: Feed["upcoming"], stale: Feed["stale"];
  let answered: number | undefined;
  let service: Service | undefined;
  let fresh = new Fresh([], serverNow());
  let buses: BusRoute[] = [];
  /** The page's one search for trips, which loads when it is first needed. */
  const search = tripSearch();
  let hasBuses = () => {}, sent = false;
  const busesIn = new Promise<void>((done) => { hasBuses = done; });
  let finder: Finder | undefined;
  let planner: CityPlanner | undefined;
  let waiting = true;
  /** Nothing nearby is listed before the buses and the timetable are in, or nearer stops would push the first ones down. */
  let gathering = true;
  /** The bus lines and the timetable are in. */
  let ready = false;
  /** The rider is back after a while, and the feed hasn't answered yet. What was listed stays, without its old minutes. */
  let checking = false;
  const look = async () => {
    const feed = await live<Feed>("/api/sf-vehicles?buses=1");
    if (!Array.isArray(feed.vehicles)) throw new Error("no vehicles in the feed");
    return feed;
  };
  const keep = (feed: Feed) => {
    fixes = feed.vehicles.filter((f) => f?.id && [f.x, f.y, f.time, f.angle].every(Number.isFinite));
    ({ upcoming, stale } = feed);
    answered = serverNow();
    planner?.setCancelled(feed.cancelled ?? null);
    search.setCancelled(feed.cancelled ?? null);
    cancelled = feed.cancelled;
  };
  let cancelled: Feed["cancelled"];
  const [network] = await Promise.all([
    getJson<Network>("sf/rail.json"),
    // Nothing shows before the server has said that this browser may have it, or can't say.
    look().then(keep, () => {}),
    cityPlanner().then((p) => { planner = p; }),
  ]);
  if (leaving) return;
  planner!.setCancelled(cancelled ?? null);
  const city = planner!;

  // ---------- the page ----------
  document.getElementById("map")?.remove();
  app.toggleAttribute("data-home", true);
  app.insertAdjacentHTML("beforeend", SHELL);
  const find = <T extends HTMLElement>(selector: string) => app.querySelector<T>(selector)!;
  const sheet = find(".h-sheet"), panel = find(".h-panel"), foot = find(".h-foot"), dialog = find<HTMLDialogElement>(".h-dialog");
  const fleet = new CityFleet(network);
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  let view: View = { is: "home" };
  let steps: Step[] = [];
  /** The map is to show the whole of a trip that has just opened. */
  let framing = false;
  let expanded = false;
  let stops: ListedStop[] = [];
  /** The open stop's. */
  let rows: Row[] = [];
  let ways = new Map<string, Way>();
  let me: Place | undefined, listedAt: Place | undefined;
  /** The same place in the world. */
  let spot: { lat: number; lon: number } | undefined;
  let whereabouts: "ask" | "finding" | "off" | "outside" | "unknown" | undefined = "finding";
  /** What each thing on the page does, by its id. */
  let presses = new Map<string, () => void>();

  const map = new HomeMap(find(".h-map"), network, fleet, () => fixes, serverNow, () => {}, pressVehicle);

  /** Every vehicle, with the trips that haven't begun. */
  const everything = () => [...fixes, ...(upcoming ?? []).map((t) => ({ ...t, x: 0, y: 0, angle: 0 }))] as Parameters<CityPlanner["nearby"]>[1];
  const leavesFrom = (stop: Named) => (a: Arrival) => !endsAt(a.destination.replace(/ via .*/i, ""), stop.name);
  /** Works out the departures again. They change with the time, the feed and the place. */
  function recalculate() {
    const now = serverNow();
    fresh = new Fresh(fixes, now, answered, stale);
    const vehicles = everything();
    // Without recent reports there is no last live bus to go on from, so the timetable has them all.
    const muni = fresh.has("N") ? vehicles : [];
    if (!checking && !gathering) {
      // Everything that leaves is listed, as the timetable's are: what can still be caught is for the rider to judge.
      const near = me ? city.nearby(me, vehicles, now, [], true) : [];
      stops = listStops(
        near.map((s) => ({ ...s, lines: s.lines.map((l) => ({ ...l, times: l.times.filter(leavesFrom(s)) })) })),
        city.timetabled(near, muni, now).map((list, i) => list.filter(leavesFrom(near[i]!))), fresh,
        (i) => city.board(near[i]!, vehicles, now).arrivals.filter(leavesFrom(near[i]!)),
      ).map((s) => ({ ...s, rows: s.rows.map((r) => walked(s, r)) }));
      listedAt = me;
    }
    rows = [];
    screen().refresh?.(view);
  }
  /** The walk to each line is the same for as long as the rider stays where they are. */
  let walks: { from: Place; to: ReturnType<CityPlanner["readyFrom"]> } | undefined;
  function walked(stop: Named, row: Row): Row {
    if (!me) return row;
    if (walks?.from !== me) walks = { from: me, to: city.readyFrom(me) };
    return { ...row, ready: walks.to(stop, row) };
  }
  /** An open stop's rows, and which way each goes. `open` is the one that is open alone. */
  function listRows(stop: Named, open: RowId[] = []) {
    const now = serverNow(), vehicles = everything(), muni = fresh.has("N") ? vehicles : [], leaves = leavesFrom(stop);
    const { arrivals } = city.board({ name: stop.name, x: stop.x, y: stop.y }, vehicles, now);
    rows = rowsFor(arrivals.filter(leaves), city.timetabled([stop], muni, now)[0]!.filter(leaves), fresh, 4).map((r) => walked(stop, r));
    ways = new Map([...open, ...rows].flatMap((r): [string, Way][] => {
      const way = routeDirection(r.line, r.mode, r.direction);
      const angle = r.mode === "bus" ? heading(busCalls(buses.find((b) => b.line === r.line), way), stop) : railHeading(network, r.line, way, stop);
      return angle === undefined ? [] : [[r.key, wayFor(angle)]];
    }));
  }

  /** Takes the minutes off what is listed, until the feed answers. */
  function check() {
    checking = true;
    plans.forget();
    answered = undefined;
    fresh = new Fresh(fixes, serverNow());
    // The server's clock here may have stood still, and would call the last notices new.
    if (service) service = { ...service, generatedAt: -Infinity };
    const now = serverNow(), planned = (r: Row): Row => ({ ...r, times: r.times[0]?.scheduled ? r.times.filter((a) => a.at > now) : [] });
    stops = stops.map((s) => ({ ...s, rows: s.rows.map(planned) }));
    rows = rows.map(planned);
  }
  const after = (row: Row) => checking && !row.times.length ? "Checking…" : note(row, serverNow());

  /** The open row, which stays open when nothing more is coming. */
  const openRow = (row: RowId): Row => rows.find((r) => r.key === row.key) ?? { ...row, times: [] };
  /** Whether what is near the rider is what the screen is about, and not one stop. The account has no stop of its own. */
  const atHome = () => view.is === "home" || view.is === "account";
  const shownRows = () => isPlan(view) ? plans.rows() : atHome() ? stops.flatMap((s) => s.rows) : view.is === "detail" ? [openRow(view.row)] : rows;

  /** At a stop, an agency that has gone quiet is a warning under the title, which says how old its last word is. */
  function lost(): number | undefined {
    const s = checking ? undefined : fresh.status(shownRows());
    return s?.is === "old" ? s.last : undefined;
  }
  function status(): string {
    const list = shownRows();
    if (view.is === "home" && !list.length) return "";
    if (checking) return '<span class="h-fresh">Checking live times…</span>';
    const last = view.is === "home" ? undefined : lost();
    if (last) return `<span class="h-fresh">Last prediction ${clockAndHalf(last)}</span>`;
    const s = fresh.status(list), sign = (word: string) => `<b>${icon("signal", 17, 2.4)} ${word}</b>`;
    const text = s.is === "live" ? `${sign("Live")} · ${ago(s.age)}` : s.is === "estimated" ? `Estimated · ${ago(s.age)}`
      : s.is === "quiet" ? `No live predictions · Checked ${ago(s.checked)}`
      : `Live times unavailable${"last" in s && s.last ? ` · Last update ${clockAndHalf(s.last)}` : ""}`;
    return `<span class="h-fresh">${text}</span>`;
  }

  // ---------- the trip under way ----------
  const ride = rideScreen({
    store, network, follow: city.follow, badge, ago,
    known: () => ({ vehicles: everything(), fixes, buses, checking, times: fresh, fresh: (line) => fresh.has(line), here: me, ready,
      said: (leg) => saidOf(service, leg, network, buses, serverNow()), due: (leg) => busDue(leg, everything(), buses), now: serverNow(), answers: answered !== undefined && serverNow() - answered < PATIENCE }),
    act: (id, press) => act(id, press), go: (next, origin) => go(next, origin), back: () => back(), update: () => update(), leave: (next) => leave(next),
    reconnect: () => polls[0]!.start(),
    focus: (from, to) => { if (document.activeElement?.id === from) queueMicrotask(() => focusOn(to)); },
    confirm(title, body, press, then, grave) {
      const yes = pop(title, `<p>${esc(body)}</p><button type="button" class="h-do${grave ? " grave" : ""}" id="h-yes">${esc(press)}</button>`).querySelector<HTMLElement>("#h-yes")!;
      yes.onclick = () => {
        dialog.close();
        then();
      };
      // Another may be open by then.
      return () => { if (yes.isConnected) dialog.close(); };
    },
  });

  const act = (id: string, press: () => void) => {
    presses.set(id, press);
    return `id="${esc(id)}" type="button"`;
  };
  const describe = (row: Row, way?: Way) => `${titleOf({ id: row.mode === "bart" ? "bart:" : "", line: row.line })} to ${row.sign}${way ? `, ${bound(way)}` : ""}: ${times(row, checking ? "checking" : "no prediction")}${spokenLeave(row, serverNow())}`;

  function homeRows(stop: ListedStop): string {
    const at = byName(stop), id = `h-s-${at}`;
    return `<div class="h-group" id="h-g-${esc(at)}">
      <button class="h-stop" ${act(id, () => go({ is: "both", stop }, id))} aria-label="${esc(`${stop.name}, ${walking(stop.walk)}`)}"><span>${esc(stop.name)} ${icon("chevron", 14, 2.5)}</span>${walk(stop.walk)}</button>
      ${stop.rows.map((row) => {
        const own = `h-r-${at}-${row.key}`;
        return `<button class="h-row" ${act(own, () => go({ is: "detail", stop, row }, own))} aria-label="${esc(describe(row))}">${badge(row)}<span class="h-copy"><span class="h-dest">${esc(row.sign)}</span><span class="h-sub">${esc(after(row))}</span></span>${when(row.times[0])}</button>`;
      }).join("")}</div>`;
  }

  function compareRow(stop: Named, row: Row): string {
    const id = `h-b-${row.key}`, way = ways.get(row.key), platform = trains.platform(row, stop);
    return `<button class="h-compare" ${act(id, () => go({ is: "detail", stop, row }, id))} aria-label="${esc(describe(row, way) + (platform ? `, platform ${platform}` : ""))}">${badge(row)}<span class="h-dest">${esc(row.sign)}</span>${when(row.times[0])}${icon("chevron", 16, 2.5)}
      <span class="h-follow">${platform ? `Platform ${esc(platform)}` : way ? `${icon(way, 17, 2.35)}${bound(way)}` : ""}${esc([platform || way ? " " : "", after(row)].filter(Boolean).join("· "))}</span></button>`;
  }

  const wordOf = (line: string): Word => wordFor(network, line);
  /** The cards under the rows of an open stop, by row. */
  function facts(stop: Named, of: readonly Row[]): (key: string) => string {
    const now = serverNow(), all = rowFacts(of, wordOf, changesAt(service, stop, network, buses, now), service, stop.name, now);
    return (key) => (all.get(key) ?? []).map(({ id, fact }) => card(fact, act(`h-f-${id}`, () => void pop(fact.title, wholeFact(fact, stop.name))))).join("");
  }

  function rowsWithFacts(stop: Named): string {
    const under = facts(stop, rows);
    return rows.map((r) => compareRow(stop, r) + under(r.key)).join("") + under("");
  }

  function oneWay(stop: Named, row: Row): string {
    const [first, ...later] = row.times, way = ways.get(row.key);
    const exact = first && (first.scheduled ? "Scheduled" : `${tone(first) === "estimated" ? "About " : ""}${clockAndHalf(first.at)}`);
    // The agency's feed works, and this one isn't in it.
    const unpredicted = !checking && answered !== undefined && feedOf(row.line) !== "caltrain" && fresh.has(row.line) && (!first || first.scheduled);
    return `<div class="h-next">${badge(row)}<div class="h-copy"><h2 class="h-dest">${esc(row.sign)}</h2>${row.mode === "bart" ? `<span class="h-way">${trains.under(row)}</span>` : way ? `<span class="h-way">${icon(way, 17, 2.4)} ${bound(way)}</span>` : ""}</div>
      ${first ? `<div class="h-first">${when(first)}<span class="h-sub">${exact}</span></div>` : ""}</div>
      ${first || unpredicted ? "" : `<p class="h-none">${checking ? "Checking live times…" : "No prediction available"}</p>`}
      ${unpredicted ? card({ kind: "neutral", title: `No prediction for this ${wordOf(row.line)}`, text: "Check the posted schedule before boarding.", source: `${row.mode === "bart" ? "BART" : "Muni"} · Checked ${ago(serverNow() - answered!)}` }) : ""}
      ${row.mode === "bart" ? trains.html(row, stop) : ""}${facts(stop, [row])(row.key)}
      ${later.map((a) => `<div class="h-later"><span>${clockAndHalf(a.at)}</span>${a.scheduled ? '<span class="h-sub">Scheduled</span>' : `<strong>${large(a).number} ${large(a).unit}</strong>`}</div>`).join("")}
      ${row.mode === "bart" ? trains.next(row, stop) : feedOf(row.line) === "muni" ? `<button class="h-more" ${act("h-spacing", () => go({ is: "spacing", stop, line: row.line }, "h-spacing"))}>${icon("signal")}<span>Service spacing</span>${icon("chevron", 16, 2.5)}</button>` : ""}`;
  }

  function noticeButton(): string {
    const now = notices(), count = countOf(now), clear = now.known && !count;
    return `<button class="h-notice" ${act("h-notice", () => openService())}>${icon(clear ? "check" : "info", 21)}<span>Service &amp; accessibility${view.is === "home" && clear ? "" : `<span class="h-sub">${summaryText(now)}</span>`}</span>${icon("chevron", 17)}</button>`;
  }
  /** At a stop, a line that has nothing coming can have a notice too. */
  const nearbyLines = () => stops.flatMap((s) => [...s.rows, ...changesAt(service, s, network, buses, serverNow())].map((x) => x.line));
  const shownLines = () => [...new Set([...shownRows().map((r) => r.line), ...atHome() ? nearbyLines()
    : view.is === "both" ? linesAt(view.stop, network, buses) : []])];
  const places = (): Named[] => atHome() ? stops : isPlan(view) ? plans.stops() : "stop" in view && view.stop ? [view.stop] : [];
  const notices = (): Summary => summaryAt(page, places(), new Set(shownLines()));
  const openService = (origin = "h-notice") => go({ is: "service", lines: shownLines(), nearby: isPlan(view) || atHome() ? places() : [], ...(!isPlan(view) && !atHome() && { stop: places()[0]! }) }, origin);

  function others(open: Named): string {
    const list = stops.filter((s) => s.name !== open.name || Math.hypot(s.x - open.x, s.y - open.y) > 20);
    if (!list.length) return "";
    return `<aside class="h-others"><h2>Other nearby stops</h2>${list.map((stop) => {
      const id = `h-o-${byName(stop)}`, [first] = stop.rows, lines = [...new Set(stop.rows.map((r) => r.line))];
      return `<button class="h-other" ${act(id, () => go({ is: "both", stop }, id))} aria-label="${esc(`${stop.name}, ${walking(stop.walk)}, ${lines.join(", ")}`)}">${badge(first!)}<span>${esc(stop.name)}</span>${walk(stop.walk)}${icon("chevron", 16, 2.4)}</button>`;
    }).join("")}</aside>`;
  }

  function nothing(): string {
    if (whereabouts === "finding" || ((gathering || waiting || checking) && !whereabouts)) return '<p class="h-empty h-finding">Finding what’s leaving near you…</p>';
    const words = { ask: "See what’s leaving near you.", off: "Location is off. Search for a stop to see its departures.",
      outside: "You’re outside San Francisco. Search for a stop to see its departures.", unknown: "Your location isn’t available. Search for a stop to see its departures." };
    if (whereabouts) return `<div class="h-empty">${words[whereabouts]}${whereabouts === "ask" || whereabouts === "unknown" ? `<button ${act("h-use", watch)}>Use my location</button>` : ""}</div>`;
    return `<p class="h-empty">${fresh.status([]).is === "old" ? "Live departures are unavailable right now. Search for a stop to see its timetable." : "Nothing leaves near here right now."}</p>`;
  }

  /** The title of everything but the home, with the way out of it. */
  function head(title: string, under: string): string {
    const last = steps.at(-1)?.view.is, close = view.is !== "detail" && (last === "home" || !last);
    const leave = `<button class="h-round" ${act("h-back", back)} aria-label="${close ? view.is === "both" ? "Close stop" : "Close" : last === "home" || !last ? "Back to nearby stops" : "Back"}">${icon(close ? "close" : "back")}</button>`;
    return `<header class="h-head">${close ? "" : leave}<div class="h-title"><h1 tabindex="-1">${esc(title)}</h1>${under}</div>${close ? leave : ""}</header>`;
  }
  const atStop = (stop: Named, body: string) => `<div class="h-stopped"><div class="h-main">${head(stop.name, status())}${lost() ? `<p class="h-lost">Live times unavailable${shownRows().some((r) => r.times.length) ? " · Schedule only" : ""}</p>` : ""}
        ${body}
        ${noticeButton()}</div>${others(stop)}</div>`;
  const sceneAt = (stop: Named, list: Row[], open?: Row) => ({
    routes: routesFor(list, network, buses), oneWay: !!open,
    pin: { at: stop, way: open ? ways.get(open.key) ?? "both" : "both", label: `${stop.name}, both directions` } as const,
    vehicles: list.flatMap((r) => r.times.flatMap((t) => t.id || [])),
  });

  const page: Page = {
    go, back, act, head, pop, live, store, city, network, update: () => update(), now: serverNow,
    list(stop) {
      listRows(stop);
      return rows;
    },
    sceneAt: (stop, line) => sceneAt(stop, line === undefined ? rows : rows.filter((r) => r.line === line)),
    home: () => screens.home.scene({ is: "home" }),
    get buses() { return buses; },
    get fixes() { return fixes; },
    get fresh() { return fresh; },
    get service() { return current(service, serverNow()); },
    get me() { return me; },
    get checking() { return checking; },
  };
  /** The search with the bus lines in it, which starts its thread. */
  async function searching() {
    await busesIn;
    if (!sent) search.setBuses(buses as Parameters<typeof search.setBuses>[0]);
    sent = true;
    return search;
  }
  const plans = planning({
    city, network, act, now: serverNow, go, back, pop, update: () => update(), remember, notices: noticeButton, status,
    search: searching,
    vehicles: everything, stale: () => stale, me: () => me, view: () => view, before: () => steps.at(-1)?.view.is,
    lost: () => whereabouts && whereabouts !== "finding" ? { ask: "Allow your location, or type where you are.", off: "Location is off. Type where you are.",
      outside: "You’re outside San Francisco. Type a place in the city.", unknown: "Your location isn’t available. Type where you are." }[whereabouts] : undefined,
    locate: () => watch(),
    hooks: { start: ride.start, save: (ask, trip, origin) => commutes.save(ask, trip, origin), saved: (origin) => commutes.all(origin) },
  });
  const commutes = new Commutes({
    city, search: searching, store, now: serverNow, act, locate: watch, retry: () => polls[0]!.start(), pop, render,
    feed: () => ({ vehicles: everything(), ...(stale && { stale }), down: answered === undefined || serverNow() - answered >= PATIENCE }),
    here: () => me && spot ? { place: me, spot } : whereabouts ?? "finding",
    open: go, back, view: () => view, before: () => steps.at(-1)?.view.is, plan: (origin) => plans.plan(origin), use: (ask, origin, trip) => plans.use(ask, origin, trip),
    start: ride.start,
    leave() {
      if (steps.at(-1)?.view.is === "commutes") return back();
      open({ is: "commutes" });
      focusOn("");
      history.replaceState(saved(stepNow("")), "");
    },
  });
  /** What is saved is planned with the buses, and only while it shows. */
  function replan() {
    if (view.is === "home" && !ride.active && !waiting && !checking && !document.hidden) void commutes.refresh();
  }
  const trains = new TrainDetails(page, (row) => badgeOf(row.line, row.mode).bg);
  const access = new Access(app, page, {
    store, home, calm: () => calm.matches, update: () => { if (view.is === "account") render(); },
    credits: () => showCredits(), layers: () => showLayers(), notices: () => openService("h-a-notices"),
  });
  setAccess(access);
  map.still = () => access.still;
  /** The whole city, and the nearest stop. */
  const wholeCity = {
    scene() {
      const [nearest] = stops;
      return { ...NOTHING, ...(me ? { me: { at: me, label: nearest ? `${nearest.name}, both directions` : "You are here" } } : {}) };
    },
    pressPin() {
      if (stops[0]) go({ is: "both", stop: stops[0] }, "h-pin");
    },
  };
  const screens: Screens = {
    home: {
      html: () => `${ride.homeRow() || commutes.home(checking || waiting)}<header class="h-head"><h1 tabindex="-1"><button class="h-narrow" ${act("h-size", resize)} aria-expanded="${expanded}">Nearby stops</button><span class="h-wide">Nearby stops</span></h1>${status()}</header>${stops.length ? `<div class="h-groups">${stops.map(homeRows).join("")}</div>` : nothing()}`,
      foot: noticeButton,
      ...wholeCity,
    },
    account: { html: (v) => access.html(v.page), ...wholeCity },
    both: {
      refresh: ({ stop }) => listRows(stop),
      html: ({ stop }) => atStop(stop, rowsWithFacts(stop) || `<p class="h-none">${checking ? "Checking live times…" : "Nothing leaves here right now."}</p>`),
      asks: [trains.ask],
      scene: ({ stop }) => sceneAt(stop, rows),
      kept: ({ is, stop }) => ({ is, stop: keptStop(stop) }),
      pressVehicle({ stop }, vehicle, origin) {
        const row = rows.find((r) => r.times.some((t) => t.id === vehicle));
        if (row) go({ is: "detail", stop, row }, origin);
        return !!row;
      },
    },
    detail: {
      refresh: ({ stop, row }) => listRows(stop, [row]),
      html: ({ stop, row }) => atStop(stop, oneWay(stop, openRow(row))),
      asks: [trains.ask],
      scene: ({ stop, row }) => sceneAt(stop, [openRow(row)], openRow(row)),
      kept: ({ is, stop, row: { key, line, mode, sign, direction } }) => ({ is, stop: keptStop(stop), row: { key, line, mode, sign, direction } }),
      pressPin({ stop }) {
        const last = steps.at(-1)?.view;
        if (last?.is === "both" && byName(last.stop) === byName(stop)) back();
        else go({ is: "both", stop }, "h-pin");
      },
    },
    ...plans.screens,
    ...moreScreens(page, ride, commutes),
  };
  const screen = () => screens[view.is] as Screen;
  /** Only what says which one it is, for the browser's history. */
  const kept = (v: View): View => (screens[v.is] as Screen).kept?.(v) ?? v;
  const asking = new Asking<View>();
  /** What the open view asks for itself, for as long as it is open and looked at. */
  const keepOwn = () => asking.keep(JSON.stringify(kept(view)), view, screen().asks ?? [], !document.hidden);

  function render() {
    presses = new Map();
    app.toggleAttribute("data-still", access.still);
    sheet.dataset.view = view.is;
    sheet.toggleAttribute("data-expanded", view.is === "home" && expanded);
    put(panel, screen().html(view));
    plans.filled();
    put(foot, `${screen().foot?.(view) ?? ""}<div class="h-credits"><span>${link(CORNER_CREDIT)} · ${link(CORNER_OSM)}</span><button ${act("h-credits", showCredits)}>Credits</button></div>`);
  }
  /** While the feed is asked again, only a view that wasn't there before is worked out. */
  function update(anew = !checking) {
    if (anew) recalculate();
    // Opened from the home before its list was there.
    const from = steps.at(-1)?.view.is;
    if (view.is === "service" && !view.lines.length && stops.length && (from === "home" || from === "account")) {
      view = { ...view, lines: [...new Set(nearbyLines())], nearby: stops };
      remember();
    }
    map.scene = screen().scene(view);
    if (framing) map.frame();
    framing = false;
    render();
    map.queue();
  }

  // ---------- going from view to view ----------
  const stepNow = (origin: string): Step => ({ view: kept(view), spot: map.camera.spot, scale: map.camera.scale, touches: map.touches, framed: map.framed, scroll: [panel.scrollTop, sheet.scrollTop], expanded, origin });
  const saved = (now: Step): Saved => ({ forgotten, home: { now, steps } });
  function go(next: View, origin: string) {
    const now = stepNow(origin);
    history.replaceState(saved(now), "");
    steps = [...steps, now];
    framing = next.is === "ride" || next.is === "trip";
    open(kept(next));
    map.reveal();
    focusOn("");
    history.pushState(saved(stepNow("")), "");
  }
  function remember() { history.replaceState(saved(stepNow("")), ""); }
  function open(next: View) {
    view = next;
    plans.clear();
    access.entered(next.is === "account");
    keepOwn();
    panel.textContent = "";
    update(true);
    panel.scrollTop = sheet.scrollTop = 0;
  }
  /** To a view that there is no way back from, as what was before it is over. */
  function leave(next: View) {
    history.replaceState(saved(stepNow("")), "");
    steps = [];
    framing = next.is === "ride";
    open(next);
    replan();
    if (next.is === "home") whole();
    focusOn("");
    history.pushState(saved(stepNow("")), "");
  }
  function restore({ now, steps: before }: NonNullable<Saved["home"]>) {
    if (dialog.open) dialog.close();
    access.dismiss();
    ({ expanded } = now);
    steps = before;
    // Another version of the page may have left a view that this one doesn't have.
    open(Object.hasOwn(screens, now.view.is) ? now.view : { is: "home" });
    // This view may leave the map another size. One that the rider moved since stays as they have it.
    map.fit();
    if (now.touches === map.touches) {
      map.camera.put(now.spot, now.scale);
      // A trip that the page framed is framed again, as the map may have another size.
      if (now.framed) map.frame();
      map.reveal();
    }
    [panel.scrollTop, sheet.scrollTop] = now.scroll;
    replan();
  }
  function back() {
    if (steps.length) return history.back();
    if (view.is === "home") return;
    open({ is: "home" });
    // Nothing says where the map was before.
    if (!map.touches) whole();
    focusOn("");
  }
  /** To the home that this was opened from, however many pages ago. */
  function home() {
    const at = steps.map((s) => s.view.is).lastIndexOf("home");
    if (at >= 0) return history.go(at - steps.length);
    steps = [];
    open({ is: "home" });
    // Nothing says where the map was before.
    if (!map.touches) whole();
    focusOn("");
    history.replaceState(saved(stepNow("")), "");
  }
  /** To what was pressed, or else the title. */
  function focusOn(id: string) {
    const origin = id ? document.getElementById(id) : null;
    const to = origin?.offsetWidth ? origin : panel.querySelector("h1")!;
    to.focus({ preventScroll: true });
    if (!panel.contains(to)) return;
    const at = to.getBoundingClientRect(), box = panel.getBoundingClientRect();
    if (at.bottom > box.bottom || at.top < box.top) to.scrollIntoView({ block: "nearest" });
  }
  history.scrollRestoration = "manual";
  addEventListener("popstate", ({ state }: { state: Saved | null }) => {
    if (state?.forgotten !== forgotten || !state.home) return;
    restore(state.home);
    focusOn(state.home.now.origin);
    void plans.refresh();
    // Going forward and back again finds it like this.
    history.replaceState(saved(stepNow(state.home.now.origin)), "");
  });
  function resize() {
    expanded = !expanded;
    render();
  }

  // ---------- dialogs ----------
  function pop(title: string, body: string) {
    dialog.innerHTML = `<header><h2 id="h-heading">${esc(title)}</h2><button type="button" class="h-round" data-dismiss aria-label="Close">${icon("close")}</button></header><div>${body}</div>`;
    dialog.onchange = null;
    if (!dialog.open) dialog.showModal();
    return dialog.querySelector<HTMLElement>(":scope > div")!;
  }
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog || (e.target as Element).closest("[data-dismiss]")) dialog.close();
  });

  /** Lists the open search's results again. */
  let listFound = () => {};
  function showSearch() {
    pop("Find a stop", '<input type="search" id="h-query" aria-label="Stop or line" placeholder="Stop or line" autocomplete="off" autofocus><div class="h-results" aria-live="polite"></div>');
    const query = dialog.querySelector("input")!, results = dialog.querySelector(".h-results")!;
    let found: Stop[] = [];
    const list = listFound = () => {
      found = query.value.trim() ? finder?.find(query.value, me, 20) ?? [] : stops.map((s) => ({ ...s, lines: [...new Set(s.rows.map((r) => r.line))] }));
      results.innerHTML = found.map((s, i) => `<button type="button" data-found="${i}"><span class="h-lines">${esc(s.lines.slice(0, 4).join(", ") + (s.lines.length > 4 ? "…" : ""))}</span><span>${esc(s.name)}</span></button>`).join("")
        || `<p>${!query.value.trim() ? "Type a stop or a line." : finder ? "No stops match." : "The stops are still loading."}</p>`;
    };
    const pick = (stop: Stop | undefined) => {
      if (!stop) return;
      dialog.close();
      go({ is: "both", stop }, "h-find");
    };
    query.oninput = list;
    query.onkeydown = (e) => {
      if (e.key !== "Enter" || !query.value.trim()) return;
      // Closing gives the focus back to the button that opened this, which the same key would press again.
      e.preventDefault();
      pick(found[0]);
    };
    (results as HTMLElement).onclick = (e) => {
      const at = (e.target as Element).closest<HTMLElement>("[data-found]");
      if (at) pick(found[Number(at.dataset.found)]);
    };
    list();
  }
  function showCredits() {
    pop("Map credits", "");
    dialog.querySelector(":scope > div")!.append(...creditList(true));
  }
  function showLayers() {
    pop("Map menu", `<button type="button" data-plan>${icon("route", 21)}Plan a trip</button><button type="button" data-commutes>${icon("save", 21)}Saved commutes</button><h3>Map layers</h3><label><input type="checkbox" id="h-rail" ${map.rail ? "checked" : ""}>Rail network</label><label><input type="checkbox" id="h-names" ${map.names ? "checked" : ""}>Place names</label>
      <button type="button" data-map="in">Zoom in</button><button type="button" data-map="out">Zoom out</button><button type="button" data-map="all">All San Francisco</button>`);
    dialog.onchange = ({ target }) => {
      const box = target as HTMLInputElement;
      if (box.id === "h-rail") map.rail = box.checked;
      if (box.id === "h-names") map.names = box.checked;
      map.queue();
    };
    dialog.querySelector<HTMLElement>("[data-plan]")!.onclick = () => {
      dialog.close();
      plans.plan("h-layers");
    };
    dialog.querySelector<HTMLElement>("[data-commutes]")!.onclick = () => {
      dialog.close();
      if (view.is !== "commutes") commutes.all("h-layers");
    };
    for (const b of dialog.querySelectorAll<HTMLElement>("[data-map]")) b.onclick = () => b.dataset.map === "all" ? whole() : zoom(b.dataset.map === "in" ? STEP : 1 / STEP);
  }
  function pressVehicle(id: string) {
    if (!screen().pressVehicle?.(view, id, `h-v-${id}`)) showVehicle(id);
  }
  function showVehicle(id: string) {
    const fix = fixes.find((f) => f.id === id);
    if (!fix) return;
    const placed = id.startsWith("bart:") ? "Position estimated from BART’s predictions" : `Position updated ${ago(Math.max(0, serverNow() - fix.time))}`;
    pop(titleOf(fix), `${fix.destination ? `<p>To ${esc(fix.destination)}</p>` : ""}<p>${placed}</p>`);
  }
  const zoom = (by: number) => {
    map.free();
    map.camera.zoomBy(by);
    map.queue();
  };
  const whole = () => {
    map.free();
    map.camera.reset();
    map.queue();
  };

  const fixed: Record<string, () => void> = {
    "h-find": showSearch, "h-account": () => openAccount(), "h-layers": showLayers, "h-in": () => zoom(STEP), "h-out": () => zoom(1 / STEP), "h-pin": () => screen().pressPin?.(view),
    "h-locate": () => {
      if (map.scene.journey) map.frame();
      else whole();
      if (!me) watch();
    },
  };
  app.addEventListener("click", (e) => {
    const id = (e.target as Element).closest("button")?.id ?? "";
    if (id.startsWith("h-v-")) pressVehicle(id.slice("h-v-".length));
    else (presses.get(id) ?? fixed[id])?.();
  });
  panel.addEventListener("input", ({ target }) => view.is === "commute" ? commutes.typed(target as HTMLInputElement) : plans.typing(target as HTMLInputElement));
  panel.addEventListener("focusin", (e) => { if (e.target instanceof HTMLInputElement) plans.focused(e.target); });
  panel.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing || !(e.target instanceof HTMLInputElement)) return;
    if (isPlan(view)) plans.enter();
    else if (view.is === "commute") commutes.keep();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || document.querySelector("dialog[open]") || !steps.length) return;
    e.preventDefault();
    back();
  });
  // Pulling the top of the list up or down, on a screen that has it over the map.
  let pulledFrom: number | undefined, pulledAt = -Infinity;
  sheet.addEventListener("pointerdown", (e) => {
    pulledAt = -Infinity;
    if ((e.target as Element).closest(".h-head") || e.clientY - sheet.getBoundingClientRect().top < 15) pulledFrom = e.clientY;
  });
  addEventListener("pointercancel", () => { pulledFrom = undefined; });
  addEventListener("pointerup", (e) => {
    const by = pulledFrom === undefined ? 0 : e.clientY - pulledFrom;
    pulledFrom = undefined;
    if (Math.abs(by) < 35 || getComputedStyle(sheet).getPropertyValue("--layout").trim() === "rail") return;
    pulledAt = e.timeStamp;
    if (view.is !== "home") {
      if (by > 0) back();
    } else if (by < 0 !== expanded) resize();
  });

  // What was under the finger isn't pressed as well.
  sheet.addEventListener("click", (e) => {
    if (e.detail && e.timeStamp - pulledAt < 100) e.stopPropagation();
  }, true);

  // ---------- where the rider is ----------
  let watching: number | undefined;
  function watch() {
    if (!navigator.geolocation) return found("unknown");
    if (watching !== undefined) navigator.geolocation.clearWatch(watching);
    if (!me) found("finding");
    watching = navigator.geolocation.watchPosition(({ coords }) => {
      const place = city.locate(coords.latitude, coords.longitude), first = !me;
      me = place ?? undefined;
      spot = place ? { lat: coords.latitude, lon: coords.longitude } : undefined;
      if (!place) return found("outside");
      whereabouts = undefined;
      if (first) plans.placed();
      // Every fix moves the dot. The list waits for a few steps.
      if (!listedAt || Math.hypot(place.x - listedAt.x, place.y - listedAt.y) > MOVED) {
        update();
        return replan();
      }
      map.scene = screen().scene(view);
      map.queue();
    }, ({ code }) => {
      // A fix that is late says nothing about the last one.
      if (code !== 1 && me) return;
      me = spot = undefined;
      found(code === 1 ? "off" : "unknown");
    }, { enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 });
  }
  function found(now: typeof whereabouts) {
    whereabouts = now;
    update();
    replan();
    if (now !== "finding") plans.placed();
  }

  // ---------- keeping up ----------
  const followed = () => {
    fresh = new Fresh(fixes, serverNow(), answered, stale);
    ride.follow();
  };
  const seen = () => {
    fleet.update(fixes, serverNow(), performance.now(), access.still);
    followed();
    update();
  };
  const polls = [
    new Poll(look, POLL_MS, (feed) => {
      checking = false;
      if (feed) {
        keep(feed);
        seen();
      } else {
        followed();
        update();
      }
      replan();
      void plans.refresh();
    }),
    new Poll(() => live<Service>("/api/public/service"), SERVICE_MS, (answer) => {
      if (!answer) return;
      service = answer;
      clock.sync(answer.generatedAt);
      ride.heard();
      update();
    }),
  ];
  let hiddenAt = document.hidden ? Date.now() : undefined, seconds = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      hiddenAt = Date.now();
      for (const p of polls) p.stop();
      keepOwn();
      return;
    }
    const away = hiddenAt === undefined ? 0 : Date.now() - hiddenAt;
    // The server's clock here can stand still while the phone sleeps, so it may not know how old the last answer is.
    if (away > PATIENCE * 1000) check();
    // What was left is old by now, and the feed takes a moment.
    update();
    for (const p of polls) p.start();
    keepOwn();
  });
  setInterval(() => {
    if (document.hidden) return;
    if (++seconds % 5 === 0) update();
    else map.place();
  }, 1000);

  const before = history.state as Saved | null;
  if (before?.forgotten === forgotten && before.home) {
    map.touches = before.home.now.touches;
    restore(before.home);
  } else {
    update();
    history.replaceState(saved(stepNow("")), "");
  }
  void access.start(outcome);
  seen();
  if (!document.hidden) {
    polls[0]!.start(answered === undefined ? 1000 : POLL_MS);
    polls[1]!.start();
  }
  keepOwn();
  const permission = await navigator.permissions?.query({ name: "geolocation" }).then((p) => p.state, () => "prompt" as const) ?? "prompt";
  if (permission === "granted") watch();
  else found(permission === "denied" ? "off" : "ask");

  // The bus lines and the timetable are large, so the trains don't wait for them for long.
  setTimeout(() => {
    if (!gathering) return;
    gathering = false;
    update();
  }, GATHER_MS);
  const again = async <T>(load: () => Promise<T>): Promise<T> => {
    for (let wait = 2000; ; wait = Math.min(60_000, wait * 2)) {
      try {
        return await load();
      } catch {
        await new Promise((done) => setTimeout(done, wait));
      }
    }
  };
  const planned = again(() => import("@tms/shared/data/city-timetable.json"));
  const data = await again(() => getJson<BusNetwork>("sf/bus.json"));
  buses = data.routes;
  fleet.addRoutes(data);
  city.setBuses(buses as Parameters<CityPlanner["setBuses"]>[0]);
  finder = new Finder(allStops(network, buses), new Map(buses.map((b) => [b.line, b.name])));
  listFound();
  waiting = false;
  hasBuses();
  void plans.refresh();
  replan();
  seen();
  const { default: timetable } = await planned;
  city.setTimetable(timetable as unknown as Parameters<CityPlanner["setTimetable"]>[0]);
  ready = true;
  gathering = false;
  followed();
  update();
}

const keptStop = ({ name, x, y }: Named): Named => ({ name, x, y });
