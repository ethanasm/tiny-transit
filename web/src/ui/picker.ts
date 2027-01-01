// "Where to?" on both maps: From and To fields with a swap button, recent places, and then, on Market
// Street, every place laid out as the corridor runs, stations with the lines they serve and the ride
// from your start. Street stops between stations fold away. Typing searches all of San Francisco.
import { type ChipStrip, chipStrip } from "./chip-strip";
import { FORGOTTEN } from "./account-key";
import { badgeShape } from "./format";
import type { LineInfo, Place } from "@tms/shared";
import type { Place as CityPlace } from "@tms/shared/city-planner";
import type { CityPlanner } from "../data/city";
import type { MapFilter } from "../map/agencies";
import { excludedModes } from "../map/sf-fleet";
import {
  type Endpoint, type KeyValue, type PlaceList, corridorTwin, endpointBadges, inCity, isStation, loadRecents, onCorridor, sameEnd,
  saveRecents, searchFromMarket,
} from "./places";

export type Step = "from" | "to";
/** The rider's location as a start, or why there is none. */
export type Located = { place: Endpoint } | { note: string };

/** What a map asks for when it opens the search. */
export interface SearchRequest {
  /** Which field to fill first. */
  step: Step;
  from: Endpoint | null;
  to: Endpoint | null;
  /** One line under the fields, e.g. why location could not pick the origin. */
  note: string | null;
  /** Market Street's own list, shown until something is typed. All SF suggests places around the city instead. */
  corridor: {
    list: PlaceList;
    /** Shortest ride in minutes from a place to each other place, from live trips. */
    rideFrom: (placeId: string) => Map<string, number>;
  } | null;
  /** Null when the browser cannot locate the rider. */
  locate: (() => Promise<Located>) | null;
  /** Start from the rider's location, asking for it straight away. */
  locating?: boolean;
  onDone: (from: Endpoint, to: Endpoint) => void;
  /** Show a station's departures. */
  onBoard: (station: Endpoint) => void;
}

export interface PickerOptions extends SearchRequest {
  places: Place[];
  lines: LineInfo[];
  hidden: ReadonlySet<MapFilter>;
  planner: () => Promise<CityPlanner>;
  /** Where recent places are kept; null keeps none. */
  store: KeyValue | null;
}

const SAME_PLACE = "Choose two different places.";
/** Recent places offered at once. */
const RECENTS_SHOWN = 5;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const SVG_NS = "http://www.w3.org/2000/svg";
function icon(paths: string[], size = 18): SVGSVGElement {
  const s = document.createElementNS(SVG_NS, "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("width", String(size));
  s.setAttribute("height", String(size));
  s.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    s.append(p);
  }
  return s;
}
const SWAP = ["M7 4v16M3 8l4-4 4 4", "M17 20V4M13 16l4 4 4-4"];
const CLOCK = ["M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0-18z", "M12 7v5l3 2"];
const ARROW = ["M21 3L3 10.5l7.5 2.9L13.4 21 21 3z"];
const PIN = ["M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0z", "M15 10a3 3 0 1 1-6 0a3 3 0 1 1 6 0z"];

/** Typing pops the phone's keyboard over the list, so fields take focus on their own only with a mouse. */
const finePointer = () => matchMedia("(hover: hover) and (pointer: fine)").matches;

export function openPicker(parent: HTMLElement, o: PickerOptions): void {
  const opener = document.activeElement;
  const back = el("div", "picker-back");
  const dlg = el("div", "picker");
  dlg.setAttribute("role", "dialog");
  dlg.setAttribute("aria-modal", "true");
  dlg.setAttribute("aria-labelledby", "picker-title");
  back.append(dlg);
  parent.append(back);

  let recents = loadRecents(o.store, o.places);
  const state = {
    from: o.from,
    to: o.to,
    active: (o.step === "to" && (o.from || o.locating) ? "to" : "from") as Step,
    query: "",
    streetStops: [o.from, o.to].some((e) => e?.corridor && !e.corridor.station),
    locating: false,
  };
  let planner: CityPlanner | undefined;
  let twin: (city: CityPlace) => Place | undefined = () => undefined;
  let failed = false;
  let closed = false;
  let recentStrip: ChipStrip | undefined;

  const close = () => {
    closed = true;
    recentStrip?.destroy();
    recentStrip = undefined;
    back.remove();
    document.removeEventListener("keydown", onKey);
    removeEventListener(FORGOTTEN, onForgotten);
    if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    // The maps have their own use for it.
    e.stopPropagation();
    e.preventDefault();
    close();
  };
  // Their session ended with the search open.
  const onForgotten = () => {
    recents = [];
    state.from = state.to = null;
    state.active = "from";
    render();
  };
  addEventListener(FORGOTTEN, onForgotten);
  document.addEventListener("keydown", onKey);
  back.addEventListener("click", (e) => {
    if (e.target === back) close();
  });

  // ---------- head and fields ----------
  const head = el("div", "picker-head");
  const h = el("h2", "d-title", "Plan a trip");
  h.id = "picker-title";
  h.tabIndex = -1;
  const cancel = el("button", "close", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", close);
  head.append(h, cancel);

  const fields = el("div", "pk-fields");
  const box = el("div", "pk-box");
  const field = (step: Step) => {
    const row = el("label", "pk-field");
    row.dataset.field = step;
    const mark = el("span", `pk-mark ${step}`);
    const lab = el("span", "pk-lab", step === "from" ? "From" : "To");
    const input = el("input", "pk-input");
    input.type = "text";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("enterkeyhint", "go");
    input.setAttribute("aria-label", step === "from" ? "From" : "To");
    input.addEventListener("focus", () => {
      state.active = step;
      state.query = "";
      render();
      input.select();
    });
    input.addEventListener("input", () => {
      state.active = step;
      if (step === "from") state.locating = false;
      state.query = input.value;
      renderList();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || !state.query.trim()) return;
      // Or the same key press would go on to the button the focus returns to, and open this again.
      e.preventDefault();
      list.querySelector<HTMLButtonElement>("button.pk-place")?.click();
    });
    row.append(mark, lab, input);
    return { row, input };
  };
  const from = field("from");
  const to = field("to");
  box.append(from.row, to.row);
  const swap = el("button", "pk-swap d-icon");
  swap.type = "button";
  swap.setAttribute("aria-label", "Swap from and to");
  swap.append(icon(SWAP));
  swap.addEventListener("click", () => {
    [state.from, state.to] = [state.to, state.from];
    state.query = "";
    state.locating = false;
    swap.classList.remove("spin");
    void swap.offsetWidth;
    swap.classList.add("spin");
    if (state.from && state.to) return finish();
    state.active = state.from ? "to" : "from";
    render();
  });
  fields.append(box, swap);
  const note = el("p", "picker-note", o.note ?? "");
  note.setAttribute("role", "status");
  note.hidden = !o.note;
  const say = (text: string) => {
    note.textContent = text;
    note.hidden = !text;
  };

  const list = el("div", "places");
  dlg.append(head, fields, note, list);

  function finish(): void {
    if (!state.from || !state.to) return;
    saveRecents(o.store, recents, [state.to, state.from]);
    close();
    o.onDone(state.from, state.to);
  }

  function choose(place: Endpoint): void {
    const step = state.active;
    const other = step === "from" ? "to" : "from";
    say("");
    state.query = "";
    // Choosing the other end would make a trip to nowhere: it swaps instead.
    if (sameEnd(state[other], place)) [state.from, state.to] = [state.to, state.from];
    else state[step] = place;
    if (state.from) state.locating = false;
    if (state[other]) return finish();
    state.active = other;
    render();
    if (finePointer()) (other === "from" ? from : to).input.focus();
  }

  async function startHere(): Promise<void> {
    if (!o.locate || state.locating) return;
    state.locating = true;
    say("");
    render();
    const found = await o.locate();
    // Another start may have been chosen in the meantime.
    if (closed || !state.locating) return;
    state.locating = false;
    if ("note" in found) {
      say(found.note);
      if (!state.from && !state.query) state.active = "from";
    } else if (sameEnd(state.to, found.place)) say(SAME_PLACE);
    else {
      state.from = found.place;
      if (state.to) return finish();
      if (state.active === "from") {
        state.active = "to";
        state.query = "";
      }
    }
    render();
    if (finePointer() && !state.query) (state.active === "from" ? from : to).input.focus();
  }

  async function loadCity(): Promise<void> {
    failed = false;
    try {
      const loaded = await o.planner();
      twin = corridorTwin(o.places, loaded);
      planner = loaded;
    } catch {
      failed = true;
    }
    // Market Street's own list doesn't depend on it.
    if (!closed && (state.query.trim() || !o.corridor)) renderList();
  }

  // ---------- the list ----------
  function placeRow(end: Endpoint, rides: Map<string, number> | null = null): HTMLElement {
    const place = end.corridor;
    const small = !!place && !place.station && !state.query;
    const li = el("li", `pk-item${isStation(end) ? " station" : place ? " street" : " spot"}${small ? " small" : ""}`);
    const b = el("button", "pk-place");
    b.type = "button";
    b.dataset.place = place?.id ?? end.name;
    b.setAttribute("aria-label", end.name);
    const other = state.active === "from" ? state.to : state.from;
    const isFrom = sameEnd(state.from, end), isTo = sameEnd(state.to, end);
    if (sameEnd(state[state.active], end)) b.setAttribute("aria-current", "true");
    li.classList.toggle("is-from", isFrom);
    li.classList.toggle("is-to", isTo);
    const pip = el("span", "pk-pip");
    if (!place && !isStation(end)) pip.append(icon(PIN, 20));
    const mid = el("span", "pk-mid");
    mid.append(el("span", "pk-name", end.name));
    const badges = endpointBadges(end, o.lines, o.hidden);
    if (badges.length && !small) {
      const row = el("span", "pk-badges");
      for (const bd of badges) {
        const s = el("span", "pk-badge", bd.text);
        s.dataset.badge = badgeShape(bd.text);
        s.style.background = bd.color;
        s.style.color = bd.textColor;
        row.append(s);
      }
      mid.append(row);
    } else if (end.detail) mid.append(el("span", "pk-detail", end.detail));
    b.append(pip, mid);
    const ride = place && rides?.get(place.id);
    const side = isFrom ? "Start" : isTo ? "End" : ride ? `${ride} min` : "";
    if (side) b.append(el("span", `pk-side${isFrom || isTo ? " tag" : ""}`, side));
    if (sameEnd(other, end)) b.setAttribute("aria-label", `${end.name}, ${state.active === "from" ? "your destination" : "your start"}`);
    const about = badges.length ? badges.map((x) => x.name).join(", ") : end.detail;
    if (about) b.setAttribute("aria-description", about);
    b.addEventListener("click", () => choose(end));
    li.append(b);
    if (isStation(end)) {
      const board = el("button", "pk-board", "Departures");
      board.type = "button";
      board.setAttribute("aria-label", `Departures from ${end.name}`);
      board.addEventListener("click", () => {
        close();
        o.onBoard(end);
      });
      li.append(board);
    }
    return li;
  }

  function hereRow(): HTMLElement {
    const row = el("button", "pk-place pk-here");
    row.type = "button";
    const mark = el("span", "pk-pip");
    mark.append(icon(ARROW, 20));
    const mid = el("span", "pk-mid");
    mid.append(el("span", "pk-name", "My location"), el("span", "pk-detail", state.locating ? "Finding your location…" : "Start from where you are"));
    row.append(mark, mid);
    row.addEventListener("click", () => void startHere());
    return row;
  }

  /** The city's own places are still on their way, or could not be fetched. */
  function cityStatus(): HTMLElement {
    const p = el("p", "pk-none", failed ? "Couldn’t load the rest of San Francisco. " : o.corridor ? "Searching the rest of San Francisco…" : "Loading places…");
    if (failed) {
      const again = el("button", "pk-again", "Try again");
      again.type = "button";
      again.addEventListener("click", () => {
        void loadCity();
        renderList();
      });
      p.append(again);
    }
    return p;
  }

  function section(title: string, side: string | null, items: HTMLElement[], cls: string): HTMLElement {
    const sec = el("section", `pk-sec ${cls}`);
    const hd = el("div", "pk-sec-head");
    hd.append(el("h3", undefined, title));
    if (side) hd.append(el("span", undefined, side));
    const ol = el("ol", "pk-line");
    ol.append(...items);
    sec.append(hd, ol);
    return sec;
  }

  /** On All SF a station the Market Street map also has gets its line badges. */
  const cityRow = (c: CityPlace): Endpoint => (isStation(inCity(c)) ? { ...inCity(c), corridor: twin(c) } : inCity(c));

  function renderList(): void {
    const scroll = list.scrollTop;
    recentStrip?.destroy();
    recentStrip = undefined;
    list.replaceChildren();
    const start = state.from?.corridor;
    const rides = state.active === "to" && start && o.corridor ? o.corridor.rideFrom(start.id) : null;
    const q = state.query.trim();
    const city = planner?.search(q, excludedModes(o.hidden)) ?? [];
    if (q) {
      const found = o.corridor ? searchFromMarket(q, o.places, city, twin) : city.map(cityRow);
      if (found.length) list.append(section("Matches", null, found.map((e) => placeRow(e, rides)), "search"));
      if (!planner) list.append(cityStatus());
      else if (!found.length) list.append(el("p", "pk-none", "No match. Try a station, address or landmark."));
      return;
    }

    if (state.active === "from" && o.locate) list.append(hereRow());
    const shown = recents.filter((e) => !sameEnd(e, state.from) && !sameEnd(e, state.to)).slice(0, RECENTS_SHOWN);
    if (shown.length) {
      const sec = el("section", "pk-sec recent");
      const hd = el("div", "pk-sec-head");
      hd.append(el("h3", undefined, "Recent"));
      recentStrip = chipStrip({ className: "pk-recents", label: "Recent places" });
      recentStrip.update(shown.map((e) => {
        const b = el("button", "pk-chip d-chip", e.name);
        b.type = "button";
        b.prepend(icon(CLOCK, 14));
        b.setAttribute("aria-label", `Recent: ${e.name}`);
        b.addEventListener("click", () => choose(e));
        return b;
      }));
      sec.append(hd, recentStrip.root);
      list.append(sec);
      recentStrip.sync();
    }
    if (o.corridor) corridorList(o.corridor.list, rides);
    else if (planner) list.append(section("Suggested places", null, city.map((c) => placeRow(cityRow(c))), "search"));
    else list.append(cityStatus());
    list.scrollTop = scroll;
  }

  function corridorList(places: PlaceList, rides: Map<string, number> | null): void {
    const market = places.market.filter((x) => state.streetStops || x.place.station);
    const hidden = places.market.filter((x) => !x.place.station).length;
    const marketSec = section(
      "Along Market Street",
      rides ? `ride from ${state.from!.name}` : null,
      market.map((x) => placeRow(onCorridor(x.place), rides)),
      "market",
    );
    if (hidden > 0) {
      const more = el("button", "pk-more");
      more.type = "button";
      const sign = el("span", "pk-more-sign", state.streetStops ? "−" : "+");
      sign.setAttribute("aria-hidden", "true");
      more.append(sign, state.streetStops ? "Hide street stops" : `Show ${hidden} street stops between stations`);
      more.setAttribute("aria-expanded", String(state.streetStops));
      more.addEventListener("click", () => {
        state.streetStops = !state.streetStops;
        renderList();
        list.querySelector<HTMLButtonElement>(".pk-more")?.focus({ preventScroll: true });
      });
      marketSec.append(more);
    }
    list.append(marketSec);
    if (places.off.length) list.append(section("Off Market Street", null, places.off.map((x) => placeRow(onCorridor(x.place), rides)), "off"));
  }

  function render(): void {
    for (const [f, place] of [
      [from, state.from],
      [to, state.to],
    ] as const) {
      const step = f.row.dataset.field as Step;
      f.row.classList.toggle("active", state.active === step);
      f.input.placeholder = step === "from" && state.locating ? "My location" : "Station, address or landmark";
      if (document.activeElement !== f.input || state.query === "") f.input.value = place?.name ?? "";
    }
    renderList();
  }

  render();
  if (finePointer()) (state.active === "from" ? from.input : to.input).focus();
  else h.focus({ preventScroll: true });
  void loadCity();
  if (o.locating) void startHere();
}
