import type { Direction, LatLon, LineInfo, MapManifest, Place, Snapshot, StaticData, TripOption, TripPrediction, Vehicle, VehicleInfo } from "@tms/shared";
import { marketLine, metresBetween, project, tripForVehicle, unproject, vehicleInfo } from "@tms/shared";
import { type Status, replayFixture, startPolling } from "./data/client";
import { whenClosed, whenPassed } from "./data/access";
import { cityPlanner } from "./data/city";
import { serverNow } from "./data/clock";
import { tripOptions } from "./data/logic";
import { fixtureData, liveStatic } from "./data/sources";
import { drawnArea, extentFrom, nearestDrawn } from "./map/extent";
import { checkWhenShown, readMapFiles, watchMapFiles } from "./map/files";
import { inOpeningHold, openingView } from "./map/opening";
import overviewGrid from "./map/overview.json";
import overviewURL from "./map/overview.webp";
import { matchesGrid, TileLayer } from "./map/tiles";
import { MapView, type Pt } from "./map/view";
import { marketStations } from "./map/market-stations";
import { drawMarketStreets, marketStreets, type SignBox } from "./map/market-streets";
import { type DepartureRow, departureLabel, departureDirections, departures, inboundAngle, placeInView, placesOnArt } from "./ui/departures";
import { beyondCorridor, describeVehicle, minutesUntil } from "./ui/describe";
import { FollowPanel, type RailModel } from "./ui/follow-panel";
import { type Followed, followModel, refreshFollowed, routeFor } from "./ui/following";
import { BESIDE, BottomSheet, keepClear } from "./ui/bottom-sheet";
import { chipStrip } from "./ui/chip-strip";
import { coverageControl } from "./ui/coverage";
import { ACCOUNT_KEY, FORGOTTEN_KEY, forgetPlaces, isAway, putAway } from "./ui/account-key";
import { credits } from "./ui/credits";
import { behindNote, hiddenAgenciesKey, readHiddenAgencies } from "./map/agencies";
import { mapSettings } from "./ui/lighting";
import { MapControls } from "./ui/map-controls";
import { locate, resolveOrigin } from "./ui/locate";
import { type Located, type SearchRequest, openPicker, type Step } from "./ui/picker";
import { type Endpoint, placeList as buildPlaceList, inCity, loadRecents, onCorridor, rideMinutes, sameEnd, saveRecents } from "./ui/places";
import { marketScrubber } from "./ui/scrubber";
import { type ResultRow, resultsNote, resultsTitle, rowModel, stopsBefore } from "./ui/results";
import { Sheet, type StripModel } from "./ui/sheet";
import { button, el } from "./ui/sf-elements";
import { icon, round as roundButton } from "./ui/sf-trips";
import { type Strip, buildStrip, stripX } from "./ui/strip";
import { NOTE_ROOM, type CardLine, KIND, VehicleCard, backTo, cardModel, regionalCard } from "./ui/vehicle-card";
import { stepZoom } from "./ui/zoom";
import { MotionClock } from "./motion/clock";
import { Fleet } from "./motion/fleet";
import { freshness } from "./vehicles/freshness";
import { Behind, FourthStreetDeck, type OcclusionMask, loadOcclusion } from "./vehicles/occlusion";
import { type Placed, TunnelBand, drawPlaceLabels, drawVehicles, hitVehicle, modeOf } from "./vehicles/layer";
import { pageTracks } from "./vehicles/page-tracks";
import { SurfaceRails } from "./vehicles/surface-rails";
import { RegionalBuses } from "./vehicles/regional";
import { loadSprites } from "./vehicles/sprites";

const params = new URLSearchParams(location.search);
/** How a sign-in or a payment went. The page's address drops them when it is next written. */
const outcome = { signin: params.get("signin"), subscribe: params.get("subscribe") };
const WALK_M_PER_MIN = 80;
const POLL_MS = 15_000;
/** CSS px per map px when the page opens on a place. */
const PLACE_ZOOM = 0.8;
/** The opening frame fills this share of the open map's height. */
const OPENING_FILL = 0.94;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const LOCATION_OFF = "Location is off. Choose a starting point.";
interface State {
  origin: Place | null;
  dest: Place | null;
  originNote: string | null;
  selectedTripId: string | null;
  selectedVehicleId: string | null;
  following: boolean;
  /** True until a new selection has been brought to the middle of the screen. */
  recentre: boolean;
  /** The vehicle whose card is open. */
  inspectedVehicleId: string | null;
  me: LatLon | null;
  /** The ride you picked, shown in the following view until you go back to all options. */
  followed: Followed | null;
}

async function start(): Promise<void> {
  const app = document.getElementById("app")!;
  // What the map is, read in one go so its parts belong together: from the server, or from the
  // set a service worker in control was installed with.
  const mapFiles = await readMapFiles(import.meta.env.BASE_URL);
  const manifest = JSON.parse(mapFiles.manifest ?? "") as MapManifest;
  // Fetch the whole-map fallback while the feed and sprites are loading.
  const tiles = new TileLayer(manifest);
  tiles.loadOverview(overviewGrid, overviewURL);
  // The shipped survey's continuous Castro–Ferry Building strip. Its side
  // branches remain in the underlying art cache, outside the Market camera,
  // fog, route overlays and departure lookup. Other grids carry their own extents.
  const extent = matchesGrid(manifest, overviewGrid)
    ? [{ x0: 7872, y0: 260, x1: 12800, y1: 25200 }]
    : extentFrom(mapFiles.extent, manifest);
  checkWhenShown(watchMapFiles({ loaded: mapFiles, read: () => readMapFiles(import.meta.env.BASE_URL, { strict: true }), reload: () => location.reload() }));
  // Recordings look live, so only the dev server replays them, and the public build leaves them out.
  const fixture = import.meta.env.DEV ? params.get("fixture") : null;
  const fx = fixture ? await fixtureData(fixture) : null;
  const staticData: StaticData = fx ? fx.staticData : await liveStatic("/api/static");
  const sprites = await loadSprites();
  const placeById = (id: string | null) => staticData.places.find((p) => p.id === id) ?? null;
  const lines = new Map<string, LineInfo>(staticData.lines.map((l) => [`${l.agency}:${l.line}`, l]));
  const lineOf = (o: { agency: string; line: string }) => lines.get(`${o.agency}:${o.line}`);

  let snap: Snapshot = { generatedAt: 0, vehicles: [], trips: [], stale: { muni: false, bart: false }, fetchedAt: { muniPositions: null, muniTrips: null, bart: null } };
  let status: Status = "ok";

  const store = (() => {
    try {
      return localStorage;
    } catch {
      return null;
    }
  })();
  // Signed in where the last session ran out without a sign-out: this may be someone else.
  if ((outcome.signin === "ok" || outcome.signin === "new") && store?.getItem(ACCOUNT_KEY)) forgetPlaces();
  const forgotten = store?.getItem(FORGOTTEN_KEY) ?? "";
  // A trip on Market Street is in the address, where Back or a tab that sleeps finds it again. A link that
  // someone was sent has no mark on it yet.
  const address = new URL(location.href);
  if ((history.state?.forgotten ?? forgotten) !== forgotten) for (const key of ["from", "to"]) {
    params.delete(key);
    address.searchParams.delete(key);
  }
  history.replaceState({ forgotten }, "", address);

  const me = params.get("me")?.split(",").map(Number);
  const state: State = {
    origin: placeById(params.get("from")),
    dest: placeById(params.get("to")),
    originNote: null,
    selectedTripId: null,
    selectedVehicleId: null,
    following: false,
    recentre: false,
    inspectedVehicleId: null,
    followed: null,
    me: me && me.length === 2 && me.every(Number.isFinite) ? { lat: me[0]!, lon: me[1]! } : null,
  };

  // ---------- page furniture ----------
  // Before a trip the bar asks "Where to?" from the place in view, with recent places one tap
  // away; with a trip it shows the route, a way back to departures and a swap.
  const top = document.createElement("div");
  top.className = "top";
  const where = document.createElement("button");
  where.type = "button";
  where.className = "where sf-where";
  where.append(icon("search"), el("span", "", "Where to?"));
  // The account's own script shows this for those who have one.
  const accountButton = roundButton("person", () => {}, "Account", "map-account");
  const recentRow = chipStrip({ className: "home-recents", label: "Recent places" });
  const back = roundButton("back", () => {
    hereLock = state.origin;
    state.dest = null;
    clearSelection();
    updateUrl();
    refresh();
    where.focus({ preventScroll: true });
  }, "Back", "top-back");
  const route = document.createElement("button");
  route.type = "button";
  route.className = "route";
  const fromSeg = el("span", "seg");
  const toSeg = el("span", "seg");
  route.append(fromSeg, el("span", "arrow", "to"), toSeg);
  for (const c of route.children) c.setAttribute("aria-hidden", "true");
  const swap = roundButton("swap", () => {
    if (!state.origin || !state.dest) return;
    [state.origin, state.dest] = [state.dest, state.origin];
    clearSelection();
    centreOnPlace(state.origin);
    hereLock = state.origin;
    updateUrl();
    refresh();
  }, "Swap from and to", "top-swap");
  const tripBar = el("div", "top-trip");
  tripBar.append(back, route, swap);
  const homeBar = el("div", "home-bar");
  homeBar.append(where, accountButton);
  const askBar = el("div", "top-ask");
  askBar.append(homeBar, recentRow.root);
  const allOptions = button("All options", () => {
    leaveFollow();
    refresh();
  }, "top-pill d-chip");
  allOptions.prepend(icon("back"));
  top.append(askBar, tripBar);
  const hiddenAgencies = readHiddenAgencies(store);
  const note = document.createElement("div");
  note.className = "note map-note";
  keepClear(note);
  note.setAttribute("role", "status");
  note.hidden = true;
  app.append(note, credits());
  const controls = new MapControls(app);

  const canvas = document.getElementById("map") as HTMLCanvasElement;
  const view = new MapView(canvas, manifest, tiles, extent, mapFiles.water);
  const streets = marketStreets(manifest);
  const stations = marketStations(manifest, staticData.places);
  view.settling = true; // until the first data is in and the map is fitted round the sheet, below
  view.zoomAt(PLACE_ZOOM / view.scale, 0, 0);

  const sheet = new Sheet(app, top, {
    onPick: (tripId) => {
      pickTrip(tripId);
      enterFollow(tripId);
      refresh();
    },
    onSelect: (tripId) => {
      pickTrip(tripId);
      refresh();
    },
    onDeparture: (r) => showDeparture(r),
    onDirection: (chosen) => {
      leaving = DIRECTIONS[chosen] ?? null;
      // A shorter list shows more map, and so moves its middle: keep the board on this place.
      hereLock = here;
      refresh();
    },
    onEmptyAction: () => (state.dest ? choose(state.origin ? "to" : "from") : askWhere()),
    onHeight: () => queueFit(),
  });
  const card = new VehicleCard(app, {
    onClose: closeCard,
    onFollow: toggleFollow,
    onRideTo: rideTo,
    onVehicle: (id) => openCard(id, true),
    onFindStop(placeId) {
      const place = placeById(placeId);
      if (!place) return;
      if (state.following) stopFollowing();
      centreOnPlace(place);
      refresh();
    },
    onYours: (tripId) => {
      closeCard();
      pickTrip(tripId);
      enterFollow(tripId);
      refresh();
    },
  });
  const followPanel = new FollowPanel(app, allOptions, {
    onHeight: () => queueFit(),
    onRecentre: () => {
      if (!state.selectedVehicleId) return;
      state.following = true;
      state.recentre = true;
      refresh();
    },
  });
  const cardSheet = new BottomSheet(card.root, {
    scroller: () => card.root.querySelector(".vc-body"),
    changed: () => queueFit(),
  });
  // The open panel covers the bottom of the map or its left: the map may slide under it, and "the middle of the
  // screen" means the middle of what it leaves open.
  const fitInsets = () => {
    const under = followPanel.open ? followPanel.sheet : sheet.sheet;
    const { left, bottom } = (card.open && !BESIDE.matches ? cardSheet : under).room();
    // Until the map is moved by hand, whatever is in the middle of the open area stays there as
    // the panels settle, so the opening place isn't left under the sheet.
    // The opening view is aimed at a point that the map's edge may keep out of the middle: aim again
    // each time, so the bay end of the map isn't left behind the sheet.
    const keep = handMoved ? null : view.camera.toImage(view.camera.openMiddle());
    view.camera.insets = { top: 0, bottom, left };
    // The map may not be further out than the open part allows.
    const mid = view.camera.openMiddle();
    view.zoomAt(1, mid.x, mid.y);
    // A chosen place is aimed at again, since what the sheet covers changes how far the map goes.
    if (placeAim) view.camera.centreNear(placeAim);
    else if (openingActive) view.centreOn(frameOpening());
    else if (keep) view.centreOn(keep);
    else view.panBy(0, 0);
  };
  let handMoved = false;
  /** Refit the opening until the map is moved, a place is chosen or a vehicle is selected. */
  let openingActive = false;
  /** Where the view points after going to a place, until the map is moved by hand or goes with a vehicle. */
  let placeAim: Pt | null = null;
  /** True while the sheet is on the opening's station and the map has not left the opening's hold. */
  let openingHold = false;
  // Next frame, once however many panels changed.
  let fitQueued = false;
  function queueFit(): void {
    if (fitQueued) return;
    fitQueued = true;
    requestAnimationFrame(() => {
      fitQueued = false;
      fitInsets();
    });
  }
  BESIDE.addEventListener("change", () => {
    fitInsets();
    refresh();
  });

  // With no origin yet, open on the bay end of Market. An explicit place keeps its usual zoom.
  // The departures that go with that view are the nearest station's (Embarcadero).
  const opening = openingView(manifest, view.camera.bands, staticData.places);
  /** True while the opening view's own zoom is in effect: going to a place then returns to the usual zoom. */
  let framed = false;
  /** Pinched, wheeled or stepped to another zoom by hand. A pan does not count. */
  let zoomedByHand = false;
  /**
   * Leave the opening view: back to the usual zoom, about the middle of the open map, unless the
   * map has been zoomed by hand since (a pan keeps the frame's zoom, so it does not count). Going
   * to a place, picking a trip and selecting a vehicle all leave it, so nothing is followed or
   * planned at the opening's wide frame.
   */
  function leaveOpening(): void {
    if (framed && !zoomedByHand) {
      const mid = view.camera.openMiddle();
      view.zoomAt(PLACE_ZOOM / view.scale, mid.x, mid.y);
    }
    framed = false;
    openingActive = false;
    openingHold = false;
  }
  const drawn = drawnArea(extent, manifest.width, manifest.height);
  /**
   * Go to a place: its own point, or for a stop the art does not reach the nearest drawn point to
   * it, as near the middle of the open map as the camera gets.
   */
  const centreOnPlace = (p: Place) => {
    leaveOpening();
    placeAim = nearestDrawn(drawn, project(manifest, p));
    view.camera.centreNear(placeAim);
  };
  /**
   * Zoom so the opening frame fits the open map. On a phone that is the space over the panel at its
   * usual middle height, whatever height it has while it is still loading, so the zoom does not
   * change as the departures arrive.
   */
  function frameOpening(): Pt {
    if (!opening.span) return opening.centre;
    const H = view.camera.height;
    const open = BESIDE.matches ? H : H * 0.46;
    framed = true;
    view.zoomAt(Math.min(PLACE_ZOOM, (open * OPENING_FILL) / opening.span) / view.scale, 0, 0);
    // The credit occupies the last 36 px above the sheet. Centre the
    // corridor in the remaining space so the facade stays in view.
    const credit = !BESIDE.matches && view.camera.bands.length === 1 ? 36 : 0;
    return { x: opening.centre.x, y: opening.centre.y + credit / (2 * view.scale) };
  }
  if (state.origin) centreOnPlace(state.origin);
  else {
    openingActive = true;
    view.centreOn(frameOpening());
  }

  const placeList = buildPlaceList(staticData, manifest);
  /** "Where to?", the same on both maps. */
  function search(request: SearchRequest): void {
    openPicker(app, {
      ...request,
      places: staticData.places,
      lines: staticData.lines,
      hidden: hiddenAgencies,
      planner: cityPlanner,
      store,
      onDone: (from, to) => {
        recents = loadRecents(store, staticData.places);
        request.onDone(from, to);
      },
    });
  }
  function choose(step: Step): void {
    const from = state.dest ? state.origin : here;
    search({
      step,
      from: from && onCorridor(from),
      to: state.dest && onCorridor(state.dest),
      // With the start filled in from the map, "choose where you are starting" would be noise.
      note: from ? null : state.originNote,
      corridor: { list: placeList, rideFrom: (id) => rideMinutes(visible, id, serverNow()) },
      locate: "geolocation" in navigator ? locateStart : null,
      onDone: (from, to) => {
        if (!from.corridor || !to.corridor) return coverage.plan(from, to);
        const moved = from.corridor.id !== state.origin?.id;
        state.origin = from.corridor;
        state.dest = to.corridor;
        state.originNote = null;
        clearSelection();
        if (moved) centreOnPlace(state.origin);
        hereLock = state.origin;
        updateUrl();
        refresh();
      },
      onBoard: (station) => {
        if (!station.corridor) return coverage.board(station);
        state.origin = hereLock = station.corridor;
        state.dest = null;
        clearSelection();
        centreOnPlace(station.corridor);
        updateUrl();
        refresh();
      },
    });
  }
  const askWhere = () => choose(here ? "to" : "from");
  where.addEventListener("click", askWhere);
  route.addEventListener("click", () => choose(state.origin ? "to" : "from"));
  // ---------- departures from the place in view, before there is a trip ----------
  // The place stays the one you chose (or were located at) until you move the map by hand; then
  // it follows the middle of the open map. The opening's station is held a little longer: until
  // the middle of the open map is out of the opening's hold (the opening frame, stretched up
  // Market to the station), or the map is zoomed in by hand past the usual zoom to look at
  // something closely. So a small drag to look at the Ferry Building does not swap Embarcadero's
  // board for the stop in front of the building. A wide window cannot zoom out as far as the usual
  // zoom, and opens closer than it: there the zoom to pass is the furthest out the window goes.
  let hereLock: Place | null = state.origin ?? opening.station;
  openingHold = !state.origin && opening.station !== null;
  let here: Place | null = hereLock;
  // Which way the departures shown run; null for both. It holds as the map moves from place to place.
  const DIRECTIONS: readonly Direction[] = ["inbound", "outbound"];
  let leaving: Direction | null = null;
  // The switch's arrows, worked out again only for another place or other lines.
  let arrowsFor = "";
  let arrowAngle = 0;
  let recents = loadRecents(store, staticData.places);
  let recentKey = "";
  // Moving the map can only bring up a place the art shows; one past its edge is still there to choose.
  const onArt = placesOnArt(staticData.places, manifest, extent);
  function findHere(): Place | null {
    const middle = view.camera.toImage(view.camera.openMiddle());
    const close = zoomedByHand && view.scale > Math.max(PLACE_ZOOM, view.camera.minScale) + 1e-6;
    if (openingHold && handMoved && (!inOpeningHold(opening, middle) || close)) {
      openingHold = false;
      hereLock = null;
    }
    if (hereLock) return hereLock;
    return placeInView(onArt, unproject(manifest, middle), here);
  }
  function goTo(dest: Endpoint): void {
    if (!here || sameEnd(dest, onCorridor(here))) return;
    recents = saveRecents(store, recents, [dest, onCorridor(here)]);
    if (!dest.corridor) return coverage.plan(onCorridor(here), dest);
    state.origin = here;
    state.dest = dest.corridor;
    state.originNote = null;
    // From the opening view, moved a little or not: the trip starts at the station, so show the station.
    if (openingActive || openingHold) centreOnPlace(here);
    hereLock = here;
    clearSelection();
    updateUrl();
    refresh();
  }
  function renderRecents(): void {
    const shown = recents.filter((e) => !here || !sameEnd(e, onCorridor(here))).slice(0, 3);
    const key = shown.map((e) => e.name).join();
    if (key === recentKey) return;
    recentKey = key;
    recentRow.update(shown.map((e) => button(e.name, () => goTo(e), "d-chip", `Go to ${e.name}`)));
  }
  function isHidden(v: Pick<Vehicle, "agency" | "line">, line = lineOf(v)): boolean {
    // Use the GTFS mode, including for bus replacements such as KLM.
    return hiddenAgencies.has(modeOf(v, line));
  }
  function canSelectVehicle(id: string): boolean {
    return snap.vehicles.some((v) => v.id === id && !isHidden(v));
  }
  function showDeparture(r: DepartureRow): void {
    if (r.vehicleId && canSelectVehicle(r.vehicleId)) openCard(r.vehicleId);
  }

  /** The search's start: the nearest place on the corridor, or else where the rider is in the city. */
  async function locateStart(): Promise<Located> {
    const geo = await locate();
    if ("coords" in geo) state.me = { lat: geo.coords.latitude, lon: geo.coords.longitude };
    const r = resolveOrigin(geo, staticData);
    if ("place" in r) return { place: onCorridor(r.place) };
    if (!("coords" in geo)) return { note: r.fallback === "denied" ? LOCATION_OFF : "Location unavailable. Choose a starting point." };
    const me = await cityPlanner().then((p) => p.locate(geo.coords.latitude, geo.coords.longitude), () => null);
    return me ? { place: { ...inCity(me), me: true } } : { note: "Outside San Francisco. Choose a starting point in the city." };
  }

  let asks = 0;
  const wordsFor = (why: string) => why === "denied" ? LOCATION_OFF : "You are not near any of these places, so choose where you are starting.";
  /** Starts from where the rider is. Returns what is wrong with that place, if anything. */
  async function useLocation(): Promise<string | undefined> {
    let away = "";
    const from = state.origin, to = state.dest, ask = ++asks;
    const geo = await locate();
    // Asked again since, so that answer counts.
    if (ask !== asks) return;
    if ("coords" in geo) state.me = { lat: geo.coords.latitude, lon: geo.coords.longitude };
    const r = resolveOrigin(geo, staticData);
    // Other places were chosen while waiting, so the map is theirs.
    if (state.origin !== from || state.dest !== to) return away;
    if (from && to) {
      // The trip on screen keeps its own start.
      if ("place" in r) centreOnPlace(r.place);
      else away = wordsFor(r.fallback);
    } else if ("place" in r) {
      state.origin = r.place;
      state.originNote = null;
      if (!state.dest) hereLock = r.place;
      centreOnPlace(r.place);
      updateUrl();
    } else {
      state.originNote = away = wordsFor(r.fallback);
    }
    return away;
  }

  /** The location button: back to the ride under way, or to where the rider is. */
  async function locateHere(): Promise<void> {
    if (state.followed && state.selectedVehicleId) {
      state.following = state.recentre = true;
      return refresh();
    }
    clearSelection();
    say("Finding your location…", true);
    const away = await useLocation();
    if (away === undefined) return;
    say(away);
    refresh();
  }
  /** The middle of the open map is on the rider. */
  function atRider(): boolean {
    if (!state.me) return false;
    const s = view.toScreen(project(manifest, state.me)), mid = view.camera.openMiddle();
    return Math.hypot(s.x - mid.x, s.y - mid.y) < 30;
  }

  function updateUrl(): void {
    const q = new URLSearchParams(location.search);
    if (state.origin) q.set("from", state.origin.id);
    else q.delete("from");
    if (state.dest) q.set("to", state.dest.id);
    else q.delete("to");
    history.replaceState(history.state, "", `${location.pathname}?${q}`);
  }

  function clearSelection(): void {
    leaveFollow();
    state.selectedTripId = null;
    state.selectedVehicleId = null;
    state.following = false;
    if (state.inspectedVehicleId) closeCard();
  }

  let options: TripOption[] = [];
  function pickTrip(tripId: string): void {
    const o = options.find((x) => x.tripId === tripId);
    if (!o) return;
    state.selectedTripId = tripId;
    leaveOpening();
    // An assigned option has no vehicle on this run to show: select the row, highlight nothing.
    const vid = o.status === "assigned" ? null : o.vehicleId;
    state.selectedVehicleId = vid && canSelectVehicle(vid) ? vid : null;
    state.following = state.selectedVehicleId !== null;
    state.recentre = state.following;
    document.body.dataset.highlight = state.selectedVehicleId ?? "";
    sheet.reveal(tripId);
  }
  document.body.dataset.highlight = "";

  // ---------- following: the ride you picked ----------
  let followRail: { tripId: string; strip: Strip | null } | null = null;
  function enterFollow(tripId: string): void {
    const o = options.find((x) => x.tripId === tripId);
    if (!o) return;
    const trip = snap.trips.find((t) => t.tripId === tripId) ?? null;
    state.followed = { option: o, route: routeFor(o, trip, staticData) };
    followRail = null;
  }
  function leaveFollow(): void {
    if (!state.followed) return;
    if (isHidden(state.followed.option)) state.selectedTripId = null;
    state.followed = null;
    followRail = null;
    followPanel.hide();
    delete document.body.dataset.view;
    sheet.root.hidden = !BESIDE.matches && state.inspectedVehicleId !== null;
    if (state.selectedTripId) sheet.reveal(state.selectedTripId);
    fitInsets();
  }
  function renderFollow(now: number): void {
    const f = state.followed!;
    const trip = refreshFollowed(f, snap, staticData, now);
    const o = f.option;
    const onRun = o.status !== "assigned" && o.vehicleId !== null;
    const drawn = onRun ? moved.get(o.vehicleId!) : undefined;
    const fresh = drawn ? (placed.find((p) => p.vehicle.id === drawn.id)?.fresh ?? freshness(drawn, now)) : null;
    const m = followModel(f, { staticData, line: lineOf(o), trip, vehicle: drawn, fresh, now });
    if (!followRail || followRail.tripId !== o.tripId) {
      const ends = f.route;
      followRail = { tripId: o.tripId, strip: buildStrip(staticData, manifest, o, ends[0]!.placeId, ends[ends.length - 1]!.placeId) };
    }
    const s = followRail.strip;
    const rail: RailModel | null = s ? { stops: s.stops, span: s.span, token: drawn ? stripX(s, drawn, manifest) : null } : null;
    document.body.dataset.view = "follow";
    followPanel.render(m, rail, { following: state.following, canRecentre: selectedAt() !== null, now });
  }

  const stopFollowing = () => {
    state.following = false;
    state.recentre = false;
  };
  const movedByHand = () => {
    handMoved = true;
    openingActive = false;
    placeAim = null;
    // The opening's station stays until the map is out of the opening's hold (findHere).
    if (!openingHold) hereLock = null;
    stopFollowing();
  };
  const zoomedHere = () => {
    zoomedByHand = true;
    movedByHand();
  };
  view.onUserMove = (zoomed) => (zoomed ? zoomedHere() : movedByHand());
  marketScrubber(app, view, staticData, manifest, { onUse: movedByHand });
  const zoom = stepZoom(view, {
    onUse: zoomedHere,
    limits: (atMax, atMin) => controls.set("market", { atMax, atMin, located: atRider() }),
  });
  controls.use("market", { locate: () => void locateHere(), zoom });

  // ---------- per-frame vehicle state ----------
  // Each vehicle runs along its line's track (built once here), following its fix and its trip's
  // predicted stops; see motion/. Animation time never runs backwards across a snapshot re-sync.
  // Underground shapes moved sideways so the band sits under the street (vehicles/band.ts).
  const { data: tunnelData, tracks } = pageTracks(staticData, manifest);
  const deck = new FourthStreetDeck(tracks, manifest);
  const railsFor = (mask: OcclusionMask) => new SurfaceRails(tracks, manifest, drawn, mask, deck);
  const fleet = new Fleet(tracks, manifest, {
    modeOf: (v) => modeOf(v, lineOf(v)),
    reducedMotion,
    drawn: extent,
  });
  const motionClock = new MotionClock(serverNow);
  let placed: Placed[] = [];
  const moved = new Map<string, Vehicle>();
  let maskPending = true;
  let mask: OcclusionMask | null = null;
  const tunnel = new TunnelBand(manifest, tunnelData);
  const behind = new Behind({ reducedMotion, deck });
  void loadOcclusion(import.meta.env.BASE_URL).then((m) => {
    maskPending = false;
    mask = m;
    tunnel.setOcclusion(m, m ? railsFor(m) : undefined);
  }).catch((error) => {
    maskPending = false;
    console.warn("could not prepare tunnel fade:", error);
    tunnel.setOcclusion(null);
  });

  const regional = new RegionalBuses(manifest, drawn, reducedMotion);
  // Filter before ranking and limiting results. Retain the original feed for
  // vehicle motion and any ride already in progress.
  let visible = snap;
  function updateServices() {
    visible = hiddenAgencies.size ? { ...snap, trips: snap.trips.filter(t => !isHidden(t)) } : snap;
    showNote();
  }
  const coverage = coverageControl({ app, sprites, fixture: !!fixture, lineOf, hidden: hiddenAgencies, controls, search, recents: () => recents });
  mapSettings(app, { controls, hidden: hiddenAgencies, show: coverage.show, onChange: () => {
    try { store?.setItem(hiddenAgenciesKey, JSON.stringify([...hiddenAgencies])); } catch { /* Session only. */ }
    coverage.agenciesChanged();
    updateServices();
    // Keep the rider's chosen trip and departure times. Stop following a
    // hidden marker so it cannot move the camera or anchor an empty card.
    const target = cardInfo ?? (state.selectedVehicleId && moved.get(state.selectedVehicleId)) ?? state.followed?.option;
    if (target && isHidden(target)) {
      stopFollowing();
      state.selectedVehicleId = null;
      document.body.dataset.highlight = "";
      if (state.inspectedVehicleId) return closeCard();
    }
    refresh();
  }, setNight: (night) => {
    view.setNight(night);
    coverage.redraw();
  } });

  function step(t: number): void {
    placed = [];
    moved.clear();
    // Every vehicle in the feed keeps a position for the trip rows, including ones the fleet
    // doesn't draw (off the map, hidden, or on no track); drawn ones are replaced below.
    for (const v of snap.vehicles) moved.set(v.id, v);
    for (const item of fleet.frame(t)) {
      if (!item.ghost) moved.set(item.vehicle.id, item.vehicle); // a ghost fading out isn't where it is
      const line = lineOf(item.vehicle);
      if (isHidden(item.vehicle, line)) continue;
      placed.push({ ...item, fresh: freshness(item.vehicle, t), line });
    }
    for (const bus of regional.frame(hiddenAgencies, serverNow(), performance.now())) placed.push(bus);
    const id = state.selectedVehicleId;
    if (id && /^(ggt|samtrans):/.test(id) && !placed.some(p => p.vehicle.id === id)) {
      stopFollowing();
      state.selectedVehicleId = null;
      document.body.dataset.highlight = "";
    }
    // Avoid seeding the easing history until the first real visibility decision.
    if (maskPending) {
      for (const item of placed) item.behind = 1;
    } else behind.step(placed, mask, t);
  }

  /** Where on the map the selected vehicle is. Null for one still past its edge, which would hold the map there. */
  function selectedAt(): Pt | null {
    const id = state.selectedVehicleId;
    const v = id && moved.get(id);
    return placed.find((x) => x.vehicle.id === id && !x.ghost)?.placement ??
      (v && !isHidden(v) && !beyondCorridor(v, staticData) ? project(manifest, v) : null);
  }

  function follow(): void {
    if (!state.following || !state.selectedVehicleId) return;
    const p = selectedAt();
    if (!p) return;
    const s = view.toScreen(p);
    const mid = view.camera.openMiddle();
    const dx = mid.x - s.x;
    const dy = mid.y - s.y;
    const openH = view.camera.height - view.camera.insets.bottom;
    const outside = Math.abs(dx) > view.camera.width * 0.3 || Math.abs(dy) > openH * 0.3;
    if (!state.recentre && !outside) return;
    placeAim = null; // the view goes with the vehicle now
    if (view.reducedMotion) view.panBy(dx, dy);
    else view.panBy(dx * 0.12, dy * 0.12);
    const after = view.toScreen(p);
    if (Math.hypot(after.x - s.x, after.y - s.y) < 0.3) state.recentre = false; // arrived, or held by the map edge
  }

  view.onTap = (pt: Pt) => {
    const hit = hitVehicle(placed, view, sprites, pt);
    if (hit) {
      const from = snap.vehicles.find((v) => v.id === state.inspectedVehicleId);
      openCard(hit.vehicle.id, !!from && from.line === hit.vehicle.line && "agency" in hit.vehicle && from.agency === hit.vehicle.agency);
    }
    else if (state.inspectedVehicleId) closeCard();
  };
  if (fx) {
    // Fixture replays only: where a vehicle or a place is on screen and how far in the map is
    // zoomed, so phone tests can tap a moving vehicle and check what the camera frames.
    (window as unknown as { __tinyTransit: unknown }).__tinyTransit = {
      vehicleScreen: (id: string) => {
        const p = placed.find((x) => x.vehicle.id === id && !x.ghost);
        if (!p) return null;
        const s = view.toScreen(p.placement);
        return { x: s.x + canvas.offsetLeft, y: s.y + canvas.offsetTop }; // page coordinates, for clicks
      },
      screenOf: (at: LatLon) => {
        const s = view.toScreen(project(manifest, at));
        return { x: s.x + canvas.offsetLeft, y: s.y + canvas.offsetTop };
      },
      placeScreen: (id: string) => {
        const p = placeById(id);
        if (!p) return null;
        const s = view.toScreen(project(manifest, p));
        return { x: s.x + canvas.offsetLeft, y: s.y + canvas.offsetTop };
      },
      scale: () => view.camera.scale,
      mapShown: () => view.shown,
      // Put a ground point in the middle of the open part of the screen at this zoom (CSS px per
      // image px), so screenshots of one place line up before and after a change.
      lookAt: (lat: number, lon: number, scale?: number) => {
        if (scale) view.zoomAt(scale / view.scale, 0, 0);
        placeAim = null;
        view.centreOn(project(manifest, { lat, lon }));
      },
      /** How far out of sight (behind a building or underground) it is drawn, 0 to 1; null when not drawn. */
      vehicleBehind: (id: string) => placed.find((x) => x.vehicle.id === id && !x.ghost)?.behind ?? null,
    };
  }
  addEventListener("keydown", (e) => {
    if (canvas.inert || e.key !== "Escape" || document.querySelector(".picker-back, dialog[open]")) return;
    if (state.inspectedVehicleId) closeCard();
    else if (state.followed) {
      leaveFollow();
      refresh();
    }
  });

  // ---------- the vehicle card ----------
  let cardInfo: VehicleInfo | null = null;
  /** The vehicle whose card was opened first, kept while stepping along its line. */
  let opened: string | undefined;
  let along: { id: string; line: CardLine; at: number; snap: Snapshot } | null = null;

  function select(id: string): void {
    // One of your options: light its row too. Otherwise just highlight and follow it.
    const o = options.find((x) => x.vehicleId === id && x.status !== "assigned");
    if (o) return pickTrip(o.tripId);
    state.selectedTripId = null;
    state.selectedVehicleId = id;
    state.following = true;
    state.recentre = true;
    leaveOpening();
    document.body.dataset.highlight = id;
  }

  /** `stepping` keeps the way back to the vehicle opened first. */
  function openCard(id: string, stepping = false): void {
    if (!stepping || !opened) opened = id;
    select(id);
    if (state.inspectedVehicleId !== id) cardInfo = null;
    state.inspectedVehicleId = id;
    refresh();
    fitInsets();
  }

  function closeCard(): void {
    state.inspectedVehicleId = null;
    opened = undefined;
    cardInfo = null;
    card.hide();
    sheet.root.hidden = state.followed !== null;
    refresh();
    fitInsets();
  }

  function toggleFollow(): void {
    const id = state.inspectedVehicleId;
    if (!id) return;
    if (state.following && state.selectedVehicleId === id) stopFollowing();
    else {
      select(id);
      state.following = true;
      state.recentre = true;
    }
    refresh();
  }

  /**
   * Where to board this run to ride it to destPlaceId: your origin if the run calls there first,
   * else its next stop. Null when there is nowhere earlier on the run to get on.
   */
  function boardingFor(trip: TripPrediction, destPlaceId: string, now: number): string | null {
    const ahead = trip.stops.filter((s) => s.depart >= now);
    const di = ahead.findIndex((s) => s.placeId === destPlaceId);
    if (di <= 0) return null; // its very next stop: nowhere earlier to board
    const before = ahead.slice(0, di);
    if (state.origin && before.some((s) => s.placeId === state.origin!.id)) return state.origin.id;
    const first = before[0]!.placeId;
    return first === destPlaceId ? null : first;
  }

  function rideTo(placeId: string): void {
    const id = state.inspectedVehicleId;
    const v = id ? snap.vehicles.find((x) => x.id === id) : undefined;
    const trip = v ? tripForVehicle(v, snap) : null;
    const from = trip ? placeById(boardingFor(trip, placeId, serverNow())) : null;
    const to = placeById(placeId);
    if (!trip || !from || !to) return;
    state.origin = from;
    state.dest = to;
    state.originNote = null;
    updateUrl();
    closeCard();
    refresh(); // works out the options for the new pair
    pickTrip(trip.tripId);
    enterFollow(trip.tripId);
    refresh();
  }

  /** The card's line, worked out again for each snapshot, and as reports grow old between them. */
  function lineAlong(v: Pick<VehicleInfo, "vehicleId" | "agency" | "line">, now: number): CardLine {
    const id = v.vehicleId;
    const shown = snap.vehicles.filter((x) => x.id === id || (!isHidden(x) && !beyondCorridor(x, staticData)));
    if (along?.id !== id || along.snap !== snap || now - along.at >= 15) {
      const { direction, stops, ahead, behind } = marketLine(staticData.shapes, staticData.places, shown, id, now);
      along = { id, at: now, snap, line: { stops, ordered: direction >= 0, onMap: true, ahead, behind } };
    }
    const first = shown.some((x) => x.id === opened) ? opened : undefined;
    return { ...along.line, back: backTo(first, id, KIND[lineOf(v)?.mode ?? v.agency] ?? "vehicle", along.line) };
  }

  function renderCard(now: number): void {
    const id = state.inspectedVehicleId;
    sheet.root.hidden = (!BESIDE.matches && id !== null) || state.followed !== null;
    if (!id) return card.hide();
    const marker = placed.find(p => p.vehicle.id === id && !p.ghost);
    if (marker && "time" in marker.vehicle) {
      return card.render(regionalCard(marker.vehicle, now, state.following && state.selectedVehicleId === id));
    }
    const live = snap.vehicles.find((x) => x.id === id);
    if (live) cardInfo = vehicleInfo(live, snap, staticData, now);
    if (!cardInfo) return closeCard();
    const drawn = moved.get(id);
    const next = cardInfo.nextStops[0];
    const where = drawn ? describeVehicle(drawn, next ? { stopId: next.stopId, placeName: next.placeName } : null, staticData, manifest) : "";
    const trip = live ? tripForVehicle(live, snap) : null;
    const fresh = marker?.fresh ?? (live ? freshness(live, now) : "faded");
    if (!live && state.following && state.selectedVehicleId === id) stopFollowing();
    card.render(
      cardModel({
        info: cardInfo,
        line: lineOf(cardInfo),
        fresh,
        reporting: live !== undefined,
        beyond: live !== undefined && beyondCorridor(live, staticData),
        where,
        now,
        options,
        rideable: (pid) => (trip ? boardingFor(trip, pid, now) !== null : false),
        following: state.following && state.selectedVehicleId === id,
        along: lineAlong(cardInfo, now),
      }),
    );
  }

  view.onFrame((ctx) => {
    step(motionClock.now());
    follow();
    stations.drawHalls(ctx, view.camera);
    tunnel.draw(ctx, view);
    placeCard();
  });

  /** Docked, the card is a popover beside its vehicle, clear of the slider. */
  function placeCard(): void {
    if (!BESIDE.matches || !card.open) return card.unplace();
    const p = placed.find((x) => x.vehicle.id === state.inspectedVehicleId);
    const s = p ? view.toScreen(p.placement) : null;
    // While the map is not shown yet there is no vehicle to point at: the card is parked.
    const onMap = view.shown && s && s.x > 0 && s.x < canvas.clientWidth && s.y > 0 && s.y < view.camera.height;
    const { width, height, insets: { left = 0 } } = view.camera;
    const top = note.hidden ? 0 : NOTE_ROOM;
    card.placeBeside(onMap && s.x > left ? { x: s.x - left, y: s.y - top } : null, { left, top, width: width - left, height: height - top, clearRight: 78 });
  }
  view.onFrame((ctx) => {
    const sel = state.selectedVehicleId;
    const o = options.find((x) => x.tripId === state.selectedTripId) ?? (state.followed?.option.tripId === state.selectedTripId ? state.followed?.option : undefined);
    const shown = sel ? placed.find((p) => p.vehicle.id === sel) : undefined;
    const callout = sel && o && o.vehicleId === sel ? { vehicleId: sel, text: yoursText(o.boardAt, shown) } : null;
    const occupied: SignBox[] | undefined = view.scale > 0.4 ? [] : undefined;
    stations.drawExits(ctx, view.camera, occupied);
    const exitCount = occupied?.length;
    drawVehicles(ctx, view, placed, sel, sprites, callout, occupied);
    drawPlaceLabels(ctx, view, tunnelData, occupied, exitCount);
    if (occupied) drawMarketStreets(ctx, view.camera, manifest, streets, occupied);
    drawMe(ctx);
  });

  function yoursText(boardAt: number, shown: Placed | undefined): string {
    const now = serverNow();
    const min = minutesUntil(boardAt, now);
    // Once it has left your stop you are on it: no countdown to board.
    const when = now > boardAt + 30 ? "Yours" : min === 0 ? "Yours · now" : `Yours · ${min} min`;
    // A faded vehicle may have moved on: say how old its position is, where the eye already is.
    if (shown?.fresh !== "faded" || !("fixTime" in shown.vehicle)) return when;
    return `${when} · seen ${minutesUntil(serverNow(), shown.vehicle.fixTime)} min ago`;
  }

  function drawMe(ctx: CanvasRenderingContext2D): void {
    if (!state.me) return;
    const p = project(manifest, state.me);
    if (p.x < 0 || p.y < 0 || p.x > manifest.width || p.y > manifest.height) return;
    const s = view.toScreen(p);
    ctx.save();
    ctx.beginPath();
    ctx.arc(s.x, s.y, 16, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(26,115,255,0.22)";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(s.x, s.y, 7, 0, Math.PI * 2);
    ctx.fillStyle = "#1a73ff";
    ctx.shadowColor = "rgba(0,0,0,0.5)";
    ctx.shadowBlur = 4;
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.restore();
  }

  // ---------- the sheet and top bar, refreshed twice a second ----------
  function refresh(): void {
    const now = serverNow();
    step(motionClock.now()); // the sheet must not depend on animation frames, which stop in a hidden tab
    renderCard(now);
    here = findHere();
    const trip = state.origin !== null && state.dest !== null;
    if (trip) leaving = null;
    const mode = state.followed ? "follow" : trip ? "trip" : "ask";
    top.hidden = mode === "follow";
    askBar.hidden = mode !== "ask";
    tripBar.hidden = mode !== "trip";
    if (state.followed && (BESIDE.matches || !state.inspectedVehicleId)) renderFollow(now);
    else {
      followPanel.hide();
      delete document.body.dataset.view;
    }
    if (!state.origin || !state.dest) {
      options = [];
      where.setAttribute("aria-label", here ? `Where to? Leaving from ${here.name}` : "Where to?");
      renderRecents();
      renderDepartures(now);
      return;
    }
    fromSeg.textContent = state.origin.name;
    toSeg.textContent = state.dest.name;
    route.setAttribute("aria-label", `Change trip, ${state.origin.name} to ${state.dest.name}`);
    back.setAttribute("aria-label", `Back to departures from ${state.origin.name}`);
    if (snap.generatedAt === 0) {
      options = [];
      sheet.render({
        title: `${state.origin.name} to ${state.dest.name}`,
        note: "",
        rows: [],
        selectedTripId: null,
        following: false,
        strip: null,
        empty: { text: status === "reconnecting" ? "Live data is not reaching the page. It will keep trying." : "Getting live vehicles…" },
      });
      return;
    }
    options = tripOptions(visible, staticData, state.origin.id, state.dest.id, now);
    const rows: ResultRow[] = options.map((o) => resultRow(o, now));
    const walk = state.me ? Math.max(1, Math.round(metresBetween(state.me, state.origin) / WALK_M_PER_MIN)) : null;
    sheet.render({
      title: options.length ? resultsTitle(options.length, state.dest.name) : `${state.origin.name} to ${state.dest.name}`,
      note: resultsNote(options, walk, state.origin.name),
      rows,
      selectedTripId: state.selectedTripId,
      following: state.following,
      strip: stripModel(rows),
      empty: rows.length ? null : { text: visible.trips.length < snap.trips.length ?
        "No direct trips match your filters. Check map settings." :
        `No direct trips from ${state.origin.name} to ${state.dest.name} right now.` },
    });
  }

  function renderDepartures(now: number): void {
    const base = { note: "", rows: [], selectedTripId: null, following: false, strip: null };
    if (!here) {
      sheet.render({ ...base, title: "Where are you going?", empty: { text: state.originNote ?? "Choose a place on Market Street.", action: "Choose places" } });
      return;
    }
    const title = `Leaving ${here.name}`;
    if (snap.generatedAt === 0) {
      sheet.render({
        ...base,
        title,
        empty: { text: status === "reconnecting" ? "Live data is not reaching the page. It will keep trying." : "Getting live vehicles…" },
      });
      return;
    }
    const rows = departures(visible, staticData, here.id, now);
    // Some departures have no selectable vehicle yet.
    for (const r of rows) if (r.vehicleId && !canSelectVehicle(r.vehicleId)) r.vehicleId = null;
    const key = `${here.id}|${[...new Set(rows.map((r) => `${r.agency}:${r.line}`))].sort().join()}`;
    if (key !== arrowsFor) {
      arrowsFor = key;
      arrowAngle = inboundAngle(here, rows, staticData, manifest);
    }
    const options = departureDirections(here.id, rows).map(({ name }, i) => ({ name, angle: (arrowAngle + i * 180) % 360 }));
    const chosen = options.length && leaving ? DIRECTIONS.indexOf(leaving) : -1;
    const shown = chosen < 0 ? rows : rows.filter((r) => r.direction === leaving);
    const walk = state.me ? Math.max(1, Math.round(metresBetween(state.me, here) / WALK_M_PER_MIN)) : null;
    sheet.render({
      ...base,
      title,
      note: walk !== null ? `${walk} min walk from you` : "",
      departures: rows.length ? {
        rows: shown,
        label: (r) => departureLabel(r, now),
        directions: { options, chosen },
        empty: `No ${options[chosen]?.name ?? ""} departures in the next hour.`,
      } : null,
      empty: rows.length ? null : { text: visible.trips.length < snap.trips.length ?
        "No departures match your filters in the next hour. Check map settings." :
        `Nothing leaves ${here.name} in the next hour.`, action: "Where to?" },
    });
  }

  function resultRow(o: TripOption, now: number): ResultRow {
    const onRun = o.status !== "assigned" && o.vehicleId !== null;
    const drawn = onRun ? moved.get(o.vehicleId!) : undefined;
    const fresh = drawn ? (placed.find((p) => p.vehicle.id === drawn.id)?.fresh ?? freshness(drawn, now)) : null;
    const trip = snap.trips.find((t) => t.tripId === o.tripId);
    const where = drawn ? describeVehicle(drawn, { stopId: o.boardStopId, placeName: state.origin?.name ?? "" }, staticData, manifest) : "";
    return rowModel(o, {
      line: lineOf(o),
      fresh,
      where,
      fixAge: drawn ? now - drawn.fixTime : 0,
      // The stops it makes before the corridor are not known, so one still outside gets its distance.
      stopsAway: trip && !(drawn && beyondCorridor(drawn, staticData)) ? stopsBefore(trip, o.boardStopId, now) : null,
      now,
    });
  }

  // The strip follows the best option's line; it is rebuilt only when the line or the places change.
  let strip: { key: string; value: Strip | null } = { key: "", value: null };
  function stripModel(rows: ResultRow[]): StripModel | null {
    if (!state.origin || !state.dest || options.length === 0) return null;
    const key = `${options.map((o) => `${o.agency}:${o.line}`).join(",")}|${state.origin.id}|${state.dest.id}`;
    if (strip.key !== key) {
      let value: Strip | null = null;
      for (const o of options) {
        value = buildStrip(staticData, manifest, o, state.origin.id, state.dest.id);
        if (value) break;
      }
      strip = { key, value };
    }
    const s = strip.value;
    if (!s) return null;
    const tokens: StripModel["tokens"] = [];
    options.forEach((o, i) => {
      const r = rows[i]!;
      if (r.tone === "scheduled" || !o.vehicleId) return;
      const v = moved.get(o.vehicleId);
      const at = v ? stripX(s, v, manifest) : null;
      if (!at) return;
      const lineName = o.agency === "bart" ? `BART ${o.line} Line` : lineOf(o)?.name ?? o.line;
      tokens.push({ tripId: o.tripId, badge: r.badge, lineName, color: r.color, textColor: r.textColor, x: at.x, beyond: at.beyond, tone: r.tone });
    });
    return { key: s.key, stops: s.stops, span: s.span, tokens };
  }
  /** What the location button came to, for a few seconds in place of the note on the data. */
  let said = "";
  let sayTimer = 0;
  /** `stay` until the next word. */
  function say(text: string, stay = false): void {
    clearTimeout(sayTimer);
    said = text;
    showNote();
    if (text && !stay) sayTimer = window.setTimeout(() => say(""), 4500);
  }
  function showNote(): void {
    const text = said || (status === "reconnecting" ? "Reconnecting…" : behindNote(snap.stale, hiddenAgencies));
    note.textContent = text;
    note.hidden = !text;
  }

  refresh();
  // The top is built with its ask, trip and follow bars all showing, and the opening was framed for
  // that; the first refresh hides the two that are not in use, so the top is much shorter. Fit again
  // now, before the first frame draws, not a frame later when the resize is seen: frames drawn while
  // the map waits for its data load tiles too, and at the wrong zoom a first frame asks for a whole
  // level of tiles that is never shown.
  fitInsets();
  setInterval(refresh, 500);
  startPolling(
    (s) => {
      // Both feeds start together. Once server time is known, recheck
      // reports the device clock may have counted as stale on first load.
      if (!snap.generatedAt) coverage.clockReady();
      snap = s;
      fleet.update(s);
      updateServices();
      refresh();
    },
    {
      url: "/api/snapshot",
      everyMs: POLL_MS,
      load: fx ? replayFixture(fx.snapshot, { startAt: Number(params.get("at") ?? 0) }) : undefined,
      onStatus: (s) => {
        status = s;
        showNote();
        refresh();
        if (view.settling) {
          // The first answer, data or none: the sheet has the height it opens with. Fit the map
          // round it now, not a frame later, and let the map be shown.
          fitInsets();
          view.settling = false;
        }
      },
    },
  );

  // A shared corridor trip and a recording still open on Market Street.
  // Never let a hidden Market location prompt replace the city map's URL.
  if (!fixture && !state.origin && !state.dest) {
    coverage.show(true);
    app.addEventListener("coveragechange", () => {
      if (!state.origin) void useLocation();
    }, { once: true });
  } else if (!state.origin) {
    void useLocation();
  }
  if (!fixture) regional.watch(app);

  // Someone without a subscription sees the recorded demo of All SF. Its script loads only then,
  // or for someone who has signed in here before.
  const account = () => import("./ui/account");
  whenClosed(() => {
    coverage.show(true);
    void account().then((a) => {
      a.demo(app, outcome);
      keepClear(app.querySelector(".demo-label")!);
    });
  });
  // Another tab signed out, found the session over or has someone else signed in. This page still has the
  // last rider's trip, search and view of the map, and so does one that Back brings up as it was.
  const startAgain = () => {
    if (isAway() || (store?.getItem(FORGOTTEN_KEY) ?? "") === forgotten) return;
    putAway();
    location.replace("/");
  };
  addEventListener("storage", startAgain);
  addEventListener("pageshow", startAgain);
  // A page that slept may not have heard of it.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) startAgain();
  });
  // A subscriber always has a way to their account, even where the browser keeps nothing for us.
  whenPassed(() => void account().then((a) => a.start(app, { signin: null, subscribe: null })));
  if (outcome.signin || outcome.subscribe || store?.getItem(ACCOUNT_KEY)) void account().then((a) => a.start(app, outcome));
}

void start().catch((err: unknown) => {
  console.error("start:", err);
  // index.html holds the message, so it also covers this script failing to load.
  dispatchEvent(new Event("tt:failed"));
});
