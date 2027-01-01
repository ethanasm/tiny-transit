import type { Leg, NextStop, Place, Point, Trip } from "@tms/shared/city-planner";
import { liveSeconds } from "@tms/shared";
import { type CityPlanner, cityPlanner } from "../data/city";
import { serverNow } from "../data/clock";
import type { BusRoute, Fix, SfCamera, Stop } from "../map/sf";
import { fitTrip, type MapLeg } from "../map/sf-trip-draw";
import { FORGOTTEN } from "./account-key";
import { BottomSheet, keepClear } from "./bottom-sheet";
import { chipStrip } from "./chip-strip";
import { cityRowLabel, cityRows, endsAt } from "./city-board";
import { departureItem, replaceDepartures } from "./departure-row";
import { directionControl } from "./directions";
import { badgeShape, clockTime, isLive } from "./format";
import type { Located, SearchRequest, Step } from "./picker";
import { type Endpoint, inCity, toCity } from "./places";
import { button, el } from "./sf-elements";
import { ahead, boarded, guide, named, nextRide, onNext, type Progress, rideOf, slipped, trainNow } from "./sf-guide";
import { type NearGroup, homeList, homeMiddle } from "./new-home";
import { type NearbySource, type NearbyView, nearbyPanel, nearbyRow, steady } from "./sf-nearby";
import "./sf-trips.css";

/** A train with times to list and no place on the map yet, as the server sends it. */
export type Upcoming = Pick<Fix, "id" | "line" | "direction" | "destination" | "time"> & { stops: Record<string, number> };

type Stage = "options" | "guidance";
/** An open board, to come back to from one of its vehicles. */
export type StationBoard = { stop: Stop; direction: number; names: string; row: string };
type Hooks = {
  redraw: () => void;
  excludedModes: () => string[];
  /** The same, with "bus" if Muni's are hidden: for lists of departures, which have buses too. */
  hiddenModes: () => string[];
  /** Whether only buses call there. */
  busStop: (stop: Stop) => boolean;
  /** The last poll failed, so the fixes are from an earlier one. */
  feedDown(): boolean;
  /** Which feeds the server says are behind, if it does. */
  stale(): { muni: boolean; bart: boolean } | undefined;
  tile: (line: string, mode: string, service?: Fix["service"]) => { text: string; bg: string; fg: string };
  modeName: (mode: string) => string;
  select: (vehicleId: string, board: StationBoard) => void;
  /** The planner is in, or will not be. */
  ready: () => void;
  clearSelection: () => void;
  /** A station's board or a vehicle's card is open. */
  busy: () => boolean;
  /** Whether everything that calls there is switched off. */
  allHidden: (stop: Stop) => boolean;
  /** Switch the services at a stop back on. */
  showServices: (stop: Stop) => void;
  /** Where the rider has been going lately. */
  recents: () => Endpoint[];
  /** Open "Where to?". */
  search: (request: SearchRequest) => void;
  /** Open a station's board. */
  board: (station: Endpoint, back?: Pick<StationBoard, "direction" | "names">) => void;
  /** The page with the new home on it (new-home.ts), or undefined for today's. */
  newHome?: HTMLElement;
  /** Whether there is a live feed to list departures from. */
  live: boolean;
  focus: (ids?: Set<string>) => void;
};

const paths = {
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  person: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21c0-4 3.5-6 8-6s8 2 8 6",
  close: "M6 6l12 12M18 6 6 18",
  back: "M15 5l-7 7 7 7",
  swap: "M8 4v15M4 15l4 4 4-4M16 20V5M12 9l4-4 4 4",
};

export function icon(name: keyof typeof paths) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}

/** A round button with a picture on it. */
export function round(name: keyof typeof paths, action: () => void, label: string, cls = "") {
  const b = button("", action, `d-icon ${cls}`, label);
  b.append(icon(name));
  return b;
}

const minutes = (n: number) => n > 0 ? `${n} min` : "now";
const rides = (trip: Trip) => trip.legs.filter(l => l.kind === "ride");
/**
 * Seconds a ride waits for a train that is missing from the reports. The Worker asks for Muni's
 * positions every 150 s, so this allows for two bad answers in a row.
 */
const RIDE_GRACE = 330;
/** Enough of the map to see the stops around the rider and what is on its way to them. */
const NEAR_SCALE = 3;
/** Map units, about 25 m, that the rider goes before the list is worked out again. */
const MOVED = 2;
/** The map is still on the rider while they are this close to its middle, in map units or CSS px, whichever is more. */
const AT_RIDER = 10, AT_RIDER_PX = 30;
/** Map units that the middle of the map has to move to be a new place. */
const NEW_PLACE = 1;
/** How long the map rests before the list is worked out for where it stopped. */
const REST_MS = 200;
/** The new home's map is on the whole city up to this many times its widest view. Its middle is then no place to list. */
const WHOLE_CITY = 1.6;
/** Coming back after this long is opening the page again. */
const REOPENED_MS = 600_000;
/** Seconds after which a ride's last estimate is not called live. */
const OLD_ESTIMATE = 60;

export function cityTrips(root: HTMLElement, cam: SfCamera, hooks: Hooks) {
  const canvas = root.querySelector<HTMLCanvasElement>(".sf-map")!;
  const details = root.querySelector<HTMLElement>(".sf-stop")!;
  const directions = directionControl(chosen => {
    direction = chosen;
    updateBoard();
    rows.scrollTop = 0;
  });
  const tabs = el("div", "list-tabs");
  tabs.append(directions.root, el("span", "", "Arrives in"));
  tabs.lastElementChild!.setAttribute("aria-hidden", "true");
  const rows = el("div", "sf-arrivals panel-scroll");
  rows.setAttribute("role", "list");
  rows.setAttribute("aria-label", "Estimated departures");
  tabs.hidden = rows.hidden = true;
  details.append(tabs, rows);

  /** Marks the place that the list is about: the middle of the open part of the map. */
  const aim = el("div", "sf-aim");
  aim.setAttribute("aria-hidden", "true");
  const listed = () => near.root.dataset.view === "list" && !near.root.hidden && !stage && !stop;
  const note = el("div", "sf-note map-note");
  keepClear(note);
  note.setAttribute("role", "status");
  const panel = el("section", "sf-trip");
  panel.setAttribute("aria-label", "San Francisco trip planner");
  panel.hidden = note.hidden = true;
  const source: NearbySource = {
    service: a => caltrainService(a.mode, a.id),
    mode: hooks.modeName,
    badge: (a, service) => hooks.tile(a.line, a.mode, service as Fix["service"]),
  };
  const near = nearbyPanel(source, {
    locate() {
      asked = true;
      watch();
      updateNear();
      near.focus();
    },
    open(at, direction) {
      fromNear = (document.activeElement as HTMLElement | null)?.dataset.dep ?? "row";
      walkTo = looking ? undefined : at;
      const board = planner!.board(at, fixes, serverNow(), hooks.hiddenModes());
      hooks.board({ ...inCity({ ...at, detail: "Station" }) }, { direction, names: board.directions.map(d => d.name).join() });
    },
  }, !!hooks.newHome);

  // The panel that is there when no other is.
  const home = el("section", "sf-home");
  home.setAttribute("aria-label", "Plan a trip");
  const ask = button("", () => openSearch("to"), "sf-where", "Where to?");
  ask.append(icon("search"), el("span", "", "Where to?"));
  // The account's own script shows this for those who have one.
  const account = round("person", () => {}, "Account", "map-account");
  const bar = el("div", "home-bar");
  bar.append(ask, account);
  const recents = chipStrip({ className: "home-recents", label: "Recent places" });
  const around = hooks.newHome && homeList(hooks.newHome, near.root, () => homeSheet.set("tall"));
  if (around) home.append(bar, around.head, near.root, around.foot);
  else home.append(bar, recents.root, near.root);
  const status = el("div", "sr-only");
  status.setAttribute("role", "status");
  root.append(aim, home, panel, note, status);

  const homeSheet = new BottomSheet(home, { scroller: () => near.root, middle: around ? homeMiddle(innerWidth, innerHeight) : undefined, changed: () => {
    if (stage || stop || hooks.busy()) return;
    fit();
    hooks.redraw();
  } });
  const boardSheet = new BottomSheet(details, { scroller: () => rows, part: () => direction >= 0, changed: () => {
    if (!stop) return;
    fit();
    hooks.redraw();
  } });
  const tripSheet = new BottomSheet(panel, { scroller: () => panel.querySelector(".panel-scroll"), changed: () => {
    if (!stage) return;
    fit(true);
    hooks.redraw();
  } });

  let planner: CityPlanner | undefined;
  let failed = false;
  /** Every train and bus with times to list, and those of them that are on the map. */
  let fixes: Fix[] = [], drawn: Fix[] = [];
  let stop: Stop | undefined;
  let direction = -1;
  let directionNames = "";
  let me: Place | undefined;
  let locationError = "", refused = false, outside = false;
  let watching: number | undefined;
  /** The browser failed to find the rider before it ever had. It may yet, or asking again may help. */
  let unfound = false;
  /** It has found them since the watch began, in the city or not. */
  let heard = false;
  let centring = false;
  /** The search is waiting for the rider's location. */
  let located: ((result: Located) => void) | undefined;
  let stage: Stage | undefined;
  let from: Place | undefined, to: Place | undefined;
  let trips: Trip[] = [];
  let estimatedAt = 0;
  /** When trips that outlast a lost feed were planned, if not at `estimatedAt`. */
  const planned = new WeakMap<Trip, number>();
  /** The last answer of the feed. */
  let reportedAt = 0;
  let choice = 0;
  /** Where the rider is on the trip they started, the leg being the one on screen. */
  let progress: Progress = { step: 0, aboard: false };
  /** When the reports last had the train of the trip under way. */
  let followedAt = 0;
  /** What the screen says of that trip, to change it only when that does. */
  let told = "";
  /** The part of it that a screen reader last heard. */
  let announced = "";
  /** The coming train that the map was last fitted to, on a trip under way. */
  let framed = "";
  /** The sheet lists the stops ahead on board. */
  let listing = false;
  /** The train whose card asked for this trip, which stays on it until it starts or other trips are asked for. */
  let riding: string | undefined;
  let ridingDirection: number | null = null;
  /** When that train was first missing from the reports. */
  let missing: number | undefined;
  let noticeTimer = 0;
  let live = false;
  /** The browser would ask before it says where the rider is, so wait for them to choose that. */
  let permission: PermissionState | undefined;
  /** The rider asked for the departures near them, and no fix has come yet. */
  let asked = false;
  /** The map has gone to the rider once, on opening. */
  let shown = false;
  let leftAt = 0;
  /** Where the rider was when the list was last worked out. */
  let listedAt: Place | undefined;
  let polled = false;
  let buses: BusRoute[] | undefined;
  let busesFailed = false;
  /** The row of the list that the open board came from. Closing it takes the map back to what the list is about. */
  let fromNear = "";
  /** The stop whose board came from the list around the rider, and how far it is. */
  let walkTo: { name: string; walk: number } | undefined;
  /** The map makes room for the list. */
  let open = false;
  /** Its scale before a trip was framed on it. */
  let scaleBefore: number | undefined;
  /** The place that the map was moved to, when the rider isn't there. */
  let looking: Place | undefined;
  /** The place that the list is about: what the map has at the ring while the list is open. */
  let settled: Point | undefined;
  /** Until the map has rested, after it was moved. */
  let resting = 0;
  /** It was moved before the planner was in. */
  let early = false;

  const wholeCity = () => !!around && cam.scale < cam.min * WHOLE_CITY;

  /** The map was moved for the rider, so where it is now says nothing about where they want to look. */
  function settle() {
    clearTimeout(resting);
    resting = 0;
    settled = cam.world(cam.middle);
  }

  /** The rider moved the map. Once it rests somewhere else, that is what the list is about. */
  function moved() {
    clearTimeout(resting);
    resting = window.setTimeout(() => {
      resting = 0;
      if (!planner) early = true;
      if (!live || root.hidden || !hooks.live || !planner || stage || stop || hooks.busy() || !cam.width) return;
      if (me && !looking && wholeCity()) return;
      const at = cam.world(cam.middle);
      const away = (p: Point) => Math.hypot(p.x - at.x, p.y - at.y);
      if (settled && away(settled) < NEW_PLACE) return;
      settled = at;
      const next = me && away(me) <= Math.max(AT_RIDER, AT_RIDER_PX / cam.scale) ? undefined : planner.placeAt(at);
      if (!next && !looking) return;
      looking = next;
      // The map is where the rider put it, also once their location is in.
      shown = true;
      updateNear();
      hooks.redraw();
    }, REST_MS);
  }

  /** The ring is on the place that the list is about, or follows a hand. With the whole city in view it can be on neither. */
  function showAim() {
    const at = cam.world(cam.middle), { x, y } = cam.middle;
    aim.style.left = `${x}px`;
    aim.style.top = `${y}px`;
    aim.classList.toggle("on", !!looking && listed() && (!!resting || !settled || Math.hypot(at.x - settled.x, at.y - settled.y) < NEW_PLACE));
  }

  /** The zoom buttons keep the place that the list is about at the ring, and bring it back there from a view of the whole city. */
  function zoom(factor: number) {
    if (settled && listed() && !resting && !stage && !hooks.busy()) {
      // For the rider's own list that is where they are, also after a nudge or a few steps.
      if (!looking && me) settled = { x: me.x, y: me.y };
      cam.move(settled, cam.middle, cam.scale * factor);
      showAim();
    } else {
      cam.zoom(factor, cam.middle);
      shifted();
    }
  }

  /** A button, a board or a card moved the map. That alone doesn't open the list for someone without a location. */
  function shifted() {
    if (resting || looking || me) moved();
    else settle();
  }

  /** The screen has another size. The place that the list is about stays at the ring. */
  function resized() {
    if (around) homeSheet.middle = homeMiddle(cam.width, cam.height);
    if (resting) return moved();
    // The new home's whole city is framed again by the map itself.
    if (around && cam.framed) return;
    // While the list is away, the place waits for it to come back.
    if (settled && (!listed() || hooks.busy())) return;
    if (settled) {
      // With the whole city in view it may not get there, and waits for the next zoom.
      cam.move(settled, cam.middle, cam.scale);
      showAim();
    } else settle();
  }

  function nearView(): NearbyView | undefined {
    if (!live || !hooks.live || !permission || stage) return;
    const here = looking ?? me;
    if (here) {
      if (!planner) return;
      if (!polled) return { kind: "wait", message: "Loading departures…" };
      const stops = planner.nearby(here, fixes, serverNow(), hooks.hiddenModes(), !!looking);
      if (!stops.length && !buses && !busesFailed && !hooks.feedDown()) return { kind: "wait", message: "Loading departures…" };
      return { kind: "list", stops, at: looking?.name, empty: hooks.feedDown() ? "Live departures are unavailable right now." :
        busesFailed && !hooks.hiddenModes().includes("bus") ? "No trains to catch nearby right now. Bus times couldn’t be loaded." :
        looking ? "Nothing leaves near here right now." : "Nothing to catch nearby right now." };
    }
    if (unfound) return { kind: "wait", message: "Can’t find your location yet. Still trying…" };
    const away = refused ? "Location is off. Move the map to see what’s leaving there." :
      "Location is unavailable. Move the map to see what’s leaving there.";
    if (locationError) return { kind: "wait", message: outside ? "You’re outside San Francisco. Move the map to look around." : away };
    if (asked || watching !== undefined || permission === "granted") return { kind: "wait", message: "Finding your location…" };
    if (permission === "denied") return { kind: "wait", message: "Location is off. Move the map to see what’s leaving there." };
    return navigator.geolocation ? { kind: "ask" } : { kind: "wait", message: away };
  }

  function updateNear() {
    // Hidden behind a board or a card, which has the map's insets.
    if (stop) return;
    const view = nearView();
    listedAt = me;
    near.render(view);
    around?.update(looking?.name, view?.kind === "list" ? view.stops.map((stop): NearGroup =>
      ({ name: stop.name, lines: steady(stop.lines).map(l => ({ badge: source.badge(l.times[0]!).text, first: nearbyRow(stop, l, source, true).first })) })) : []);
    // Away from the page or on the other map, there is nothing to measure. The map goes back to its place later.
    if (!live || root.hidden) {
      open = false;
      return;
    }
    // An open card, board or trip has the map until it closes.
    if (stage || hooks.busy()) return;
    const back = !open;
    open = view?.kind === "list";
    fit();
    if (open && !shown) {
      // On opening only. Later the map stays where it is.
      shown = true;
      // The new home stays on the whole city. Its zoom buttons go to the rider.
      if (around) settled = { x: me!.x, y: me!.y };
      else {
        cam.move(me!, cam.middle, Math.max(NEAR_SCALE, cam.scale));
        settle();
      }
      hooks.redraw();
    } else if (open && back && settled) {
      cam.move(settled, cam.middle, scaleBefore ?? cam.scale);
      scaleBefore = undefined;
      hooks.redraw();
    }
    showAim();
  }

  function notice(message: string) {
    clearTimeout(noticeTimer);
    note.textContent = message;
    note.hidden = !message;
    if (message) noticeTimer = window.setTimeout(() => note.hidden = true, 4500);
  }

  let recentKey = "";
  /** The map as the trip was last fitted to it. */
  let tripView: { width: number; height: number; ox: number; oy: number; scale: number } | undefined;
  function updateRecents() {
    const list = hooks.recents().filter(e => e.name !== "My location").slice(0, 3);
    const key = list.map(e => e.name).join("|");
    if (key === recentKey) return;
    recentKey = key;
    recents.update(list.map(e => button(e.name, () => void goRecent(e), "d-chip", `Go to ${e.name}`)));
  }
  updateRecents();
  // The page has emptied its list by now.
  addEventListener(FORGOTTEN, updateRecents);

  /** Plan a trip to a recent place from where the rider is, or ask for a start. */
  async function goRecent(place: Endpoint) {
    if (!planner) await load();
    const start = me ?? from;
    if (start && start.name !== place.name) return plan({ ...inCity(start), me: start.name === "My location" }, place);
    from = undefined;
    openSearch("from", place);
  }

  async function load() {
    let module: CityPlanner;
    try {
      module = await cityPlanner();
    } catch {
      failed = true;
      hooks.ready();
      notice("Couldn’t load the trip planner. Try again.");
      return;
    }
    if (planner) return;
    planner = module;
    if (buses) planner.setBuses(buses);
    hooks.ready();
    if (stop) updateBoard(true);
    if (early) moved();
  }

  function stopWatch() {
    if (watching !== undefined) {
      navigator.geolocation.clearWatch(watching);
      // What it said goes with it. After a refusal there is no watch, and the refusal still holds.
      locationError = "";
    }
    watching = undefined;
    unfound = heard = false;
  }

  // Only the blue dot follows later fixes. Keep a chosen trip start still
  // while comparing routes and never persist a user's location or query.
  function position(place?: Place, message = "", why?: "off" | "outside") {
    me = place;
    refused = why === "off";
    outside = why === "outside";
    locationError = message;
    if (centring || asked) notice(message);
    if (centring) {
      if (place) {
        hooks.clearSelection();
        looking = undefined;
        updateNear();
        cam.move(place, cam.middle, Math.max(2, cam.scale));
        settle();
      }
    }
    centring = false;
    located?.(place ? { place: { ...inCity(place), me: true } } : { note: message });
    located = undefined;
    asked = false;
    updateRecents();
    // Every fix moves the dot. The list waits for a few steps, or for the next reports.
    if (!me || !listedAt || Math.hypot(me.x - listedAt.x, me.y - listedAt.y) > MOVED) updateNear();
    hooks.redraw();
  }

  function watch() {
    const wanted = centring || located || asked;
    if (me && wanted) return position(me);
    if (!navigator.geolocation) return position(undefined, "Location is unavailable. Choose a starting point.");
    if (centring) notice("Finding your location…");
    if (wanted && unfound) stopWatch();
    if (!live || watching !== undefined) {
      if (wanted && locationError) position(undefined, locationError, refused ? "off" : outside ? "outside" : undefined);
      return;
    }
    const id = navigator.geolocation.watchPosition(async ({ coords }) => {
      if (!planner) await load();
      if (!live || watching !== id || !planner) return;
      unfound = false;
      heard = true;
      const place = planner.locate(coords.latitude, coords.longitude);
      if (place) position(place);
      else position(undefined, "Outside San Francisco. Choose a starting point in the city.", "outside");
    }, error => {
      if (!live || watching !== id) return;
      if (error.code === 1) {
        stopWatch();
        const listed = !!me;
        position(undefined, "Location is off. Choose a starting point.", "off");
        if (listed) notice(locationError);
        return;
      }
      // The browser keeps trying after any other error, such as a slow fix indoors. Until it has one
      // the rider is most likely still where they last were.
      if (heard) return;
      unfound = true;
      position(undefined, "Location unavailable. Choose a starting point.");
    }, { timeout: 10_000, maximumAge: 20_000, enableHighAccuracy: true });
    watching = id;
    locationError = "";
    updateRecents();
    updateNear();
  }

  function sync(active: boolean) {
    if (live && !active) leftAt = Date.now();
    if (active && leftAt && Date.now() - leftAt > REOPENED_MS) {
      shown = false;
      looking = undefined;
    }
    live = active;
    // The other map's search adds to them too.
    updateRecents();
    if (!active) {
      stopWatch();
      asked = false;
      missing = undefined;
      if (located || centring) {
        position(undefined, "Location unavailable. Choose a starting point.");
        locationError = "";
      }
      me = undefined;
      updateNear();
      return;
    }
    if (!planner) void load();
    if (!navigator.permissions) permission = "prompt";
    navigator.permissions?.query({ name: "geolocation" }).then(p => p.state, (): PermissionState => "prompt").then(state => {
      permission = state;
      if (live && state === "granted") watch();
      updateNear();
    });
    updateNear();
  }

  function caltrainService(mode: string, id: string) {
    if (mode === "train" && id) return fixes.find(f => f.id === id)?.service;
  }

  function updateBoard(center = false) {
    if (!stop || !planner) return;
    rows.hidden = false;
    const board = planner.board(stop, fixes, serverNow(), hooks.hiddenModes());
    const names = board.directions.map(d => d.name);
    // A shared stop can switch from e.g. Inbound to East Bay when a mode is hidden.
    if (names.join() !== directionNames) {
      directionNames = names.join();
      direction = -1;
    }
    directions.update(board.directions, direction);
    tabs.hidden = false;
    const name = stop.name;
    const leaving = board.arrivals.filter(a =>
      (direction === -1 || a.direction === direction) && !endsAt(a.destination, name));
    hooks.focus(new Set(leaving.map(a => a.id)));
    if (leaving.length) {
      const items = cityRows(leaving, {
        directions: names,
        service: a => caltrainService(a.mode, a.id),
        mode: hooks.modeName,
        badge: (a, service) => hooks.tile(a.line, a.mode, service as Fix["service"]),
      }).map(r => departureItem(r, cityRowLabel(r), drawn.some(f => f.id === r.vehicleId) ? () =>
        hooks.select(r.vehicleId, { stop: stop!, direction, names: directionNames, row: r.key }) : undefined));
      replaceDepartures(rows, items);
    } else {
      // Keep the station open so restoring a service immediately restores its board.
      const hidden = !names.length && hooks.allHidden(stop);
      const message = hidden ? "The services here are hidden." :
        hooks.feedDown() ? "Live departures are unavailable right now." :
        hooks.busStop(stop) ? "No buses are on their way here right now." :
        // Without a direction there is no telling whether anything leaves.
        names.length ? "Nothing leaves here in the next hour." : "Arrival estimates unavailable right now.";
      rows.replaceChildren(el("p", "sf-empty", message));
      if (hidden) rows.append(button("Show them", () => hooks.showServices(stop!), "d-btn quiet wide"));
      tabs.hidden = !names.length;
    }
    if (center) fit();
    hooks.redraw();
  }

  /** Open a station's board, as it was left when coming `back` from one of its vehicles, or close it. */
  function station(next?: Stop, back?: Pick<StationBoard, "direction" | "names">) {
    stop = next;
    direction = back?.direction ?? -1;
    directionNames = back?.names ?? "";
    tabs.hidden = rows.hidden = true;
    hooks.focus();
    if (!next) {
      updateNear();
      fit();
      if (fromNear && !hooks.busy()) {
        fromNear = "";
        const at = looking ?? me;
        if (at && listed()) {
          cam.move(at, cam.middle, cam.scale);
          settle();
        }
      }
      shifted();
    }
    if (next) {
      centring = false;
      details.querySelector(".d-sub")!.textContent = walkTo?.name === next.name ? walkTo.walk ? `${walkTo.walk} min walk from you` : "You’re here" : "";
      boardSheet.level = "middle";
      if (planner) updateBoard(true);
      else {
        fit();
        void load();
      }
    }
  }

  /** Undefined until the planner is in. */
  function nextStops(route: Parameters<CityPlanner["nextStops"]>[0], fix: Fix) {
    return planner ? planner.nextStops(route, fix, serverNow()) : failed ? [] : undefined;
  }

  const asPlace = ({ name, x, y }: Point & { name: string }): Place => ({ name, detail: "Station", x, y });

  /** Offer a trip on a train, from its next stop to a later one. */
  function ride(first: NextStop, last: NextStop, vehicleId: string) {
    if (!planner) return;
    hooks.clearSelection();
    from = asPlace(first);
    to = asPlace(last);
    trips = [];
    riding = vehicleId;
    ridingDirection = null;
    followRide("options");
  }

  /** Plan the ride again from where its train is now, or give it up once the train can't be taken. */
  function followRide(view: Stage, silent = false) {
    if (trips.some(t => t.legs.some(l => hooks.excludedModes().includes(l.mode)))) return calculate();
    // Without signal there is no telling, however long it takes. Keep the last estimate.
    if (trips.length && hooks.feedDown()) {
      missing = undefined;
      return display(view, silent);
    }
    const now = serverNow();
    const train = fixes.find(f => f.id === riding);
    const { trip, next, direction } = train ? planner!.ride(train, to!, now, ridingDirection) : { trip: null, next: null, direction: null };
    if (trip) {
      const [leg] = trip.legs;
      from = asPlace({ ...leg!.path[0]!, name: leg!.from });
      trips = [trip];
      choice = 0;
      estimatedAt = now;
      missing = undefined;
      ridingDirection = direction;
      return display(view, silent);
    }
    // One bad report or empty feed is not the end of the ride. Keep the last estimate meanwhile.
    if (next === null && trips.length) {
      missing ??= now;
      if (now - missing < RIDE_GRACE) return display(view, silent);
    }
    notice(next === to!.name ? `That train’s next stop is ${next}.` : `That train can no longer take you to ${to!.name}.`);
    calculate();
  }

  /** Every way there, with the train it was planned on still chosen. */
  function otherTrips() {
    const id = riding;
    if (id) {
      estimate(true);
      choice = Math.max(0, trips.findIndex(t => t.legs.some(l => l.vehicleId === id)));
    }
    display("options");
  }

  function end() {
    stage = undefined;
    // The map goes back to the place of the list, so a move from before that has nothing to say.
    clearTimeout(resting);
    resting = 0;
    status.textContent = announced = "";
    panel.replaceChildren();
    panel.hidden = true;
    delete root.dataset.planning;
    trips = [];
    choice = 0;
    riding = missing = undefined;
    to = undefined;
    if (from?.name === "My location") from = undefined;
    updateRecents();
    hooks.focus();
    updateNear();
    fit();
    hooks.redraw();
    ask.focus({ preventScroll: true });
  }

  function openSearch(first: Step, going?: Endpoint) {
    if (!from && me) from = me;
    const start = from && { ...inCity(from), me: from.name === "My location" };
    hooks.search({
      step: first,
      from: start ?? null,
      to: going ?? (to ? inCity(to) : null),
      note: start ? null : locationError || (navigator.geolocation ? null : "Location is unavailable. Choose a starting point."),
      corridor: null,
      locate: navigator.geolocation ? () => new Promise(resolve => {
        located = resolve;
        watch();
      }) : null,
      locating: !start && !locationError && !!navigator.geolocation,
      onDone: plan,
      onBoard: hooks.board,
    });
  }

  async function plan(start: Endpoint, destination: Endpoint) {
    hooks.clearSelection();
    if (!planner) await load();
    if (!planner) return;
    from = toCity(planner, start) ?? undefined;
    to = toCity(planner, destination) ?? undefined;
    if (from && to) calculate();
  }

  /** `keep` has the trips on screen outlast a lost feed. Not for another pair of places. */
  function estimate(keep = false) {
    const before = keep ? pending() : [];
    riding = missing = undefined;
    if (!planner || !from || !to) return;
    estimatedAt = serverNow();
    trips = held(before, planner.trips(from, to, fixes, estimatedAt, hooks.excludedModes(), planner.working(fixes, estimatedAt, hooks.stale())));
    choice = 0;
  }

  const base = (trip: Trip) => planned.get(trip) ?? estimatedAt;
  /** When a trip's train leaves, if one was in sight. */
  const known = (trip: Trip) => rides(trip)[0]?.vehicleId ? rides(trip)[0]!.startAt : undefined;

  /** Without the feed, the trips whose train has yet to leave. */
  function pending() {
    const now = serverNow(), hidden = hooks.excludedModes();
    if (!hooks.feedDown()) return [];
    const still = trips.filter(t => (known(t) ?? 0) > now && !rides(t).some(l => hidden.includes(l.mode)));
    for (const trip of still) planned.set(trip, base(trip));
    return still;
  }

  /** `fresh` with those in place of the same routes: planned from old reports, their known times would become a guess. */
  function held(before: Trip[], fresh: Trip[]) {
    const { routeKey } = planner!, keys = new Set(fresh.map(routeKey));
    return [...before.filter(t => !keys.has(routeKey(t))), ...fresh.map(t => before.find(b => routeKey(b) === routeKey(t)) ?? t)];
  }

  /** Whether a trip's train was last heard of too long ago to call its times live. */
  function old(trip: Trip) {
    const at = hooks.feedDown() ? Math.min(base(trip), reportedAt) : base(trip);
    return (!!riding || (hooks.feedDown() && known(trip) !== undefined)) && serverNow() - at > OLD_ESTIMATE;
  }

  /** Minutes until a trip gets there, however long ago it was planned. */
  const left = (trip: Trip) => minutes(Math.max(0, trip.minutes - Math.round((serverNow() - base(trip)) / 60)));

  function calculate() {
    estimate();
    display("options");
  }

  /** What a line is on the map: its color, and its name in a few letters. */
  const tileOf = (leg: Leg) => hooks.tile(leg.line, leg.mode, caltrainService(leg.mode, leg.vehicleId));
  function lineBadge(leg: Leg) {
    const { text, bg, fg } = tileOf(leg);
    const badge = el("span", "ln", text);
    badge.dataset.badge = badgeShape(text);
    badge.style.background = bg;
    badge.style.color = fg;
    return badge;
  }

  /** When to set off for a trip, or what is known of it. */
  function leaving(trip: Trip): { text: string; tone: "live" | "now" | "" } {
    const [ride] = rides(trip), [first] = trip.legs;
    if (!ride) return { text: `${left(trip)} walk`, tone: "" };
    if (!ride.vehicleId || ride.startAt === undefined) return { text: `About ${left(trip)}`, tone: "" };
    const at = first!.kind === "walk" ? first!.startAt ?? ride.startAt : ride.startAt;
    const n = Math.max(0, Math.floor((at - serverNow()) / 60));
    const verb = first!.kind === "walk" ? "Leave" : "Board";
    const live = isLive(ride) && !old(trip);
    return { text: `${n ? `${verb} in ${live ? "" : "~"}${n} min` : `${verb} now`}${live ? "" : ", estimated"}`, tone: !live ? "" : n ? "live" : "now" };
  }

  /** When to be where, for a trip in the list. */
  function whenAndWhere(trip: Trip) {
    const [ride, change] = rides(trip);
    if (!ride) return `${(trip.legs.reduce((n, l) => n + l.metres, 0) / 1609).toFixed(1)} miles on foot`;
    const then = change ? `. Change at ${ride.to}` : "";
    if (!ride.vehicleId || ride.startAt === undefined) return `From ${ride.from}${then}. No ${named(ride)} in sight yet, so this is a guess`;
    const line = `${named(ride)} toward ${ride.destination} leaves ${clockTime(ride.startAt)}`;
    return `${trip.legs[0]!.kind === "walk" ? `Be at ${ride.from} by ${clockTime(ride.startAt - (ride.platform ?? 0) * 60)}, ${line}` : `${line} from ${ride.from}`}${then}`;
  }

  /** The parts of a trip, as long as they take. */
  function legBar(trip: Trip) {
    const strip = el("span", "sf-legs");
    for (const leg of trip.legs) {
      if (leg.kind === "walk" && !leg.minutes) continue;
      const part = el("span", leg.kind === "walk" ? "" : "ride");
      part.style.flexGrow = String(Math.max(1, leg.minutes));
      if (leg.kind === "ride") {
        const { text, bg, fg } = tileOf(leg);
        part.style.background = bg;
        part.style.color = fg;
        part.append(el("b", "", text));
      }
      part.append(`${leg.minutes} min`);
      strip.append(part);
    }
    return strip;
  }

  function option(trip: Trip, index: number) {
    const open = index === choice;
    const box = el("div", `sf-option${open ? " open" : ""}`);
    box.setAttribute("role", "listitem");
    const pick = button("", () => {
      choice = index;
      display("options");
    }, "sf-pick");
    pick.dataset.focus = planner!.routeKey(trip) + index;
    pick.setAttribute("aria-expanded", String(open));
    const { text, tone } = leaving(trip), about = whenAndWhere(trip);
    const arrive = `Arrive ${clockTime(base(trip) + 60 * trip.minutes)}`;
    const when = el("strong", "sf-leave", text);
    when.dataset.tone = tone;
    if (tone) when.classList.add("sf-live");
    const parts = trip.legs.filter(l => l.kind === "ride" || l.minutes).map(l => `${l.kind === "walk" ? "walk" : named(l)} ${l.minutes} minutes`).join(", ");
    pick.setAttribute("aria-label", `${text.replace("~", "about ")}, ${arrive.toLowerCase()}. ${parts}. ${about}.`);
    pick.append(when, el("span", "sf-arrive", arrive), legBar(trip), el("span", "sf-plan", about));
    box.append(pick);
    if (open) {
      const start = button("Start this trip", () => {
        missing = undefined; // The trip is followed on its own trains until the rider comes back.
        followedAt = estimatedAt;
        goTo(0);
      }, "sf-start d-btn wide");
      start.dataset.focus = "start";
      box.append(start);
    }
    return box;
  }

  /** Where the rider's train is, and the stops between it and where it matters: theirs, or where they get off. */
  function track(ride: Leg, aboard: boolean) {
    const box = el("div", "sf-track");
    const seen = trainNow(ride, aboard, serverNow());
    let names: string[] = [];
    if (aboard) names = ahead(ride, serverNow()).map(c => c.name);
    else if (ride.train?.away && !ride.train.waiting) names = [...Array<string>(ride.train.away - 1).fill(""), ride.from];
    if (seen) {
      const text = el("p", "sf-train", seen.where);
      text.append(el("small", "", seen.detail));
      box.append(text);
    }
    if (names.length) {
      const line = el("div", "sf-stopline");
      line.setAttribute("aria-hidden", "true");
      line.style.setProperty("--line", tileOf(ride).bg);
      const node = (dot: HTMLElement, name: string, cls = "") => {
        const n = el("div", cls);
        n.append(dot, el("span", "", name));
        line.append(n);
      };
      node(lineBadge(ride), aboard ? "You" : "", "at");
      const last = names.pop()!;
      // The next stop, and how many more there are where they don't fit.
      const shown = names.length > 3 ? names.slice(0, 1) : names;
      for (const name of shown) node(el("i"), name);
      if (names.length > shown.length) node(el("i", "gap"), `${names.length - shown.length} more`);
      node(el("i"), last, "end");
      box.append(line);
    }
    return box;
  }

  /** Go to a leg of the trip under way. A walk after the first starts now, whenever its train was due. */
  function goTo(step: number, back = false) {
    let trip = trips[choice]!;
    const leg = trip.legs[step]!, now = serverNow();
    if (leg.kind === "walk" && step && !back) {
      trip = { ...trip, legs: trip.legs.map((l, i) => i === step ? { ...l, startAt: now, endAt: now + l.minutes * 60 } : l) };
      setTrip(trip);
    }
    progress = { step, aboard: boarded(trip, step, now) };
    followTrip();
    display("guidance");
  }

  function setTrip(trip: Trip) {
    planned.set(trip, base(trips[choice]!));
    trips = trips.map((t, i) => i === choice ? trip : t);
  }

  /** Bring the trip under way up to date, on its own trains. Without the feed it runs on the clock. */
  function followTrip() {
    const now = serverNow();
    if (planner && fixes.length && !hooks.feedDown()) {
      // A trip planned from somewhere else starts there, not where the phone is.
      const here = from?.name === "My location" || progress.step ? me : undefined;
      const before = trips[choice]!;
      let trip = planner.follow(before, progress.step, false, fixes, now, here);
      // A train that was due may be late and still on its way, so nobody is on it yet.
      if (progress.on) trip = planner.follow(before, progress.step, true, fixes, now, here);
      else if (progress.aboard && !slipped(before, trip, progress.step, now)) trip = planner.follow(before, progress.step, true, fixes, now, here);
      if (here && trip.legs[progress.step]!.kind === "walk") progress.walkFrom ??= trip.legs[progress.step]!.minutes;
      // A train that has dropped out of the reports keeps its last times, which soon stop being live.
      const train = rideOf(trip, progress.step)?.vehicleId;
      if (!train || fixes.some(f => f.id === train && now - f.time < liveSeconds(f.line))) {
        setTrip(trip);
        planned.set(trip, followedAt = now);
      } else setTrip({ ...trip, minutes: before.minutes });
    }
    progress.aboard = !!progress.on || boarded(trips[choice]!, progress.step, now);
  }

  /** What the rider has to do now, and the next train if theirs may have left without them. */
  function guidanceNow() {
    const trip = trips[choice]!, now = serverNow();
    progress.aboard = !!progress.on || boarded(trip, progress.step, now);
    const fresh = !hooks.feedDown() && now - followedAt <= OLD_ESTIMATE;
    return { train: trainNow(rideOf(trip, progress.step), progress.aboard, now), says: guide(trip, progress, now, fresh), missed: progress.on ? undefined : nextRide(trip, progress, now),
      stops: progress.aboard ? ahead(trip.legs[progress.step]!, now).length : 0 };
  }

  // The countdown runs between reports, and without them.
  setInterval(() => {
    if (live && stage === "guidance" && JSON.stringify(guidanceNow()) !== told) display("guidance", true);
  }, 1000);

  function guidePanel() {
    const now = guidanceNow(), { says, missed } = now;
    told = JSON.stringify(now);
    const box = el("div", "sf-guide");
    if (!says) return box;
    const kicker = el("p", "sf-kicker", says.kicker);
    kicker.dataset.tone = says.tone;
    const [, number, unit] = /^(~?\d+) (.+)$/.exec(says.number) ?? [];
    const count = el("p", "sf-count d-count", number ?? says.number);
    if (unit) count.append(el("span", "d-unit", ` ${unit}`));
    const title = el("h2", "d-heading", says.title);
    title.tabIndex = -1;
    box.append(kicker, count, title, el("p", "d-sub", says.detail));
    // Say what changed, but not every minute.
    const news = says.kicker.replace(/\d+ min/, "");
    if (news !== announced) status.textContent = `${says.kicker}. ${says.number}. ${says.title}`;
    announced = news;
    if (missed) {
      const { mode } = rideOf(trips[choice]!, progress.step)!;
      box.append(button(`Missed it? Take the ${named({ line: missed.line, mode })} at ${clockTime(missed.startAt)}`, () => {
        progress.on = false;
        const trip = onNext(trips[choice]!, progress.step, missed);
        setTrip(trip);
        progress.aboard = false;
        // A trip on a chosen train is on this one from now on.
        if (riding) {
          riding = missed.vehicleId;
          ridingDirection = null;
          missing = undefined;
        }
        followTrip();
        display("guidance");
      }, "sf-missed d-chip"));
    }
    return box;
  }

  /** The parts of the trip on the map, with the way that the next train comes to the rider. */
  function currentLegs(): MapLeg[] {
    const trip = trips[choice];
    if (!trip) return [];
    const guiding = stage === "guidance";
    const legs = guiding ? trip.legs.slice(progress.step, progress.step + 1) : trip.legs;
    const ride = guiding && progress.aboard ? undefined : rideOf(trip, guiding ? progress.step : 0);
    return ride?.vehicleId && ride.train ? [{ ...ride, to: ride.from, path: ride.train.path, approach: true }, ...legs] : legs;
  }

  const coming = () => stage === "guidance" ? currentLegs().find(l => l.approach)?.vehicleId ?? "" : "";
  const trainsShown = () => currentLegs().map(l => l.vehicleId).filter(Boolean);

  /** `keep` leaves the map where the rider has moved it, if they have, for a panel that only changed its height. */
  function fit(keep = false) {
    if (root.hidden) return;
    const at = tripView, own = keep && !!at && cam.width === at.width && cam.height === at.height &&
      (cam.ox !== at.ox || cam.oy !== at.oy || cam.scale !== at.scale);
    const legs = currentLegs(), sheet = stop ? boardSheet : stage ? tripSheet : homeSheet;
    // The list grows and shrinks with its departures, which is no reason to move the map.
    const { left, bottom } = sheet.room(!stop && !stage && listed());
    // The demo has a bar along the bottom and none of these panels.
    cam.makeRoom(left, bottom || parseFloat(getComputedStyle(root).getPropertyValue("--footer-h")) || 0);
    // Also when the rider's own view stays: the location button frames the trip, not the next train to take over.
    framed = coming();
    if (stop) cam.move(stop, cam.middle, cam.scale);
    else if (legs.length && !own) {
      fitTrip(cam, legs, drawn);
      tripView = { width: cam.width, height: cam.height, ox: cam.ox, oy: cam.oy, scale: cam.scale };
    }
    showAim();
  }

  /** What the rider presses to go on, in their own words. */
  function onward(trip: Trip): { text: string; go(): void } {
    const { step, aboard } = progress, leg = trip.legs[step]!, last = step + 1 === trip.legs.length;
    const ride = rideOf(trip, step);
    if (last && (leg.kind === "walk" || aboard)) return { text: "Finish", go: end };
    if (leg.kind === "walk") return { text: `I’m at ${ride!.from}`, go: () => goTo(step + 1) };
    if (!aboard) return { text: `I’m on ${leg.mode === "train" ? "" : "the "}${named(leg)}`, go: () => {
      progress.on = true;
      followTrip();
      display("guidance");
    } };
    return { text: `I’m off the ${leg.mode === "f" ? "streetcar" : leg.mode === "cable" ? "cable car" : "train"}`, go: () => goTo(step + 1) };
  }

  // Keep focus and scroll stable during the feed's 15-second refresh.
  function display(next: Stage, refresh = false) {
    const focus = (document.activeElement as HTMLElement | null)?.dataset.focus, inside = panel.contains(document.activeElement);
    const preserve = refresh || (stage === next && next === "options");
    const scroll = panel.querySelector(".panel-scroll")?.scrollTop ?? 0;
    // Closing the trip brings the list back, and the map with it.
    if (open) scaleBefore = cam.scale;
    open = false;
    if (stage !== next) {
      tripSheet.level = "middle";
      // Trips to choose from are a list. What to do next is only as tall as it is.
      tripSheet.middle = next === "options" ? .66 : 1;
    }
    stage = next;
    root.dataset.planning = next;
    panel.hidden = false;
    const trip = trips[choice], guidance = next === "guidance";
    const head = el("div", "panel-head"), body = el("div", "panel-scroll");
    const close = round("close", end, guidance ? "End trip" : "Close trip planner");
    close.dataset.focus = "close";
    if (guidance) head.append(guidePanel(), close);
    else {
      const titles = el("div"), title = el("h2", "d-title", to!.name);
      title.tabIndex = -1;
      const start = button("from ", () => openSearch("from"), "sf-from", `Change trip, from ${from!.name} to ${to!.name}`);
      start.append(el("span", from!.name === "My location" ? "me" : "", from!.name));
      start.dataset.focus = "from";
      titles.append(title, start);
      head.append(titles, close);
    }
    if (hooks.feedDown() && trip) {
      const from = !guidance && trips.some(t => known(t) !== undefined) ? ` Times are from ${clockTime(Math.min(reportedAt, base(trip)))}.` : "";
      body.append(el("p", "sf-lost", `Live positions unavailable.${from}`));
    }
    let actions: HTMLElement | undefined;
    if (!trip) {
      // Without any reports the planner lists what would run. Only an agency known to be reporting has lines left out.
      const closed = planner!.trips(from!, to!, [], serverNow(), hooks.excludedModes()).length > 0;
      body.append(el("p", "sf-empty", closed ?
        "No trains are reporting on this route right now. They may have stopped for the night." :
        hooks.excludedModes().length ? "No trips found with the services that are switched on. Check map settings." : "No trips found right now."),
        button("Change places", () => openSearch("to"), "d-btn quiet wide"));
      hooks.focus();
    } else {
      hooks.focus(new Set(trainsShown()));
      if (!guidance) {
        const list = el("div", "sf-options");
        list.setAttribute("role", "list");
        list.append(...trips.map(option));
        if (trips.some(old)) body.append(el("p", "sf-estimate", "Updating…"));
        body.append(list);
        if (riding) {
          const others = button("Other trips", otherTrips, "d-btn quiet wide");
          others.dataset.focus = "others";
          body.append(others);
        }
      } else {
        const ride = rideOf(trip, progress.step);
        if (ride) body.append(track(ride, progress.aboard));
        actions = el("div", "sf-actions");
        const { text, go } = onward(trip);
        const back = round("back", () => {
          if (progress.on) {
            progress.on = false;
            followTrip();
            display("guidance");
          } else if (progress.step) goTo(progress.step - 1, true);
          else {
            display("options");
            replan();
          }
        }, "Back");
        back.dataset.focus = "back";
        const onto = button(text, go, "sf-next d-btn wide");
        onto.dataset.focus = "next";
        actions.append(back, onto);
      }
    }
    tripSheet.fill(head, ...(body.childElementCount ? [body] : []), ...(actions ? [actions] : []));
    if (preserve) {
      if (inside) (panel.querySelector<HTMLElement>(focus ? `[data-focus="${CSS.escape(focus)}"]` : "h2") ?? panel.querySelector("h2")!).focus({ preventScroll: true });
      body.scrollTop = scroll;
    } else panel.querySelector("h2")!.focus({ preventScroll: true });
    tripSheet.fit();
    // The train's own stops take the place of its way here as it leaves.
    const grown = guidance && progress.aboard !== listing;
    listing = guidance && progress.aboard;
    // Another train can be anywhere. Once the rider is on theirs there is none to fit.
    if (!refresh || grown || (coming() && framed !== coming())) fit();
    hooks.redraw();
  }

  function update(vehicles: Fix[], upcoming: Upcoming[]) {
    drawn = vehicles;
    // The corner of the map is far from every track, so the planner goes by their times alone.
    fixes = [...vehicles, ...upcoming.map(t => ({ ...t, x: 0, y: 0, angle: 0 }))];
    polled = true;
    if (!hooks.feedDown()) reportedAt = serverNow();
    replan();
  }

  function replan(filtersChanged = false) {
    updateBoard();
    updateNear();
    if (!planner || !from || !to || !stage) return;
    // Once started, keep the itinerary and step numbers. Only its trains' times are followed.
    if (stage === "guidance") {
      followTrip();
      display("guidance", true);
      return;
    }
    // Leave the button that opened the search there to go back to.
    if (document.querySelector(".picker-back")) return;
    if (riding) {
      followRide(stage, true);
      return;
    }
    const current = trips[choice];
    const before = pending();
    estimatedAt = serverNow();
    const fresh = held(before, planner.trips(from, to, fixes, estimatedAt, hooks.excludedModes(), planner.working(fixes, estimatedAt, hooks.stale())));
    const index = current ? fresh.findIndex(t => planner!.routeKey(t) === planner!.routeKey(current)) : -1;
    trips = fresh;
    choice = Math.max(0, index);
    display(index < 0 ? "options" : stage, filtersChanged || index >= 0);
    if (filtersChanged && index < 0) fit();
  }

  return {
    sync,
    update,
    station,
    nextStops,
    /** The bus routes are in, which come after the map, or couldn't be had. */
    setBuses(routes: BusRoute[] | undefined) {
      buses = routes ?? buses;
      busesFailed = !buses;
      if (routes) planner?.setBuses(routes);
      updateBoard();
      updateNear();
    },
    ride,
    plan,
    filtersChanged() {
      replan(true);
    },
    fit,
    moved,
    /** The location button: back to the rider, or to all of the trip on screen. */
    locate() {
      if (stage) {
        fit();
        return hooks.redraw();
      }
      centring = true;
      home.querySelector(".panel-scroll")!.scrollTop = 0;
      watch();
    },
    /** The map is on the rider. */
    get onRider() {
      if (!me || stage || looking || wholeCity()) return false;
      const { x, y } = cam.screen(me), at = cam.middle;
      return Math.hypot(x - at.x, y - at.y) < AT_RIDER_PX;
    },
    /** The focus goes back to the row that a board came from, if that is still there. */
    focusRow(key: string) {
      const row = near.root.querySelector<HTMLElement>(`[data-dep="${CSS.escape(key)}"]`);
      row?.focus({ preventScroll: true });
      return !!row;
    },
    get fromNear() { return fromNear; },
    /** What the open panel covers, in CSS px of the map. */
    get covered() { return (stop ? boardSheet : stage ? tripSheet : homeSheet).box; },
    /** What the panel at the left edge covers beside a card, on a wide screen. */
    get beside() { return homeSheet.room(); },
    zoom,
    resized,
    /** The list needs the bus routes, wherever the map is. */
    get listing() { return !!(me || looking); },
    get location() { return me; },
    get legs() { return currentLegs(); },
    get open() { return !!stage; },
    close() { if (stage) end(); },
  };
}
