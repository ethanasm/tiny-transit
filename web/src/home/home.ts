// The home: what leaves near the rider, both ways from a stop, and one way from it, beside one map. Without a
// subscription it is the free map, with lines, stops and vehicles but no times.
// Only /?home=new has it until it is finished. /?home=free shows a subscriber the free map.
import type { Arrival, Place, Point } from "@tms/shared/city-planner";
import { ClosedError, isClosed, liveFetch, whenClosed, wouldOpen } from "../data/access";
import { type CityPlanner, cityPlanner } from "../data/city";
import { clock, serverNow } from "../data/clock";
import type { BusNetwork, BusRoute, Fix, Network } from "../map/sf";
import { CityFleet, POLL_MS } from "../map/sf-fleet";
import { endsAt } from "../ui/city-board";
import { creditList, CORNER_CREDIT, CORNER_OSM } from "../ui/credits";
import { shortSign } from "../ui/departures";
import { badgeShape } from "../ui/format";
import { type Outcome, leaveWhenForgotten, offerAccount, openSession } from "../ui/session";
import type { Spot } from "./camera";
import { Finder, type Stop, allStops } from "./finder";
import { type Group, ahead, choice, coming, groupsOf, isRecent, isStation, lineName, linesAt, linesNote, main, modeName, nearestOf, say, soft, stopNote, vehicleWay } from "./explore";
import { esc, icon, put } from "./html";
import { HomeMap, NOTHING, badgeOf, titleOf } from "./map";
import { openAccount, openOffer } from "./offer";
import { busCalls, railHeading, routesFor } from "./routes";
import { type Service, type Summary, countOf, summary, summaryText } from "./service";
import { Fresh, PATIENCE, type ListedStop, type Row, type Way, clockAndHalf, heading, large, listStops, note, routeDirection, rowsFor, spoken, tone, wayFor } from "./times";
import "./home.css";

const SERVICE_MS = 60_000;
/** Away for longer, the rider is somewhere else: the whole city shows again. */
const LONG_AWAY = 10 * 60_000;
/** How far in the map comes to a place and to a vehicle. */
const NEAR = 2.1, BESIDE = 1.85;
/** What the free map had open when the rider went to sign in or pay, which may come back as a new page. */
const LEFT_KEY = "tt-home-left";
/** Map units that the rider moves before the list is worked out again. */
const MOVED = 1;

type Named = Point & { name: string };
type RowId = Pick<Row, "key" | "line" | "mode" | "sign" | "direction">;
type View = { is: "home" } | { is: "both"; stop: Named; only?: string } | { is: "detail"; stop: Named; row: RowId }
  | { is: "station"; stop: Named } | { is: "search"; query: string }
  /** Without an `id` it is the line's nearest one, once there is one. `loose` is after the map was dragged off it. */
  | { is: "vehicle"; id: string; line: string; follow?: boolean; loose?: boolean }
  /** On the way to knowing where the rider is: asking, why it didn't work, and choosing a point instead. */
  | { is: "permit" } | { is: "nowhere"; why: "off" | "outside" | "unknown" } | { is: "manual" };
/** A view as it was left, and what was pressed there, which gets the focus back. */
interface Step { view: View; spot: Spot; scroll: [number, number]; expanded: boolean; origin: string }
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
      <button type="button" class="h-account map-account" id="h-account" aria-label="Account">${icon("person", 23)}</button>
    </nav>
    <section class="h-sheet" aria-label="Departures"><div class="h-panel"></div><div class="h-foot"></div></section>
  </div>
  <section class="h-map" aria-label="San Francisco transit map">
    <canvas class="h-art" aria-hidden="true"></canvas><canvas class="h-net" aria-hidden="true"></canvas><canvas class="h-lines" aria-hidden="true"></canvas>
    <div class="h-marks"></div>
    <div class="h-controls">
      <button type="button" id="h-layers" aria-label="Map layers">${icon("layers", 23)}</button>
      <button type="button" id="h-locate" aria-label="Center on my location">${icon("locate", 23)}</button>
    </div>
    <div class="h-scale">
      <button type="button" id="h-in" aria-label="Zoom in">${icon("plus", 23)}</button>
      <button type="button" id="h-out" aria-label="Zoom out">${icon("minus", 23)}</button>
    </div>
  </section>
  <dialog class="h-dialog" aria-labelledby="h-heading"></dialog>`;

function badge({ line, mode }: RowId) {
  const { text, bg, fg } = badgeOf(line, mode);
  return `<span class="h-badge" data-shape="${badgeShape(text)}" style="background:${esc(bg)};color:${esc(fg)}"><b>${esc(text)}</b></span>`;
}
function when(a: Arrival | undefined) {
  if (!a) return "";
  const { number, unit, clock: byClock } = large(a);
  return `<span class="h-when${byClock ? " clock" : ""}">${number}${unit && ` <small>${unit}</small>`}</span>`;
}
const walk = (minutes: number) => `<span class="h-walk">${icon("walk", 16)} ${Math.max(1, Math.round(minutes))} min</span>`;
const walking = (minutes: number) => `${Math.max(1, Math.round(minutes))} minute walk`;
const times = (row: Row, none: string) => row.times.length ? row.times.slice(0, 2).map(spoken).join(", then ") : none;
const bound = (way: Way) => `${way[0]!.toUpperCase()}${way.slice(1)}bound`;
const ago = (seconds: number) => seconds < 60 ? `${Math.floor(seconds)}s ago` : `${Math.floor(seconds / 60)} min ago`;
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
  /** Only the free map. It stays like this until the page loads again. */
  let guest = new URL(location.href).searchParams.get("home") === "free";
  // Until the free map opens there is only the demo, on the page that everyone has.
  let leaving = false, started = false;
  const leave = () => {
    leaving = true;
    const url = new URL(location.href);
    url.searchParams.delete("home");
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
  let finder: Finder | undefined;
  let planner: CityPlanner | undefined;
  let waiting = true;
  /** The rider is back after a while, and the feed hasn't answered yet. What was listed stays, without its old minutes. */
  let checking = false;
  const look = async () => {
    const feed = await live<Feed>(guest ? "/api/public/sf-vehicles?buses=1" : "/api/sf-vehicles?buses=1").catch((error: unknown) => {
      if (error instanceof NothingFree || (guest && error instanceof ClosedError)) leave();
      throw error;
    });
    fixes = feed.vehicles.filter((f) => f.id && [f.x, f.y, f.time, f.angle].every(Number.isFinite));
    ({ upcoming, stale } = feed);
    answered = serverNow();
    planner?.setCancelled(feed.cancelled ?? null);
    cancelled = feed.cancelled;
  };
  let cancelled: Feed["cancelled"];
  const ask = async () => {
    service = await live<Service>("/api/public/service");
    clock.sync(service.generatedAt);
  };
  const [network] = await Promise.all([
    getJson<Network>("sf/rail.json"),
    // Nothing shows before the server has said that this browser may have it, or can't say.
    look().catch((error: unknown) => {
      if (leaving || guest || !(error instanceof ClosedError)) return;
      guest = true;
      return look().catch(() => {});
    }),
    cityPlanner().then((p) => { planner = p; }),
  ]);
  if (leaving) return;
  started = true;
  planner!.setCancelled(cancelled ?? null);
  const city = planner!;

  // ---------- the page ----------
  document.getElementById("map")?.remove();
  app.toggleAttribute("data-home", true);
  app.toggleAttribute("data-guest", guest);
  app.insertAdjacentHTML("beforeend", SHELL);
  const find = <T extends HTMLElement>(selector: string) => app.querySelector<T>(selector)!;
  // The account's own script opens what has this class.
  if (guest) {
    find(".h-account").classList.remove("map-account");
    find(".h-sheet").setAttribute("aria-label", "Stops and vehicles");
  }
  const sheet = find(".h-sheet"), panel = find(".h-panel"), foot = find(".h-foot"), dialog = find<HTMLDialogElement>(".h-dialog");
  const fleet = new CityFleet(network);
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  let view: View = { is: "home" };
  let steps: Step[] = [];
  let expanded = false;
  let stops: ListedStop[] = [];
  /** The open stop's. */
  let rows: Row[] = [];
  let ways = new Map<string, Way>();
  /** The free map's stops near the rider. */
  let near: Stop[] = [];
  /** The open vehicle, as it last reported. */
  let watched: Fix | undefined;
  /** `byHand` is a place that the rider chose on the map. */
  let byHand = false;
  let me: Place | undefined, listedAt: Place | undefined;
  let whereabouts: "ask" | "finding" | "off" | "outside" | "unknown" | undefined = "finding";
  /** What each thing on the page does, by its id. */
  let presses = new Map<string, () => void>();

  const map = new HomeMap(find(".h-map"), network, fleet, () => fixes, serverNow, () => {
    // The rider looks elsewhere, so the map stops moving by itself.
    if (view.is !== "vehicle" || !view.follow || view.loose) return;
    view.loose = true;
    update(false);
  });

  /** Works out the departures again. They change with the time, the feed and the place. */
  function recalculate() {
    const now = serverNow();
    fresh = new Fresh(fixes, now, answered, stale);
    if (view.is === "vehicle") {
      const { id, line } = view, fix = id ? fixes.find((f) => f.id === id) : nearestOf(line, map.camera.spot, fixes, now);
      if (fix) {
        watched = fix;
        [view.id, view.line] = [fix.id, fix.line];
      } else if (watched?.id !== id) watched = undefined;
    }
    if (guest) {
      near = me ? closeTo(me) : [];
      listedAt = me;
      rows = "stop" in view ? linesAt(view.stop, city, network, fixes) : [];
      const { only } = view as { only?: string };
      if (only) rows = rows.filter((r) => r.mode === only);
      if ("stop" in view) findWays(view.stop);
      return;
    }
    const vehicles = [...fixes, ...(upcoming ?? []).map((t) => ({ ...t, x: 0, y: 0, angle: 0 }))] as Parameters<CityPlanner["nearby"]>[1];
    // Without recent reports there is no last live bus to go on from, so the timetable has them all.
    const muni = fresh.has("N") ? vehicles : [];
    const leaves = (stop: Named) => (a: Arrival) => !endsAt(a.destination.replace(/ via .*/i, ""), stop.name);
    if (!checking) {
      // Everything that leaves is listed, as the timetable's are: what can still be caught is for the rider to judge.
      const near = me ? city.nearby(me, vehicles, now, [], true) : [];
      stops = listStops(
        near.map((s) => ({ ...s, lines: s.lines.map((l) => ({ ...l, times: l.times.filter(leaves(s)) })) })),
        city.timetabled(near, muni, now).map((list, i) => list.filter(leaves(near[i]!))), fresh,
        (i) => city.board(near[i]!, vehicles, now).arrivals.filter(leaves(near[i]!)),
      );
      listedAt = me;
    }
    if (!("stop" in view)) return void (rows = []);
    const { stop } = view, { arrivals } = city.board({ name: stop.name, x: stop.x, y: stop.y }, vehicles, now);
    rows = rowsFor(arrivals.filter(leaves(stop)), city.timetabled([stop], muni, now)[0]!.filter(leaves(stop)), fresh, 4);
    findWays(stop);
  }
  function findWays(stop: Named) {
    ways = new Map((view.is === "detail" ? [view.row, ...rows] : rows).flatMap((r): [string, Way][] => {
      const way = routeDirection(r.line, r.mode, r.direction);
      const angle = r.mode === "bus" ? heading(busCalls(buses.find((b) => b.line === r.line), way), stop) : railHeading(network, r.line, way, stop);
      return angle === undefined ? [] : [[r.key, wayFor(angle)]];
    }));
  }

  /** Takes the minutes off what is listed, until the feed answers. */
  function check() {
    checking = true;
    answered = undefined;
    fresh = new Fresh(fixes, serverNow());
    const now = serverNow(), planned = (r: Row): Row => ({ ...r, times: r.times[0]?.scheduled ? r.times.filter((a) => a.at > now) : [] });
    stops = stops.map((s) => ({ ...s, rows: s.rows.map(planned) }));
    rows = rows.map(planned);
  }
  const after = (row: Row) => checking && !row.times.length ? "Checking…" : note(row);

  /** The open row, which stays open when nothing more is coming. */
  const openRow = (): Row | undefined => {
    if (view.is !== "detail") return;
    const { row } = view, same = (r: Row) => r.line === row.line && r.direction === row.direction;
    // The free map's rows have no sign in their key, and this may have been opened on it, or is now.
    return rows.find((r) => r.key === row.key) ?? (guest || row.key === `${row.line}:${row.direction}` ? rows.find(same) : undefined) ?? { ...row, times: [] };
  };
  const shownRows = () => view.is === "home" ? stops.flatMap((s) => s.rows) : view.is === "detail" ? [openRow()!] : rows;
  /** The lines that the notices are for. */
  const shownLines = (): Set<string> => new Set(view.is === "vehicle" ? [view.line]
    : guest && !("stop" in view) ? network.routes.map((r) => r.line) : shownRows().map((r) => r.line));

  function status(): string {
    const list = shownRows();
    if (view.is === "home" && !list.length) return "";
    if (checking) return '<span class="h-fresh">Checking live times…</span>';
    const s = fresh.status(list), sign = (word: string) => `<b>${icon("signal", 17, 2.4)} ${word}</b>`;
    const text = s.is === "live" ? `${sign("Live")} · ${ago(s.age)}` : s.is === "estimated" ? `Estimated · ${ago(s.age)}`
      : s.is === "quiet" ? `No live predictions · Checked ${ago(s.checked)}`
      : `Live times unavailable${"last" in s && s.last ? ` · Last update ${clockAndHalf(s.last)}` : ""}`;
    return `<span class="h-fresh">${text}</span>`;
  }

  const act = (id: string, press: () => void) => {
    presses.set(id, press);
    return `id="${esc(id)}" type="button"`;
  };
  const describe = (row: Row, way?: Way) => `${titleOf({ id: row.mode === "bart" ? "bart:" : "", line: row.line })} to ${row.sign}${way ? `, ${bound(way)}` : ""}${guest ? "" : `: ${times(row, checking ? "checking" : "no prediction")}`}`;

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
    const id = `h-b-${row.key}`, way = ways.get(row.key);
    return `<button class="h-compare" ${act(id, () => go({ is: "detail", stop, row }, id))} aria-label="${esc(describe(row, way))}">${badge(row)}<span class="h-dest">${esc(row.sign)}</span>${when(row.times[0])}${icon("chevron", 16, 2.5)}
      <span class="h-follow">${way ? `${icon(way, 17, 2.35)}${bound(way)}` : ""}${guest ? "" : esc([way ? " " : "", after(row)].filter(Boolean).join("· "))}</span></button>`;
  }

  function oneWay(row: Row): string {
    const [first, ...later] = row.times, way = ways.get(row.key);
    const exact = first && (first.scheduled ? "Scheduled" : `${tone(first) === "estimated" ? "About " : ""}${clockAndHalf(first.at)}`);
    return `<div class="h-next">${badge(row)}<div class="h-copy"><h2 class="h-dest">${esc(row.sign)}</h2>${way ? `<span class="h-way">${icon(way, 17, 2.4)} ${bound(way)}</span>` : ""}</div>
      ${first ? `<div class="h-first">${when(first)}<span class="h-sub">${exact}</span></div>` : ""}</div>
      ${first || guest ? "" : `<p class="h-none">${checking ? "Checking live times…" : "No prediction available"}</p>`}
      ${later.map((a) => `<div class="h-later"><span>${clockAndHalf(a.at)}</span>${a.scheduled ? '<span class="h-sub">Scheduled</span>' : `<strong>${large(a).number} ${large(a).unit}</strong>`}</div>`).join("")}`;
  }

  function noticeButton(): string {
    const now = notices(), count = countOf(now), clear = now.known && !count;
    return `<button class="h-notice" ${act("h-notice", showNotices)}>${icon(clear ? "check" : "info", 21)}<span>Service &amp; accessibility${view.is === "home" && clear ? "" : `<span class="h-sub">${summaryText(now)}</span>`}</span>${icon("chevron", 17)}</button>`;
  }
  const notices = (): Summary => summary(service, shownLines());

  function others(open: Named): string {
    const list = stops.filter((s) => s.name !== open.name || Math.hypot(s.x - open.x, s.y - open.y) > 20);
    if (!list.length) return "";
    return `<aside class="h-others"><h2>Other nearby stops</h2>${list.map((stop) => {
      const id = `h-o-${byName(stop)}`, [first] = stop.rows, lines = [...new Set(stop.rows.map((r) => r.line))];
      return `<button class="h-other" ${act(id, () => go({ is: "both", stop }, id))} aria-label="${esc(`${stop.name}, ${walking(stop.walk)}, ${lines.join(", ")}`)}">${badge(first!)}<span>${esc(stop.name)}</span>${walk(stop.walk)}${icon("chevron", 16, 2.4)}</button>`;
    }).join("")}</aside>`;
  }

  function nothing(): string {
    if (whereabouts === "finding" || ((waiting || checking) && !whereabouts)) return '<p class="h-empty">Finding what’s leaving near you…</p>';
    const words = { ask: "See what’s leaving near you.", off: "Location is off. Search for a stop to see its departures.",
      outside: "You’re outside San Francisco. Search for a stop to see its departures.", unknown: "Your location isn’t available. Search for a stop to see its departures." };
    if (whereabouts) return `<div class="h-empty">${words[whereabouts]}${whereabouts === "ask" || whereabouts === "unknown" ? `<button ${act("h-use", () => askPlace("h-use"))}>Use my location</button>` : ""}</div>`;
    return `<p class="h-empty">${fresh.status([]).is === "old" ? "Live departures are unavailable right now. Search for a stop to see its timetable." : "Nothing leaves near here right now."}</p>`;
  }

  // ---------- the free map, and where the rider is ----------
  /** The title of a page, what is under it and the way back from it. */
  const head = (title: string, sub = "") => `<header class="h-head"><div class="h-title"><h1 tabindex="-1">${esc(title)}</h1>${sub && `<span class="h-fresh">${esc(sub)}</span>`}</div>
    <button class="h-round" ${act("h-back", back)} aria-label="Close">${icon("close")}</button></header>`;
  const noticeRow = () => {
    const count = countOf(notices());
    return choice(act("h-notice", showNotices), "info", "Service & accessibility", count ? summaryText(notices()) : "");
  };
  const offerButton = () => guest ? main(act("h-offer", () => offer()), "See live departures") : "";
  /** The same stop is open afterwards, with its times or without. */
  function offer() {
    leaveOpen();
    openOffer({ onPass: renewed, onDismiss: () => focusOn("h-offer") });
  }
  function renewed() {
    leaveOpen();
    location.reload();
  }
  function leaveOpen() {
    const now = saved(stepNow(""));
    history.replaceState(now, "");
    try {
      sessionStorage.setItem(LEFT_KEY, JSON.stringify(now));
    } catch { /* The history has it too, for as long as the page isn't a new one. */ }
  }

  /** The nearest stops with a line that runs now. */
  const closeTo = (at: Point, limit?: number) => finder?.around(at, (s) => linesAt(s, city, network, fixes).map((r) => r.line), limit) ?? [];

  function openStop(stop: Named, origin: string) {
    go({ is: guest && isStation(groupsOf(linesAt(stop, city, network, fixes))) ? "station" : "both", stop }, origin);
  }
  const stopRow = (stop: Stop, prefix: string) => {
    const id = `${prefix}-${byName(stop)}`, rail = stop.lines.some((l) => network.routes.some((r) => r.line === l));
    return choice(act(id, () => openStop(stop, id)), rail ? "train" : "east", stop.name, linesNote(linesAt(stop, city, network, fixes)));
  };
  const askPlace = (origin: string) => go({ is: "permit" }, origin);
  function explorePage(): string {
    // A station under the whole map and a corner, for someone who has yet to say where they are.
    const first = near.length ? near : ["Embarcadero", "Haight St & Pierce St"].flatMap((name) => finder?.named(name) ?? []);
    const sub = answered !== undefined && serverNow() - answered < PATIENCE ? "Choose a stop or tap a vehicle to follow." : "Vehicle positions aren’t available right now.";
    return `<header class="h-head"><h1 tabindex="-1"><button class="h-narrow" ${act("h-size", resize)} aria-expanded="${expanded}">Explore San Francisco</button><span class="h-wide">Explore San Francisco</span></h1><span class="h-fresh">${sub}</span></header>
      ${near.length ? "<h2 class=\"h-part\">Near you</h2>" : ""}${first.map((s) => stopRow(s, "h-e")).join("")}
      ${near.length ? "" : choice(act("h-use", () => askPlace("h-use")), "locate", "Use my location")}${noticeRow()}`;
  }
  function stationPage(stop: Named): string {
    const open = (g: Group, id: string) => {
      const [{ line }] = g.rows as [Row];
      if (g.key !== "bus" && g.rows.every((r) => r.line === line)) go({ is: "vehicle", id: nearestOf(line, stop, fixes, serverNow())?.id ?? "", line }, id);
      else go({ is: "both", stop, only: g.key }, id);
    };
    return `${head(stop.name, "Station · San Francisco")}${groupsOf(rows).map((g) => choice(act(`h-k-${g.key}`, () => open(g, `h-k-${g.key}`)), g.key === "bus" ? "east" : "train", g.title, g.sub)).join("")}${offerButton()}${noticeRow()}`;
  }
  function vehiclePage(v: Extract<View, { is: "vehicle" }>): string {
    const now = serverNow(), fix = watched, seen = isRecent(fix, now), following = v.follow && !v.loose;
    const mode = modeName(fix ?? v, network), { text } = badgeOf(v.line, network.routes.find((r) => r.line === v.line)?.mode ?? "bus");
    const row = { line: v.line, mode: network.routes.find((r) => r.line === v.line)?.mode ?? "bus" } as RowId;
    const age = fix && ago(Math.max(0, now - fix.time)), calls = fix && seen ? ahead(fix, city, network, buses, now) : [], [next] = calls;
    const press = following ? soft(act("h-stop-follow", stopFollowing), "Stop following") : main(act("h-follow", follow), "Follow vehicle");
    return `${head(fix?.destination ? shortSign(fix.destination) : lineName(v.line, buses), `${mode}${age ? ` · ${seen ? "Position" : "Last position"} ${age}` : ""}`)}
      <div class="h-identity">${badge(row)}<span><b>${fix ? bound(vehicleWay(fix, network, buses)) : esc(text === v.line ? lineName(v.line, buses) : mode)}</b>${next ? `<small>Next · ${esc(next.name)}</small>` : ""}</span></div>
      <div role="status">${seen ? "" : say("Position unavailable", following ? "Following pauses until this vehicle reports again." : "This vehicle hasn’t reported lately.")}</div>
      ${seen ? press : `${main(act("h-retry", () => void poll()), "Retry")}${following ? press : ""}`}
      ${!guest && calls.length ? choice(act("h-calls", () => showCalls(calls)), "clock", "Upcoming stops", `Next arrival · ${soon(next!)}`) : ""}
      ${next ? choice(act("h-next-stop", () => openStop({ name: next.name, x: next.x, y: next.y }, "h-next-stop")), "train", `View ${next.name}`) : ""}${noticeRow()}`;
  }
  const soon = (c: ReturnType<typeof ahead>[number]) => c.minutes === 0 ? "Now" : `${c.predicted ? "" : "~"}${c.minutes} min`;
  const showCalls = (calls: ReturnType<typeof ahead>) =>
    pop("Upcoming stops", calls.slice(0, 8).map((c) => `<p>${esc(c.name)} · ${soon(c)}</p>`).join(""));
  function follow() {
    if (view.is !== "vehicle" || !watched) return;
    if (!view.follow) go({ is: "vehicle", id: view.id, line: view.line, follow: true }, "h-follow");
    else view.loose = false;
    map.camera.close(watched, BESIDE);
    update();
    focusOn("h-stop-follow");
  }
  /** Back to the map as it was before. */
  function stopFollowing() {
    if (steps.length) return history.back();
    if (view.is === "vehicle") swap({ is: "vehicle", id: view.id, line: view.line });
  }

  /** What the search lists, in order. The first is what Enter opens. */
  function searchPage(query: string): string {
    const typed = query.trim();
    const lines = typed ? finder?.lines(typed) ?? [] : [];
    const found = typed ? finder?.find(typed, me, 20) ?? [] : near.length ? near : stops.length ? stops.map((s) => ({ ...s, lines: [...new Set(s.rows.map((r) => r.line))] }))
      : ["Haight St & Pierce St", "Duboce Park", "Embarcadero", "16th Street / Mission"].flatMap((name) => finder?.named(name) ?? []);
    const list = [
      ...lines.map((line) => {
        const id = `h-l-${line}`, count = fixes.filter((f) => f.line === line && isRecent(f, serverNow())).length;
        return choice(`data-found ${act(id, () => go({ is: "vehicle", id: nearestOf(line, me ?? map.camera.spot, fixes, serverNow())?.id ?? "", line }, id))}`, "find",
          lineName(line, buses), `${modeName({ line }, network)} · ${count ? `${count} on the map` : "None reporting"}`);
      }),
      ...found.map((s) => stopRow(s, "h-f").replace("<button ", "<button data-found ").replace(/<svg.*?<\/svg>/, icon("find", 21, 2.22))),
    ];
    const none = !finder ? '<p class="h-none">The stops are still loading.</p>'
      : `${say("No matching stops", "Try a street, line number or destination.")}${soft(act("h-clear", clearSearch), "Clear search")}`;
    return `${head("Find a stop or line", "San Francisco")}<label class="h-field">Search<input type="search" id="h-query" value="${esc(query)}" placeholder="Street, station or destination" autocomplete="off" enterkeyhint="search"></label>
      <div class="h-results" aria-live="polite">${list.join("") || none}</div>${typed ? "" : choice(act("h-point", () => go({ is: "manual" }, "h-point")), "compass", "Use a map point", "Set a manual starting point")}`;
  }
  function clearSearch() {
    if (view.is !== "search") return;
    view.query = panel.querySelector("input")!.value = "";
    render();
    focusOn("h-query");
  }

  const permitPage = () => `${head("Find nearby stops", "Use your location only while the map is open.")}<p class="h-copyline">Your position stays on this device. Ride links never include it.</p>
    ${whereabouts === "finding" ? '<p class="h-none" role="status">Finding you…</p>' : main(act("h-allow", watch), "Allow while using")}${soft(act("h-deny", () => swap({ is: "nowhere", why: "off" })), "Choose a stop instead")}`;
  const nowherePage = (why: "off" | "outside" | "unknown") => `${head({ off: "Location is off", outside: "You’re outside San Francisco", unknown: "Location unavailable" }[why], "You can still explore the whole city.")}
    ${main(act("h-manually", showSearch), "Search manually")}${whereabouts === "finding" ? '<p class="h-none" role="status">Finding you…</p>' : choice(act("h-again", watch), "locate", "Try location again", triedAgain ? "Still no location. Your browser’s settings may block it." : "")}
    ${choice(act("h-point", () => go({ is: "manual" }, "h-point")), "compass", "Choose a point on the map")}`;
  const manualPage = () => `${head("Start from the map", "Move the map to set your starting point.")}${far ? '<p class="h-none" role="status">No stops are near this point. Move the map over the city.</p>' : ""}${main(act("h-point-here", usePoint), "Use this point")}`;
  /** The last try for the rider's place didn't work either, and there was no stop near the chosen point. */
  let triedAgain = false, far = false;
  function usePoint() {
    const { x, y } = map.camera.spot;
    far = !closeTo({ x, y }, 1).length;
    if (far) return render();
    if (watching !== undefined) navigator.geolocation.clearWatch(watching);
    me = city.placeAt({ x, y });
    byHand = true;
    arrive();
  }
  /** Where the rider is has just become known, by their own doing. */
  function arrive() {
    whereabouts = undefined;
    if (arriving) return;
    // The pages that led here aren't worth going back to, so the home takes the place of the first.
    if (steps.length) {
      arriving = true;
      return history.go(-steps.length);
    }
    swap({ is: "home" });
    map.camera.close(me!, NEAR);
    map.queue();
    focusOn("");
  }
  /** On the way back to the first page. */
  let arriving = false;
  /** Puts another page in place of the open one. */
  function swap(next: View) {
    open(kept(next));
    history.replaceState(saved(stepNow("")), "");
    focusOn("");
  }

  function page(): string | undefined {
    switch (view.is) {
      case "home": return guest ? explorePage() : undefined;
      case "station": return stationPage(view.stop);
      case "vehicle": return vehiclePage(view);
      case "search": return searchPage(view.query);
      case "permit": return permitPage();
      case "nowhere": return nowherePage(view.why);
      case "manual": return manualPage();
      default: return undefined;
    }
  }

  function render() {
    presses = new Map();
    const own = page();
    sheet.dataset.view = own && view.is === "home" ? "explore" : view.is;
    sheet.toggleAttribute("data-expanded", view.is === "home" && expanded);
    if (own) put(panel, `<div class="h-page">${own}</div>`);
    else if (view.is === "home") {
      put(panel, `<header class="h-head"><h1 tabindex="-1"><button class="h-narrow" ${act("h-size", resize)} aria-expanded="${expanded}">Nearby stops</button><span class="h-wide">Nearby stops</span></h1>${status()}</header>${stops.length ? `<div class="h-groups">${stops.map(homeRows).join("")}</div>` : nothing()}`);
    } else if ("stop" in view) {
      const { stop } = view, last = steps.at(-1)?.view.is, close = view.is === "both" && (last === "home" || !last);
      const leave = `<button class="h-round" ${act("h-back", back)} aria-label="${close ? "Close stop" : last === "both" ? "Back" : "Back to nearby stops"}">${icon(close ? "close" : "back")}</button>`;
      put(panel, `<div class="h-stopped"><div class="h-main"><header class="h-head">${close ? "" : leave}<div class="h-title"><h1 tabindex="-1">${esc(stop.name)}</h1>${guest ? `<span class="h-fresh">${esc(stopNote(shownRows(), buses))}</span>` : status()}</div>${close ? leave : ""}</header>
        ${view.is === "detail" ? oneWay(openRow()!) : rows.map((r) => compareRow(stop, r)).join("") || `<p class="h-none">${checking ? "Checking live times…" : guest && !finder ? "The lines are still loading." : guest ? "No lines are running here right now." : "Nothing leaves here right now."}</p>`}
        ${offerButton()}
        ${noticeButton()}</div>${others(stop)}</div>`);
    }
    put(foot, `${view.is === "home" && !guest ? noticeButton() : ""}<div class="h-credits"><span>${link(CORNER_CREDIT)} · ${link(CORNER_OSM)}</span><button ${act("h-credits", showCredits)}>Credits</button></div>`);
  }

  /** What the map shows with the view that is open. */
  function picture() {
    map.camera.free = view.is === "manual";
    if (view.is === "vehicle") {
      const bus = watched && buses.find((b) => b.line === watched!.line), way = watched?.direction;
      // The trains' lines are on the map already.
      const row = bus && way !== undefined ? [{ key: "", line: bus.line, mode: "bus", sign: "", direction: routeDirection(bus.line, "bus", way), times: [] }] : [];
      map.scene = { ...NOTHING, routes: routesFor(row, network, buses), oneWay: true,
        only: { id: isRecent(watched, serverNow()) ? view.id : "", follow: !!view.follow && !view.loose } };
      return;
    }
    if (!("stop" in view)) {
      const [nearest] = guest ? near : stops;
      map.scene = { ...NOTHING, ...(me ? { me: { at: me, label: nearest ? `${nearest.name}, both directions` : "You are here" } } : {}), choosing: view.is === "manual" };
      return;
    }
    const { stop } = view, list = shownRows(), row = openRow();
    map.scene = {
      // A station's lines are most of the network.
      routes: view.is === "station" ? [] : routesFor(list, network, buses), oneWay: !!row,
      pin: { at: stop, way: row ? ways.get(row.key) ?? "both" : "both", label: `${stop.name}, both directions` },
      vehicles: view.is === "station" ? [] : list.map((r) => ({ ids: guest ? coming(stop, r, fixes, city, network, buses, serverNow()) : r.times.flatMap((t) => t.id || []), label: `${r.line} to ${r.sign}` })),
    };
  }
  /** While the feed is asked again, only a view that wasn't there before is worked out. */
  function update(anew = !checking) {
    if (anew) recalculate();
    picture();
    render();
    map.queue();
  }

  // ---------- going from view to view ----------
  const stepNow = (origin: string): Step => ({ view: kept(view), spot: map.camera.spot, scroll: [panel.scrollTop, sheet.scrollTop], expanded, origin });
  const saved = (now: Step): Saved => ({ forgotten, home: { now, steps } });
  function go(next: View, origin: string) {
    const now = stepNow(origin);
    history.replaceState(saved(now), "");
    steps = [...steps, now];
    open(kept(next));
    map.reveal();
    if (next.is === "manual") map.camera.close(map.camera.spot, 2);
    focusOn(next.is === "search" ? "h-query" : "");
    history.pushState(saved(stepNow("")), "");
  }
  function open(next: View) {
    view = next;
    triedAgain = far = false;
    panel.textContent = "";
    update(true);
    panel.scrollTop = sheet.scrollTop = 0;
  }
  function restore({ now, steps: before }: NonNullable<Saved["home"]>) {
    if (dialog.open) dialog.close();
    ({ expanded } = now);
    steps = before;
    map.camera.spot = now.spot;
    // A station lists lines without times, which is only for the free map.
    open(now.view.is === "station" && !guest ? { is: "both", stop: now.view.stop } : now.view);
    map.reveal();
    [panel.scrollTop, sheet.scrollTop] = now.scroll;
  }
  /** The rider came back after a while with a stop open, so the home shows the whole city again. */
  let startOver = false;
  function startedOver() {
    if (!startOver || view.is !== "home") return;
    startOver = false;
    whole();
  }
  const back = () => {
    if (steps.length) return history.back();
    if (view.is !== "home") open({ is: "home" });
    startedOver();
  };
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
    if (arriving) {
      arriving = false;
      steps = [];
      return arrive();
    }
    if (state?.forgotten !== forgotten || !state.home) return;
    restore(state.home);
    startedOver();
    focusOn(state.home.now.origin);
    // Going forward and back again finds it like this.
    history.replaceState(saved(stepNow(state.home.now.origin)), "");
  });
  function resize() {
    expanded = !expanded;
    render();
  }

  // ---------- dialogs ----------
  function pop(title: string, body: string) {
    dialog.innerHTML = `<header><h2 id="h-heading">${esc(title)}</h2><button type="button" class="h-round" data-dismiss aria-label="Close">${icon("close")}</button></header>${body}`;
    dialog.showModal();
  }
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog || (e.target as Element).closest("[data-dismiss]")) dialog.close();
  });

  const showSearch = () => {
    if (view.is !== "search") go({ is: "search", query: "" }, "h-find");
    else focusOn("h-query");
  };
  function showNotices() {
    const s = notices();
    const items = s.notices.map((n) => `<h3>${esc(n.header)}</h3>${n.description ? `<p>${esc(n.description)}</p>` : ""}${/^https?:\/\//.test(n.url ?? "") ? `<a class="h-link" href="${esc(n.url!)}" target="_blank" rel="noopener">More about this</a>` : ""}`);
    if (s.elevators) items.push(`<h3>Elevators</h3><p>${esc(s.elevators)}</p>`);
    if (!items.length) items.push(`<p>${s.known ? "No active service or accessibility notices for these lines." : "The agencies’ notices aren’t available right now."}</p>`);
    else if (!s.known) items.push("<p>There may be more: not every agency’s notices are available right now.</p>");
    pop("Service & accessibility", items.join(""));
  }
  function showCredits() {
    pop("Map credits", "");
    dialog.append(...creditList(true));
  }
  function showLayers() {
    pop("Map layers", `<label><input type="checkbox" id="h-rail" ${map.rail ? "checked" : ""}>Rail network</label><label><input type="checkbox" id="h-names" ${map.names ? "checked" : ""}>Place names</label>
      <button type="button" data-map="in">Zoom in</button><button type="button" data-map="out">Zoom out</button><button type="button" data-map="all">All San Francisco</button>`);
    dialog.onchange = ({ target }) => {
      const box = target as HTMLInputElement;
      if (box.id === "h-rail") map.rail = box.checked;
      if (box.id === "h-names") map.names = box.checked;
      map.queue();
    };
    for (const b of dialog.querySelectorAll<HTMLElement>("[data-map]")) b.onclick = () => b.dataset.map === "all" ? whole() : zoom(b.dataset.map === "in" ? 1.5 : 1 / 1.5);
  }
  const zoom = (by: number) => {
    map.camera.zoomBy(by);
    map.queue();
  };
  const whole = () => {
    map.camera.reset();
    map.queue();
  };

  function pressPin() {
    if (view.is === "home") {
      const [nearest] = guest ? near : stops;
      if (nearest) openStop(nearest, "h-pin");
    } else if (view.is === "detail") {
      const last = steps.at(-1)?.view;
      if (last?.is === "both" && byName(last.stop) === byName(view.stop)) back();
      else go({ is: "both", stop: view.stop }, "h-pin");
    }
  }
  const fixed: Record<string, () => void> = {
    "h-find": showSearch, "h-layers": showLayers, "h-in": () => zoom(1.4), "h-out": () => zoom(1 / 1.4), "h-pin": pressPin,
    "h-account": () => {
      if (!guest) return;
      leaveOpen();
      openAccount();
    },
    "h-locate": () => {
      // From a place chosen by hand it leads to the real one.
      if (!me || byHand) return view.is === "permit" ? undefined : askPlace("h-locate");
      map.camera.close(me, NEAR);
      map.queue();
    },
  };
  app.addEventListener("click", (e) => {
    const id = (e.target as Element).closest("button")?.id ?? "";
    if (id.startsWith("h-v-")) {
      const vehicle = id.slice("h-v-".length), row = view.is === "both" ? rows.find((r) => r.times.some((t) => t.id === vehicle)) : undefined;
      if (row && view.is === "both") go({ is: "detail", stop: view.stop, row }, id);
      else {
        const fix = fixes.find((f) => f.id === vehicle);
        if (fix) go({ is: "vehicle", id: vehicle, line: fix.line }, id);
      }
    } else (presses.get(id) ?? fixed[id])?.();
  });
  app.addEventListener("input", ({ target }) => {
    if (view.is !== "search" || (target as Element).id !== "h-query") return;
    view.query = (target as HTMLInputElement).value;
    render();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.target as Element).id === "h-query" && view.is === "search" && view.query.trim()) panel.querySelector<HTMLElement>("[data-found]")?.click();
    if (e.key !== "Escape" || document.querySelector("dialog[open]") || !steps.length) return;
    e.preventDefault();
    back();
  });
  // Pulling the top of the list up or down, on a screen that has it over the map.
  let pulledFrom: number | undefined, pulledAt = -Infinity;
  sheet.addEventListener("pointerdown", (e) => {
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
    if (!me || view.is !== "home") found("finding");
    watching = navigator.geolocation.watchPosition(({ coords }) => {
      const place = city.locate(coords.latitude, coords.longitude);
      me = place ?? undefined;
      byHand = false;
      if (!place) return found("outside");
      if (view.is === "permit" || view.is === "nowhere") return arrive();
      whereabouts = undefined;
      // Every fix moves the dot. The list waits for a few steps.
      if (!listedAt || Math.hypot(place.x - listedAt.x, place.y - listedAt.y) > MOVED) return update();
      picture();
      map.queue();
    }, ({ code }) => {
      // A fix that is late says nothing about the last one.
      if (code !== 1 && me) return;
      me = undefined;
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
  }

  // ---------- keeping up ----------
  let polling: ReturnType<typeof setTimeout> | undefined, asking: ReturnType<typeof setTimeout> | undefined;
  const seen = () => {
    fleet.update(fixes, serverNow(), performance.now(), calm.matches);
    update();
  };
  let asks = 0;
  /** Asks now and then again, for as long as the page is looked at. */
  const poll = async () => {
    clearTimeout(polling);
    const own = ++asks, answer = await look().then(() => seen, () => update);
    // One from before the page was hidden says nothing about now.
    if (own !== asks) return;
    checking = false;
    answer();
    if (!document.hidden) polling = setTimeout(poll, POLL_MS);
  };
  const askService = async () => {
    clearTimeout(asking);
    await ask().then(() => update(), () => {});
    if (!document.hidden) asking = setTimeout(askService, SERVICE_MS);
  };
  let hiddenAt: number | undefined, seconds = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      hiddenAt = Date.now();
      clearTimeout(polling);
      clearTimeout(asking);
      return;
    }
    const away = hiddenAt === undefined ? 0 : Date.now() - hiddenAt;
    // The server's clock here can stand still while the phone sleeps, so it may not know how old the last answer is.
    if (away > PATIENCE * 1000) check();
    if (away > LONG_AWAY) {
      startOver = true;
      startedOver();
    }
    // What was left is old by now, and the feed takes a moment.
    update();
    void poll();
    void askService();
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
    restore(before.home);
    // Back would lead to the sign-in or the payment, so the pages before this one are put in again.
    if (returned) for (const i of [...steps, null].keys()) {
      const state: Saved = { forgotten, home: i < steps.length ? { now: steps[i]!, steps: steps.slice(0, i) } : { now: stepNow(""), steps } };
      if (i) history.pushState(state, "");
      else history.replaceState(state, "");
    }
  } else {
    update();
    history.replaceState(saved(stepNow("")), "");
  }
  if (!guest) offerAccount(app, store, outcome);
  else if (outcome.signin || outcome.subscribe) {
    // It may go on from here to the payment.
    leaveOpen();
    openAccount(outcome);
  }
  seen();
  polling = setTimeout(poll, answered === undefined ? 1000 : POLL_MS);
  void askService();
  const permission = await navigator.permissions?.query({ name: "geolocation" }).then((p) => p.state, () => "prompt" as const) ?? "prompt";
  if (permission === "granted") watch();
  else found(permission === "denied" ? "off" : "ask");

  // The bus lines and the timetable are large, so the trains don't wait for them.
  const again = async <T>(load: () => Promise<T>): Promise<T> => {
    for (let wait = 2000; ; wait = Math.min(60_000, wait * 2)) {
      try {
        return await load();
      } catch {
        await new Promise((done) => setTimeout(done, wait));
      }
    }
  };
  const data = await again(() => getJson<BusNetwork>("sf/bus.json"));
  buses = data.routes;
  fleet.addRoutes(data);
  city.setBuses(buses as Parameters<CityPlanner["setBuses"]>[0]);
  finder = new Finder(allStops(network, buses), new Map([...network.routes, ...buses.filter((b) => !b.line.includes(":"))].map(({ line }) => [line, lineName(line, buses)])));
  waiting = false;
  seen();
  // The free map has no times, so it needs no timetable.
  if (guest) return;
  const { default: timetable } = await again(() => import("@tms/shared/data/city-timetable.json"));
  city.setTimetable(timetable as unknown as Parameters<CityPlanner["setTimetable"]>[0]);
  update();
}

/** Only what says which stop or row it is, for the browser's history. */
function kept(view: View): View {
  if (view.is === "home") return view;
  if (!("stop" in view)) return { ...view };
  const { name, x, y } = view.stop, stop = { name, x, y };
  if (view.is === "both") return { is: "both", stop, ...(view.only && { only: view.only }) };
  if (view.is === "station") return { is: "station", stop };
  const { key, line, mode, sign, direction } = view.row;
  return { is: "detail", stop, row: { key, line, mode, sign, direction } };
}
