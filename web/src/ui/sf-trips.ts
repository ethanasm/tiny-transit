import type { Leg, NextStop, Place, Point, Trip } from "@tms/shared/city-planner";
import { liveSeconds } from "@tms/shared";
import { type CityPlanner, cityPlanner } from "../data/city";
import { serverNow } from "../data/clock";
import type { BusRoute, Fix, SfCamera, Stop } from "../map/sf";
import { fitTrip, insetForSheet, type MapLeg } from "../map/sf-trip-draw";
import { cityRowLabel, cityRows, endsAt } from "./city-board";
import { departureItem, replaceDepartures } from "./departure-row";
import { directionControl } from "./directions";
import { clockTime } from "./format";
import type { Located, SearchRequest, Step } from "./picker";
import { type Endpoint, inCity, toCity } from "./places";
import { button, el } from "./sf-elements";
import { ahead, boarded, guide, named, nextRide, onNext, type Progress, rideOf, slipped, trainNow } from "./sf-guide";
import { type NearbyView, nearbyPanel } from "./sf-nearby";
import "./sf-trips.css";

/** A train with times to list and no place on the map yet, as the server sends it. */
export type Upcoming = Pick<Fix, "id" | "line" | "direction" | "destination" | "time"> & { stops: Record<string, number> };

type Stage = "options" | "preview" | "guidance";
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
  badge: (line: string, mode: string, service?: Fix["service"]) => HTMLElement;
  tile: (line: string, mode: string, service?: Fix["service"]) => { text: string; bg: string; fg: string };
  modeName: (mode: string) => string;
  select: (vehicleId: string, board: StationBoard) => void;
  /** The planner is in, or will not be. */
  ready: () => void;
  clearSelection: () => void;
  /** A station's board or a vehicle's card is open. */
  busy: () => boolean;
  /** Open "Where to?". */
  search: (request: SearchRequest) => void;
  /** Open a station's board. */
  board: (station: Endpoint, back?: Pick<StationBoard, "direction" | "names">) => void;
  /** Whether there is a live feed to list departures from. */
  live: boolean;
  focus: (ids?: Set<string>) => void;
};

const paths = {
  locate: "M21 3L3 10.5l7.5 2.9L13.4 21 21 3Z",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  next: "m9 6 6 6-6 6",
  pin: "M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  swap: "M7 4v16M3 8l4-4 4 4M17 20V4m-4 12 4 4 4-4",
  walk: "M15 4a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0M5 13l2-4 5-2 4 5 4 1M12 7l-2 7 5 3 1 5M9 17l-4 5",
};

function icon(name: keyof typeof paths) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}

function lines(title: string, subtitle: string) {
  const wrap = el("span", "sf-copy");
  wrap.append(el("strong", "", title), el("small", "", subtitle));
  return wrap;
}

const minutes = (n: number) => n > 0 ? `${n} min` : "now";
/** The minutes between a ride's two times as a clock shows them. */
const shownMinutes = ({ startAt, endAt, minutes }: Leg) =>
  startAt === undefined || endAt === undefined ? minutes : Math.max(1, Math.floor(endAt / 60) - Math.floor(startAt / 60));
const rides = (trip: Trip) => trip.legs.filter(l => l.kind === "ride");
const firstWait = (trip: Trip) => {
  let n = 0;
  for (const leg of trip.legs) {
    if (leg.kind === "ride") return leg.vehicleId ? n + leg.wait : null;
    n += leg.minutes;
  }
  return null;
};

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
/** Coming back after this long is opening the page again. */
const REOPENED_MS = 600_000;
const NEAR_KEY = "tt:nearby";
/** Whether the rider still wants the offer to list the departures around them. */
function nearWanted() {
  try { return localStorage.getItem(NEAR_KEY) !== "off"; } catch { return true; }
}
function saveNear(on: boolean) {
  try {
    if (on) localStorage.removeItem(NEAR_KEY);
    else localStorage.setItem(NEAR_KEY, "off");
  } catch { /* Session only. */ }
}
/** Seconds after which a ride's last estimate is not called live. */
const OLD_ESTIMATE = 60;

export function cityTrips(root: HTMLElement, cam: SfCamera, hooks: Hooks) {
  const canvas = root.querySelector<HTMLCanvasElement>(".sf-map")!;
  const details = root.querySelector<HTMLElement>(".sf-stop")!;
  const boardBody = el("div", "sf-board");
  const directions = directionControl(chosen => {
    direction = chosen;
    updateBoard();
    rows.scrollTop = 0;
  });
  const rows = el("div", "sf-arrivals");
  rows.setAttribute("role", "list");
  rows.setAttribute("aria-label", "Estimated departures");
  const header = el("div", "sf-ask");
  const ask = button("", () => openSearch("to"), "sf-where");
  function goBack() {
    nearClosed = false;
    saveNear(true);
    centring = true;
    watch();
  }
  const myLocation = button("", goBack, "sf-locate", "Show my location");
  const back = button("", () => {
    goBack();
    near.focus();
  }, "sf-near-back", "Back to my location");
  back.append(icon("locate"));
  /** Marks the place that the list is about: the middle of the map beside the list at its tallest, however long it is. */
  const aim = el("div", "sf-aim");
  aim.setAttribute("aria-hidden", "true");
  const aimed = () => ({ x: aim.offsetLeft - canvas.offsetLeft, y: aim.offsetTop - canvas.offsetTop });
  const listed = () => near.root.dataset.view === "list" && !near.root.hidden;
  const middle = () => listed() ? aimed() : cam.middle;
  const note = el("div", "sf-note");
  note.setAttribute("role", "status");
  const panel = el("section", "sf-trip");
  panel.setAttribute("aria-label", "San Francisco trip planner");
  panel.hidden = note.hidden = true;
  myLocation.append(icon("locate"));
  header.append(ask, myLocation);
  details.append(boardBody);
  const near = nearbyPanel({
    service: a => caltrainService(a.mode, a.id),
    mode: hooks.modeName,
    badge: (a, service) => hooks.tile(a.line, a.mode, service as Fix["service"]),
  }, {
    back,
    locate() {
      asked = true;
      watch();
      updateNear();
      near.focus();
    },
    dismiss() {
      // Closing the offer is for good. Closing the list lasts until the location button is pressed.
      if (near.root.dataset.view === "ask") saveNear(false);
      nearClosed = true;
      updateNear();
      ask.focus({ preventScroll: true });
    },
    open(at, direction) {
      fromNear = true;
      const board = planner!.board(at, fixes, serverNow(), hooks.hiddenModes());
      hooks.board({ ...inCity({ ...at, detail: "Station" }) }, { direction, names: board.directions.map(d => d.name).join() });
    },
  });
  const status = el("div", "sr-only");
  status.setAttribute("role", "status");
  root.append(header, aim, near.root, panel, note, status);

  let planner: CityPlanner | undefined;
  let failed = false;
  /** Every train and bus with times to list, and those of them that are on the map. */
  let fixes: Fix[] = [], drawn: Fix[] = [];
  let stop: Stop | undefined;
  let direction = -1;
  let directionNames = "";
  let me: Place | undefined;
  let locationError = "";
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
  let nearClosed = !nearWanted();
  /** The map has gone to the rider once, on opening. */
  let shown = false;
  let leftAt = 0;
  /** Where the rider was when the list was last worked out. */
  let listedAt: Place | undefined;
  let polled = false;
  let buses: BusRoute[] | undefined;
  let busesFailed = false;
  /** The open board came from the list, so closing it takes the map back to what the list is about. */
  let fromNear = false;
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

  /** The map was moved for the rider, so where it is now says nothing about where they want to look. */
  function settle() {
    clearTimeout(resting);
    resting = 0;
    settled = cam.world(aimed());
  }

  /** The rider moved the map. Once it rests somewhere else, that is what the list is about. */
  function moved() {
    clearTimeout(resting);
    resting = window.setTimeout(() => {
      resting = 0;
      if (!planner) early = true;
      if (!live || root.hidden || !hooks.live || !planner || nearClosed || stage || stop || hooks.busy() || !cam.width) return;
      const at = cam.world(aimed());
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
    const at = cam.world(aimed());
    aim.classList.toggle("on", !!looking && listed() && (!!resting || !settled || Math.hypot(at.x - settled.x, at.y - settled.y) < NEW_PLACE));
  }

  /** The zoom buttons keep the place that the list is about at the ring, and bring it back there from a view of the whole city. */
  function zoom(factor: number) {
    if (settled && listed() && !resting && !stage && !hooks.busy()) {
      // For the rider's own list that is where they are, also after a nudge or a few steps.
      if (!looking && me) settled = { x: me.x, y: me.y };
      cam.move(settled, aimed(), cam.scale * factor);
      showAim();
    } else {
      cam.zoom(factor, middle());
      shifted();
    }
  }

  /** The whole city is in view, which says nothing about where the rider looks. */
  function fitted() {
    if (listed()) {
      clearTimeout(resting);
      resting = 0;
      showAim();
    } else shifted();
  }

  /** A button, a board or a card moved the map. That alone doesn't open the list for someone without a location. */
  function shifted() {
    if (resting || looking || me) moved();
    else settle();
  }

  /** The screen has another size. The place that the list is about stays at the ring. */
  function resized() {
    if (resting) return moved();
    // While the list is away, the place waits for it to come back.
    if (settled && (!listed() || hooks.busy())) return;
    if (settled) {
      // With the whole city in view it may not get there, and waits for the next zoom.
      cam.move(settled, aimed(), cam.scale);
      showAim();
    } else settle();
  }

  function nearView(): NearbyView | undefined {
    if (!live || !hooks.live || !permission || nearClosed || stage) return;
    const here = looking ?? me;
    if (here) {
      if (!planner) return;
      if (!polled) return { kind: "wait", message: "Loading departures…" };
      const stops = planner.nearby(here, fixes, serverNow(), hooks.hiddenModes(), !!looking);
      if (!stops.length && !buses && !busesFailed && !hooks.feedDown()) return { kind: "wait", message: "Loading departures…" };
      return { kind: "list", stops, at: looking?.name, canReturn: !!me, empty: hooks.feedDown() ? "Live departures are unavailable right now." :
        busesFailed && !hooks.hiddenModes().includes("bus") ? "No trains to catch nearby right now. Bus times couldn’t be loaded." :
        looking ? "Nothing leaves near here right now." : "Nothing to catch nearby right now." };
    }
    if (unfound) return { kind: "wait", message: "Can’t find your location yet. Still trying…" };
    if (locationError) return;
    if (asked || watching !== undefined || permission === "granted") return { kind: "wait", message: "Finding your location…" };
    return permission === "prompt" && navigator.geolocation ? { kind: "ask" } : undefined;
  }

  function updateNear() {
    // Hidden behind a board or a card, which has the map's insets.
    if (stop) return;
    const before = open ? "list" : "";
    const view = nearView();
    listedAt = me;
    near.render(view);
    // Away from the page or on the other map, there is nothing to measure. The map goes back to its place later.
    if (!live || root.hidden) {
      open = false;
      return;
    }
    // An open card or board has the map until it closes.
    if (view?.kind === "list" && (before !== "list" || !shown) && !hooks.busy()) {
      fit();
      if (!shown) {
        // On opening only. Later the map stays where it is.
        shown = true;
        cam.move(me!, middle(), Math.max(NEAR_SCALE, cam.scale));
        settle();
      } else if (settled) cam.move(settled, aimed(), scaleBefore ?? cam.scale);
      scaleBefore = undefined;
      open = true;
      hooks.redraw();
    } else if (view?.kind !== "list" && before === "list" && !hooks.busy()) {
      // What was in the middle beside the list goes to the middle of the whole map.
      const at = cam.world(aimed());
      cam.clearInsets();
      cam.move(at, cam.middle, cam.scale);
      open = false;
      hooks.redraw();
    } else if (view?.kind !== "list" && !hooks.busy() && !stage) cam.clearInsets();
    showAim();
  }

  function notice(message: string) {
    clearTimeout(noticeTimer);
    note.textContent = message;
    note.hidden = !message;
    if (message) noticeTimer = window.setTimeout(() => note.hidden = true, 4500);
  }

  function updateHeader() {
    const subtitle = from ? `from ${from.name}` : locationError ? "Choose a start" : "from My location";
    ask.replaceChildren(el("span", "where-pin"), lines("Where to?", subtitle), icon("search"));
    myLocation.classList.toggle("located", !!me);
  }
  updateHeader();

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
  function position(place?: Place, message = "") {
    me = place;
    locationError = message;
    if (centring || asked) notice(message);
    if (centring) {
      if (place) {
        hooks.clearSelection();
        looking = undefined;
        updateNear();
        cam.move(place, middle(), Math.max(2, cam.scale));
        settle();
      }
    }
    centring = false;
    located?.(place ? { place: { ...inCity(place), me: true } } : { note: message });
    located = undefined;
    asked = false;
    updateHeader();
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
      if (wanted && locationError) position(undefined, locationError);
      return;
    }
    const id = navigator.geolocation.watchPosition(async ({ coords }) => {
      if (!planner) await load();
      if (!live || watching !== id || !planner) return;
      unfound = false;
      heard = true;
      const place = planner.locate(coords.latitude, coords.longitude);
      if (place) position(place);
      else position(undefined, "Outside San Francisco. Choose a starting point in the city.");
    }, error => {
      if (!live || watching !== id) return;
      if (error.code === 1) {
        stopWatch();
        const listed = !!me;
        position(undefined, "Location is off. Choose a starting point.");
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
    updateHeader();
    updateNear();
  }

  function sync(active: boolean) {
    if (live && !active) leftAt = Date.now();
    if (active && leftAt && Date.now() - leftAt > REOPENED_MS) {
      shown = false;
      looking = undefined;
      nearClosed = !nearWanted();
    }
    live = active;
    if (!active) {
      stopWatch();
      asked = false;
      missing = undefined;
      if (located || centring) {
        position(undefined, "Location unavailable. Choose a starting point.");
        locationError = "";
      }
      me = undefined;
      updateHeader();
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
    if (!directions.root.isConnected) boardBody.replaceChildren(directions.root, rows);
    details.classList.add("with-arrivals");
    const board = planner.board(stop, fixes, serverNow(), hooks.hiddenModes());
    const names = board.directions.map(d => d.name);
    // A shared stop can switch from e.g. Inbound to East Bay when a mode is hidden.
    if (names.join() !== directionNames) {
      directionNames = names.join();
      direction = -1;
    }
    directions.update(board.directions, direction);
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
      const message = hooks.busStop(stop) && !hooks.hiddenModes().includes("bus") ? "No approaching buses reported." :
        names.length ? "No approaching vehicles reported." :
        details.querySelector(".sf-lines")?.childElementCount ? "Arrival estimates unavailable." :
        "No services selected at this stop. Check your filters in map settings.";
      rows.replaceChildren(el("p", "sf-empty", message));
    }
    if (center) fit();
    hooks.redraw();
  }

  /** Open a station's board, as it was left when coming `back` from one of its vehicles, or close it. */
  function station(next?: Stop, back?: Pick<StationBoard, "direction" | "names">) {
    // Closing a board leaves this to `fit`: with the list back underneath, the map stays where it is.
    if (next) cam.clearInsets();
    stop = next;
    direction = back?.direction ?? -1;
    directionNames = back?.names ?? "";
    boardBody.replaceChildren();
    details.classList.remove("with-arrivals");
    hooks.focus();
    if (!next) {
      updateNear();
      fit();
      if (fromNear && !hooks.busy()) {
        fromNear = false;
        const at = looking ?? me;
        if (at && listed()) {
          cam.move(at, middle(), cam.scale);
          settle();
        }
      }
      shifted();
    }
    if (next) {
      centring = false;
      if (planner) updateBoard(true);
      else void load();
    }
  }

  /** Undefined until the planner is in. */
  function nextStops(route: Parameters<CityPlanner["nextStops"]>[0], fix: Fix) {
    return planner ? planner.nextStops(route, fix, serverNow()) : failed ? [] : undefined;
  }

  const asPlace = ({ name, x, y }: Point & { name: string }): Place => ({ name, detail: "Station", x, y });

  /** Preview a trip on a train, from its next stop to a later one. */
  function ride(first: NextStop, last: NextStop, vehicleId: string) {
    if (!planner) return;
    hooks.clearSelection();
    from = asPlace(first);
    to = asPlace(last);
    trips = [];
    riding = vehicleId;
    ridingDirection = null;
    followRide("preview");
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
    root.removeAttribute("data-planning");
    trips = [];
    choice = 0;
    riding = missing = undefined;
    to = undefined;
    if (from?.name === "My location") from = undefined;
    updateHeader();
    hooks.focus();
    updateNear();
    fit();
    hooks.redraw();
    ask.focus({ preventScroll: true });
  }

  function title(text: string) {
    const row = el("div", "sf-line");
    const heading = el("h2", "sf-copy", text);
    heading.tabIndex = -1;
    row.append(heading, button("×", end, "sf-dismiss", "Close trip planner"));
    return row;
  }

  function openSearch(first: Step) {
    if (!from && me) from = me;
    const start = from && { ...inCity(from), me: from.name === "My location" };
    hooks.search({
      step: first,
      from: start ?? null,
      to: to ? inCity(to) : null,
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

  function swap() {
    const b = button("", () => {
      [from, to] = [to, from];
      calculate();
    }, "sf-dismiss sf-swap", "Swap starting point and destination");
    b.append(icon("swap"));
    return b;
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

  function option(trip: Trip, index: number) {
    const select = button("", () => {
      choice = index;
      display("options");
    }, "sf-option");
    select.setAttribute("aria-pressed", String(index === choice));
    const arrival = clockTime(base(trip) + 60 * trip.minutes);
    const line = el("div", "sf-line");
    line.append(el("strong", "", left(trip)), el("small", "sf-copy", `Arrive ${arrival}`));
    const eta = firstWait(trip);
    if (eta !== null && !old(trip)) {
      const wait = el("strong", "sf-live", minutes(eta));
      wait.setAttribute("aria-label", `Live estimate, board ${eta ? "in " : ""}${minutes(eta)}`);
      line.append(wait);
    }
    const steps = el("div", "sf-line sf-steps");
    for (const leg of trip.legs) {
      if (steps.childElementCount) steps.append(icon("next"));
      if (leg.kind === "walk") steps.append(icon("walk"), el("span", "", String(leg.minutes)));
      else steps.append(hooks.badge(leg.line, leg.mode, caltrainService(leg.mode, leg.vehicleId)));
    }
    const lines = rides(trip);
    if (lines.length === 1) {
      const name = el("span", "sf-copy", lines[0]!.destination);
      steps.querySelector(".sf-badge")!.after(name);
    }
    const detail = lines.length > 1 ? "1 transfer" : lines.length ? "No transfers" : "Walk only";
    select.append(line, steps, el("small", "", `${trip.walking} min walking · ${detail}`));
    return select;
  }

  function itinerary(trip: Trip, late = false) {
    const list = el("div", "sf-itinerary");
    let time = base(trip);
    const next = rideOf(trip, stage === "guidance" ? progress.step : 0);
    const row = (marker: HTMLElement | SVGSVGElement, name: string, detail: string, when?: number) => {
      const line = el("div", "sf-line");
      line.append(marker, lines(name, detail), el("time", "", when === undefined ? "" : clockTime(when)));
      list.append(line);
    };
    /** Where the train is, on the ride that the rider is on or takes next. */
    const seen = () => {
      const train = trainNow(next, stage === "guidance" && progress.aboard, serverNow());
      if (!train) return;
      row(hooks.badge(next!.line, next!.mode, caltrainService(next!.mode, next!.vehicleId)), train.where, train.detail);
      list.lastElementChild!.classList.add("sf-train");
    };
    if (stage === "guidance") seen();
    trip.legs.forEach((leg, index) => {
      time += 60 * leg.wait;
      if (stage === "guidance") {
        // The heading says the rest.
        if (progress.step !== index) return;
        time = leg.startAt ?? time;
        if (progress.aboard) {
          const now = serverNow(), stops = ahead(leg, now);
          stops.forEach((c, i) => row(i === stops.length - 1 ? icon("pin") : hooks.badge(leg.line, leg.mode, caltrainService(leg.mode, leg.vehicleId)),
            i === stops.length - 1 ? `Get off at ${c.name}` : c.name, i ? "" : "Next stop", c.at > now ? c.at : undefined));
          if (stops.length) return;
        }
      }
      if (leg.kind === "walk") {
        row(icon("walk"), `Walk to ${leg.to}`, `${minutes(leg.minutes)} · ${(leg.metres / 1609).toFixed(2)} mi`,
          index ? time : Math.max(time, late ? serverNow() : 0));
      } else {
        // On a trip under way the heading says how sure it is.
        const board = stage === "guidance" ? "" : ` · ${late ? "Updating…" : leg.vehicleId ? "Live estimate" : "Estimate"}`;
        const service = caltrainService(leg.mode, leg.vehicleId);
        const title = service ? `Caltrain ${service} to ${leg.destination}` : `Toward ${leg.destination}`;
        row(hooks.badge(leg.line, leg.mode, service), title, `Board at ${leg.from}${board}`, time);
        if (stage !== "guidance" && leg === next) seen();
        row(icon("pin"), `Get off at ${leg.to}`, `${leg.stops} stop${leg.stops === 1 ? "" : "s"} · ${minutes(stage === "guidance" ? shownMinutes(leg) : leg.minutes)}`, stage === "guidance" && leg.endAt ? leg.endAt : time + 60 * leg.minutes);
      }
      time += 60 * leg.minutes;
    });
    return list;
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
      if (progress.aboard && !slipped(before, trip, progress.step, now)) trip = planner.follow(before, progress.step, true, fixes, now, here);
      if (here && trip.legs[progress.step]!.kind === "walk") progress.walkFrom ??= trip.legs[progress.step]!.minutes;
      // A train that has dropped out of the reports keeps its last times, which soon stop being live.
      const train = rideOf(trip, progress.step)?.vehicleId;
      if (!train || fixes.some(f => f.id === train && now - f.time < liveSeconds(f.line))) {
        setTrip(trip);
        planned.set(trip, followedAt = now);
      } else setTrip({ ...trip, minutes: before.minutes });
    }
    progress.aboard = boarded(trips[choice]!, progress.step, now);
  }

  /** What the rider has to do now, and the next train if theirs may have left without them. */
  function guidanceNow() {
    const trip = trips[choice]!, now = serverNow();
    progress.aboard = boarded(trip, progress.step, now);
    const fresh = !hooks.feedDown() && now - followedAt <= OLD_ESTIMATE;
    return { train: trainNow(rideOf(trip, progress.step), progress.aboard, now), says: guide(trip, progress, now, fresh), missed: nextRide(trip, progress, now),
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
    const kicker = el("strong", "sf-kicker", says.kicker);
    kicker.dataset.tone = says.tone;
    box.append(kicker, el("strong", "sf-count", says.number), el("strong", "", says.title), el("small", "", says.detail));
    // Say what changed, but not every minute.
    const news = says.kicker.replace(/\d+ min/, "");
    if (news !== announced) status.textContent = `${says.kicker}. ${says.number}. ${says.title}`;
    announced = news;
    if (missed) {
      const { mode } = rideOf(trips[choice]!, progress.step)!;
      box.append(button(`Missed it? Take the ${named({ line: missed.line, mode })} at ${clockTime(missed.startAt)}`, () => {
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
      }, "sf-missed"));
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

  function fit() {
    if (root.hidden) return;
    const legs = currentLegs();
    framed = coming();
    if (stop && details.classList.contains("with-arrivals")) {
      insetForSheet(cam, canvas.getBoundingClientRect(), details.getBoundingClientRect());
      cam.move(stop, cam.middle, cam.scale);
    } else if (legs.length) {
      fitTrip(cam, canvas.getBoundingClientRect(), panel.getBoundingClientRect(), legs, drawn);
    } else if (near.root.offsetHeight && near.root.dataset.view === "list") {
      insetForSheet(cam, canvas.getBoundingClientRect(), near.root.getBoundingClientRect());
    } else cam.clearInsets();
  }

  // Refit when changing directions or new arrivals change the sheet's size.
  // Polls with the same geometry leave a manual pan or zoom alone.
  new ResizeObserver(() => {
    if (stop && details.classList.contains("with-arrivals")) {
      fit();
      hooks.redraw();
    }
  }).observe(details);
  // The list grows and shrinks with its departures.
  new ResizeObserver(() => {
    if (!hooks.busy() && near.root.offsetHeight) fit();
  }).observe(near.root);

  // Keep focus and scroll stable during the feed's 15-second refresh.
  function display(next: Stage, refresh = false) {
    // "Missed it?" comes and goes, so it doesn't count.
    const steady = "button:not(.sf-missed)";
    const focus = [...panel.querySelectorAll(steady)].findIndex(b => b === document.activeElement);
    const inside = panel.contains(document.activeElement), onMissed = !!document.activeElement?.matches(".sf-missed");
    const preserve = refresh || (stage === next && next === "options");
    const scroll = panel.scrollTop;
    const listScroll = panel.querySelector(".sf-options, .sf-itinerary")?.scrollTop ?? 0;
    stage = next;
    root.dataset.planning = next;
    panel.hidden = false;
    near.root.hidden = true;
    // Closing the trip brings the list back, and the map with it.
    if (open) scaleBefore = cam.scale;
    open = false;
    const trip = trips[choice];
    const guidance = next === "guidance";
    const late = !guidance && !!trip && old(trip);
    panel.replaceChildren(title(guidance ? `Step ${progress.step + 1} of ${trip!.legs.length}` :
      next === "preview" ? left(trip!) : "Trip options"));
    if (hooks.feedDown() && trip) {
      const from = !guidance && (next === "options" ? trips : [trip]).some(t => known(t) !== undefined) ?
        ` Times are from ${clockTime(Math.min(reportedAt, base(trip)))}.` : "";
      panel.append(el("p", "sf-lost", `Live positions unavailable.${from}`));
    }
    if (next === "options") {
      const endpoints = el("div", "sf-line sf-endpoints");
      const route = el("div", "sf-copy");
      const origin = button(from!.name, () => openSearch("from"), "", `Starting point, ${from!.name}`);
      const dest = button(to!.name, () => openSearch("to"), "", `Destination, ${to!.name}`);
      origin.prepend(icon("locate"));
      dest.prepend(icon("pin"));
      route.append(origin, dest);
      endpoints.append(route, swap());
      panel.append(endpoints);
    }
    if (!trip) {
      // Without any reports the planner lists what would run. Only an agency known to be reporting has lines left out.
      const closed = planner!.trips(from!, to!, [], serverNow(), hooks.excludedModes()).length > 0;
      panel.append(el("p", "sf-empty", closed ?
        "No trains are reporting on this route right now. They may have stopped for the night." :
        hooks.excludedModes().length ?
        "No route found with these filters. Check map settings or choose a different stop." :
        "No route found. Choose a different start or destination."));
      hooks.focus();
    } else {
      hooks.focus(new Set(trainsShown()));
      if (next === "options") {
        const list = el("div", "sf-options");
        list.append(...trips.map(option));
        const info = trips.some(old) ? "Updating…" : trips.some(t => firstWait(t) !== null) ? "Estimated travel times · live boarding in green" : "Estimated travel times";
        panel.append(el("small", "sf-estimate", info), list, button("Preview trip →", () => display("preview"), "sf-action"));
      } else {
        const eta = firstWait(trip);
        if (!guidance) {
          const status = el("p", "sf-summary", `Arrive ${clockTime(base(trip) + trip.minutes * 60)} · ${trip.walking} min walking`);
          if (late) status.append(el("small", "", "Updating…"));
          else if (eta !== null) status.append(el("strong", "sf-live", `Board ${eta ? "in " : ""}${minutes(eta)}`));
          else status.append(el("small", "", "Estimated travel time"));
          panel.append(status);
        }
        const actions = el("div", "sf-line sf-actions");
        const last = progress.step + 1 === trip.legs.length;
        actions.append(
          button(guidance ? "Back" : "Other trips", () => {
            if (!guidance) otherTrips();
            else if (!progress.step) {
              display("preview");
              replan();
            } else goTo(progress.step - 1, true);
          }, "sf-action secondary"),
          button(!guidance ? "Start" : last ? "Finish" : "Next step", () => {
            if (!guidance) {
              missing = undefined; // The trip is followed on its own trains until the rider comes back.
              followedAt = estimatedAt;
              goTo(0);
            }
            else if (last) end();
            else goTo(progress.step + 1);
          }, "sf-action"),
        );
        if (guidance) panel.append(guidePanel());
        panel.append(itinerary(trip, late), actions);
      }
    }
    if (preserve) {
      const target = panel.querySelectorAll<HTMLElement>(steady)[focus] ?? (onMissed ? panel.querySelector<HTMLElement>(".sf-missed") : null);
      if (inside) (target ?? panel.querySelector("h2")!).focus({preventScroll: true});
      panel.scrollTop = scroll;
      const list = panel.querySelector(".sf-options, .sf-itinerary");
      if (list) list.scrollTop = listScroll;
    } else {
      panel.querySelector("h2")!.focus({preventScroll: true});
      panel.scrollTop = 0;
    }
    // The list of stops makes the sheet much taller as the train leaves.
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
    const fresh = held(before, planner.trips(from, to, fixes, estimatedAt, hooks.excludedModes(), planner.working(fixes, estimatedAt, hooks.stale()),
      stage === "preview" ? current : undefined));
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
    zoom,
    fitted,
    resized,
    /** The list needs the bus routes, wherever the map is. */
    get listing() { return !!(me || looking); },
    get location() { return me; },
    get legs() { return currentLegs(); },
    get open() { return !!stage; },
    close() { if (stage) end(); },
  };
}
