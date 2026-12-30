import "./coverage.css";
import { agencies, behindNote, cityFilter, iconURL, type MapFilter } from "../map/agencies";
import { cityCard, stopAt, stopKey } from "./city-card";
import type { SearchRequest } from "./picker";
import type { Endpoint } from "./places";
import { type StationBoard, type Upcoming, cityTrips } from "./sf-trips";
import { drawTrip } from "../map/sf-trip-draw";
import { serverNow } from "../data/clock";
import { isClosed, liveFetch, whenClosed } from "../data/access";
import { type DemoRecording, playDemo } from "../../../shared/src/demo";
import { strokeTrack, trackStrokes } from "../map/sf-tracks";
import { CityArt, RailLayer, clipCity } from "../map/sf-draw";
import { type BusNetwork, type Fix, type Mode, type Network, type Stop, SfCamera, FULL_SPRITES, VEHICLE_DETAIL, modes, opacity } from "../map/sf";
import { CityStations } from "../map/sf-stations";
import { CityVehicles } from "../map/sf-vehicles";
import { CityFleet, POLL_MS, excludedModes, hiddenModes, lineBadge, type LineLookup, type Service } from "../map/sf-fleet";
import { badgeShape } from "./format";
import { VehicleCard } from "./vehicle-card";
import { type Pt, wheelAction } from "../map/view";
import type { Sprites } from "../vehicles/sprites";
import { keysBelongElsewhere } from "./scrubber";
import { ZOOM_STEP } from "./zoom";

/** How far a followed vehicle may drift from the middle, in CSS px, before the map goes after it. */
const DRIFT = 40;
/** Between the footer and the bottom of the card on a phone, as in the style sheet. */
const CARD_GAP = 9;

export function coverageControl(app: HTMLElement, sprites: Sprites, fixture: boolean, lineOf: LineLookup, hidden: ReadonlySet<MapFilter>, search: (request: SearchRequest) => void) {
  const group = document.createElement("div");
  group.className = "coverage";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Map coverage");
  group.innerHTML = '<button type="button" aria-pressed="false">All SF</button><button type="button" aria-pressed="true">Market Street</button>';
  const allSF = group.firstElementChild!, corridor = group.lastElementChild!;
  app.append(group);

  // Preserve the measured planner layout and its camera, including an open
  // vehicle card, while the independent north-up map occupies the window.
  const market = [...app.children].filter((el): el is HTMLElement =>
    el instanceof HTMLElement && !el.matches(".coverage, .lighting, .attrib"));
  let city: ReturnType<typeof cityMap> | undefined;
  function show(all: boolean) {
    if (all === app.hasAttribute("data-sf")) return;
    app.toggleAttribute("data-sf", all);
    app.dispatchEvent(new Event("coveragechange"));
    for (const el of market) el.inert = all;
    allSF.setAttribute("aria-pressed", String(all));
    corridor.setAttribute("aria-pressed", String(!all));
    if (all) city ??= cityMap(app, sprites, fixture, lineOf, hidden, search);
    city?.show(all);
  }
  allSF.addEventListener("click", () => show(true));
  corridor.addEventListener("click", () => show(false));
  return {
    show,
    /** Plan a trip on All SF. */
    plan(from: Endpoint, to: Endpoint) {
      show(true);
      city!.plan(from, to);
    },
    /** Open a station's board on All SF. */
    board(station: Endpoint) {
      show(true);
      city!.board(station);
    },
    redraw: () => city?.redraw(),
    clockReady: () => city?.clockReady(),
    agenciesChanged: () => city?.agenciesChanged(),
  };
}

/** Keeps the credits line, whose width depends on the browser's font, off the footer's other parts. */
function fitCredits(app: HTMLElement, root: HTMLElement): void {
  const line = app.querySelector<HTMLElement>(".attrib-line")!;
  const footer = root.querySelector<HTMLElement>(".sf-footer")!;
  const legend = root.querySelector<HTMLElement>(".sf-legend")!;
  /** Between two things in the row, and "North up" with the gap after it where it stands beside the line alone. */
  const GAP = 12, NORTH_UP = 97;
  const fit = () => {
    const width = line.offsetWidth;
    if (!width) return;
    const parts = [...legend.children].reduce((sum, b) => sum + (b as HTMLElement).offsetWidth + 6, 0);
    // On wide windows "North up" and the hint stand in the same row.
    const notes = [...footer.querySelectorAll<HTMLElement>(":scope > span")]
      .filter((el) => el.offsetWidth && getComputedStyle(el).position === "static")
      .reduce((sum, el) => sum + el.offsetWidth + 28, 0);
    // Where the row starts and the line ends: inside the notch's safe areas on a phone held sideways.
    const edges = parseFloat(getComputedStyle(footer).paddingLeft) + app.getBoundingClientRect().right - line.getBoundingClientRect().right;
    app.style.setProperty("--credits-w", `${width}px`);
    app.toggleAttribute("data-credits-below", edges + parts + notes + GAP + width > app.clientWidth);
    app.toggleAttribute("data-credits-long", edges + NORTH_UP + width > app.clientWidth);
  };
  const sizes = new ResizeObserver(() => requestAnimationFrame(fit));
  for (const el of [app, line, legend, footer]) sizes.observe(el);
}

function cityMap(app: HTMLElement, sprites: Sprites, fixture: boolean, lineOf: LineLookup, hidden: ReadonlySet<MapFilter>, search: (request: SearchRequest) => void) {
  const root = document.createElement("section");
  root.className = "sf";
  root.setAttribute("aria-label", "San Francisco transit map");
  root.innerHTML = `
    <header class="sf-head"><strong><img alt="" src="/favicon.svg">Tiny Transit</strong><span>San Francisco</span></header>
    <canvas class="sf-map" tabindex="0" aria-label="Transit routes, stops and vehicles across San Francisco" aria-describedby="sf-keys"></canvas>
    <canvas class="sf-stops" aria-hidden="true"></canvas>
    <canvas class="sf-vehicles" aria-hidden="true"></canvas>
    <span id="sf-keys">Use arrow keys to pan and plus or minus to zoom. Choose a station to see arrivals by direction.</span>
    <div role="group" aria-label="City map controls" class="sf-tools">
      <button aria-label="Zoom in" title="Zoom in">+</button>
      <button aria-label="Zoom out" title="Zoom out">−</button>
      <button aria-label="Fit all of San Francisco" title="Fit all of San Francisco"><svg viewBox="0 0 24 24"><path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/><circle cx="12" cy="12" r="3"/></svg></button>
    </div>
    <div role="status" class="sf-status">Loading rail map…</div>
    <div role="status" class="sf-behind" hidden></div>
    <div class="sf-stop" hidden>
      <div aria-live="polite"><strong></strong><div class="sf-lines"></div></div>
      <button aria-label="Close stop details">×</button>
    </div>
    <footer class="sf-footer"><div class="sf-legend" role="group" aria-label="Filter rail services"></div>
      <span class="sf-north">↑ &nbsp; North up</span>
      <span class="sf-station-hint">Select a station for arrivals</span>
    </footer>`;
  app.append(root);
  fitCredits(app, root);
  const legend = root.querySelector(".sf-legend")!;
  const canvas = root.querySelector("canvas")!;
  const ctx = canvas.getContext("2d")!;
  const stops = root.querySelector<HTMLCanvasElement>(".sf-stops")!;
  const stopCtx = stops.getContext("2d")!;
  const overlay = root.querySelector<HTMLCanvasElement>(".sf-vehicles")!;
  const liveCtx = overlay.getContext("2d")!;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  /** Room for the card beside its vehicle, as on Market Street. */
  const beside = matchMedia("(min-width: 960px), (min-width: 600px) and (max-height: 480px)");
  const status = root.querySelector<HTMLElement>(".sf-status")!;
  const behind = root.querySelector<HTMLElement>(".sf-behind")!;
  const details = root.querySelector<HTMLElement>(".sf-stop")!;
  const buttons = root.querySelectorAll(".sf-tools button");
  const cam = new SfCamera();
  const art = new CityArt(redraw);
  const stations = new CityStations();
  const layer = new CityVehicles(sprites, paintVehicles, lineOf);
  let fleet: CityFleet | undefined;
  let rail: RailLayer | undefined;
  let selectedVehicle: Fix | undefined;
  /** The vehicle whose card was opened first, kept while stepping along its line. */
  let opened: string | undefined;
  let following = false;
  /** Until the followed vehicle is in the middle again. */
  let recentre = false;
  /** The station board the open card came from. */
  let cameFrom: StationBoard | undefined;
  let estimate: Pick<Parameters<typeof cityCard>[0], "next" | "selection"> | undefined;
  let buses: "loading" | "ready" | "failed" = "loading";
  let animation = 0;
  let moving = false;
  let nextLayout = 0;
  let busRetry = 0;
  let selected: Stop | undefined;
  /** Asked for on Market Street before the rail map was in. */
  let waitingBoard: Endpoint | undefined;
  let fixes: Fix[] = [];
  /** BART trains with times to list that aren't on the map yet. */
  let upcoming: Upcoming[] = [];
  let queued = false;
  let dpr = 1;
  let focusIds: Set<string> | undefined;
  const trips = cityTrips(root, cam, {
    redraw,
    excludedModes: () => excludedModes(hidden),
    hiddenModes: () => hiddenModes(hidden),
    busStop: stop => rail?.busStop(stop.name, stop) === stop,
    feedDown: () => unavailable,
    stale: () => unavailable ? undefined : stale,
    search,
    board: openBoard,
    live: !fixture,
    busy: () => !!(selected || selectedVehicle),
    clearSelection() {
      choose();
      if (layer.filter) filterMode();
    },
    badge(line, mode, service) {
      const badge = document.createElement("span");
      styleBadge(badge, line, mode as Service, service);
      return badge;
    },
    tile: (line, mode, service) => lineBadge(line, mode as Service, lineOf, service),
    modeName: mode => mode === "bus" ? "Muni bus" : modes[mode as Mode],
    select(id, board) {
      inspect(id);
      cameFrom = board;
    },
    ready: () => updateCard(),
    focus(ids) {
      focusIds = ids;
      if (fleet) fleet.focus = ids;
      if (rail && fleet && rail.streetRail !== fleet.showsStreetRail(cam.scale)) redraw();
      nextLayout = 0;
    },
  });

  const card = new VehicleCard(root, {
    onClose: closeCard,
    onFollow() {
      follow(!following);
      renderCard();
      redraw();
    },
    onRideTo(key) {
      const [first, ...rest] = estimate?.next ?? [];
      const to = rest.find(s => stopKey(s) === key);
      const id = selectedVehicle?.id;
      if (first && to && id) trips.ride(first, to, id);
    },
    onFindStop: key => locateStop(stopAt(key)),
    onVehicle(id) {
      const board = cameFrom;
      inspect(id, true);
      cameFrom = board;
    },
  });

  // Share the map's actual stroke patterns with the five mode buttons.
  const keys = (Object.keys(modes) as Mode[]).map(mode => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-pressed", "false");
    const sample = document.createElement("canvas");
    sample.setAttribute("aria-hidden", "true");
    sample.width = 108;
    sample.height = 48;
    button.append(sample, modes[mode]);
    button.onclick = () => {
      trips.close();
      filterMode(layer.filter === mode ? undefined : mode);
      choose();
    };
    legend.append(button);
    return { button, sample, mode };
  });

  function updateLegend() {
    for (const key of keys) key.button.hidden = hidden.has(cityFilter(key.mode, ""));
    legend.toggleAttribute("hidden", keys.every(key => key.button.hidden));
    if (layer.filter && hidden.has(cityFilter(layer.filter, ""))) filterMode();
  }
  updateLegend();

  function filterMode(mode?: Mode) {
    layer.filter = mode;
    if (rail) rail.filter = mode;
    for (const key of keys) key.button.setAttribute("aria-pressed", String(key.mode === mode));
    paintKeys();
  }

  let keyNight: boolean | undefined;
  function paintKeys() {
    keyNight = document.body.hasAttribute("data-night");
    const path = new Path2D();
    path.moveTo(5, 8);
    path.lineTo(31, 8);
    for (const { sample, mode } of keys) {
      const c = sample.getContext("2d")!;
      c.setTransform(3, 0, 0, 3, 0, 0);
      c.clearRect(0, 0, 36, 16);
      c.lineCap = "round";
      strokeTrack(c, path, trackStrokes(mode, mode === layer.filter ? !keyNight : keyNight), 1);
    }
  }

  // The card width and height depend on its contents. Reserve its actual
  // bounds in the same CSS pixels as the map, including after text wraps.
  function panelBounds() {
    if (card.open) {
      // Its settled place, not where it is while it slides in.
      const { offsetLeft: x, offsetTop, offsetWidth: w, offsetHeight: h } = card.root;
      return { x, y: offsetTop - canvas.offsetTop, w, h };
    }
    const near = root.querySelector<HTMLElement>(".sf-near")!;
    const panel = !details.hidden ? details : near.offsetHeight ? near : status;
    if (panel.hidden) return;
    const rect = panel.getBoundingClientRect();
    const map = stops.getBoundingClientRect();
    return { x: rect.left - map.left, y: rect.top - map.top, w: rect.width, h: rect.height };
  }

  function paintStops() {
    if (!fleet || !rail) return;
    stopCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    stopCtx.clearRect(0, 0, cam.width, cam.height);
    rail.busesHidden = hidden.has("bus");
    const boxes = layer.reserved(cam, fleet, reduce.matches, serverNow(), selectedVehicle?.id);
    const legs = trips.legs;
    rail.signs = stations.drawExits(stopCtx, cam);
    if (legs.length) rail.labels = rail.signs;
    else rail.drawStops(stopCtx, cam, document.body.hasAttribute("data-night"), boxes, selected, panelBounds());
    if (legs.length || trips.location) drawTrip(stopCtx, cam, legs, l => lineBadge(l.line, l.mode as Service, lineOf).bg, trips.location);
    nextLayout = performance.now() + 250;
  }

  function paintVehicles() {
    const wasMoving = moving;
    cancelAnimationFrame(animation);
    animation = 0;
    if (root.hidden || document.hidden || !fleet || !rail || !cam.width) return;
    placeCard();
    // Layout changes on every fresh poll (including an empty feed), and
    // at most four times a second during motion. Keep the night art intact.
    const ms = performance.now();
    const laidOut = !nextLayout || (moving && ms >= nextLayout);
    if (laidOut) paintStops();
    liveCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    liveCtx.clearRect(0, 0, cam.width, cam.height);
    liveCtx.save();
    // Overview shields may straddle the fog edge. Their centres already fade.
    if (cam.scale >= FULL_SPRITES) clipCity(liveCtx, cam);
    const frame = layer.draw(liveCtx, cam, fleet, rail.labels, serverNow(), ms, reduce.matches, selectedVehicle?.id);
    liveCtx.restore();
    keepUp();
    moving = frame.moving;
    if (wasMoving && !moving && !laidOut) {
      // Reflow badges with the labels at their resting positions.
      nextLayout = 0;
      paintVehicles();
    } else if (moving || frame.pulsing) {
      // Idle locator rings run at ~30 fps without redoing the stop layout.
      animation = requestAnimationFrame(function tick(time) {
        if (moving || time - ms >= 30) paintVehicles();
        else animation = requestAnimationFrame(tick);
      });
    }
  }

  // Delay the bus network until buses become visible. The shapes also
  // guide moving fixes before the thin red routes appear at street scale.
  async function loadBuses() {
    if (!fleet || !rail || performance.now() < busRetry) return;
    if (cam.scale < VEHICLE_DETAIL && selectedVehicle?.mode !== "bus" && !trips.listing) return;
    busRetry = Infinity;
    try {
      const res = await fetch(import.meta.env.BASE_URL + "sf/bus.json", { signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw new Error("No bus routes available");
      const data: BusNetwork = await res.json();
      rail.setBuses(data);
      trips.setBuses(data.routes);
      fleet.addRoutes(data);
      fleet.update(fixes, serverNow(), performance.now(), reduce.matches);
      buses = "ready";
      updateCard();
      redraw();
    } catch {
      buses = "failed";
      trips.setBuses(undefined);
      updateCard();
      busRetry = performance.now() + POLL_MS;
      setTimeout(() => { if (!root.hidden) void loadBuses(); }, POLL_MS + 1);
    }
  }

  function redraw() {
    if (queued || root.hidden) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      if (root.hidden || !cam.width) return;
      const night = document.body.hasAttribute("data-night");
      if (night !== keyNight) paintKeys();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cam.width, cam.height);
      if (rail && fleet) {
        fleet.streetRail = cam.streetRail;
        rail.streetRail = fleet.showsStreetRail(cam.scale);
      }
      art.draw(ctx, cam, dpr, night, rail, stations);
      void loadBuses();
      nextLayout = 0;
      paintVehicles();
      buttons[0]!.setAttribute("aria-disabled", String(cam.scale >= cam.max));
      buttons[1]!.setAttribute("aria-disabled", String(cam.scale <= cam.min));
      const fitLabel = trips.legs.length ? "Fit trip on map" : "Fit all of San Francisco";
      buttons[2]!.setAttribute("aria-label", fitLabel);
      buttons[2]!.setAttribute("title", fitLabel);
    });
  }
  function resize() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    dpr = Math.min(3, window.devicePixelRatio);
    stops.width = overlay.width = canvas.width = Math.round(width * dpr);
    stops.height = overlay.height = canvas.height = Math.round(height * dpr);
    cam.resize(width, height);
    trips.fit();
    trips.resized();
    makeRoom();
    redraw();
  }
  new ResizeObserver(resize).observe(canvas);

  function styleBadge(badge: HTMLElement, line: string, mode: Service, service?: Fix["service"]) {
    const { text, bg, fg, operator } = lineBadge(line, mode, lineOf, service);
    badge.className = "sf-badge " + badgeShape(text);
    badge.style.background = bg;
    badge.style.color = fg;
    badge.textContent = text;
    if (operator) {
      const img = new Image(20, 20);
      img.alt = "";
      img.src = iconURL(operator);
      badge.prepend(img);
      badge.classList.add("regional");
    }
    badge.setAttribute("aria-label", operator ? `${agencies[operator]} ${text}` :
      mode === "bart" ? `BART ${line}` : service ? `${line} ${service}` : line);
    return bg;
  }

  function locateStop(stop: Pt) {
    follow(false);
    renderCard();
    cam.move(stop, cam.middle, Math.max(cam.scale, 6));
    redraw();
  }
  function inspect(id: string, stepping = false) {
    const fix = fleet?.get(id)?.fix;
    if (!fix) return;
    showVehicle(fix, stepping);
    cam.move(fix, cam.middle, cam.scale);
    redraw();
  }
  new ResizeObserver(() => {
    if (!card.open) return;
    makeRoom();
    redraw();
  }).observe(card.root);

  function follow(on: boolean) {
    following = recentre = on;
  }

  /** Bring a followed vehicle back to the middle of the open map once it has drifted. */
  function keepUp() {
    const at = following && selectedVehicle && fleet?.at(selectedVehicle.id, serverNow(), performance.now(), reduce.matches);
    if (!at) return;
    const from = cam.screen(at);
    const { x, y } = cam.middle;
    recentre ||= Math.hypot(x - from.x, y - from.y) > DRIFT;
    if (!recentre) return;
    const step = reduce.matches ? 1 : 0.14;
    cam.pan((x - from.x) * step, (y - from.y) * step);
    const to = cam.screen(at);
    // Arrived, or held by the edge of the map.
    if (Math.hypot(to.x - from.x, to.y - from.y) < 0.3) recentre = false;
    else redraw();
  }

  /** On a phone the card covers the bottom of the map: the middle is that of the part above it. */
  function makeRoom() {
    if (!card.open) return;
    cam.setInsets(0, beside.matches ? 0 : card.root.offsetHeight + CARD_GAP);
    cam.pan(0, 0);
    recentre = following;
  }

  function placeCard() {
    if (!card.open || !selectedVehicle) return;
    const at = fleet?.at(selectedVehicle.id, serverNow(), performance.now(), reduce.matches);
    const p = at && cam.screen(at);
    const onMap = p && p.x > 0 && p.x < cam.width && p.y > 0 && p.y < cam.height;
    // Once the map is moved by hand its vehicle can go under the card, which then moves out of the way.
    card.root.classList.toggle("above", !!onMap && !following && !beside.matches && p.y > cam.height - card.root.offsetHeight - CARD_GAP - 25);
    if (beside.matches) {
      const clear = behind.hidden ? 0 : 28; // the note along the top of the map
      card.placeBeside(onMap ? { x: p.x, y: p.y - clear } : null,
        { left: 0, top: canvas.offsetTop + clear, width: cam.width, height: cam.height - clear, clearRight: 12 });
    } else card.unplace();
  }

  /** Work out the open card's stops again: on a tap, on every poll and as the routes and the planner come in. */
  function updateCard() {
    if (!selectedVehicle || !fleet) return;
    const journey = fleet.get(selectedVehicle.id);
    if (!journey || journey.fix.line !== selectedVehicle.line || !opacity(serverNow() - journey.fix.time, journey.fix.line)) return closeCard();
    selectedVehicle = journey.fix;
    const { line } = selectedVehicle;
    const { mode } = journey;
    const color = lineBadge(line, mode, lineOf, selectedVehicle.service).bg;
    const route = fleet.route(line);
    const selection = fleet.select(selectedVehicle, serverNow());
    if (rail && (rail.highlight?.line !== line || rail.highlight.color !== color ||
                 rail.highlight.direction !== selection?.direction)) {
      if (selection) rail.highlightLine(line, color, selection.direction, selection.stops);
      else rail.highlight = { line, color };
      redraw();
    }
    const waiting = !route && mode === "bus" && buses === "loading";
    estimate = {
      next: waiting ? undefined : route ? trips.nextStops(route, selectedVehicle) : [],
      selection: selection ?? (waiting ? undefined : { direction: -1, stops: [], ids: [], ahead: [] }),
    };
    renderCard();
  }

  function renderCard() {
    const mode = selectedVehicle && fleet?.get(selectedVehicle.id)?.mode;
    if (!selectedVehicle || !mode || !estimate) return;
    const { line, service } = selectedVehicle;
    const model = cityCard({
      ...estimate, fix: selectedVehicle, mode, following, now: serverNow(),
      opened: opened && fleet?.get(opened) ? opened : undefined,
      badge: lineBadge(line, mode, lineOf, service), busName: fleet?.busNames.get(line),
    });
    // The recording says nothing about where this vehicle is now, so there is no ride to plan either.
    card.render(isClosed() ? { ...model, status: "estimated", statusText: "Recorded earlier", statusNote: "", stops: model.stops.map((s) => ({ ...s, clock: "", rideable: false })) } : model);
  }
  // The age of its position goes up between polls.
  setInterval(() => { if (!root.hidden) renderCard(); }, 1000);

  function showVehicle(fix?: Fix, stepping = false) {
    if (!stepping) opened = fix?.id;
    selectedVehicle = fix;
    cameFrom = estimate = undefined;
    follow(!!fix);
    if (!fix) {
      card.hide();
      if (rail) rail.highlight = undefined;
      fleet?.select(undefined, serverNow());
    } else {
      trips.station();
      selected = undefined;
      details.hidden = true;
      updateCard();
      makeRoom();
    }
  }

  /** Back to the station board the card was opened from, if it was. */
  function closeCard() {
    const board = cameFrom;
    const focused = card.root.contains(document.activeElement);
    choose(board?.stop, board);
    if (!focused) return;
    const row = board && details.querySelector<HTMLElement>(`[data-dep="${CSS.escape(board.row)}"]`);
    (row ?? canvas).focus({ preventScroll: true });
  }

  function updateStopLines(stop: Stop) {
    const lines = details.querySelector(".sf-lines")!;
    lines.replaceChildren();
    // Include both directions when the two platforms have different services.
    const services = new Set([...rail?.data.stops.filter((s) => s.name === stop.name).flatMap((s) => s.lines) ?? [], ...stop.lines]);
    for (const line of services) {
      const badge = document.createElement("span");
      const mode = rail?.byLine.get(line) ?? "bus";
      if (hidden.has(cityFilter(mode, line))) continue;
      styleBadge(badge, line, mode);
      if (mode === "train") badge.textContent = "Caltrain";
      lines.append(badge);
    }
  }

  function choose(stop?: Stop, board?: Pick<StationBoard, "direction" | "names">) {
    waitingBoard = undefined;
    // A board of recorded times would pass for one to act on.
    if (isClosed()) stop = undefined;
    if (stop) trips.close();
    showVehicle();
    if (stop && layer.filter) filterMode();
    selected = stop;
    details.hidden = !stop;
    if (stop) {
      details.querySelector("strong")!.textContent = `Leaving ${stop.name}`;
      updateStopLines(stop);
      cam.move(stop, cam.middle, Math.max(cam.scale, 2));
    }
    trips.station(stop, board);
    redraw();
  }

  /** Two platforms can share a station's name: take the one nearest the place that was chosen. */
  function openBoard(station: Endpoint, board?: Pick<StationBoard, "direction" | "names">) {
    const { city } = station;
    if (!city) return;
    if (!rail) {
      waitingBoard = station;
      return;
    }
    const away = (s: Stop) => Math.hypot(s.x - city.x, s.y - city.y);
    const [platform] = rail.data.stops.filter(s => s.name === city.name).sort((a, b) => away(a) - away(b));
    // A bus stop elsewhere can share a station's name.
    const corner = rail.busStop(city.name, city);
    const stop = corner && (!platform || away(corner) < away(platform)) ? corner : platform;
    if (!stop) return;
    choose(stop, board);
    details.querySelector("button")!.focus({ preventScroll: true });
  }

  details.querySelector("button")!.onclick = () => { choose(); canvas.focus(); };
  function zoom(factor: number) {
    trips.zoom(factor);
    redraw();
  }
  buttons[0]!.addEventListener("click", () => zoom(ZOOM_STEP));
  buttons[1]!.addEventListener("click", () => zoom(1 / ZOOM_STEP));
  buttons[2]!.addEventListener("click", () => {
    // Fitting the city is another way to zoom out while following a vehicle.
    if (selected) choose();
    if (trips.legs.length) trips.fit();
    else {
      cam.fit();
      trips.fitted();
    }
    recentre = following;
    redraw();
  });
  // Keep an actual vehicle clickable, but don't let the extra padding
  // around a shield intercept a tap on the station dot beside it.
  function target(p: Pt) {
    const vehicle = layer.hit(cam, p);
    if (selectedVehicle && vehicle) return { stop: undefined, fix: vehicle };
    const stop = isClosed() ? undefined : rail?.hit(cam, p, vehicle ? 8 : undefined);
    return { stop, fix: stop && vehicle ? layer.hit(cam, p, 0) : vehicle };
  }
  canvas.addEventListener("pointermove", e => {
    if (e.pointerType !== "mouse" || e.buttons || trips.open) return;
    const { stop, fix } = target({ x: e.offsetX, y: e.offsetY });
    if (stop && !fix) canvas.title = selectedVehicle?.mode === "bus" ? `Find ${stop.name}` : `Show arrivals at ${stop.name}`;
    else canvas.removeAttribute("title");
  });
  canvas.addEventListener("pointerleave", () => canvas.removeAttribute("title"));
  canvas.addEventListener("pointerdown", () => canvas.removeAttribute("title"));
  function movedByHand() {
    if (following) {
      follow(false);
      renderCard();
    }
    trips.moved();
    redraw();
  }
  gestures(canvas, cam, movedByHand, (p) => {
    if (trips.open) return;
    const { stop, fix } = target(p);
    if (!fix) {
      if (stop && selectedVehicle?.mode === "bus") return locateStop(stop);
      if (!stop && selectedVehicle) return closeCard();
      if (!stop && !selected && layer.filter) filterMode();
      return choose(stop);
    }
    showVehicle(fix, fix.line === selectedVehicle?.line);
    redraw();
  });

  document.addEventListener("keydown", (e) => {
    if (root.hidden || document.querySelector(".picker-back, dialog[open]")) return;
    // The card holds the focus, so this comes before the check on where the keys belong.
    if (e.key === "Escape" && (trips.open || card.open) && !e.defaultPrevented) {
      if (trips.open) trips.close();
      else closeCard();
      e.preventDefault();
      return;
    }
    if (keysBelongElsewhere(e)) return;
    switch (e.key) {
      case "+": case "=": zoom(ZOOM_STEP); break;
      case "-": case "_": zoom(1 / ZOOM_STEP); break;
      case "ArrowLeft": cam.pan(80, 0); movedByHand(); break;
      case "ArrowRight": cam.pan(-80, 0); movedByHand(); break;
      case "ArrowUp": cam.pan(0, 80); movedByHand(); break;
      case "ArrowDown": cam.pan(0, -80); movedByHand(); break;
      case "Escape":
        if (!selected) {
          if (!layer.filter) return;
          filterMode();
        }
        choose();
        canvas.focus();
        break;
      default: return;
    }
    e.preventDefault();
    redraw();
  });

  let unavailable = false;
  /** Which feeds are behind, or undefined from a server that doesn't say. */
  let stale: { muni: boolean; bart: boolean } | undefined;
  function report() {
    if (!rail) return;
    // They are live regions: only a change is worth announcing.
    const say = (el: HTMLElement, text: string) => {
      if (el.textContent !== text) el.textContent = text;
      el.hidden = !text;
    };
    say(status, !unavailable ? "" : isClosed() ? "The demo didn’t load" : "Live positions unavailable");
    say(behind, unavailable ? "" : behindNote(stale ?? { muni: false, bart: false }, hidden));
  }

  async function load() {
    status.textContent = "Loading rail map…";
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}sf/rail.json`, { signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw new Error("Rail map unavailable");
      const data: Network = await res.json();
      rail = new RailLayer(data);
      rail.filter = layer.filter;
      fleet = new CityFleet(data, hidden);
      fleet.focus = focusIds;
      fleet.update(fixes, serverNow(), performance.now(), reduce.matches);
      report();
      redraw();
      if (waitingBoard) openBoard(waitingBoard);
    } catch {
      status.textContent = "Couldn’t load rail routes. ";
      const retry = document.createElement("button");
      retry.textContent = "Try again";
      retry.onclick = load;
      status.append(retry);
    }
  }
  void load();

  // All SF is an additional feed. No background polling in the corridor
  // or while the app is hidden, and no live requests during fixture replay.
  let request: AbortController | undefined;
  let timer: number | undefined;
  interface Feed { vehicles: Fix[]; upcoming?: Upcoming[]; stale?: typeof stale }
  async function liveFeed(signal: AbortSignal): Promise<Feed> {
    const res = await liveFetch("/api/sf-vehicles?buses=1", {
      cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    });
    if (!res.ok) throw new Error("Live feed unavailable");
    return res.json();
  }
  let play: ReturnType<typeof playDemo> | undefined;
  let round = 0;
  async function demoFeed(signal: AbortSignal): Promise<Feed> {
    if (!play) {
      const res = await fetch(import.meta.env.BASE_URL + "demo/sf.json", { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]) });
      if (!res.ok) throw new Error("Demo unavailable");
      play = playDemo(await res.json() as DemoRecording, serverNow());
    }
    const feed = play(serverNow());
    // From the top again: clear the map first, or every vehicle would glide back to where it began.
    if (feed.round !== round) fleet?.update([], serverNow(), performance.now(), true);
    round = feed.round;
    return feed as unknown as Feed;
  }
  // Turned away just now: show the recording without waiting for the next look.
  whenClosed(() => {
    trips.close();
    choose();
    root.querySelector(".sf-station-hint")!.textContent = "Select a train to see its line";
    root.querySelector("#sf-keys")!.textContent = "A recorded demo, not live. Use arrow keys to pan and plus or minus to zoom.";
    setTimeout(sync);
  });
  async function poll() {
    if (fixture || root.hidden || document.hidden) return;
    const current = new AbortController();
    request = current;
    try {
      const data = isClosed() ? await demoFeed(current.signal) : await liveFeed(current.signal);
      if (current.signal.aborted) return;
      fixes = data.vehicles.filter((f) => f.id && [f.x, f.y, f.time, f.angle].every(Number.isFinite));
      upcoming = data.upcoming ?? [];
      stale = data.stale;
      unavailable = false;
    } catch {
      if (current.signal.aborted) return;
      unavailable = true;
    }
    report();
    applyFixes();
    timer = window.setTimeout(poll, POLL_MS);
  }
  function applyFixes() {
    fleet?.update(fixes, serverNow(), performance.now(), reduce.matches);
    trips.update(fixes, upcoming);
    updateCard();
    nextLayout = 0;
    paintVehicles();
  }
  function sync() {
    request?.abort();
    clearTimeout(timer);
    trips.sync(!root.hidden && !document.hidden);
    paintVehicles();
    void poll();
  }
  document.addEventListener("visibilitychange", sync);
  reduce.addEventListener("change", paintVehicles);
  return {
    agenciesChanged() {
      const mode = selectedVehicle && fleet?.get(selectedVehicle.id)?.mode;
      if (selectedVehicle && mode && hidden.has(cityFilter(mode, selectedVehicle.line))) closeCard();
      updateLegend();
      report();
      if (selected) updateStopLines(selected);
      trips.filtersChanged();
      nextLayout = 0;
      redraw();
    },
    clockReady() {
      if (fixes.length) applyFixes();
    },
    // Nor is there a trip to plan on recorded times.
    plan: async (start: Endpoint, destination: Endpoint) => { if (!isClosed()) await trips.plan(start, destination); },
    board: openBoard,
    show(active: boolean) {
      root.hidden = !active;
      if (active) resize();
      else waitingBoard = undefined;
      sync();
    },
    redraw,
  };
}

function gestures(canvas: HTMLCanvasElement, cam: SfCamera, moved: () => void, tap: (p: Pt) => void) {
  const pointers = new Map<number, Pt>();
  const pos = (e: PointerEvent) => ({ x: e.offsetX, y: e.offsetY });
  const distance = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
  const mid = (a: Pt, b: Pt) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  let down: Pt | undefined;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || pointers.size >= 2) return;
    canvas.setPointerCapture(e.pointerId);
    const p = pos(e);
    pointers.set(e.pointerId, p);
    down = pointers.size === 1 ? p : undefined;
  });
  canvas.addEventListener("pointermove", (e) => {
    const from = pointers.get(e.pointerId);
    if (!from) return;
    const to = pos(e);
    if (down && distance(down, to) > 6) down = undefined;
    pointers.delete(e.pointerId);
    const other = pointers.values().next().value;
    if (other) {
      const span = distance(other, from);
      if (span > 0) cam.move(cam.world(mid(from, other)), mid(to, other), cam.scale * distance(other, to) / span);
    } else if (!down) cam.pan(to.x - from.x, to.y - from.y);
    pointers.set(e.pointerId, to);
    if (!down) moved();
  });
  canvas.addEventListener("pointerup", (e) => {
    if (pointers.delete(e.pointerId) && down) tap(pos(e));
  });
  // The click that follows a touch would land on the card the tap just opened under the finger.
  canvas.addEventListener("touchend", (e) => e.preventDefault());
  canvas.addEventListener("lostpointercapture", (e) => pointers.delete(e.pointerId));
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? cam.height : 1;
    const action = wheelAction(e.deltaX * unit, e.deltaY * unit, e.ctrlKey || e.metaKey);
    if ("zoom" in action) cam.zoom(action.zoom, { x: e.offsetX, y: e.offsetY });
    else cam.pan(action.dx, action.dy);
    moved();
  }, { passive: false });

  // macOS Safari sends GestureEvents for a trackpad pinch. On iOS
  // PointerEvents above already account for the two fingers.
  let last = 1;
  canvas.addEventListener("gesturestart", (e) => { e.preventDefault(); last = 1; });
  canvas.addEventListener("gesturechange", (e) => {
    e.preventDefault();
    const g = e as MouseEvent & { scale: number };
    if (!(g.scale > 0)) return;
    if (!pointers.size) {
      const box = canvas.getBoundingClientRect();
      cam.zoom(g.scale / last, { x: g.clientX - box.left, y: g.clientY - box.top });
      moved();
    }
    last = g.scale;
  });
  canvas.addEventListener("gestureend", (e) => e.preventDefault());
}
