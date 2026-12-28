import type { Leg, NextStop, Place, Trip } from "@tms/shared/city-planner";
import { serverNow } from "../data/clock";
import type { Fix, SfCamera, Stop } from "../map/sf";
import { fitTrip, insetForSheet } from "../map/sf-trip-draw";
import { cityRowLabel, cityRows, endsAt } from "./city-board";
import { departureItem, replaceDepartures } from "./departure-row";
import { directionControl } from "./directions";
import { clockTime } from "./format";
import "./sf-trips.css";

type Planner = typeof import("@tms/shared/city-planner");
type Stage = "search" | "options" | "preview" | "guidance";
type Field = "from" | "to";
/** An open board, to come back to from one of its vehicles. */
export type StationBoard = { stop: Stop; direction: number; names: string; row: string };
type Hooks = {
  redraw: () => void;
  excludedModes: () => string[];
  badge: (line: string, mode: string, service?: Fix["service"]) => HTMLElement;
  tile: (line: string, mode: string, service?: Fix["service"]) => { text: string; bg: string; fg: string };
  modeName: (mode: string) => string;
  select: (vehicleId: string, board: StationBoard) => void;
  /** The planner is in, or will not be. */
  ready: () => void;
  clearSelection: () => void;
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

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = text;
  return node;
}

function icon(name: keyof typeof paths) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}

function button(text: string, action: () => void, cls = "", label?: string) {
  const b = el("button", cls, text);
  b.type = "button";
  b.onclick = action;
  if (label) b.setAttribute("aria-label", label);
  return b;
}

function lines(title: string, subtitle: string) {
  const wrap = el("span", "sf-copy");
  wrap.append(el("strong", "", title), el("small", "", subtitle));
  return wrap;
}

const minutes = (n: number) => n > 0 ? `${n} min` : "now";
const rides = (trip: Trip) => trip.legs.filter(l => l.kind === "ride");
const tripKey = (trip: Trip) => JSON.stringify(rides(trip).map(l => [l.line, l.from, l.to]));
const firstWait = (trip: Trip) => {
  let n = 0;
  for (const leg of trip.legs) {
    if (leg.kind === "ride") return leg.vehicleId ? n + leg.wait : null;
    n += leg.minutes;
  }
  return null;
};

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
  const ask = button("", openSearch, "sf-where");
  const myLocation = button("", () => watch("center"), "sf-locate", "Show my location");
  const note = el("div", "sf-note");
  note.setAttribute("role", "status");
  const panel = el("section", "sf-trip");
  panel.setAttribute("aria-label", "San Francisco trip planner");
  panel.hidden = note.hidden = true;
  myLocation.append(icon("locate"));
  header.append(ask, myLocation);
  details.append(boardBody);
  root.append(header, panel, note);

  let planner: Planner | undefined;
  let failed = false;
  let fixes: Fix[] = [];
  let stop: Stop | undefined;
  let direction = -1;
  let directionNames = "";
  let me: Place | undefined;
  let locationError = "";
  let watching: number | undefined;
  let request: "center" | "from" | undefined;
  let stage: Stage | undefined;
  let field: Field = "to";
  let from: Place | undefined, to: Place | undefined;
  let trips: Trip[] = [];
  let estimatedAt = 0;
  let choice = 0;
  let step = 0;
  let noticeTimer = 0;
  let live = false;
  const recent: Place[] = [];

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
    let module: Planner;
    try {
      module = await import("@tms/shared/city-planner");
    } catch {
      failed = true;
      hooks.ready();
      notice("Couldn’t load the trip planner. Try again.");
      return;
    }
    if (planner) return;
    planner = module;
    hooks.ready();
    if (stop) updateBoard(true);
    if (stage === "search") updateResults();
  }

  function stopWatch() {
    if (watching !== undefined) navigator.geolocation.clearWatch(watching);
    watching = undefined;
  }

  // Only the blue dot follows later fixes. Keep a chosen trip start still
  // while comparing routes and never persist a user's location or query.
  function position(place?: Place, message = "") {
    me = place;
    locationError = message;
    const action = request;
    request = undefined;
    if (action) notice(message);
    if (action === "center" && place) {
      hooks.clearSelection();
      cam.move(place, cam.middle, Math.max(2, cam.scale));
    } else if (action === "from" && stage === "search" && place) {
      choosePlace(place, "from");
    } else if (stage === "search" && !from && !place && field !== "from") {
      if (!panel.querySelector("input")?.value) edit("from");
      else {
        const start = panel.querySelector(".sf-fields .sf-copy")!;
        start.textContent = "Choose starting point";
        start.setAttribute("aria-label", "Starting point");
      }
    }
    updateHeader();
    hooks.redraw();
  }

  function watch(action?: "center" | "from") {
    if (action) request = action;
    if (me && action) return position(me);
    if (!navigator.geolocation) return position(undefined, "Location is unavailable. Choose a starting point.");
    if (action) notice("Finding your location…");
    if (!live || watching !== undefined) {
      if (action && locationError) notice(locationError);
      return;
    }
    const id = navigator.geolocation.watchPosition(async ({ coords }) => {
      if (!planner) await load();
      if (!live || watching !== id || !planner) return;
      const place = planner.locate(coords.latitude, coords.longitude);
      if (place) position(place);
      else position(undefined, "Outside San Francisco. Choose a starting point in the city.");
    }, error => {
      if (!live || watching !== id) return;
      stopWatch();
      position(undefined, error.code === 1 ? "Location is off. Choose a starting point." : "Location unavailable. Choose a starting point.");
    }, { timeout: 10_000, maximumAge: 20_000, enableHighAccuracy: true });
    watching = id;
  }

  function sync(active: boolean) {
    live = active;
    if (!active) {
      stopWatch();
      me = undefined;
      updateHeader();
      request = undefined;
      return;
    }
    if (!planner) void load();
    navigator.permissions?.query({ name: "geolocation" }).then(p => {
      if (live && p.state === "granted") watch();
    }).catch(() => { /* Explicit location actions still work without Permissions API. */ });
  }

  function caltrainService(mode: string, id: string) {
    if (mode === "train" && id) return fixes.find(f => f.id === id)?.service;
  }

  function updateBoard(center = false) {
    if (!stop || !planner) return;
    if (!directions.root.isConnected) boardBody.replaceChildren(directions.root, rows);
    details.classList.add("with-arrivals");
    const board = planner.board(stop, fixes, serverNow(), hooks.excludedModes());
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
      }).map(r => departureItem(r, cityRowLabel(r), () =>
        hooks.select(r.vehicleId, { stop: stop!, direction, names: directionNames, row: r.key })));
      replaceDepartures(rows, items);
    } else {
      // Keep the station open so restoring a service immediately restores its board.
      const message = names.length ? "No approaching vehicles reported." :
        details.querySelector(".sf-lines")?.childElementCount ? "Arrival estimates unavailable." :
        "No services selected at this stop. Check your filters in map settings.";
      rows.replaceChildren(el("p", "sf-empty", message));
    }
    if (center) fit();
    hooks.redraw();
  }

  /** Open a station's board, as it was left when coming `back` from one of its vehicles, or close it. */
  function station(next?: Stop, back?: StationBoard) {
    cam.clearInsets();
    stop = next;
    direction = back?.direction ?? -1;
    directionNames = back?.names ?? "";
    boardBody.replaceChildren();
    details.classList.remove("with-arrivals");
    hooks.focus();
    if (next) {
      request = undefined;
      if (planner) updateBoard(true);
      else void load();
    }
  }

  /** Undefined until the planner is in. */
  function nextStops(route: Parameters<Planner["nextStops"]>[0], fix: Fix) {
    return planner ? planner.nextStops(route, fix, serverNow()) : failed ? [] : undefined;
  }

  /** Preview a trip on a vehicle, from its next stop to a later one. */
  function ride(first: NextStop, last: NextStop, vehicleId: string) {
    if (!planner) return;
    const place = ({ name, x, y }: NextStop): Place => ({ name, detail: "Station", x, y });
    hooks.clearSelection();
    from = place(first);
    to = place(last);
    estimate();
    choice = Math.max(0, trips.findIndex(t => t.legs.some(l => l.vehicleId === vehicleId)));
    display(trips.length ? "preview" : "options");
  }

  function end() {
    stage = undefined;
    cam.clearInsets();
    panel.replaceChildren();
    panel.hidden = true;
    root.removeAttribute("data-planning");
    request = undefined;
    trips = [];
    choice = step = 0;
    to = undefined;
    if (from?.name === "My location") from = undefined;
    updateHeader();
    hooks.focus();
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

  function openSearch() {
    hooks.clearSelection();
    if (!planner) void load();
    if (!from && me) from = me;
    edit(!from && locationError ? "from" : "to");
    if (!from && !locationError) watch("from");
  }

  function edit(next: Field) {
    stage = "search";
    cam.clearInsets();
    field = next;
    request = undefined;
    trips = [];
    hooks.focus();
    root.dataset.planning = stage;
    const fields = el("div", "sf-fields");
    const input = el("input");
    input.type = "search";
    input.autocomplete = "off";
    input.placeholder = field === "from" ? "Choose starting point" : "Where to?";
    input.setAttribute("aria-label", field === "from" ? "Starting point" : "Destination");
    input.oninput = () => {
      if (field === "from") request = undefined;
      updateResults();
    };
    for (const f of ["from", "to"] as const) {
      const line = el("div", "sf-line");
      const value = f === "from" ? from : to;
      const label = f === "from" ? "Starting point" : "Destination";
      const name = value?.name ?? (f === "from" ? locationError ? "Choose starting point" : "My location" : "Where to?");
      line.append(icon(f === "from" ? "locate" : "pin"),
        f === field ? input : button(name, () => edit(f), "sf-copy", `${label}, ${name}`));
      fields.append(line);
    }
    fields.append(swap());
    const info = el("div", "sf-line sf-search-info");
    info.append(el("span", "", "Leave now"), el("span", "", "San Francisco only"));
    panel.hidden = false;
    const results = el("div", "sf-results");
    panel.replaceChildren(title(field === "from" ? "Starting point" : "Plan a trip"), fields, info, results);
    updateResults();
    if (matchMedia("(pointer: fine)").matches) input.focus();
    else panel.querySelector("h2")!.focus({ preventScroll: true });
    hooks.redraw();
  }

  function swap() {
    const b = button("", () => {
      [from, to] = [to, from];
      if (from && to) calculate();
      else edit(from ? "to" : "from");
    }, "sf-dismiss sf-swap", "Swap starting point and destination");
    b.append(icon("swap"));
    b.disabled = !from && !to;
    return b;
  }

  function updateResults() {
    const results = panel.querySelector(".sf-results");
    if (!results) return;
    const q = panel.querySelector("input")!.value.trim();
    results.replaceChildren();
    const other = field === "from" ? to : from;
    if (!q && field === "from") {
      const useLocation = button("", () => watch("from"), "sf-line sf-result");
      useLocation.append(icon("locate"), lines("My location", locationError || "Use current location"), icon("next"));
      results.append(useLocation);
    }
    if (!planner) {
      results.append(el("p", "sf-empty", "Loading places…"));
      return;
    }
    const suggestions = planner.search(q, hooks.excludedModes());
    const all = q ? suggestions : [...recent, ...suggestions];
    const seen = new Set<string>();
    for (const place of all) {
      const key = `${place.x},${place.y}`;
      if (seen.has(key) || (other?.x === place.x && other.y === place.y)) continue;
      seen.add(key);
      const row = button("", () => choosePlace(place, field), "sf-line sf-result");
      row.append(icon("pin"), lines(place.name, place.detail), icon("next"));
      results.append(row);
    }
    if (!results.childElementCount) results.append(el("p", "sf-empty", "No matching places in San Francisco. Try another address or station."));
  }

  function choosePlace(place: Place, target: Field) {
    if (target === "from") from = place;
    else to = place;
    if (place !== me && !recent.some(p => p.name === place.name)) {
      // Place names remain usable even when their service labels change.
      const station = /^(Muni|BART|Caltrain|Station)( · (Muni|BART|Caltrain))*$/.test(place.detail);
      recent.unshift(station ? { ...place, detail: "Station" } : place);
      recent.splice(4);
    }
    if (from && to) calculate();
    else if (target === field) {
      const pending = request;
      edit(from ? "to" : "from");
      if (pending === "from" && field === "from") request = pending;
    } else {
      panel.querySelector<HTMLButtonElement>(".sf-swap")!.disabled = false;
      updateResults();
    }
  }

  function estimate() {
    if (!planner || !from || !to) return;
    request = undefined;
    estimatedAt = serverNow();
    trips = planner.trips(from, to, fixes, estimatedAt, hooks.excludedModes());
    choice = step = 0;
  }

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
    const arrival = clockTime(estimatedAt + 60 * trip.minutes);
    const line = el("div", "sf-line");
    line.append(el("strong", "", minutes(trip.minutes)), el("small", "sf-copy", `Arrive ${arrival}`));
    const eta = firstWait(trip);
    if (eta !== null) {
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

  function itinerary(trip: Trip) {
    const list = el("div", "sf-itinerary");
    let time = estimatedAt;
    const row = (marker: HTMLElement | SVGSVGElement, name: string, detail: string, when: number) => {
      const line = el("div", "sf-line");
      line.append(marker, lines(name, detail), el("time", "", clockTime(when)));
      list.append(line);
    };
    trip.legs.forEach((leg, index) => {
      time += 60 * leg.wait;
      if (stage !== "guidance" || step === index) {
        if (leg.kind === "walk") {
          row(icon("walk"), `Walk to ${leg.to}`, `${minutes(leg.minutes)} · ${(leg.metres / 1609).toFixed(2)} mi`, time);
        } else {
          const board = leg.vehicleId && stage !== "guidance" ? "Live estimate" : "Estimate";
          const service = caltrainService(leg.mode, leg.vehicleId);
          const title = service ? `Caltrain ${service} to ${leg.destination}` : `Toward ${leg.destination}`;
          row(hooks.badge(leg.line, leg.mode, service), title, `Board at ${leg.from} · ${board}`, time);
          row(icon("pin"), `Get off at ${leg.to}`, `${leg.stops} stop${leg.stops === 1 ? "" : "s"} · ${minutes(leg.minutes)}`, time + 60 * leg.minutes);
        }
      }
      time += 60 * leg.minutes;
    });
    return list;
  }

  function currentLegs(): Leg[] {
    const trip = trips[choice];
    if (!trip) return [];
    return stage === "guidance" ? trip.legs.slice(step, step + 1) : trip.legs;
  }

  function fit() {
    if (root.hidden) return;
    const legs = currentLegs();
    if (stop && details.classList.contains("with-arrivals")) {
      insetForSheet(cam, canvas.getBoundingClientRect(), details.getBoundingClientRect());
      cam.move(stop, cam.middle, cam.scale);
    } else if (legs.length) {
      fitTrip(cam, canvas.getBoundingClientRect(), panel.getBoundingClientRect(), legs, fixes);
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

  // Keep focus and scroll stable during the feed's 15-second refresh.
  function display(next: Exclude<Stage, "search">, refresh = false) {
    const focus = [...panel.querySelectorAll("button")].findIndex(b => b === document.activeElement);
    const preserve = refresh || (stage === next && next === "options");
    const scroll = panel.scrollTop;
    const listScroll = panel.querySelector(".sf-options, .sf-itinerary")?.scrollTop ?? 0;
    stage = next;
    root.dataset.planning = next;
    const trip = trips[choice];
    const guidance = next === "guidance";
    panel.replaceChildren(title(guidance ? `Step ${step + 1} of ${trip!.legs.length}` :
      next === "preview" ? minutes(trip!.minutes) : "Trip options"));
    if (next === "options") {
      const endpoints = el("div", "sf-line sf-endpoints");
      const route = el("div", "sf-copy");
      const origin = button(from!.name, () => edit("from"), "", `Starting point, ${from!.name}`);
      const dest = button(to!.name, () => edit("to"), "", `Destination, ${to!.name}`);
      origin.prepend(icon("locate"));
      dest.prepend(icon("pin"));
      route.append(origin, dest);
      endpoints.append(route, swap());
      panel.append(endpoints);
    }
    if (!trip) {
      panel.append(el("p", "sf-empty", hooks.excludedModes().length ?
        "No route found with these filters. Check map settings or choose a different stop." :
        "No route found. Choose a different start or destination."));
      hooks.focus();
    } else {
      hooks.focus(new Set(currentLegs().map(l => l.vehicleId).filter(Boolean)));
      if (next === "options") {
        const list = el("div", "sf-options");
        list.append(...trips.map(option));
        const info = trips.some(t => firstWait(t) !== null) ? "Estimated travel times · live boarding in green" : "Estimated travel times";
        panel.append(el("small", "sf-estimate", info), list, button("Preview trip →", () => display("preview"), "sf-action"));
      } else {
        const eta = firstWait(trip);
        if (!guidance) {
          const status = el("p", "sf-summary", `Arrive ${clockTime(estimatedAt + trip.minutes * 60)} · ${trip.walking} min walking`);
          if (eta !== null) status.append(el("strong", "sf-live", `Board ${eta ? "in " : ""}${minutes(eta)}`));
          else status.append(el("small", "", "Estimated travel time"));
          panel.append(status);
        }
        const actions = el("div", "sf-line");
        const last = step + 1 === trip.legs.length;
        actions.append(
          button(guidance ? "Back" : "Other trips", () => {
            if (!guidance) display("options");
            else if (!step) {
              display("preview");
              update(fixes);
            } else { step--; display("guidance"); }
          }, "sf-action secondary"),
          button(!guidance ? "Start" : last ? "Finish" : "Next step", () => {
            if (!guidance) display("guidance");
            else if (last) end();
            else { step++; display("guidance"); }
          }, "sf-action"),
        );
        panel.append(itinerary(trip), actions);
      }
    }
    if (preserve) {
      panel.querySelectorAll("button")[focus]?.focus({preventScroll: true});
      panel.scrollTop = scroll;
      const list = panel.querySelector(".sf-options, .sf-itinerary");
      if (list) list.scrollTop = listScroll;
    } else {
      panel.querySelector("h2")!.focus({preventScroll: true});
      panel.scrollTop = 0;
    }
    if (!refresh) fit();
    hooks.redraw();
  }

  function update(vehicles: Fix[], filtersChanged = false) {
    fixes = vehicles;
    updateBoard();
    // Once started, preserve the itinerary, departure time and step numbers.
    // Vehicle markers and the location dot still move with the live feeds.
    if (!planner || !from || !to || !stage || stage === "search" || stage === "guidance") return;
    const current = trips[choice];
    estimatedAt = serverNow();
    const fresh = planner.trips(from, to, vehicles, estimatedAt, hooks.excludedModes());
    const index = current ? fresh.findIndex(t => tripKey(t) === tripKey(current)) : -1;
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
    ride,
    filtersChanged() {
      if (stage === "search") updateResults();
      else update(fixes, true);
    },
    fit,
    get location() { return me; },
    get legs() { return currentLegs(); },
    get open() { return !!stage; },
    close() { if (stage) end(); },
  };
}
