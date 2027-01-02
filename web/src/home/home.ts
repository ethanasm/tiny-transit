// The home: what leaves near the rider, both ways from a stop, and one way from it, beside one map. Without a
// subscription it is the free map, with lines, stops and vehicles but no times.
// Everyone who has signed in gets it, and /?home=old is the one before it. /?home=free shows a subscriber the free map.
import type { Arrival, Place, Point } from "@tms/shared/city-planner";
import { ClosedError, isClosed, liveFetch, whenClosed, wouldOpen } from "../data/access";
import { type CityPlanner, cityPlanner } from "../data/city";
import { tripSearch } from "../data/trip-search";
import { clock, serverNow } from "../data/clock";
import { behindNote } from "../map/agencies";
import type { BusNetwork, BusRoute, Fix, Network } from "../map/sf";
import { CityFleet, POLL_MS, hiddenModes } from "../map/sf-fleet";
import { openingAccount } from "../ui/account-api";
import { isAway } from "../ui/account-key";
import { endsAt } from "../ui/city-board";
import { keysBelongElsewhere } from "../ui/keys";
import { creditList, CORNER_CREDIT, CORNER_OSM } from "../ui/credits";
import { HANDED_OVER, type Outcome, leaveWhenForgotten, openSession, picksTimes } from "../ui/session";
import { type Word, card, rowFacts, whole as wholeFact, wordFor } from "./alerts";
import { Access } from "./account/access";
import type { Spot } from "./camera";
import { Commutes } from "./commutes";
import { Finder, type Stop, allStops } from "./finder";
import { ahead as stopsAhead, choice, coming, groupsOf, isStation, lineName, linesAt as linesOf, main, sheetOf, stopNote } from "./explore";
import { BESIDE, everyStation, exploreList, stopRow } from "./free";
import { STEP } from "./gestures";
import { esc, icon, put } from "./html";
import { HomeMap, NOTHING, type Scene, badge, badgeOf, titleOf } from "./map";
import { moreScreens } from "./more";
import { type PlanView, isPlan, planning, untimed } from "./plan";
import { openAccount, openOffer, setAccess } from "./offer";
import { type Whereabouts, placeScreens } from "./place";
import { Asking, Poll } from "./poll";
import { keepRecent } from "./recents";
import { type RideViews, rideScreen } from "./ride-screen";
import { busCalls, railHeading, routesFor } from "./routes";
import type { Named, Page, RowId, Screen, Screens, View } from "./screens";
import { Light, Services, keyRow, settings, wire } from "./settings";
import type { ShareViews } from "./share";
import { type Service, type Summary, busDue, calledOff, changesAt, countOf, current, linesAt, saidOf, summaryText, withoutTimes } from "./service";
import { summaryAt } from "./service-screen";
import { Fresh, PATIENCE, type ListedStop, type Row, type Way, ago, bound, byName, clockAndHalf, feedOf, heading, keptStop, large, listStops, note, ridersClock, routeDirection, rowsFor, spoken, spokenLeave, tone, wayFor } from "./times";
import { TrainDetails } from "./trains";
import "./home.css";
import "./alerts.css";
import "./ride.css";

const SERVICE_MS = 60_000;
/** The longest that the nearby list waits for the buses and the timetable. After that it shows the trains alone. */
const GATHER_MS = 2500;
/** What the free map had open when the rider went to sign in or pay, which may come back as a new page. */
const LEFT_KEY = "tt-home-left";
/** The views that go by live times, which the free map has none of. */
const TIMED: Record<keyof RideViews | keyof ShareViews | PlanView["is"] | "spacing" | "commutes" | "commute", true> = { spacing: true, plan: true, trips: true, when: true, trip: true, commutes: true, commute: true, ride: true, change: true, finished: true, share: true };
/** Map units that the rider moves before the list is worked out again. */
const MOVED = 1;
/** As on the older home: how long the map rests before the list is about its middle, and how near the rider that still is. */
const REST_MS = 200, AT_RIDER = 10, AT_RIDER_PX = 30;

/** Where the map was before the list became a strip, and where that put it. */
interface Lifted { from: Spot; scale: number; to: Spot }
/** A view as it was left, and what was pressed there, which gets the focus back. */
interface Step { view: View; spot: Spot; scale: number; touches: number; framed: boolean; scroll: [number, number]; expanded: boolean; small?: boolean; lifted?: Lifted; settled?: Point; origin: string }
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
/** The server doesn't give this browser even the free map. */
class NothingFree extends Error {}
async function live<T>(url: string): Promise<T> {
  // Once it is known that there is no pass, only the free data is asked for, which needs none.
  const res = await (isClosed() ? fetch : liveFetch)(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (res.status === 402) throw new NothingFree();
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
    <section class="h-sheet" aria-label="Departures"><button type="button" class="h-strip" id="h-strip"></button><div class="h-panel"></div><div class="h-foot"></div></section>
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

function when(a: Arrival | undefined) {
  if (!a) return "";
  const { number, unit, clock: byClock } = large(a);
  return `<span class="h-when${byClock ? " clock" : ""}">${number}${unit && ` <small>${unit}</small>`}</span>`;
}
const walk = (minutes?: number) => {
  if (minutes === undefined) return "";
  const all = Math.max(1, Math.round(minutes)), hours = Math.floor(all / 60);
  return `<span class="h-walk">${icon("walk", 16)} ${hours ? `${hours} hr${all % 60 ? ` ${all % 60}` : ""}` : all}${hours && !(all % 60) ? "" : " min"}</span>`;
};
const walking = (minutes?: number) => minutes === undefined ? [] : [`${Math.max(1, Math.round(minutes))} minute walk`];
const times = (row: Row, none: string) => row.times.length ? row.times.slice(0, 2).map(spoken).join(", then ") : none;
const link = ({ text, href }: { text: string; href: string }) => `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}</a>`;

export async function start(app: HTMLElement, outcome: Outcome): Promise<void | { forgotten: string }> {
  const store = (() => {
    try {
      return localStorage;
    } catch {
      return null;
    }
  })();
  const forgotten = openSession(store, outcome);
  leaveWhenForgotten(store, forgotten);
  const linked = (history.state as Saved | null)?.forgotten ?? forgotten;
  /** Only the free map. It stays like this until the page loads again. */
  let guest = new URL(location.href).searchParams.get("home") === "free";
  // Until the free map opens there is only the demo, on the page that everyone has.
  let leaving = false, started = false;
  const leavePage = async () => {
    if (leaving) return;
    leaving = true;
    // Clear an expired session even if the demo's map files never arrive. At startup
    // the demo can open here and share the check without another navigation.
    const checked = openingAccount(outcome).catch(() => {});
    if (!started) return;
    // Someone whose session is over goes to the plain page from here, and not by way of the older one, which would find out again.
    await Promise.race([checked, new Promise((done) => setTimeout(done, 3000))]);
    if (isAway()) return;
    const url = new URL(location.href);
    url.searchParams.set("home", HANDED_OVER);
    location.replace(url);
  };
  // The subscription ended. The same stop is open on the free map, if there is one.
  whenClosed(() => {
    if (!started || guest) return;
    leaveOpen();
    location.reload();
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
    const feed = await live<Feed>(guest ? "/api/public/sf-vehicles?buses=1" : "/api/sf-vehicles?buses=1").catch((error: unknown) => {
      if (error instanceof NothingFree || (guest && error instanceof ClosedError)) void leavePage();
      throw error;
    });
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
  // Load in parallel, but only a rider staying on this map needs these files.
  // Capture an early failure while the server still decides which map can open.
  const assets = Promise.all([getJson<Network>("sf/rail.json"), cityPlanner()]).then(
    ([network, city]) => ({ network, city }),
    (error: unknown) => ({ error }),
  );
  await look().then(keep, (error: unknown) => {
    if (leaving || guest || !(error instanceof ClosedError)) return;
    guest = true;
    return look().then(keep, () => {});
  });
  if (leaving) return isAway() ? undefined : { forgotten };
  const result = await assets;
  if ("error" in result) throw result.error;
  const { network, city } = result;
  started = true;
  planner = city;
  city.setCancelled(cancelled ?? null);

  // ---------- the page ----------
  document.getElementById("map")?.remove();
  app.toggleAttribute("data-home", true);
  app.insertAdjacentHTML("beforeend", SHELL);
  const find = <T extends HTMLElement>(selector: string) => app.querySelector<T>(selector)!;
  if (guest) find(".h-sheet").setAttribute("aria-label", "Stops and vehicles");
  const sheet = find(".h-sheet"), strip = find(".h-strip"), panel = find(".h-panel"), foot = find(".h-foot"), dialog = find<HTMLDialogElement>(".h-dialog");
  const fleet = new CityFleet(network);
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  let view: View = { is: "home" };
  let steps: Step[] = [];
  /** The map is to show the whole of a trip that has just opened. */
  let framing = false;
  let expanded = false;
  /** Over the map, the list is only a strip with its title. Home stays so until it is pulled up. */
  let small = false, homeSmall = false;
  /** How far the list was scrolled before that. */
  let scrolled: [number, number] = [0, 0];
  let lifted: Lifted | undefined;
  let stops: ListedStop[] = [];
  /** Those near the rider, also while the list is about another place. */
  let mine: ListedStop[] = [];
  /** Those are from before the last change, as the list is about another place. */
  let lagging = false;
  /** The rider's own stops as they are now. */
  function own() {
    if (lagging) mine = me ? leavingFrom(me, true) : [];
    lagging = false;
    return mine;
  }
  /** The open stop's. */
  let rows: Row[] = [];
  let ways = new Map<string, Way>();
  /** The free map's stops near the rider. */
  let near: Stop[] = [];
  /** `byHand` is a place that the rider chose on the map. */
  let byHand = false;
  let me: Place | undefined, listedAt: Place | undefined;
  let whereabouts: Whereabouts | undefined = "finding";
  /** What the map was moved to, when the rider isn't there. The list at home is about it. */
  let looking: Place | undefined;
  /** The middle of the map when that was last decided. */
  let settled: Point | undefined, resting = 0;
  /** The same in what the browser kept of the page, for a list that was the rider's own. */
  let settledBefore: Point | undefined;
  /** The map was moved before the rider was found, so that is still to be judged. */
  let unsure = false;
  /** The same place in the world. */
  let spot: { lat: number; lon: number } | undefined;
  /** What each thing on the page does, by its id. */
  let presses = new Map<string, () => void>();

  const services = new Services(store);
  const map = new HomeMap(find(".h-map"), network, fleet, () => fixes, serverNow, (panned) => {
    if (panned && screen().dragged?.(view)) update(false);
    rest();
  }, { vehicle: pressVehicle, stop: pressStop });

  map.hidden = services.hidden;
  const light: Light = new Light(store, () => {
    map.night = light.night;
    map.queue();
  });
  map.night = light.night;
  const layers = find("#h-layers");
  const filtered = () => {
    layers.toggleAttribute("data-filtered", services.hidden.size > 0);
    layers.setAttribute("aria-label", `Map menu and layers${services.hidden.size ? ", some services are hidden" : ""}`);
  };
  filtered();

  /** Every vehicle, with the trips that haven't begun. */
  const everything = () => [...fixes, ...(upcoming ?? []).map((t) => ({ ...t, x: 0, y: 0, angle: 0 }))] as Parameters<CityPlanner["nearby"]>[1];
  const leavesFrom = (stop: Named) => (a: Arrival) => !endsAt(a.destination.replace(/ via .*/i, ""), stop.name);
  /** What leaves from around a place. The walks are the rider's, also to stops around another place. */
  function leavingFrom(at: Place, own: boolean) {
    const now = serverNow(), vehicles = everything(), near = city.nearby(at, vehicles, now, hiddenModes(services.hidden), true);
    const leaves = (stop: Named) => (a: Arrival) => services.shows(a) && leavesFrom(stop)(a);
    // Without recent reports there is no last live bus to go on from, so the timetable has them all.
    const muni = fresh.has("N") ? vehicles : [];
    return listStops(
      near.map((s) => ({ ...s, lines: s.lines.map((l) => ({ ...l, times: l.times.filter(leaves(s)) })) })),
      city.timetabled(near, muni, now).map((list, i) => list.filter(leaves(near[i]!))), fresh,
      (i) => city.board(near[i]!, vehicles, now).arrivals.filter(leaves(near[i]!)),
    ).map((s) => ({ ...s, walk: own ? s.walk : walkTo(s), rows: s.rows.map((r) => walked(s, r)) }));
  }
  /** Works out the departures again. They change with the time, the feed and the place. */
  function recalculate() {
    const now = serverNow();
    fresh = new Fresh(fixes, now, answered, stale);
    if (guest) {
      near = me ? finder?.around(me, (s) => linesHere(s).map((r) => r.line)) ?? [] : [];
      listedAt = me;
      rows = [];
      return screen().refresh?.(view);
    }
    if (!checking && !gathering) {
      // Everything that leaves is listed, as the timetable's are: what can still be caught is for the rider to judge.
      const at = looking ?? me;
      stops = at ? leavingFrom(at, !looking) : [];
      if (!looking) mine = stops;
      lagging = !!looking;
      listedAt = me;
    }
    rows = [];
    screen().refresh?.(view);
  }
  /** The walk to each line is the same for as long as the rider stays where they are. */
  let walks: { from: Place; to: ReturnType<CityPlanner["readyFrom"]> } | undefined;
  function fromRider() {
    if (me && walks?.from !== me) walks = { from: me, to: city.readyFrom(me) };
    return me && walks!.to;
  }
  /** The rider's walk to a stop, as the list around them has it: that to its trains, where it has any. */
  function walkTo(stop: ListedStop): number | undefined {
    const trains = stop.rows.filter((r) => r.mode !== "bus"), to = fromRider();
    const all = (trains.length ? trains : stop.rows).flatMap((r) => to?.(stop, r)?.walk ?? []);
    return all.length ? Math.min(...all) : undefined;
  }
  function walked(stop: Named, row: Row): Row {
    // Nobody sets off from a point that they only chose on the map.
    return byHand ? row : { ...row, ready: fromRider()?.(stop, row)?.ready };
  }
  /** A stop's lines on the free map, which has no times, without the services that are switched off. */
  const linesHere = (stop: Named) => linesOf(stop, city, network, fixes).filter(services.shows);
  /** An open stop's rows, and which way each goes. `open` is the one that is open alone, and `only` a station's lines of one kind. */
  function listRows(stop: Named, open: RowId[] = [], only?: string) {
    if (guest) rows = linesHere(stop).filter((r) => !only || r.mode === only);
    else {
      const now = serverNow(), vehicles = everything(), muni = fresh.has("N") ? vehicles : [];
      // What is open stays so, whatever the map shows.
      const leaves = (a: Arrival) => (services.shows(a) || open.some((r) => r.line === a.line)) && leavesFrom(stop)(a);
      const { arrivals } = city.board({ name: stop.name, x: stop.x, y: stop.y }, vehicles, now);
      rows = rowsFor(arrivals.filter(leaves), city.timetabled([stop], muni, now)[0]!.filter(leaves), fresh, 4).map((r) => walked(stop, r));
    }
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
    [stops, mine] = [stops, mine].map((all) => all.map((s) => ({ ...s, rows: s.rows.map(planned) }))) as [ListedStop[], ListedStop[]];
    rows = rows.map(planned);
  }
  const after = (row: Row) => checking && !row.times.length ? "Checking…" : note(row, serverNow());

  /** The open row, which stays open when nothing more is coming. */
  const openRow = (row: RowId): Row => {
    const same = (r: Row) => r.line === row.line && r.direction === row.direction;
    // The free map's rows have no sign in their key, and this may have been opened on it, or is now.
    return rows.find((r) => r.key === row.key) ?? (guest || row.key === `${row.line}:${row.direction}` ? rows.find(same) : undefined) ?? { ...row, times: [] };
  };
  /** Whether what is near the rider is what the screen is about, and not one stop. The account has no stop of its own. */
  const atHome = () => view.is === "home" || view.is === "account";
  const shownRows = () => isPlan(view) ? plans.rows() : atHome() ? stops.flatMap((s) => s.rows) : view.is === "detail" ? [openRow(view.row)] : rows;

  /** At a stop, an agency that has gone quiet is a warning under the title, which says how old its last word is. */
  function lost(): number | undefined {
    const s = checking || guest ? undefined : fresh.status(shownRows());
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
    known: () => ({ vehicles: everything(), fixes, buses, checking, times: fresh, fresh: (line) => fresh.has(line), here: byHand ? undefined : me, ready,
      said: (leg) => saidOf(service, leg, network, buses, serverNow()), due: (leg) => busDue(leg, everything(), buses), now: serverNow(), answers: answered !== undefined && serverNow() - answered < PATIENCE }),
    ahead(id) {
      const fix = fixes.find((f) => f.id === id);
      return fix ? stopsAhead(fix, city, network, buses, serverNow()) : [];
    },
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
  const describe = (row: Row, way?: Way) => `${titleOf({ id: row.mode === "bart" ? "bart:" : "", line: row.line })} to ${row.sign}${way ? `, ${bound(way)}` : ""}${guest ? "" : `: ${times(row, checking ? "checking" : "no prediction")}${spokenLeave(row, serverNow())}`}`;

  function homeRows(stop: ListedStop): string {
    const at = byName(stop), id = `h-s-${at}`;
    return `<div class="h-group" id="h-g-${esc(at)}">
      <button class="h-stop" ${act(id, () => go({ is: "both", stop }, id))} aria-label="${esc([stop.name, ...walking(stop.walk)].join(", "))}"><span>${esc(stop.name)} ${icon("chevron", 14, 2.5)}</span>${walk(stop.walk)}</button>
      ${stop.rows.map((row) => {
        const own = `h-r-${at}-${row.key}`;
        return `<button class="h-row" ${act(own, () => go({ is: "detail", stop, row }, own))} aria-label="${esc(describe(row))}">${badge(row)}<span class="h-copy"><span class="h-dest">${esc(row.sign)}</span><span class="h-sub">${esc(after(row))}</span></span>${when(row.times[0])}</button>`;
      }).join("")}</div>`;
  }

  function compareRow(stop: Named, row: Row): string {
    const id = `h-b-${row.key}`, way = ways.get(row.key), platform = trains.platform(row, stop);
    return `<button class="h-compare" ${act(id, () => go({ is: "detail", stop, row }, id))} aria-label="${esc(describe(row, way) + (platform ? `, platform ${platform}` : ""))}">${badge(row)}<span class="h-dest">${esc(row.sign)}</span>${when(row.times[0])}${icon("chevron", 16, 2.5)}
      <span class="h-follow">${platform ? `Platform ${esc(platform)}` : way ? `${icon(way, 17, 2.35)}${bound(way)}` : ""}${guest ? "" : esc([platform || way ? " " : "", after(row)].filter(Boolean).join("· "))}</span></button>`;
  }

  const wordOf = (line: string): Word => wordFor(network, line);
  /** The cards under the rows of an open stop, by row. */
  function facts(stop: Named, of: readonly Row[]): (key: string) => string {
    const now = serverNow(), all = rowFacts(of, wordOf, changesAt(service, stop, network, buses, now), service, stop.name, now);
    return (key) => (all.get(key) ?? []).map(({ id, fact }) => card(fact, act(`h-f-${id}`, () => void pop(fact.title, wholeFact(fact, stop.name))))).join("");
  }

  const servicesAt = (stop: Named) => linesAt(stop, network, buses).map((line) => ({ line, mode: network.routes.find((r) => r.line === line)?.mode ?? "bus" }));
  /** In place of a stop's rows, when it may have some that the rider has switched off. */
  function withoutHidden(stop: Named): string | undefined {
    const here = servicesAt(stop), some = here.some(services.shows);
    if (here.every(services.shows)) return;
    return `<div class="h-empty">${some ? "Nothing leaves here with the services that are switched on." : "The services here are hidden."}<button ${act("h-show", () => showServices(stop))}>${some ? "Show the others" : "Show them"}</button></div>`;
  }
  function showServices(stop: Named) {
    services.show(servicesAt(stop));
    filtered();
    update();
    focusOn("");
  }

  function rowsWithFacts(stop: Named): string {
    const under = facts(stop, rows);
    return rows.map((r) => compareRow(stop, r) + under(r.key)).join("") + under("");
  }

  function oneWay(stop: Named, row: Row): string {
    const [first, ...later] = row.times, way = ways.get(row.key);
    const exact = first && (first.scheduled ? "Scheduled" : `${tone(first) === "estimated" ? "About " : ""}${clockAndHalf(first.at)}`);
    // The agency's feed works, and this one isn't in it.
    const unpredicted = !guest && !checking && answered !== undefined && feedOf(row.line) !== "caltrain" && fresh.has(row.line) && (!first || first.scheduled);
    /** Opens the vehicle where the map has it, with its line and its stops, as on the older home. */
    const opens = (a: Arrival | undefined, look: string, id: string, html: string) => {
      const fix = a?.id ? fixes.find((f) => f.id === a.id) : undefined;
      return fix ? `<button class="${look}" ${act(id, () => {
        go({ is: "vehicle", id: fix.id, line: fix.line }, id);
        page.close(fix, BESIDE);
      })}>${html}${icon("chevron", 16, 2.5)}</button>` : `<div class="${look}">${html}</div>`;
    };
    return `${opens(first, "h-next", "h-next-v", `${badge(row)}<div class="h-copy"><h2 class="h-dest">${esc(row.sign)}</h2>${row.mode === "bart" ? `<span class="h-way">${trains.under(row)}</span>` : way ? `<span class="h-way">${icon(way, 17, 2.4)} ${bound(way)}</span>` : ""}</div>
      ${first ? `<div class="h-first">${when(first)}<span class="h-sub">${exact}</span></div>` : ""}`)}
      ${first || unpredicted || guest ? "" : `<p class="h-none">${checking ? "Checking live times…" : "No prediction available"}</p>`}
      ${unpredicted ? card({ kind: "neutral", title: `No prediction for this ${wordOf(row.line)}`, text: "Check the posted schedule before boarding.", source: `${row.mode === "bart" ? "BART" : "Muni"} · Checked ${ago(serverNow() - answered!)}` }) : ""}
      ${row.mode === "bart" && !guest ? trains.html(row, stop) : ""}${facts(stop, [row])(row.key)}
      ${later.map((a, i) => opens(a, "h-later", `h-later-${i}`, `<span>${clockAndHalf(a.at)}</span>${a.scheduled ? '<span class="h-sub">Scheduled</span>' : `<strong>${large(a).number} ${large(a).unit}</strong>`}`)).join("")}
      ${guest ? "" : row.mode === "bart" ? trains.next(row, stop) : feedOf(row.line) === "muni" ? `<button class="h-more" ${act("h-spacing", () => go({ is: "spacing", stop, line: row.line }, "h-spacing"))}>${icon("signal")}<span>Service spacing</span>${icon("chevron", 16, 2.5)}</button>` : ""}`;
  }

  function noticeButton(): string {
    const now = notices(), count = countOf(now), clear = now.known && !count;
    return `<button class="h-notice" ${act("h-notice", () => openService())}>${icon(clear ? "check" : "info", 21)}<span>Service &amp; accessibility${view.is === "home" && clear ? "" : `<span class="h-sub">${summaryText(now)}</span>`}</span>${icon("chevron", 17)}</button>`;
  }
  /** What leaves near the rider, and the lines there that have nothing coming but have a notice. */
  const nearbyLines = () => stops.flatMap((s) => [...s.rows, ...changesAt(service, s, network, buses, serverNow())].map((x) => x.line));
  /** The lines that the notices are for. At a stop, a line that has nothing coming can have one too. */
  function shownLines(): string[] {
    const lines = view.is === "vehicle" ? [view.line] : view.is === "station" ? linesOf(view.stop, city, network, fixes).map((r) => r.line)
      : guest && !("stop" in view) ? network.routes.map((r) => r.line)
      : [...shownRows().map((r) => r.line), ...atHome() ? nearbyLines()
        : view.is === "both" && !view.only ? linesAt(view.stop, network, buses) : []];
    return [...new Set(lines)];
  }
  const places = (): Named[] => atHome() ? (guest ? near : stops) : isPlan(view) ? plans.stops() : "stop" in view && view.stop ? [view.stop] : [];
  const notices = (): Summary => summaryAt(page, places(), new Set(shownLines()));
  function openService(origin = "h-notice") {
    const at = places(), [stop] = at, many = atHome() || isPlan(view);
    go({ is: "service", lines: shownLines(), nearby: many ? at : [], ...(!many && stop && { stop }) }, origin);
  }

  function others(open: Named): string {
    const list = stops.filter((s) => s.name !== open.name || Math.hypot(s.x - open.x, s.y - open.y) > 20);
    if (!list.length) return "";
    return `<aside class="h-others"><h2>Other nearby stops</h2>${list.map((stop) => {
      const id = `h-o-${byName(stop)}`, [first] = stop.rows, lines = [...new Set(stop.rows.map((r) => r.line))];
      return `<button class="h-other" ${act(id, () => go({ is: "both", stop }, id))} aria-label="${esc([stop.name, ...walking(stop.walk), ...lines].join(", "))}">${badge(first!)}<span>${esc(stop.name)}</span><span class="h-tail">${walk(stop.walk)}${icon("chevron", 16, 2.4)}</span></button>`;
    }).join("")}</aside>`;
  }

  function nothing(): string {
    if ((whereabouts === "finding" && !looking) || ((gathering || waiting || checking) && (!whereabouts || looking))) return `<p class="h-empty h-finding">Finding what’s leaving ${looking ? "there" : "near you"}…</p>`;
    const words = { ask: "See what’s leaving near you.", off: "Location is off. Move the map to see what’s leaving there.",
      outside: "You’re outside San Francisco. Move the map to look around.", unknown: "Your location isn’t available. Move the map to see what’s leaving there." };
    const stations = `<div class="h-stations">${everyStation(page).map((s) => stopRow(page, s, "h-a")).join("")}</div>`;
    if (whereabouts && whereabouts !== "finding" && !looking) return `<div class="h-empty">${words[whereabouts]}${whereabouts === "ask" || whereabouts === "unknown" ? `<button ${act("h-use", () => go({ is: "permit" }, "h-use"))}>Use my location</button>` : ""}</div>${stations}`;
    return `<p class="h-empty">${fresh.status([]).is === "old" ? "Live departures are unavailable right now. Search for a stop to see its timetable." : services.hidden.size ? "Nothing leaves near here with the services that are switched on." : "Nothing leaves near here right now."}</p>${stations}`;
  }

  // ---------- the free map, and where the rider is ----------
  const noticeRow = () => {
    const count = countOf(notices());
    return choice(act("h-notice", () => openService()), "info", "Service & accessibility", count ? summaryText(notices()) : "");
  };
  const offerButton = () => guest ? main(act("h-offer", () => offer()), "See live departures") : "";
  /** The same stop is open afterwards, with its times or without. */
  function offer(origin = "h-offer") {
    history.replaceState(saved(stepNow("")), "");
    const at = view;
    // The browser's Back closes it along with the page under it.
    openOffer({ onPass: renewed, onDismiss: () => { if (view === at) focusOn(origin); } });
  }
  function renewed() {
    leaveOpen();
    location.reload();
  }
  function leaveOpen() {
    history.replaceState(saved(stepNow("")), "");
    // The account opens its own pages again, over the one that they were opened from.
    const all = [...steps, stepNow("")];
    let at = all.length - 1;
    while (all[at]?.view.is === "account") at--;
    const now: Saved = at < 0 ? { forgotten } : { forgotten, home: { now: all[at]!, steps: all.slice(0, at) } };
    try {
      sessionStorage.setItem(LEFT_KEY, JSON.stringify(now));
    } catch { /* The history has it too, for as long as the page isn't a new one. */ }
  }

  addEventListener("pageshow", ({ persisted }) => {
    // Back without having signed in or paid. What was left is this page.
    if (persisted) sessionStorage.removeItem(LEFT_KEY);
  });

  /** The nearest stops with a line that runs now. */
  const closeTo = (at: Point, limit?: number) => finder?.around(at, (s) => linesOf(s, city, network, fixes).map((r) => r.line), limit) ?? [];

  function openStop(stop: Named, origin: string) {
    go({ is: guest && isStation(groupsOf(linesOf(stop, city, network, fixes))) ? "station" : "both", stop }, origin);
  }
  /** Where the rider is, on the map. */
  const around = (): Scene => {
    const [nearest] = guest ? near : looking ? [] : stops;
    return { ...NOTHING, ...(me ? { me: { at: me, label: nearest ? `${nearest.name}, both directions` : "You are here" } } : {}) };
  };
  /** The last try for the rider's place didn't work either, and there was no stop near the chosen point. */
  let triedAgain = false, far = false;
  function usePoint() {
    const { x, y } = map.camera.spot;
    far = !closeTo({ x, y }, 1).length;
    if (far) return update();
    if (watching !== undefined) navigator.geolocation.clearWatch(watching);
    me = city.placeAt({ x, y });
    byHand = true;
    spot = undefined;
    arrive();
  }
  /** Where the rider is has just become known, by their own doing. */
  function arrive() {
    whereabouts = undefined;
    if (arriving !== undefined) return;
    // The pages that led here aren't worth going back to, so the home takes the place of the first.
    const led = (v: View | undefined) => !!v && ["permit", "nowhere", "manual", "search"].includes(v.is);
    let first = steps.length;
    if (led(view)) while (led(steps[first - 1]?.view)) first--;
    if (steps[first - 1]?.view.is === "home") first--;
    if (first < steps.length) {
      arriving = first;
      return history.go(first - steps.length);
    }
    swap({ is: "home" });
    if (me) map.camera.near(me);
    if (settle()) update();
    map.queue();
    focusOn("");
    replan();
  }
  /** On the way back to a page, by how many are before it. */
  let arriving: number | undefined;
  /** Puts another page in place of the open one. */
  function swap(next: View) {
    open(kept(next));
    history.replaceState(saved(stepNow("")), "");
    focusOn("");
  }

  /** The title of everything but the home, with the way out of it. */
  function head(title: string, under: string, closes = false): string {
    const last = steps.at(-1)?.view.is, close = closes || (view.is !== "detail" && (last === "home" || !last));
    const leave = `<button class="h-round" ${act("h-back", back)} aria-label="${closes ? "Close" : close ? view.is === "both" ? "Close stop" : "Close" : last === "home" || !last ? "Back to nearby stops" : "Back"}">${icon(close ? "close" : "back")}</button>`;
    return `<header class="h-head">${close ? "" : leave}<div class="h-title"><h1 tabindex="-1">${esc(title)}</h1>${under}</div>${close ? leave : ""}</header>`;
  }
  const atStop = (stop: Named, body: string) => `<div class="h-stopped"><div class="h-main">${head(stop.name, guest ? `<span class="h-fresh">${esc(stopNote(shownRows(), buses))}</span>` : status())}${lost() ? `<p class="h-lost">Live times unavailable${shownRows().some((r) => r.times.length) ? " · Schedule only" : ""}</p>` : ""}
        ${body}
        ${offerButton()}
        ${noticeButton()}</div>${others(stop)}</div>`;
  const sceneAt = (stop: Named, list: Row[], open?: Row) => ({
    routes: routesFor(list, network, buses), oneWay: !!open,
    pin: { at: stop, way: open ? ways.get(open.key) ?? "both" : "both", label: `${stop.name}, both directions` } as const,
    next: guest ? [] : list.flatMap((r) => r.times.find((t) => t.id)?.id ?? []),
    vehicles: list.flatMap((r) => guest ? coming(stop, r, fixes, city, network, buses, serverNow()) : r.times.flatMap((t) => t.id || [])),
  });

  const page: Page = {
    go, back, act, head, pop, live, store, city, network, update: () => update(), now: serverNow, swap, openStop, around, noticeRow, offerButton, focus: focusOn,
    close(at, zoom) {
      map.camera.close(at, zoom);
      map.queue();
    },
    retry: () => polls[0]!.start(),
    plan: (origin, to) => plans.plan(origin, to),
    ride: (vehicle, to, origin) => plans.ride(vehicle, to, origin),
    find(at) {
      map.free();
      map.camera.find(at);
      map.queue();
    },
    get guest() { return guest; },
    get finder() { return finder; },
    get near() { return guest ? near : own().map((s) => ({ ...s, lines: [...new Set(s.rows.map((r) => r.line))] })); },
    get middle() { return map.camera.spot; },
    linesAt: linesHere,
    withoutHidden,
    list(stop) {
      // The line that this was opened from stays.
      const from = steps.at(-1)?.view;
      listRows(stop, from?.is === "detail" ? [from.row] : []);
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
  const trains = new TrainDetails(page, (row) => badgeOf(row.line, row.mode).bg);
  /** The search with the bus lines in it, which starts its thread. */
  async function searching() {
    await busesIn;
    if (!sent) search.setBuses(buses as Parameters<typeof search.setBuses>[0]);
    sent = true;
    return search;
  }
  const answers = () => answered !== undefined && serverNow() - answered < PATIENCE;
  const picking = picksTimes();
  ridersClock(picking);
  const plans = planning({
    chosen: (places) => keepRecent(store, places),
    city, network, act, now: serverNow, go, back, pop, update: () => update(), remember, notices: noticeButton, status,
    search: searching,
    vehicles: everything, stale: () => stale, off: () => calledOff(service, network, serverNow()), answers, me: () => me, view: () => view, before: () => steps.at(-1)?.view.is,
    lost: () => whereabouts && whereabouts !== "finding" ? { ask: "Allow your location, or type where you are.", off: "Location is off. Type where you are.",
      outside: "You’re outside San Francisco. Type a place in the city.", unknown: "Your location isn’t available. Type where you are." }[whereabouts] : undefined,
    locate: () => watch(),
    timed: picking,
    hooks: { start: ride.start, save: (ask, trip, origin) => commutes.save(ask, trip, origin), saved: (origin) => commutes.all(origin) },
  });
  const commutes = new Commutes({
    city, search: searching, store, now: serverNow, act, locate: watch, retry: () => polls[0]!.start(), pop, render,
    feed: () => ({ vehicles: everything(), ...(stale && { stale }), down: !answers() }),
    here: () => me ? { place: me, spot } : whereabouts ?? "finding",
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
    if (!guest && view.is === "home" && !ride.active && !waiting && !checking && !document.hidden) void commutes.refresh();
  }
  const access = new Access(app, page, {
    store, home, leaving: leaveOpen, calm: () => calm.matches, update: () => { if (view.is === "account") render(); },
    credits: () => showCredits(), layers: () => showLayers(), notices: () => openService("h-a-notices"),
  });
  setAccess(access);
  map.still = () => access.still;
  /** The whole city, and the nearest stop. */
  const wholeCity = {
    scene: around,
    pressPin() {
      // Their own stops, and not those of the place that the map is on.
      if (looking && me) return toRider(me);
      const [nearest] = guest ? near : stops;
      if (nearest) openStop(nearest, "h-pin");
    },
  };
  const screens: Screens = {
    home: {
      html() {
        const title = guest ? "Explore San Francisco" : looking ? `Near ${looking.name}` : "Nearby stops", late = behindNote(stale ?? { muni: false, bart: false }, services.hidden);
        const under = !guest ? status() : `<span class="h-fresh">${answered !== undefined && serverNow() - answered < PATIENCE ? "Choose a stop or tap a vehicle to follow." : "Vehicle positions aren’t available right now."}</span>`;
        const top = `<header class="h-head${looking ? " h-away" : ""}"><h1 tabindex="-1"><button class="h-narrow" ${act("h-size", resize)} aria-expanded="${expanded}">${esc(title)}</button><span class="h-wide">${esc(title)}</span></h1>${under}</header>${late && `<p class="h-copyline" role="status">${late}.</p>`}`;
        return guest ? sheetOf(top + exploreList(page)) : `${ride.homeRow() || commutes.home(checking || waiting)}${top}${stops.length ? `<div class="h-groups">${stops.map(homeRows).join("")}</div>` : nothing()}`;
      },
      foot: () => guest ? "" : noticeButton(),
      ...wholeCity,
    },
    account: { html: (v) => access.html(v.page), ...wholeCity },
    both: {
      refresh: ({ stop, only }) => listRows(stop, [], only),
      html: ({ stop }) => atStop(stop, rowsWithFacts(stop) || ((checking || (guest && !finder) ? undefined : withoutHidden(stop))
        ?? `<p class="h-none">${checking ? "Checking live times…" : guest && !finder ? "The lines are still loading." : guest ? "No lines are running here right now." : "Nothing leaves here right now."}</p>`)),
      asks: [trains.ask],
      scene: ({ stop }) => sceneAt(stop, rows),
      kept: ({ is, stop, only }) => ({ is, stop: keptStop(stop), ...(only && { only }) }),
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
    ...placeScreens(page, {
      get is() { return whereabouts; },
      get tried() { return triedAgain; },
      get far() { return far; },
      watch,
      choose: usePoint,
    }),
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
    sheet.dataset.view = guest && view.is === "home" ? "explore" : view.is;
    sheet.toggleAttribute("data-expanded", view.is === "home" && expanded);
    sheet.toggleAttribute("data-small", small);
    put(panel, screen().html(view));
    const named = (panel.querySelector("h1 .h-wide") ?? panel.querySelector("h1")!).textContent!;
    put(strip, `<span>${esc(named)}</span>${icon("chevron", 18, 2.4)}`);
    strip.setAttribute("aria-label", `Show the list: ${named}`);
    plans.filled();
    put(foot, `${screen().foot?.(view) ?? ""}<div class="h-credits"><span>${link(CORNER_CREDIT)} · ${link(CORNER_OSM)}</span><button ${act("h-credits", showCredits)}>Credits</button></div>`);
  }
  /** What the map shows with the view that is open. */
  function picture() {
    map.scene = screen().scene(view);
    map.camera.free = !!map.scene.choosing;
    // As on today's map, those before and behind an open vehicle on its line stay in sight.
    const { only } = map.scene;
    map.light(only?.line, fleet.select(only?.id ? fleet.get(only.id)?.fix : undefined, serverNow()));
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
    picture();
    if (framing) map.frame();
    framing = false;
    render();
    map.queue();
  }

  // ---------- going from view to view ----------
  const stepNow = (origin: string): Step => ({ view: kept(view), spot: map.camera.spot, scale: map.camera.scale, touches: map.touches, framed: map.framed, scroll: isStrip() ? scrolled : [panel.scrollTop, sheet.scrollTop], expanded, small, lifted, settled: me && !looking ? settled : undefined, origin });
  const saved = (now: Step): Saved => ({ forgotten, home: { now, steps } });
  function go(next: View, origin: string) {
    const now = stepNow(origin);
    // One that was pressed beside a strip is not to end up behind the list.
    const pressed = isStrip() && next.is === "vehicle" && map.sees(next.id) ? next.id : undefined;
    history.replaceState(saved(now), "");
    steps = [...steps, now];
    framing = next.is === "ride" || next.is === "trip";
    open(kept(next));
    map.frameStop();
    map.reveal();
    if (pressed && !map.sees(pressed)) map.show(pressed);
    if (next.is === "manual") map.camera.close(map.camera.spot, 2);
    focusOn(screen().focus ?? "");
    history.pushState(saved(stepNow("")), "");
  }
  function remember() { history.replaceState(saved(stepNow("")), ""); }
  function open(next: View, asStrip = next.is === "home" && homeSmall) {
    // What is opened at its usual height leaves the map as it was before the strip, but for a trip, which is framed.
    const still = asStrip || framing ? undefined : unlifted(), rises = isStrip() && !asStrip;
    view = next;
    small = asStrip;
    scrolled = [0, 0];
    lifted = undefined;
    triedAgain = far = false;
    plans.clear();
    access.entered(next.is === "account");
    keepOwn();
    panel.textContent = "";
    update(true);
    panel.scrollTop = sheet.scrollTop = 0;
    // What is to be in sight now is judged by what this list leaves of the map.
    if (rises) map.fit();
    if (!still) return;
    map.camera.put(still.from, still.scale);
    map.queue();
  }
  /** To a view that there is no way back from, as what was before it is over. */
  function leave(next: View) {
    history.replaceState(saved(stepNow("")), "");
    steps = [];
    framing = next.is === "ride";
    if (next.is === "home") opening();
    open(next);
    replan();
    focusOn("");
    history.pushState(saved(stepNow("")), "");
  }
  function restore({ now, steps: before }: NonNullable<Saved["home"]>) {
    if (dialog.open) dialog.close();
    access.dismiss();
    ({ expanded } = now);
    // What was kept can be from before the choice of a time was put away. Its editor stays among the steps, which
    // are as many as the browser's, and opens the home.
    if (!picking) {
      now = { ...now, view: untimed(now.view) };
      before = before.map((s) => ({ ...s, view: untimed(s.view) }));
    }
    steps = before;
    // Another version of the page may have left a view that this one doesn't have.
    // A trip under way goes by live times, so the free map has none.
    const gone = !Object.hasOwn(screens, now.view.is) || (!picking && now.view.is === "when") || (guest && Object.hasOwn(TIMED, now.view.is)), last: View = gone ? { is: "home" } : now.view;
    if (gone) steps = [];
    // A station lists lines without times, which is only for the free map.
    if (now.view.is === "home") homeSmall = !!now.small;
    open(last.is === "station" && !guest ? { is: "both", stop: last.stop } : last, gone ? undefined : !!now.small);
    // This view may leave the map another size. One that the rider moved since stays as they have it.
    map.fit();
    // The view that is gone may have left the map close to it.
    if (gone) opening();
    else if (now.touches === map.touches) {
      map.camera.put(now.spot, now.scale);
      // A trip that the page framed is framed again, as the map may have another size.
      if (now.framed) map.frame();
      map.reveal();
      comeNear();
    }
    [panel.scrollTop, sheet.scrollTop] = scrolled = now.scroll;
    if (!gone) lifted = now.lifted;
    settledBefore = now.settled;
    if (settledBefore) settled = settledBefore;
    // Until the rider is found there is no telling whether the map is where they are.
    if (view.is === "home" && map.touches) whereabouts === "finding" ? unsure = true : rest();
    replan();
  }
  function back() {
    if (steps.length) return history.back();
    if (view.is === "home") return;
    open({ is: "home" });
    // Nothing says where the map was before.
    if (!map.touches) opening();
    focusOn("");
  }
  /** To the home that this was opened from, however many pages ago. */
  function home() {
    const at = steps.map((s) => s.view.is).lastIndexOf("home");
    if (at >= 0) return history.go(at - steps.length);
    steps = [];
    open({ is: "home" });
    // Nothing says where the map was before.
    if (!map.touches) opening();
    focusOn("");
    history.replaceState(saved(stepNow("")), "");
  }
  /** To what was pressed, or else the title. */
  function focusOn(id: string) {
    const origin = id ? document.getElementById(id) : null;
    const to = origin?.offsetWidth ? origin : isStrip() ? strip : panel.querySelector("h1")!;
    to.focus({ preventScroll: true });
    if (!panel.contains(to)) return;
    const at = to.getBoundingClientRect(), box = panel.getBoundingClientRect();
    if (at.bottom > box.bottom || at.top < box.top) to.scrollIntoView({ block: "nearest" });
  }
  history.scrollRestoration = "manual";
  addEventListener("popstate", ({ state }: { state: Saved | null }) => {
    if (arriving !== undefined) {
      steps = steps.slice(0, arriving);
      view = { is: "home" };
      arriving = undefined;
      return arrive();
    }
    if (state?.forgotten !== forgotten || !state.home) return;
    restore(state.home);
    focusOn(state.home.now.origin);
    plans.returned();
    void plans.refresh();
    // Going forward and back again finds it like this.
    history.replaceState(saved(stepNow(state.home.now.origin)), "");
  });
  function resize() {
    expanded = !expanded;
    render();
  }
  const overMap = () => getComputedStyle(sheet).getPropertyValue("--layout").trim() !== "rail";
  const isStrip = () => small && overMap();
  /** Where the map was before the strip, if nobody moved it since. */
  function unlifted() {
    const { x, y, zoom } = map.camera.spot;
    return lifted && Math.hypot(lifted.to.x - x, lifted.to.y - y) < 0.01 && Math.abs(lifted.to.zoom - zoom) < 0.0001 ? lifted : undefined;
  }
  /** Makes the list a strip, or brings it back. The map stays where it is, but for what camera.hold() says, and so does what the list is about. */
  function shrink(to: boolean) {
    if (to === small) return;
    if (to) scrolled = [panel.scrollTop, sheet.scrollTop];
    small = to;
    if (view.is === "home") homeSmall = to;
    const { camera } = map, { spot: was, scale } = camera;
    const still = to ? undefined : unlifted();
    render();
    // A point that is being chosen is the middle, which stays the middle. So does that of a map that the rider moved, as the list comes up over the rest.
    map.fit(to && !map.scene.choosing);
    if (still) camera.put(still.from, still.scale);
    lifted = to ? { from: was, scale, to: camera.spot } : undefined;
    if (settled && view.is === "home") settled = { x: settled.x + camera.spot.x - was.x, y: settled.y + camera.spot.y - was.y };
    map.queue();
    if (!to) [panel.scrollTop, sheet.scrollTop] = scrolled;
    remember();
  }
  /** What is open as a strip comes back up when it is asked for again. */
  const orRaise = (is: View["is"], ask: () => void) => {
    if (view.is !== is || !isStrip()) return ask();
    shrink(false);
    focusOn("");
  };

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

  const showSearch = () => {
    if (view.is !== "search") go({ is: "search", query: "" }, "h-find");
    else {
      shrink(false);
      focusOn("h-query");
    }
  };
  function showCredits() {
    pop("Map credits", "");
    dialog.querySelector(":scope > div")!.append(...creditList(true));
  }
  function showLayers() {
    pop("Map menu", `<button type="button" data-plan>${icon("route", 21)}Plan a trip</button><button type="button" data-commutes>${icon("save", 21)}Saved commutes</button>${settings(services.hidden, light.mode, guest)}
      <label class="h-switch"><span>Place names</span><input type="checkbox" role="switch" id="h-names"${map.names ? " checked" : ""}></label>${keyRow}<button type="button" data-map="in">Zoom in</button><button type="button" data-map="out">Zoom out</button><button type="button" data-map="all">Whole city</button>${overMap() ? `<button type="button" data-list>${small ? "Show the list" : "Show more of the map"}</button>` : ""}`);
    wire(dialog, services, light, () => {
      filtered();
      update();
    });
    dialog.querySelector<HTMLInputElement>("#h-names")!.onchange = ({ target }) => {
      map.names = (target as HTMLInputElement).checked;
      map.queue();
    };
    dialog.querySelector<HTMLElement>("[data-plan]")!.onclick = () => {
      dialog.close();
      if (guest) offer("h-layers");
      else orRaise("plan", () => plans.plan("h-layers"));
    };
    dialog.querySelector<HTMLElement>("[data-commutes]")!.onclick = () => {
      dialog.close();
      if (guest) offer("h-layers");
      else orRaise("commutes", () => { if (view.is !== "commutes") commutes.all("h-layers"); });
    };
    const list = dialog.querySelector<HTMLElement>("[data-list]");
    if (list) list.onclick = () => {
      dialog.close();
      shrink(!small);
    };
    for (const b of dialog.querySelectorAll<HTMLElement>("[data-map]")) b.onclick = () => b.dataset.map === "all" ? whole() : zoom(b.dataset.map === "in" ? STEP : 1 / STEP);
  }
  function pressVehicle(id: string) {
    if (screen().pressVehicle?.(view, id, `h-v-${id}`)) return;
    const fix = fixes.find((f) => f.id === id);
    if (fix && !(view.is === "vehicle" && view.id === id)) go({ is: "vehicle", id, line: fix.line }, `h-v-${id}`);
  }
  /** A link to a trip on Market Street, which names its places as that map does. */
  async function openLink() {
    const address = new URL(location.href), ids = ["from", "to"].map((key) => address.searchParams.get(key));
    if (!ids.some(Boolean)) return;
    for (const key of ["from", "to"]) address.searchParams.delete(key);
    history.replaceState(history.state, "", address);
    // Left by someone who has signed out since.
    if (linked !== forgotten || guest) return;
    const { places } = await (await import("../data/sources")).liveStatic("/api/static");
    const [from, to] = ids.map((id) => {
      const place = places.find((p) => p.id === id), at = place && city.locate(place.lat, place.lon);
      return at ? { ...at, name: place.name, detail: "Station" } : undefined;
    });
    if (view.is !== "home" || steps.length) return;
    if (from && to) plans.use({ from, to }, "");
    else if (to) plans.plan("", to);
    else if (from) go({ is: "plan", ask: { from } }, "");
  }
  function pressStop({ name, x, y }: Named) {
    const open = "stop" in view && view.stop;
    if (!open || byName(open) !== byName({ name, x, y })) page.openStop({ name, x, y }, "");
  }
  const zoom = (by: number) => {
    map.free();
    map.camera.zoomBy(by);
    map.queue();
    // A button alone doesn't take the list away from the rider.
    if (looking) rest();
    else settled = map.camera.spot;
  };
  /** The rider looks somewhere else without dragging, which ends following a vehicle too. */
  const lookTo = (move: () => void) => {
    map.free();
    move();
    map.queue();
    rest();
    if (!screen().dragged?.(view)) return;
    // The button that stopped it is gone, and the one in its place gets the focus.
    const held = document.activeElement?.id === "h-stop-follow";
    update(false);
    if (held) focusOn("h-follow");
  };
  /** Near the rider, or as today's map opens. The free map, which is for looking around, opens on the whole city. */
  const opening = () => {
    if (me) map.camera.near(me);
    else if (guest) map.camera.reset();
    else map.camera.open(innerWidth, innerHeight);
    settle();
    map.queue();
  };
  /** The rider's place is known for the first time. A map that they moved stays. */
  let cameNear = false;
  const comeNear = () => {
    if (cameNear || guest || !me || view.is !== "home" || map.touches) return;
    cameNear = true;
    opening();
  };
  /** The list is the rider's again, wherever the map is now. */
  function settle() {
    clearTimeout(resting);
    settled = map.camera.spot;
    const was = looking;
    looking = undefined;
    if (was && checking) stops = mine;
    return !!was;
  }
  /** The rider moved the map at home. Once it rests somewhere else, the list is about that, as on the older home. */
  function rest() {
    clearTimeout(resting);
    if (guest) return;
    if (whereabouts === "finding") unsure = true;
    resting = window.setTimeout(() => {
      if (view.is !== "home") return;
      const at = map.camera.spot, away = (p: Point) => Math.hypot(p.x - at.x, p.y - at.y), all = at.zoom <= 1;
      if (settled && away(settled) < MOVED && !(all && looking)) return;
      settled = at;
      // The whole city has nobody in its middle.
      const next = me && (all || away(me) <= Math.max(AT_RIDER, AT_RIDER_PX / map.camera.scale)) ? undefined : city.placeAt(at);
      if (!next && !looking) return;
      looking = next;
      // What is listed without the feed is of the other place.
      if (checking) stops = [];
      update();
    }, REST_MS);
  }
  /** The rider's place has become known, or won't. A map that they moved before is judged by that. */
  function judge() {
    if (!unsure) return;
    unsure = false;
    settled = settledBefore;
    rest();
  }
  function toRider(at: Point) {
    lookTo(() => map.camera.near(at));
    if (settle()) update();
  }
  const whole = () => lookTo(() => map.camera.reset());

  const fixed: Record<string, () => void> = {
    "h-strip": () => {
      shrink(false);
      // The list is where it was, also where that is further down than the title.
      panel.querySelector("h1")!.focus({ preventScroll: true });
    },
    "h-find": showSearch, "h-account": () => orRaise("account", openAccount), "h-layers": showLayers, "h-in": () => zoom(STEP), "h-out": () => zoom(1 / STEP), "h-pin": () => screen().pressPin?.(view),
    "h-locate": () => {
      if (map.scene.journey) {
        map.frame();
        if (!me || byHand) watch();
        return;
      }
      // Planning goes on, with the rider's own place in it once it is known.
      if (Object.hasOwn(TIMED, view.is) && (!me || byHand)) return watch();
      // From a place chosen by hand it leads to the real one.
      if (!me || byHand) return view.is === "permit" ? undefined : go({ is: "permit" }, "h-locate");
      toRider(me);
    },
  };
  app.addEventListener("click", (e) => {
    const id = (e.target as Element).closest("button")?.id ?? "";
    if (id.startsWith("h-v-")) pressVehicle(id.slice("h-v-".length));
    else (presses.get(id) ?? fixed[id])?.();
  });
  app.addEventListener("input", ({ target }) => {
    if (view.is !== "search" || (target as Element).id !== "h-query") return;
    view.query = (target as HTMLInputElement).value;
    render();
  });
  panel.addEventListener("input", ({ target }) => view.is === "commute" ? commutes.typed(target as HTMLInputElement) : plans.typing(target as HTMLInputElement));
  panel.addEventListener("focusin", (e) => { if (e.target instanceof HTMLInputElement) plans.focused(e.target); });
  panel.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing || !(e.target instanceof HTMLInputElement)) return;
    if (isPlan(view)) plans.enter();
    else if (view.is === "commute") commutes.keep();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.target as Element).id === "h-query" && view.is === "search" && view.query.trim()) panel.querySelector<HTMLElement>("[data-found]")?.click();
    if (document.querySelector("dialog[open]") || e.defaultPrevented) return;
    if (e.key === "Escape") {
      if (!steps.length) return;
      e.preventDefault();
      return back();
    }
    // As on today's map. A list that scrolls keeps the two that move it.
    const scrolls = /^Arrow(Up|Down)$/.test(e.key) && panel.contains(document.activeElement) && [panel, sheet].some((p) => p.scrollHeight > p.clientHeight + 1 && getComputedStyle(p).overflowY !== "visible");
    if (keysBelongElsewhere(e) || scrolls) return;
    const by = ({ ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] } as Record<string, [number, number]>)[e.key];
    if (by) lookTo(() => map.camera.pan(...by));
    else if (e.key === "+" || e.key === "=") zoom(STEP);
    else if (e.key === "-" || e.key === "_") zoom(1 / STEP);
    else return;
    e.preventDefault();
  });
  // Pulling the list up or down, on a screen that has it over the map: by its top, or with a finger anywhere while it can't scroll up.
  let pulledFrom: { x: number; y: number; far: number } | undefined, pulledAt = -Infinity;
  sheet.addEventListener("pointerdown", (e) => {
    pulledAt = -Infinity;
    pulledFrom = undefined;
    const on = e.target as Element;
    if (!e.isPrimary || !overMap()) return;
    const top = on.closest(".h-head, .h-strip") || e.clientY - sheet.getBoundingClientRect().top < 15;
    if (top) pulledFrom = { x: e.clientX, y: e.clientY, far: 35 };
    else if (e.pointerType !== "mouse" && !panel.scrollTop && !sheet.scrollTop && panel.contains(on) && !on.closest("input, select")) pulledFrom = { x: e.clientX, y: e.clientY, far: 60 };
  });
  // The browser would take a finger that goes down for scrolling, or for loading the page again.
  sheet.addEventListener("touchmove", (e) => {
    const [finger] = e.touches;
    if (!pulledFrom || !finger || e.touches.length > 1 || !e.cancelable) return;
    const by = finger.clientY - pulledFrom.y;
    if ((pulledFrom.far === 35 ? Math.abs(by) : by) > Math.abs(finger.clientX - pulledFrom.x)) e.preventDefault();
  }, { passive: false });
  addEventListener("pointercancel", () => { pulledFrom = undefined; });
  addEventListener("pointerup", (e) => {
    const from = pulledFrom;
    pulledFrom = undefined;
    if (!from) return;
    const by = e.clientY - from.y;
    if (Math.abs(by) < from.far || Math.abs(by) < Math.abs(e.clientX - from.x)) return;
    // Only its top pulls it up. The list itself scrolls.
    if (by < 0 && from.far > 35) return;
    pulledAt = e.timeStamp;
    const tall = view.is === "home" && expanded;
    if (by > 0) tall ? resize() : shrink(true);
    else if (small) shrink(false);
    else if (view.is === "home" && !tall) resize();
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
    if (!me || view.is !== "home") found("finding");
    watching = navigator.geolocation.watchPosition(({ coords }) => {
      const place = city.locate(coords.latitude, coords.longitude), first = !me || byHand;
      me = place ?? undefined;
      byHand = false;
      spot = place ? { lat: coords.latitude, lon: coords.longitude } : undefined;
      if (!place) return found("outside");
      if (view.is === "permit" || view.is === "nowhere") return arrive();
      whereabouts = undefined;
      comeNear();
      if (first) {
        plans.placed();
        judge();
      }
      // Every fix moves the dot. The list waits for a few steps.
      if (!listedAt || Math.hypot(place.x - listedAt.x, place.y - listedAt.y) > MOVED) {
        update();
        return replan();
      }
      picture();
      map.queue();
    }, ({ code }) => {
      // A fix that is late says nothing about the last one.
      if (code !== 1 && me && !byHand) return;
      // A place that the rider chose stays theirs.
      if (!byHand) me = spot = undefined;
      found(code === 1 ? "off" : "unknown");
    }, { enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 });
  }
  function found(now: typeof whereabouts) {
    whereabouts = now;
    if (now && now !== "ask" && now !== "finding") {
      const tried = view.is === "nowhere";
      if (view.is === "permit" || (view.is === "nowhere" && view.why !== now)) swap({ is: "nowhere", why: now });
      triedAgain = tried;
    }
    update();
    replan();
    if (now !== "finding") {
      plans.placed();
      judge();
    }
  }

  // ---------- keeping up ----------
  const followed = () => {
    if (guest) return;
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
      service = guest ? withoutTimes(answer) : answer;
      clock.sync(answer.generatedAt);
      if (!guest) ride.heard();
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
    // They may have subscribed in another tab, or on their iPhone.
    if (isClosed()) void wouldOpen().then((now) => { if (now === "yes") renewed(); }, () => {});
  });
  setInterval(() => {
    if (document.hidden) return;
    if (++seconds % 5 === 0) update();
    else map.tick();
  }, 1000);

  let before = history.state as Saved | null, returned = false;
  // Back from signing in or paying, which makes a new entry in the history.
  try {
    if ((outcome.signin || outcome.subscribe) && !before?.home) {
      before = JSON.parse(sessionStorage.getItem(LEFT_KEY) ?? "null") as Saved | null;
      returned = true;
    }
    sessionStorage.removeItem(LEFT_KEY);
  } catch { /* Then it starts at home. */ }
  if (before?.forgotten === forgotten && before.home) {
    map.touches = before.home.now.touches;
    restore(before.home);
    // Back would lead to the sign-in or the payment, so the pages before this one are put in again. Their address
    // doesn't say how that went: it has been heard, and a reload there would hear it again.
    if (returned) {
      const url = new URL(location.href);
      for (const said of ["signin", "subscribe"]) url.searchParams.delete(said);
      steps.forEach((step, i) => {
        const state: Saved = { forgotten, home: { now: step, steps: steps.slice(0, i) } };
        if (i) history.pushState(state, "", url);
        else history.replaceState(state, "", url);
      });
      if (steps.length) history.pushState(saved(stepNow("")), "", url);
      else history.replaceState(saved(stepNow("")), "", url);
    }
  } else {
    opening();
    update();
    history.replaceState(saved(stepNow("")), "");
  }
  void openLink();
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
  const planned = guest ? undefined : again(() => import("@tms/shared/data/city-timetable.json"));
  const data = await again(() => getJson<BusNetwork>("sf/bus.json"));
  buses = data.routes;
  fleet.addRoutes(data);
  map.setBuses(data);
  city.setBuses(buses as Parameters<CityPlanner["setBuses"]>[0]);
  finder = new Finder(allStops(network, buses), new Map([...network.routes, ...buses.filter((b) => !b.line.includes(":"))].map(({ line }) => [line, lineName(line, buses)])));
  waiting = false;
  hasBuses();
  void plans.refresh();
  replan();
  seen();
  // The free map has no times, so it needs no timetable.
  if (guest) return;
  const { default: timetable } = (await planned)!;
  city.setTimetable(timetable as unknown as Parameters<CityPlanner["setTimetable"]>[0]);
  ready = true;
  gathering = false;
  followed();
  update();
}

