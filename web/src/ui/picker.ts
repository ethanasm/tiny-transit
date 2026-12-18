// Plan a trip: From and To fields with a swap button, recent places, and every place laid out as
// the corridor runs, stations with the lines they serve and the ride from your start. Street
// stops between stations fold away. Typing in a field searches every place.
import { badgeShape } from "./format";
import type { LineInfo, Place } from "@tms/shared";
import { type KeyValue, type PlaceList, loadRecents, placeBadges, saveRecents, searchPlaces } from "./places";

export type Step = "from" | "to";

export interface PickerOptions {
  /** Which field to fill first. */
  step: Step;
  places: Place[];
  list: PlaceList;
  lines: LineInfo[];
  hiddenModes: ReadonlySet<string>;
  from: Place | null;
  to: Place | null;
  /** One line under the fields, e.g. why location could not pick the origin. */
  note: string | null;
  /** Offered in the From field when the browser can locate the user. */
  onUseLocation: (() => void) | null;
  /** Shortest ride in minutes from a place to each other place, from live trips. */
  rideFrom: (placeId: string) => Map<string, number>;
  /** Where recent places are kept; null keeps none. */
  store: KeyValue | null;
  onDone: (from: Place, to: Place) => void;
}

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

/** Typing pops the phone's keyboard over the list, so fields take focus on their own only with a mouse. */
const finePointer = () => matchMedia("(hover: hover) and (pointer: fine)").matches;

export function openPicker(parent: HTMLElement, o: PickerOptions): () => void {
  const back = el("div", "picker-back");
  const dlg = el("div", "picker");
  dlg.setAttribute("role", "dialog");
  dlg.setAttribute("aria-modal", "true");
  dlg.setAttribute("aria-labelledby", "picker-title");
  back.append(dlg);
  parent.append(back);

  const known = new Set(o.places.map((p) => p.id));
  const byId = new Map(o.places.map((p) => [p.id, p]));
  let recents = loadRecents(o.store, known);
  const state = {
    from: o.from,
    to: o.to,
    active: (o.step === "to" && o.from ? "to" : "from") as Step,
    query: "",
    streetStops: [o.from, o.to].some((p) => p !== null && !p.station),
  };

  const close = () => {
    back.remove();
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };
  document.addEventListener("keydown", onKey);
  back.addEventListener("click", (e) => {
    if (e.target === back) close();
  });

  // ---------- head and fields ----------
  const head = el("div", "picker-head");
  const h = el("h2", undefined, "Plan a trip");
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
    input.placeholder = step === "from" ? "Where you start" : "Station or Market St stop";
    input.addEventListener("focus", () => {
      state.active = step;
      state.query = "";
      render();
      input.select();
    });
    input.addEventListener("input", () => {
      state.active = step;
      state.query = input.value;
      renderList();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      const first = list.querySelector<HTMLButtonElement>("button.pk-place:not([aria-disabled='true'])");
      if (first) first.click();
    });
    row.append(mark, lab, input);
    return { row, input };
  };
  const from = field("from");
  const to = field("to");
  if (o.onUseLocation) {
    const near = el("button", "pk-near", "Nearest");
    near.type = "button";
    near.prepend(icon(ARROW, 12));
    near.setAttribute("aria-label", "Start from the place nearest to me");
    near.addEventListener("click", (e) => {
      e.preventDefault();
      close();
      o.onUseLocation!();
    });
    from.row.append(near);
  }
  box.append(from.row, to.row);
  const swap = el("button", "pk-swap");
  swap.type = "button";
  swap.setAttribute("aria-label", "Swap from and to");
  swap.append(icon(SWAP));
  swap.addEventListener("click", () => {
    [state.from, state.to] = [state.to, state.from];
    state.query = "";
    swap.classList.remove("spin");
    void swap.offsetWidth;
    swap.classList.add("spin");
    if (state.from && state.to) return finish();
    state.active = state.from ? "to" : "from";
    render();
  });
  fields.append(box, swap);
  const note = el("p", "picker-note", o.note ?? "");
  note.hidden = !o.note;

  const list = el("div", "places");
  dlg.append(head, fields, note, list);

  function finish(): void {
    if (!state.from || !state.to) return;
    recents = saveRecents(o.store, recents, [state.to.id, state.from.id]);
    close();
    o.onDone(state.from, state.to);
  }

  function choose(place: Place): void {
    state.query = "";
    if (state.active === "from") {
      state.from = place;
      if (state.to?.id === place.id) state.to = null;
      if (state.to) return finish();
      state.active = "to";
    } else {
      state.to = place;
      if (state.from?.id === place.id) state.from = null;
      if (state.from) return finish();
      state.active = "from";
    }
    render();
    const next = state.active === "from" ? from.input : to.input;
    if (finePointer()) next.focus();
  }

  // ---------- the list ----------
  function placeButton(place: Place, rides: Map<string, number> | null, small: boolean): HTMLElement {
    const li = el("li", `pk-item${place.station ? " station" : " street"}${small ? " small" : ""}`);
    const b = el("button", "pk-place");
    b.type = "button";
    b.dataset.place = place.id;
    b.setAttribute("aria-label", place.name);
    const other = state.active === "from" ? state.to : state.from;
    const current = state.active === "from" ? state.from : state.to;
    if (current?.id === place.id) b.setAttribute("aria-current", "true");
    if (state.from?.id === place.id) li.classList.add("is-from");
    if (state.to?.id === place.id) li.classList.add("is-to");
    b.append(el("span", "pk-pip"));
    const mid = el("span", "pk-mid");
    mid.append(el("span", "pk-name", place.name));
    const badges = placeBadges(place, o.lines, o.hiddenModes);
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
    }
    b.append(mid);
    let side = "";
    if (state.from?.id === place.id) side = "Start";
    else if (state.to?.id === place.id) side = "End";
    else if (rides?.has(place.id)) side = `${rides.get(place.id)} min`;
    if (side) b.append(el("span", `pk-side${side === "Start" || side === "End" ? " tag" : ""}`, side));
    if (other?.id === place.id) {
      // Choosing the other end here would make a trip to nowhere: it swaps instead.
      b.setAttribute("aria-label", `${place.name}, ${state.active === "from" ? "your destination" : "your start"}`);
    }
    if (badges.length) b.setAttribute("aria-description", badges.map((x) => x.name).join(", "));
    b.addEventListener("click", () => {
      if (other?.id === place.id) {
        [state.from, state.to] = [state.to, state.from];
        if (state.from && state.to) return finish();
        render();
        return;
      }
      choose(place);
    });
    li.append(b);
    return li;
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

  function renderList(): void {
    const scroll = list.scrollTop;
    list.replaceChildren();
    const rides = state.active === "to" && state.from ? o.rideFrom(state.from.id) : null;
    const q = state.query.trim();
    if (q) {
      const found = searchPlaces(q, o.places);
      if (found.length === 0) {
        list.append(el("p", "pk-none", `No station or stop called "${q}" on this map.`));
        return;
      }
      list.append(section("Matches", null, found.map((p) => placeButton(p, rides, false)), "search"));
      return;
    }

    const shown = recents.map((id) => byId.get(id)!).filter((p) => p.id !== state.from?.id && p.id !== state.to?.id).slice(0, 4);
    if (shown.length) {
      const sec = el("section", "pk-sec recent");
      const hd = el("div", "pk-sec-head");
      hd.append(el("h3", undefined, "Recent"));
      const row = el("div", "pk-recents");
      for (const p of shown) {
        const b = el("button", "pk-chip", p.name);
        b.type = "button";
        b.prepend(icon(CLOCK, 14));
        b.setAttribute("aria-label", `Recent: ${p.name}`);
        b.addEventListener("click", () => choose(p));
        row.append(b);
      }
      sec.append(hd, row);
      list.append(sec);
    }

    const market = o.list.market.filter((x) => state.streetStops || x.place.station);
    const hidden = o.list.market.length - o.list.market.filter((x) => x.place.station).length;
    const marketSec = section(
      "Along Market Street",
      rides ? `ride from ${state.from!.name}` : null,
      market.map((x) => placeButton(x.place, rides, !x.place.station)),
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
    if (o.list.off.length) list.append(section("Off Market Street", null, o.list.off.map((x) => placeButton(x.place, rides, false)), "off"));
    list.scrollTop = scroll;
  }

  function render(): void {
    for (const [f, place] of [
      [from, state.from],
      [to, state.to],
    ] as const) {
      const step = f.row.dataset.field as Step;
      f.row.classList.toggle("active", state.active === step);
      if (document.activeElement !== f.input || state.query === "") f.input.value = place?.name ?? "";
    }
    renderList();
  }

  render();
  if (finePointer()) (state.active === "from" ? from.input : to.input).focus();
  else h.focus({ preventScroll: true });
  return close;
}
