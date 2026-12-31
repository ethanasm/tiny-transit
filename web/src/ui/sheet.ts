// Market Street's own panel: "Where to?" or the trip, then the departures or the ways to go. Above a
// trip's list sit the corridor strip and the mode chips. Updated in place from a model, at most twice
// a second.
import { BottomSheet } from "./bottom-sheet";
import { badgeShape } from "./format";
import type { Mode } from "@tms/shared";
import { asListed, departureItem, replaceDepartures } from "./departure-row";
import type { DepartureRow, DirectionOption } from "./departures";
import { type DirectionControl, directionControl } from "./directions";
import type { ResultRow } from "./results";
import { modeChips } from "./results";
import type { StripStop } from "./strip";
import { spread } from "./spread";

export { spread };

export interface StripToken {
  tripId: string;
  badge: string;
  lineName: string;
  color: string;
  textColor: string;
  /** 0 to 1 along the strip. */
  x: number;
  /** Past the end of the strip, coming from off it. */
  beyond: boolean;
  tone: ResultRow["tone"];
}

export interface StripModel {
  key: string;
  stops: StripStop[];
  span: [number, number];
  tokens: StripToken[];
}

export interface DepartureList {
  rows: DepartureRow[];
  label: (r: DepartureRow) => string;
  /** The direction switch, which stays above the list; `chosen` is -1 for both. */
  directions?: { options: DirectionOption[]; chosen: number };
  /** Said in place of the rows when the chosen direction has none. */
  empty?: string;
}

export interface SheetModel {
  title: string;
  /** One line under the title, or "". */
  note: string;
  rows: ResultRow[];
  selectedTripId: string | null;
  /** The map is following the selected option's vehicle. */
  following: boolean;
  strip: StripModel | null;
  /** Live departures from one place, shown instead of trip rows before there is a trip. */
  departures?: DepartureList | null;
  /** Shown instead of rows when there is nothing to list. */
  empty: { text: string; action?: string } | null;
}

export interface SheetHandlers {
  /** A row was tapped: you are taking this one. */
  onPick: (tripId: string) => void;
  /** A vehicle on the strip was tapped: show which option it is. Falls back to onPick. */
  onSelect?: (tripId: string) => void;
  /** A departure row was tapped. */
  onDeparture?: (row: DepartureRow) => void;
  /** The direction switch was tapped: 0 or 1, or -1 for both. */
  onDirection?: (chosen: number) => void;
  onEmptyAction: () => void;
  /** It has another height, or shows or hides. */
  onHeight: () => void;
}

/** Tokens closer than this (CSS px) on the strip are pushed apart. */
/** Clear space between two tokens on the strip, beyond their own widths. */
const TOKEN_GAP = 6;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

interface RowEls {
  root: HTMLButtonElement;
  badge: HTMLElement;
  arrive: HTMLElement;
  ride: HTMLElement;
  status: HTMLElement;
  big: HTMLElement;
  unit: HTMLElement;
}

export class Sheet {
  readonly root: HTMLElement;
  readonly sheet: BottomSheet;
  private tabs: HTMLElement;
  private head: HTMLElement;
  private stripBox: HTMLElement;
  private stripKey = "";
  private labelsAt = 0;
  private stripSpan: HTMLElement;
  private stripStops: HTMLElement;
  private tokens = new Map<string, HTMLButtonElement>();
  private h1: HTMLElement;
  private note: HTMLElement;
  private directions: DirectionControl;
  private chips: HTMLElement;
  private list: HTMLElement;
  private rowEls = new Map<string, RowEls>();
  private emptyKey = "";
  private depKey = "";
  private chipKey = "";
  private filter: Mode | "all" = "all";
  private filterFor = "";
  private model: SheetModel | null = null;

  constructor(
    parent: HTMLElement,
    /** What stands at the top: "Where to?", or the trip. */
    top: HTMLElement,
    private readonly handlers: SheetHandlers,
  ) {
    this.root = el("section", "sheet");
    this.root.setAttribute("aria-label", "Ways to go");
    this.head = el("div", "sheet-head");
    this.stripBox = el("div", "strip");
    this.stripBox.setAttribute("role", "group");
    this.stripBox.setAttribute("aria-label", "Where your options are along the line");
    const rail = el("div", "strip-rail");
    this.stripSpan = el("div", "strip-span");
    this.stripStops = el("div", "strip-stops");
    this.stripStops.setAttribute("aria-hidden", "true");
    this.stripBox.append(rail, this.stripSpan, this.stripStops);
    this.h1 = el("h1");
    this.note = el("p", "sub");
    this.chips = el("div", "chips");
    this.chips.setAttribute("role", "group");
    this.chips.setAttribute("aria-label", "Show only");
    this.directions = directionControl((chosen) => {
      this.handlers.onDirection?.(chosen);
      this.list.scrollTop = 0;
    });
    this.tabs = el("div", "list-tabs");
    this.tabs.append(this.directions.root, el("span", undefined, "Arrives in"));
    this.tabs.lastElementChild!.setAttribute("aria-hidden", "true");
    this.head.append(this.h1, this.note, this.stripBox, this.chips);

    this.list = el("div", "rows panel-scroll");
    this.list.setAttribute("role", "list");
    this.root.append(top, this.head, this.tabs, this.list);
    parent.append(this.root);
    this.sheet = new BottomSheet(this.root, { scroller: () => this.list, part: () => (this.model?.departures?.directions?.chosen ?? -1) >= 0, changed: () => handlers.onHeight() });
    addEventListener("resize", () => this.unclutterLabels());
  }

  render(m: SheetModel): void {
    this.model = m;
    this.root.dataset.mode = m.empty ? "empty" : m.departures ? "departures" : "results";
    if (this.h1.textContent !== m.title) this.h1.textContent = m.title;
    if (this.note.textContent !== m.note) this.note.textContent = m.note;
    this.note.hidden = !m.note;
    if (this.filterFor !== m.title) {
      this.filterFor = m.title;
      this.filter = "all";
    }
    this.renderStrip(m.strip, m.selectedTripId);
    this.renderChips(m.rows);
    this.tabs.hidden = !!m.empty || !m.departures;
    const directions = m.empty ? undefined : m.departures?.directions;
    this.directions.update(directions?.options ?? [], directions?.chosen ?? -1);
    if (m.empty) this.renderEmpty(m.empty);
    else if (m.departures) this.renderDepartures(m.departures);
    else this.renderRows(m.rows, m.selectedTripId, m.following);
  }

  /** Make sure a row is in view, e.g. after choosing it from the map. */
  reveal(tripId: string): void {
    const r = this.rowEls.get(tripId);
    if (!r || r.root.hidden) return;
    if (this.filter !== "all" && r.root.dataset.mode !== this.filter) return;
    r.root.scrollIntoView({ block: "nearest" });
  }

  // ---------- the strip ----------

  private renderStrip(s: StripModel | null, selected: string | null): void {
    this.stripBox.hidden = s === null;
    if (!s) return;
    if (s.key !== this.stripKey) {
      this.stripKey = s.key;
      this.stripSpan.style.left = `${s.span[0] * 100}%`;
      this.stripSpan.style.width = `${(s.span[1] - s.span[0]) * 100}%`;
      this.stripStops.replaceChildren(
        ...s.stops.map((st) => {
          const d = el("span", `pip ${st.role}`);
          d.style.left = `${st.x * 100}%`;
          if (st.x === 0) d.classList.add("first");
          if (st.x === 1) d.classList.add("last");
          if (st.labelled) d.append(el("span", "pip-name", st.short));
          return d;
        }),
      );
      this.unclutterLabels();
      const ends = s.stops.filter((st) => st.role === "origin" || st.role === "dest").map((st) => st.name);
      this.stripBox.setAttribute("aria-label", `Where your options are on the line, ${ends.join(" to ")}`);
    }
    const width = this.stripBox.clientWidth || 1;
    if (width !== this.labelsAt) this.unclutterLabels();
    // Make or update every token first, so each one's width is known before they are spread out.
    const seen = new Set<string>();
    const els = s.tokens.map((t) => {
      seen.add(t.tripId);
      let b = this.tokens.get(t.tripId);
      if (!b) {
        b = el("button", "tok");
        b.type = "button";
        b.addEventListener("click", () => (this.handlers.onSelect ?? this.handlers.onPick)(t.tripId));
        this.tokens.set(t.tripId, b);
        this.stripBox.append(b);
      }
      if (b.textContent !== t.badge) b.textContent = t.badge;
      b.dataset.badge = badgeShape(t.badge);
      b.style.background = t.color;
      b.style.color = t.textColor;
      b.dataset.tone = t.tone;
      b.classList.toggle("beyond-start", t.beyond && t.x === 0);
      b.classList.toggle("beyond-end", t.beyond && t.x === 1);
      b.classList.toggle("on", t.tripId === selected);
      b.setAttribute("aria-pressed", String(t.tripId === selected));
      b.setAttribute("aria-label", `${t.lineName}${t.beyond ? ", coming from off the line" : ""}`);
      return b;
    });
    const px = spread(
      s.tokens.map((t) => t.x * width),
      TOKEN_GAP,
      0,
      width,
      els.map((b) => b.offsetWidth),
    );
    els.forEach((b, i) => (b.style.left = `${px[i]}px`));
    for (const [id, b] of this.tokens) {
      if (seen.has(id)) continue;
      b.remove();
      this.tokens.delete(id);
    }
  }

  /** Hide station names that would touch a neighbour, keeping the trip's own ends. */
  private unclutterLabels(): void {
    const names = [...this.stripStops.querySelectorAll<HTMLElement>(".pip-name")];
    for (const n of names) n.hidden = false;
    this.labelsAt = this.stripBox.clientWidth;
    if (!this.labelsAt) return;
    const key = (n: HTMLElement) => n.parentElement!.classList.contains("origin") || n.parentElement!.classList.contains("dest");
    let prev: { el: HTMLElement; right: number } | null = null;
    for (const n of names) {
      const r = n.getBoundingClientRect();
      if (prev && r.left < prev.right + 5) {
        if (key(n) && !key(prev.el)) prev.el.hidden = true;
        else {
          n.hidden = true;
          continue;
        }
      }
      prev = { el: n, right: r.right };
    }
  }

  // ---------- chips ----------

  private renderChips(rows: ResultRow[]): void {
    const chips = modeChips(rows);
    if (!chips.some((c) => c.mode === this.filter)) this.filter = "all";
    const key = JSON.stringify([chips, this.filter]);
    if (key === this.chipKey) return;
    this.chipKey = key;
    this.chips.hidden = chips.length === 0;
    this.chips.replaceChildren(
      ...chips.map((c) => {
        const b = el("button", "chip", c.label);
        b.type = "button";
        b.dataset.mode = c.mode;
        b.setAttribute("aria-pressed", String(c.mode === this.filter));
        if (c.mode !== "all") b.append(el("span", "chip-n", String(c.count)));
        b.addEventListener("click", () => {
          this.filter = c.mode;
          if (this.model) this.render(this.model);
          this.list.scrollTop = 0;
        });
        return b;
      }),
    );
  }

  // ---------- rows ----------

  private clearRows(): void {
    for (const r of this.rowEls.values()) r.root.remove();
    this.rowEls.clear();
  }

  private renderDepartures({ rows, label, empty = "" }: DepartureList): void {
    this.clearRows();
    this.emptyKey = "";
    const key = JSON.stringify([rows.map((r) => [r.key, r.first, r.next, r.tone, r.vehicleId]), rows.length ? "" : empty]);
    if (key === this.depKey) return;
    this.depKey = key;
    if (!rows.length) {
      const box = el("div", "empty");
      box.append(el("p", undefined, empty));
      this.list.replaceChildren(box);
      return;
    }
    replaceDepartures(this.list, rows.map((r) =>
      departureItem(asListed(r), label(r), r.vehicleId ? () => this.handlers.onDeparture?.(r) : undefined)));
  }

  private renderEmpty(e: { text: string; action?: string }): void {
    this.clearRows();
    this.depKey = "";
    const key = JSON.stringify(e);
    if (key === this.emptyKey) return;
    this.emptyKey = key;
    const box = el("div", "empty");
    box.append(el("p", undefined, e.text));
    if (e.action) {
      const b = el("button", "primary d-btn", e.action);
      b.type = "button";
      b.addEventListener("click", () => this.handlers.onEmptyAction());
      box.append(b);
    }
    this.list.replaceChildren(box);
  }

  private renderRows(rows: ResultRow[], selected: string | null, following: boolean): void {
    if (this.emptyKey || this.depKey) {
      this.emptyKey = "";
      this.depKey = "";
      this.list.replaceChildren();
    }
    const seen = new Set<string>();
    let prev: Element | null = null;
    for (const r of rows) {
      seen.add(r.tripId);
      let e = this.rowEls.get(r.tripId);
      if (!e) {
        e = this.makeRow(r.tripId);
        this.rowEls.set(r.tripId, e);
      }
      this.updateRow(e, r, r.tripId === selected, following);
      e.root.hidden = this.filter !== "all" && r.mode !== this.filter;
      // Keep DOM order in step with the model without moving rows that are already in place.
      const want: Element | null = prev ? prev.nextElementSibling : this.list.firstElementChild;
      if (want !== e.root) this.list.insertBefore(e.root, want);
      prev = e.root;
    }
    for (const [id, e] of this.rowEls) {
      if (seen.has(id)) continue;
      e.root.remove();
      this.rowEls.delete(id);
    }
  }

  private makeRow(tripId: string): RowEls {
    const root = el("button", "row");
    root.type = "button";
    root.setAttribute("role", "listitem");
    root.dataset.trip = tripId;
    const badge = el("span", "ln");
    const what = el("span", "what");
    const top = el("span", "row-top");
    const arrive = el("strong", "arrive");
    const ride = el("span", "ride");
    top.append(arrive, ride);
    const st = el("span", "st");
    st.append(el("span", "dot"));
    const status = el("span", "st-text");
    st.append(status);
    what.append(top, st);
    const min = el("span", "min");
    const big = el("span", "big");
    const unit = el("small", "unit");
    min.append(big, unit);
    root.append(badge, what, min);
    for (const c of [badge, what, min]) c.setAttribute("aria-hidden", "true");
    root.addEventListener("click", () => this.handlers.onPick(tripId));
    return { root, badge, arrive, ride, status, big, unit };
  }

  private updateRow(e: RowEls, r: ResultRow, on: boolean, following: boolean): void {
    const set = (n: HTMLElement, t: string) => {
      if (n.textContent !== t) n.textContent = t;
    };
    set(e.badge, r.badge);
    e.badge.dataset.badge = badgeShape(r.badge);
    e.badge.style.background = r.color;
    e.badge.style.color = r.textColor;
    set(e.arrive, r.arrive);
    set(e.ride, r.ride);
    // The map is tracking this one: say so where "Live" was; the dot still says live.
    set(e.status, on && following && r.tone === "live" ? r.status.replace(/^Live · /, "Following · ") : r.status);
    set(e.big, r.board);
    set(e.unit, r.boardUnit);
    e.root.dataset.tone = r.tone;
    e.root.dataset.mode = r.mode;
    e.root.dataset.status = r.tone === "scheduled" ? "assigned" : r.tone === "estimated" ? "estimated" : "live";
    e.root.classList.toggle("on", on);
    e.root.setAttribute("aria-pressed", String(on));
    if (e.root.getAttribute("aria-label") !== r.label) e.root.setAttribute("aria-label", r.label);
  }
}
