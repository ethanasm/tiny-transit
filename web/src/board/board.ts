// Metro Board: a display of one stop's or commute's next departures over the live map, and the pages around it: its
// settings, the code that pairs a screen without an account, and confirming or revoking one from a phone. Only
// /?board has it, and only while the server has it switched on (METRO_BOARD).
import type { Arrival, CommuteNow, Point } from "@tms/shared/city-planner";
import type { CityContext } from "@tms/shared/city-weather";
import { BOARD_KEY, type Board, type BoardState, startBoard } from "../data/board";
import { type CityPlanner, cityPlanner } from "../data/city";
import { clock, serverNow } from "../data/clock";
import { Finder, type Stop, allStops } from "../home/finder";
import { STEP } from "../home/gestures";
import { type Icon, esc, icon, put } from "../home/html";
import { HomeMap, NOTHING, badgeOf } from "../home/map";
import { Fresh, type Row, rowsFor } from "../home/times";
import "../home/home.css";
import type { BusNetwork, Fix, Network } from "../map/sf";
import { SF_ART } from "../map/sf";
import { CityFleet } from "../map/sf-fleet";
import { openAccount } from "../ui/account";
import { MOTION_KEY } from "../ui/account-key";
import { endsAt } from "../ui/city-board";
import { loadCommutes } from "../ui/commutes";
import { CORNER_CREDIT, CORNER_OSM } from "../ui/credits";
import { badgeShape, clockTime } from "../ui/format";
import { type Outcome, leaveWhenForgotten, offerAccount, openSession } from "../ui/session";
import "./board.css";
import { type Own, watchOwn } from "./own";
import { ALLOW, commuteRows, forecastLine, isNight, longAgo, paused, said, shown, soonest, statusLine } from "./rows";
import { type Settings, type Source, keepSettings, kindOf, readSettings } from "./settings";

/** `own` is a display on this browser's own subscription, and `paired` one on somebody else's. */
type View = "setup" | "source" | "own" | "paired" | "pair" | "confirm";
const VIEWS: readonly string[] = ["setup", "source", "own", "paired", "pair"];
interface Feed {
  vehicles: Fix[];
  upcoming?: Omit<Fix, "x" | "y" | "angle">[];
  stale?: { muni: boolean; bart: boolean };
  cancelled?: Parameters<CityPlanner["setCancelled"]>[0];
}
type State = BoardState<Feed>;
interface Member { signedIn: boolean; access?: boolean }
interface Display { id: string; kind: string; pairedAt: number; seenAt: number }
interface Asking { id: string; kind: string; startedAt: number }

const KIND: Record<string, string> = { tv: "TV browser", tablet: "Tablet browser", computer: "Computer browser", phone: "Phone browser" };
const MOST = "Too many codes were asked for here. Try again in a few minutes.";
const HIDE_AFTER = 4000;
const RECALCULATE = 15_000;

const mark = `${import.meta.env.BASE_URL}front/mark.svg`;
const lockup = `<span class="b-lockup"><img alt="" src="${mark}">Tiny Transit</span>`;
const link = ({ text, href }: { text: string; href: string }) => `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}</a>`;
const CREDIT = `${link(CORNER_CREDIT)} · ${link(CORNER_OSM)}`;
const SHELL = `
  <section class="h-map" aria-label="San Francisco transit map">
    <canvas class="h-art" aria-hidden="true"></canvas><canvas class="h-net" aria-hidden="true"></canvas><canvas class="h-lines" aria-hidden="true"></canvas>
    <div class="h-marks"></div>
    <div class="h-scale b-scale">
      <button type="button" id="b-in" aria-label="Zoom in">${icon("plus", 23)}</button>
      <button type="button" id="b-out" aria-label="Zoom out">${icon("minus", 23)}</button>
    </div>
  </section>
  <section class="h-sheet b-sheet" aria-label="Metro Board"><div class="h-panel"></div></section>
  <main class="b-face" hidden></main>
  <dialog class="h-dialog" aria-labelledby="b-heading"></dialog>`;

/** Ages are by the server's clock, which a page that only pairs hears nowhere else. */
const json = async <T>(res: Response) => {
  const sent = Date.parse(res.headers.get("date") ?? "");
  if (sent) clock.sync(sent / 1000);
  return await res.json() as T;
};
const post = (path: string, body: object) => fetch(`/api/board/${path}`, { method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
const file = async <T>(path: string): Promise<T> => {
  const res = await fetch(import.meta.env.BASE_URL + path, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return await res.json() as T;
};
const again = async <T>(load: () => Promise<T>): Promise<T> => {
  for (let wait = 2000; ; wait = Math.min(60_000, wait * 2)) {
    try {
      return await load();
    } catch {
      await new Promise((done) => setTimeout(done, wait));
    }
  }
};

/** False while the server has Metro Board switched off: its addresses don't exist then. */
export async function start(app: HTMLElement, outcome: Outcome): Promise<boolean> {
  const store = (() => {
    try {
      return localStorage;
    } catch {
      return null;
    }
  })();
  const stored = (() => {
    try {
      return !!store?.getItem(BOARD_KEY);
    } catch {
      return false;
    }
  })();
  // It wants a session, and says so only while it is on. A display that was paired also opens when nothing answers.
  const exists = fetch("/api/board", { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(20_000) })
    .then((r) => r.status === 400 || (r.status >= 500 && stored), () => stored);
  const member: Promise<Member | null> = fetch("/api/account", { cache: "no-store", signal: AbortSignal.timeout(20_000) })
    .then((r) => r.ok ? json<Member>(r) : null).catch(() => null);
  if (!await exists) return false;
  leaveWhenForgotten(store, openSession(store, outcome));
  const [me, network, city] = await Promise.all([member, again(() => file<Network>("sf/rail.json")), again(cityPlanner)]);
  const access = !!me?.signedIn && !!me.access;

  // ---------- the page ----------
  document.getElementById("map")?.remove();
  app.toggleAttribute("data-home", true);
  app.toggleAttribute("data-board", true);
  app.insertAdjacentHTML("beforeend", SHELL);
  const find = <T extends HTMLElement>(selector: string) => app.querySelector<T>(selector)!;
  const panel = find(".h-panel"), sheet = find(".b-sheet"), face = find(".b-face"), ground = find(".h-map"), dialog = find<HTMLDialogElement>(".h-dialog");
  const fleet = new CityFleet(network), calm = matchMedia("(prefers-reduced-motion: reduce)");
  let fixes: Fix[] = [];
  const map = new HomeMap(ground, network, fleet, () => fixes, serverNow, () => { moved = true; });
  map.scene = NOTHING;
  /** Less motion, as the device or the rider asks. */
  const still = () => calm.matches || store?.getItem(MOTION_KEY) === "1";
  map.still = still;
  calm.addEventListener("change", () => recalculate());

  const settings: Settings = readSettings(store);
  const usual = network.stops.find((s) => s.name === "Embarcadero")!;
  const commutes = loadCommutes(store).filter((c) => c.from !== "here");
  const source = (): Source => {
    const own = settings.source;
    if (own?.is === "stop" || (own && commutes.some((c) => c.id === own.id))) return own;
    return { is: "stop", name: usual.name, x: usual.x, y: usual.y };
  };
  const sourceName = () => {
    const s = source();
    return s.is === "stop" ? s.name : "Commute · Private labels hidden";
  };

  // ---------- what there is to show ----------
  let view: View = "setup";
  let own: Own | undefined, paired: Board | undefined;
  let ownState: State = { is: "starting" }, pairedState: State = { is: "starting" };
  const state = () => view === "own" ? ownState : pairedState;
  const onDisplay = () => view === "own" || view === "paired";
  /** Whether the departures show, and not a code or a message in their place. */
  const showing = () => {
    const { is } = state();
    return view === "own" ? is !== "ended" : view === "paired" && !!paired?.paired() && is !== "ended" && is !== "disconnected";
  };

  let finder: Finder | undefined;
  let rows: Row[] = [], commute: CommuteNow | undefined, feed: Feed | undefined, weather: CityContext | undefined;
  let fresh = new Fresh([], serverNow());
  /** When the server last gave an answer. */
  let answered: number | undefined, offline = false;
  const heard = new WeakMap<Feed, number>();

  function take(next: State) {
    if (next.is === "ended" || next.is === "disconnected") {
      // Nothing of it stays on the page.
      clear();
      if (next.is === "disconnected") {
        delete settings.spot;
        delete settings.source;
        keepSettings(store, settings);
      }
    }
    if (next.is === "live") {
      const { city: read, stale } = next;
      if (read !== feed) {
        feed = read;
        fixes = read.vehicles.filter((f) => f.id && [f.x, f.y, f.time, f.angle].every(Number.isFinite));
        city.setCancelled(read.cancelled ?? null);
        if (!heard.has(read)) heard.set(read, serverNow());
        answered = heard.get(read);
      }
      weather = next.weather;
      offline = stale;
    }
    recalculate();
  }

  function clear() {
    [fixes, rows, feed, weather, commute, answered, offline] = [[], [], undefined, undefined, undefined, undefined, false];
    fleet.update([], serverNow(), performance.now(), true);
  }

  /** Departures change with the time as well as the feed. */
  function recalculate() {
    const now = serverNow();
    if (!feed || !answered) return render();
    fresh = new Fresh(fixes, now, answered, feed.stale, ALLOW);
    fleet.update(fixes, now, performance.now(), still());
    map.queue();
    if (cutOff()) {
      rows = paused(rows);
      return render();
    }
    const vehicles = [...fixes, ...(feed.upcoming ?? []).map((t) => ({ ...t, x: 0, y: 0, angle: 0 }))] as Parameters<CityPlanner["board"]>[1];
    const at = source();
    let found: Row[];
    if (at.is === "commute") {
      commute = city.commuteNow(commutes.find((c) => c.id === at.id)!, null, vehicles, now, { known: city.working(fixes, now, feed.stale), before: commute, buses: true });
      found = commuteRows(commute, now);
    } else {
      const leaves = (a: Arrival) => !endsAt(a.destination.replace(/ via .*/i, ""), at.name);
      const muni = fresh.has("N") ? vehicles : [];
      found = soonest(rowsFor(city.board(at, vehicles, now).arrivals.filter(leaves), city.timetabled([at], muni, now)[0]!.filter(leaves), fresh, 2), most());
    }
    rows = found;
    render();
  }
  const cutOff = () => offline || !navigator.onLine || (answered !== undefined && serverNow() - answered >= ALLOW.silence);
  /** Rows that there is room for without scrolling. */
  const most = () => innerHeight >= Math.max(1400, innerWidth * 1.5) ? 6 : innerHeight > innerWidth && innerHeight < 620 ? 3 : 4;

  // ---------- the map's view ----------
  let moved = false;
  /** The saved view, or else the city over the whole page. */
  function look() {
    const { camera } = map;
    if (!camera.width) return;
    if (settings.spot) camera.spot = settings.spot;
    else {
      camera.reset();
      if (onDisplay()) {
        camera.zoomBy(Math.max(1, camera.height / (camera.scale * SF_ART.height)));
        // All the art under a tall page, and no sky.
        camera.pan(0, Math.min(0, -camera.oy));
      }
    }
    map.queue();
  }
  new ResizeObserver(() => {
    if (onDisplay() || !moved) look();
    if (onDisplay()) recalculate();
  }).observe(ground);

  // ---------- markup ----------
  let presses = new Map<string, () => void>();
  const act = (id: string, press: () => void) => {
    presses.set(id, press);
    return `id="b-${esc(id)}" type="button"`;
  };
  const button = (id: string, text: string, press: () => void, look = "", off = false) => `<button ${act(id, press)} ${off ? "disabled" : ""} class="b-button ${look}">${esc(text)}</button>`;
  const line = (id: string, sign: Icon, text: string, press: () => void, sub = "") =>
    `<button ${act(id, press)} class="b-line">${icon(sign)}<span class="h-copy"><span class="h-dest">${esc(text)}</span>${sub && `<span class="h-sub">${esc(sub)}</span>`}</span>${icon("chevron", 17)}</button>`;
  const toggle = (id: string, text: string, on: boolean) => `<label class="b-line"><span class="h-copy h-dest">${esc(text)}</span><input type="checkbox" role="switch" id="b-${id}" ${on ? "checked" : ""}></label>`;
  const head = (title: string, sub: string, leave?: () => void) =>
    `<header class="h-head">${leave ? `<button class="h-round" ${act("back", leave)} aria-label="Back">${icon("back")}</button>` : ""}<div class="h-title"><h1 tabindex="-1">${esc(title)}</h1><p class="h-fresh">${esc(sub)}</p></div></header>`;
  /** What came of the last press. */
  let note = "", failed = false;
  const noted = () => `<p class="b-note" role="status" ${failed ? "data-failed" : ""}>${esc(note)}</p>`;
  const say = (text: string, bad = false) => {
    [note, failed] = [text, bad];
    render();
  };

  function setup(): string {
    const here = !!paired?.paired();
    return `${head("Metro Board", "A shared display for nearby departures.")}
      ${here ? line("return", "board", "Return to display", () => go("paired"), "Paired · Departures only") : ""}
      ${access ? line("open", "board", "Open display", () => go("own"), sourceName()) : ""}
      ${access || here ? `${line("choose", "save", "Favorite station or commute", () => go("source"), access ? "" : sourceName())}
        ${toggle("weather", "Weather forecast", settings.weather)}${toggle("dim", "Dim at night", settings.dim)}
        ${button("keep", "Save this map view", saveView, "soft")}${noted()}` : ""}
      ${access && /Mac|iPhone|iPad/.test(navigator.userAgent) ? line("mirror", "share", "AirPlay presentation", () => go("own"), "Use Screen Mirroring from Control Center") : ""}
      ${here ? "" : line("code", "board", "Show pairing code", () => go("paired"), "For a shared TV browser")}
      ${me?.signedIn ? line("confirm-on", "phone", "Confirm on phone", () => go("pair")) : line("sign-in", "person", "Sign in", () => openAccount(app))}
      ${here ? line("revoke", "minus", "Revoke display", unpair) : ""}`;
  }
  function saveView() {
    settings.spot = map.camera.spot;
    moved = false;
    if (keepSettings(store, settings)) say("Map view saved on this device.");
    else say("This browser doesn’t keep anything, so the view stays until you close the page.", true);
  }

  // ---------- choosing what shows ----------
  let query = "", found: Stop[] = [];
  function sourcePage(): string {
    found = query.trim() ? finder?.find(query, undefined, 20) ?? [] : [];
    const now = source(), pick = (next: Source) => () => {
      settings.source = next;
      keepSettings(store, settings);
      [rows, commute] = [[], undefined];
      back();
      recalculate();
    };
    const stop = (s: Stop | Extract<Source, { is: "stop" }>, sub: string) => line(`stop-${s.name}@${s.x},${s.y}`, "board", s.name, pick({ is: "stop", name: s.name, x: s.x, y: s.y }), sub);
    return `${head("Choose a favorite", "Names of private places stay hidden.", () => back())}
      <input type="search" id="b-query" aria-label="Stop or line" placeholder="Stop or line" autocomplete="off">
      <div class="b-list">${query.trim() ? found.map((s) => stop(s, s.lines.slice(0, 8).join(", "))).join("") || `<p class="h-empty" role="status">${finder ? "No stops match." : "The stops are still loading."}</p>`
        : `${stop(now.is === "stop" ? now : { is: "stop", name: usual.name, x: usual.x, y: usual.y }, "Departures by line")}
      ${commutes.map((c, i) => line(`commute-${c.id}`, "save", commutes.length > 1 ? `Saved commute ${i + 1}` : "Saved commute", pick({ is: "commute", id: c.id }), "Show service and destination only")).join("")
        || (access ? '<p class="h-empty">A commute saved on this device can show here too.</p>' : "")}`}</div>`;
  }

  // ---------- confirming a screen ----------
  let displays: Display[] = [], asked: Asking | undefined, typed = "", waiting = false;
  async function list() {
    const res = await fetch("/api/board/displays", { cache: "no-store", signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (!res?.ok) return;
    ({ displays } = await json<{ displays: Display[] }>(res));
    render();
  }
  /** One at a time, and what fails without an answer says so. */
  const busy = async (run: () => Promise<void>) => {
    if (waiting) return;
    [waiting, note] = [true, ""];
    render();
    await run().catch(() => say("Couldn’t reach Tiny Transit. Check your connection and try again.", true));
    waiting = false;
    render();
  };
  const SAID: Record<number, string> = {
    401: "You’re signed out. Reload the page and sign in again.",
    402: "A Commuter Pro subscription is needed to connect a display.",
    404: "Code not recognized. Check the six digits and try again.",
    409: "You already have as many displays as one account can have. Revoke one first.",
    410: "Code expired or already used. Get a new code on your display.",
    429: "Too many tries. Wait 15 minutes, then use a new code.",
    503: "No more displays can connect right now. Try again later.",
  };
  const refused = (res: Response) => {
    if (!SAID[res.status]) throw new Error(`board: HTTP ${res.status}`);
    say(SAID[res.status]!, true);
  };
  const check = () => busy(async () => {
    const code = typed.replace(/\D/g, "");
    if (code.length !== 6) return say("Type the six digits on your display.", true);
    const res = await post("find", { code });
    // They went back meanwhile.
    if (view !== "pair") return;
    if (!res.ok) return refused(res);
    asked = await json<Asking>(res);
    go("confirm", true);
  });
  const approve = () => busy(async () => {
    const res = await post("confirm", { id: asked!.id });
    // They went back meanwhile, and it is connected all the same.
    if (view !== "confirm") {
      if (!res.ok) return;
      asked = undefined;
      if (view === "pair") await list();
      return say("Display connected.");
    }
    if (!res.ok) {
      go("pair", true);
      return refused(res);
    }
    asked = undefined;
    // Where it is this screen's own code, the departures open by themselves.
    go("pair", true);
    say("Display connected.");
    await list();
  });
  const revoke = (id: string) => busy(async () => {
    const res = await post("remove", { id });
    if (!res.ok) return refused(res);
    displays = displays.filter((d) => d.id !== id);
    say("Display revoked.");
    focusOn("");
  });
  const since = (at: number) => longAgo(Math.max(0, serverNow() - at));

  function pairPage(): string {
    const top = head("Pair a display", "Only approve a code you can see on your display.", () => back(from() === "paired" ? "paired" : "setup"));
    if (!me?.signedIn) return `${top}${button("sign-in", "Sign in on your phone", () => openAccount(app))}`;
    return `${top}<form class="b-form"><label for="b-typed">Six-digit code</label>
      <input id="b-typed" inputmode="numeric" autocomplete="one-time-code" placeholder="000 000" maxlength="9" ${failed ? 'aria-invalid="true"' : ""} aria-describedby="b-said">
      <div id="b-said">${noted()}</div><button class="b-button" ${waiting ? 'aria-busy="true"' : ""}>Check code</button></form>
      ${displays.length ? `<h2 class="b-sub">Your displays</h2>${displays.map((d) => `<div class="b-line"><span class="h-copy"><span class="h-dest">${esc(KIND[d.kind] ?? "Browser")}</span><span class="h-sub">Last on ${since(d.seenAt)}</span></span>
        ${`<button ${act(`revoke-${d.id}`, () => void revoke(d.id))} class="b-button danger" aria-label="Revoke display, ${esc(KIND[d.kind] ?? "browser")}, last on ${since(d.seenAt)}">Revoke display</button>`}</div>`).join("")}` : ""}`;
  }
  function confirmPage(): string {
    return `${head("Connect this display?", `${KIND[asked!.kind] ?? "Browser"} · Code shown ${since(asked!.startedAt)}`)}
      <p class="b-copy">Share departure times and optional weather only. The display cannot access your account, location or billing.</p>${noted()}
      ${button("approve", "Confirm pairing", () => void approve())}${button("decline", "Decline", () => go("pair", true), "soft", waiting)}`;
  }

  // ---------- the display ----------
  const exit = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    // A code that nobody will read isn't kept going.
    if (view === "paired" && !paired?.paired()) {
      paired?.stop();
      paired = undefined;
    }
    back();
  };
  function unpair() {
    paired?.unpair();
    if (view !== "paired") go("paired", true);
  }
  function fullscreen() {
    if (document.fullscreenElement) return void document.exitFullscreen().catch(() => {});
    const no = () => pop("Fullscreen unavailable", "<p>Use the browser’s own fullscreen command.</p>");
    if (app.requestFullscreen) app.requestFullscreen().catch(no);
    else no();
  }
  const message = (title: string, sub: string, text: string, buttons: string) => `<article class="b-page">${lockup}<h1 tabindex="-1">${title}</h1><p class="b-strong">${sub}</p>${text && `<p>${text}</p>`}${buttons}</article>`;

  function codePage(now: State): string {
    const left = now.is === "code" ? Math.ceil(now.left()) : 0;
    const digits = now.is === "code" ? `<strong class="b-digits" aria-label="${[...now.code].join(" ")}">${esc(now.code.slice(0, 3))} ${esc(now.code.slice(3))}</strong>` : '<strong class="b-digits" aria-hidden="true">––– –––</strong>';
    const words = now.is === "code" ? left ? `Expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : "Code expired"
      : now.is === "resting" ? "Code expired" : now.is === "unreachable" ? now.most ? MOST : "Can’t reach Tiny Transit. Trying again." : "Getting a code…";
    return `<article class="b-page">${lockup}<h1 tabindex="-1">Pair Metro Board</h1><p>On your phone, open Account → Pair a display.</p>${digits}<p>${words}</p>${now.is === "code" && now.not ? `<p role="status">${now.not === "most" ? MOST : "Couldn’t get a new code. This one still works."}</p>` : ""}
      ${button("phone", "Continue on phone", () => go("pair"))}${button("new", "New code", () => paired?.renew(), "soft")}${button("exit", "Exit", exit, "link")}</article>`;
  }

  /** Where the forecast is for. A commute gets downtown's, since its own would say where it starts. */
  function whereabouts(at: Source) {
    const end = at.is === "stop" ? city.commuteEnd({ name: at.name, detail: "", x: at.x, y: at.y }) : "here";
    return end === "here" ? { lat: 37.7914, lon: -122.3996 } : end;
  }

  function board(): string {
    const now = serverNow(), at = source(), cut = !!answered && cutOff(), night = settings.dim && isNight(now);
    const forecast = settings.weather && !cut ? forecastLine(weather, whereabouts(at), now) : null;
    const words = answered ? statusLine(fresh.status(rows), rows, cut, answered) : state().is === "unreachable" ? "Offline · Trying again" : "Connecting…";
    const cell = (a: Arrival | undefined, tag: string) => {
      const { text, clock } = shown(a);
      return `<${tag} ${clock ? 'class="clock"' : ""}>${text}</${tag}>`;
    };
    // Empty rows, as tall as the departures that take their place, so nothing moves when those arrive. A commute has one for each ride.
    const room = `<ul aria-hidden="true">${'<li><span class="h-badge"></span><b>&nbsp;</b><span class="b-times"><strong>&nbsp;</strong><small>&nbsp;</small></span></li>'.repeat(at.is === "commute" ? 1 : most())}</ul>`;
    return `<div class="b-scroll"><div class="b-clock" data-covers ${night ? "data-night" : ""}><time>${clockTime(now)}</time><small>${esc(forecast ?? "San Francisco")}</small></div>
      <article class="b-board" data-covers><h1 tabindex="-1">${esc(at.is === "stop" ? at.name : "Next connections")}</h1><p ${answered ? "" : "data-room"}>${esc(words)}</p>
        ${rows.length ? `<ul>${rows.map((r) => {
          const { text, bg, fg } = badgeOf(r.line, r.mode);
          return `<li><span class="h-badge" data-shape="${badgeShape(text)}" style="background:${esc(bg)};color:${esc(fg)}"><i>${esc(text)}</i></span><b>${esc(r.sign)}</b><span class="b-said">${esc(said(r))}</span><span class="b-times" aria-hidden="true">${cell(r.times[0], "strong")}${r.times[1] || !r.times[0] ? cell(r.times[1], "small") : "<small></small>"}</span></li>`;
        }).join("")}</ul>` : answered ? `<p class="b-none">${at.is === "commute" ? "No connections right now." : "Nothing leaves here right now."}</p>` : room}
        ${awake.refused ? '<p class="b-wake">Wake lock unavailable · Screen may sleep</p>' : ""}</article>
      <footer>${lockup.replace("<span", "<span data-covers")}<span class="b-credit" data-covers>${CREDIT}${forecast ? ` · ${esc(weather!.source)}` : ""}</span></footer></div>
      <div class="b-controls" data-covers role="group" aria-label="Display">${cut || state().is === "unreachable" ? button("again", "Reconnect", () => (view === "own" ? own : paired)?.retry()) : ""}${button("settings", "Settings", () => back())}${button("full", "Fullscreen", fullscreen)}${button("exit", "Exit", exit)}</div>
      ${night ? '<div class="b-dim"></div>' : ""}`;
  }

  function facePage(): string {
    const now = state();
    if (now.is === "ended") return message("Display paused", "Commuter Pro access ended.", "Departures and the saved view are hidden. Sign in to check your plan.", button("sign-in", "Sign in", () => openAccount(app)) + button("exit", "Exit display", exit, "link"));
    if (now.is === "disconnected") return message("Display disconnected", "The pairing code can’t be reused.", "", button("again", "Pair again", () => paired?.touch()) + button("exit", "Exit", exit, "link"));
    return showing() ? board() : codePage(now);
  }

  function render() {
    presses = new Map();
    const display = onDisplay(), live = display && showing();
    const was = face.dataset.is, is = !display ? "" : live ? "board" : state().is === "ended" || state().is === "disconnected" ? state().is : "code";
    face.hidden = !display;
    face.dataset.is = is;
    sheet.hidden = display;
    sheet.inert = ground.inert = display;
    app.dataset.board = display ? "display" : "sheet";
    app.toggleAttribute("data-still", still());
    if (display) put(face, facePage());
    else put(panel, view === "source" ? sourcePage() : view === "pair" ? pairPage() : view === "confirm" ? confirmPage() : setup());
    awake.want(live);
    // What had the focus went with what it was part of.
    if (is !== was && is && !document.querySelector("dialog[open]")) {
      look();
      focusOn("");
      if (live) reveal();
    }
  }

  // ---------- going from page to page ----------
  const shownNow = () => onDisplay() ? face : panel;
  function focusOn(id: string) {
    const to = (id && document.getElementById(id)) || shownNow().querySelector<HTMLElement>("h1");
    to?.focus({ preventScroll: !id });
  }
  function enter(next: View) {
    const before = view;
    view = next === "confirm" && !asked ? "pair" : next;
    [note, failed, typed, query] = ["", false, "", ""];
    if (view === "own") {
      if (!own || ownState.is === "ended") {
        ownState = { is: "starting" };
        clear();
        own = watchOwn<Feed>((s) => {
          ownState = s;
          if (view !== "paired") take(s);
        }, () => settings.weather);
      }
    } else {
      // Nothing is asked for a display that isn't open.
      own?.stop();
      own = undefined;
    }
    if (view === "paired") pairHere();
    // The other display's last answer.
    if (view === "paired" && before === "own") {
      clear();
      take(pairedState);
    }
    if (view === "pair" && me?.signedIn) void list();
    panel.textContent = "";
    for (const e of [panel, face, face.querySelector(".b-scroll")]) if (e) e.scrollTop = 0;
    render();
    recalculate();
    look();
    focusOn("");
  }
  /** What the browser's history has for a page: which it is, and the one it was opened from. */
  interface Step { board: View; from?: View }
  const from = () => (history.state as Step | null)?.from;
  function go(next: View, instead = false) {
    if (instead) history.replaceState({ board: next, from: from() } satisfies Step, "");
    else history.pushState({ board: next, from: view } satisfies Step, "");
    enter(next);
  }
  /** By the browser's own way where that leads there, so that its Back doesn't open this page again. */
  function back(to: View = "setup") {
    if (from() === to) history.back();
    else go(to, true);
  }
  addEventListener("popstate", ({ state: kept }: { state: Step | null }) => {
    if (kept?.board) enter(kept.board);
  });

  function pairHere() {
    if (paired) return;
    pairedState = { is: "starting" };
    paired = startBoard<Feed>({
      kind: kindOf(navigator), store, weather: () => settings.weather,
      onState: (next) => {
        // Confirmed just now, maybe from this browser.
        const began = next.is === "live" && pairedState.is === "code";
        pairedState = next;
        if (began && view !== "paired" && view !== "own") back("paired");
        if (view !== "own") take(next);
      },
    });
  }

  // ---------- the screen stays on ----------
  const awake = {
    refused: false, wanted: false, lock: undefined as WakeLockSentinel | undefined,
    want(on: boolean) {
      if (on === this.wanted) return;
      this.wanted = on;
      if (on) void this.ask();
      else {
        void this.lock?.release().catch(() => {});
        this.lock = undefined;
      }
    },
    async ask() {
      if (!this.wanted || document.hidden || (this.lock && !this.lock.released)) return;
      const lock = await navigator.wakeLock?.request("screen").catch(() => undefined);
      if (!this.wanted) return void lock?.release().catch(() => {});
      this.lock = lock;
      // It goes by itself when the page is hidden, or the battery is low.
      lock?.addEventListener("release", () => { if (!document.hidden && this.lock === lock) void this.ask(); });
      if (this.refused === !lock) return;
      this.refused = !lock;
      render();
    },
  };

  // ---------- controls ----------
  let hiding: ReturnType<typeof setTimeout> | undefined;
  function reveal() {
    if (!onDisplay()) return;
    face.toggleAttribute("data-awake", true);
    clearTimeout(hiding);
    hiding = setTimeout(() => {
      if (!document.activeElement?.closest(".b-controls") || !document.activeElement.matches(":focus-visible")) face.removeAttribute("data-awake");
    }, HIDE_AFTER);
  }
  // A touch that only meant to show them presses none of them.
  let unseen = false;
  face.addEventListener("pointerdown", () => { unseen = !face.hasAttribute("data-awake"); }, true);
  face.addEventListener("click", (e) => {
    if (!unseen || !e.detail || !(e.target as Element).closest(".b-controls")) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  // A touch on a link, such as a credit, is for the link: the controls would come in right under the finger.
  for (const kind of ["pointermove", "pointerdown", "focusin", "keydown"]) face.addEventListener(kind, (e) => {
    if (!unseen || kind === "keydown" || !(e.target as Element).closest("a")) reveal();
  });
  function pop(title: string, body: string) {
    dialog.innerHTML = `<header><h2 id="b-heading">${esc(title)}</h2><button type="button" class="h-round" data-dismiss aria-label="Close">${icon("close")}</button></header>${body}`;
    dialog.showModal();
  }
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog || (e.target as Element).closest("[data-dismiss]")) dialog.close();
  });
  const zoom = (by: number) => {
    map.camera.zoomBy(by);
    moved = true;
    map.queue();
  };
  app.addEventListener("click", (e) => {
    const id = (e.target as Element).closest("button")?.id ?? "";
    if (id === "b-in" || id === "b-out") return zoom(id === "b-in" ? STEP : 1 / STEP);
    if (id.startsWith("b-")) presses.get(id.slice(2))?.();
  });
  app.addEventListener("submit", (e) => {
    e.preventDefault();
    void check();
  });
  app.addEventListener("input", ({ target }) => {
    const { id, value } = target as HTMLInputElement;
    if (id === "b-typed") typed = value;
    if (id !== "b-query") return;
    query = value;
    render();
  });
  app.addEventListener("change", ({ target }) => {
    const { id, checked } = target as HTMLInputElement;
    if (id === "b-weather") {
      settings.weather = checked;
      if (checked) paired?.retry();
    } else if (id === "b-dim") settings.dim = checked;
    else return;
    keepSettings(store, settings);
  });
  // A TV's remote has arrows and no Tab.
  document.addEventListener("keydown", (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || document.querySelector("dialog[open]")) return;
    // The controls stand below the part that scrolls, and the keys that scroll work from them too.
    const part = onDisplay() && face.querySelector(".b-scroll"), by = { PageDown: 0.9, PageUp: -0.9, Home: -Infinity, End: Infinity }[e.key];
    if (part && by && part.scrollHeight > part.clientHeight) {
      e.preventDefault();
      part.scrollTop = Number.isFinite(by) ? part.scrollTop + by * part.clientHeight : by > 0 ? part.scrollHeight : 0;
      return;
    }
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    const field = (e.target as Element).matches('input:not([type="checkbox"])');
    if (!step || (field && /Left|Right/.test(e.key))) return;
    const stops = [...shownNow().querySelectorAll<HTMLElement>("button, input")].filter((b) => b.offsetWidth);
    const to = stops[stops.indexOf(document.activeElement as HTMLElement) + step] ?? stops[step > 0 ? 0 : stops.length - 1];
    if (!to) return;
    e.preventDefault();
    to.focus();
  });

  // ---------- keeping up ----------
  let worked = 0;
  setInterval(() => {
    if (document.hidden) return;
    if (Date.now() - worked >= RECALCULATE) {
      worked = Date.now();
      return recalculate();
    }
    if (onDisplay()) render();
    // Vehicles glide from one second's place to the next (board.css).
    if (!onDisplay() || showing()) map.place();
  }, 1000);
  for (const kind of ["online", "offline"]) addEventListener(kind, recalculate);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    void awake.ask();
    recalculate();
  });
  offerAccount(app, store, outcome);

  const address = new URLSearchParams(location.search).get("board"), before = (history.state as Step | null)?.board ?? "";
  const begin: View = VIEWS.includes(before) ? before as View : address === "pair" ? "pair" : stored || (!me?.signedIn && kindOf(navigator) === "tv") ? "paired" : "setup";
  if (stored) pairHere();
  go(begin, true);

  // The buses and the timetable are large, so the trains don't wait for them.
  void (async () => {
    const { routes } = await again(() => file<BusNetwork>("sf/bus.json"));
    fleet.addRoutes({ routes });
    city.setBuses(routes as Parameters<CityPlanner["setBuses"]>[0]);
    finder = new Finder(allStops(network, routes), new Map(routes.map((b) => [b.line, b.name])));
    recalculate();
    const { default: timetable } = await again(() => import("@tms/shared/data/city-timetable.json"));
    city.setTimetable(timetable as unknown as Parameters<CityPlanner["setTimetable"]>[0]);
    recalculate();
  })();
  return true;
}
