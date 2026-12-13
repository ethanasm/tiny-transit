// The bottom sheet of trip options. It drags between three heights (a peek at the best option, half
// the screen, nearly all of it) and its list scrolls, so every option can be reached. Above the list
// sit the corridor strip and the mode chips. Updated in place from a model, at most twice a second.
import type { Mode } from "@tms/shared";
import type { DepartureGroup, DepartureRow } from "./departures";
import type { ResultRow } from "./results";
import { modeChips } from "./results";
import type { StripStop } from "./strip";

export interface StripToken {
  tripId: string;
  badge: string;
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
  departures?: { groups: DepartureGroup[]; label: (r: DepartureRow) => string } | null;
  /** Shown instead of rows when there is nothing to list. */
  empty: { text: string; action?: string } | null;
}

export type Snap = "peek" | "half" | "full";

export interface SheetHandlers {
  /** A row was tapped: you are taking this one. */
  onPick: (tripId: string) => void;
  /** A vehicle on the strip was tapped: show which option it is. Falls back to onPick. */
  onSelect?: (tripId: string) => void;
  /** A departure row was tapped. */
  onDeparture?: (row: DepartureRow) => void;
  onEmptyAction: () => void;
  /** Screen y the sheet may not rise above (the bottom of the top bar). */
  topLimit: () => number;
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

/**
 * Push apart points closer than `gap`, keeping them inside [lo, hi] and in order. With `widths`,
 * each point is the centre of something that wide: neighbours keep `gap` of clear space between
 * their edges, and the edges stay inside [lo, hi].
 */
export function spread(xs: number[], gap: number, lo: number, hi: number, widths?: number[]): number[] {
  const order = xs.map((x, i) => ({ x, i, w: widths?.[i] ?? 0 })).sort((a, b) => a.x - b.x);
  const half = (k: number) => order[k]!.w / 2;
  const apart = (k: number) => half(k - 1) + half(k) + gap; // centre to centre, k-1 to k
  const out = order.map((o, k) => Math.max(lo + half(k), Math.min(hi - half(k), o.x)));
  for (let k = 1; k < out.length; k++) out[k] = Math.max(out[k]!, out[k - 1]! + apart(k));
  const last = out.length - 1;
  if (last >= 0 && out[last]! > hi - half(last)) {
    out[last] = hi - half(last);
    for (let k = last - 1; k >= 0; k--) out[k] = Math.min(out[k]!, out[k + 1]! - apart(k + 1));
  }
  const res = new Array<number>(xs.length);
  order.forEach((o, k) => (res[o.i] = out[k]!));
  return res;
}

/**
 * The height to settle at after a drag: the nearest snap, or the next one in the direction of a
 * quick flick (velocity in px per ms, positive is upward).
 */
export function settle(h: number, velocity: number, snaps: Record<Snap, number>): Snap {
  const order: Snap[] = ["peek", "half", "full"];
  const nearest = order.reduce((a, b) => (Math.abs(snaps[b] - h) < Math.abs(snaps[a] - h) ? b : a));
  if (Math.abs(velocity) < 0.45) return nearest;
  if (velocity > 0) return order.find((s) => snaps[s] > h + 4) ?? "full";
  return [...order].reverse().find((s) => snaps[s] < h - 4) ?? "peek";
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
  private grab: HTMLButtonElement;
  private head: HTMLElement;
  private stripBox: HTMLElement;
  private stripKey = "";
  private labelsAt = 0;
  private stripSpan: HTMLElement;
  private stripStops: HTMLElement;
  private tokens = new Map<string, HTMLButtonElement>();
  private h1: HTMLElement;
  private note: HTMLElement;
  private chips: HTMLElement;
  private list: HTMLElement;
  private rowEls = new Map<string, RowEls>();
  private emptyKey = "";
  private depKey = "";
  private chipKey = "";
  private filter: Mode | "all" = "all";
  private filterFor = "";
  private snap: Snap = "half";
  private dragging = false;
  /** Docked in a side panel at wide widths: full height, no snaps, no dragging. */
  docked = false;
  private justDragged = false;
  private model: SheetModel | null = null;

  constructor(
    parent: HTMLElement,
    private readonly handlers: SheetHandlers,
  ) {
    this.root = el("section", "sheet");
    this.root.setAttribute("aria-label", "Ways to go");
    this.grab = el("button", "grab-btn");
    this.grab.type = "button";
    this.grab.append(el("span", "grab"));
    this.grab.addEventListener("click", () => {
      if (this.justDragged) return;
      this.setSnap(this.snap === "full" ? "half" : "full");
    });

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
    this.head.append(this.stripBox, this.h1, this.note, this.chips);

    this.list = el("div", "rows");
    this.list.setAttribute("role", "list");
    this.root.append(this.grab, this.head, this.list);
    parent.append(this.root);
    this.dragOn(this.grab);
    this.dragOn(this.head);
    addEventListener("resize", () => {
      this.applySnap();
      this.unclutterLabels();
    });
  }

  get currentSnap(): Snap {
    return this.snap;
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
    if (m.empty) this.renderEmpty(m.empty);
    else if (m.departures) this.renderDepartures(m.departures.groups, m.departures.label);
    else this.renderRows(m.rows, m.selectedTripId, m.following);
    this.applySnap();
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
    // Make or update every token first, so each one's width is known before they are spread out:
    // a BART token is twice as wide as a Metro one, and must not hide under its neighbour.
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
      b.style.background = t.color;
      b.style.color = t.textColor;
      b.dataset.tone = t.tone;
      b.classList.toggle("beyond-start", t.beyond && t.x === 0);
      b.classList.toggle("beyond-end", t.beyond && t.x === 1);
      b.classList.toggle("on", t.tripId === selected);
      b.setAttribute("aria-pressed", String(t.tripId === selected));
      b.setAttribute("aria-label", `${t.badge}${t.beyond ? ", coming from off the line" : ""}`);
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

  private renderDepartures(groups: DepartureGroup[], label: (r: DepartureRow) => string): void {
    this.clearRows();
    this.emptyKey = "";
    const key = JSON.stringify(groups.map((g) => [g.title, g.rows.map((r) => [r.key, r.first, r.next, r.tone, r.vehicleId])]));
    if (key === this.depKey) return;
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.dep;
    this.depKey = key;
    const parts: HTMLElement[] = [];
    for (const g of groups) {
      const sec = el("section", "dep-group");
      sec.setAttribute("aria-label", g.title);
      sec.append(el("h2", "dep-head", g.title));
      for (const r of g.rows) {
        // A row with a vehicle to show is a button; one with only scheduled runs is plain text.
        const b = r.vehicleId ? el("button", `dep tone-${r.tone}`) : el("div", `dep tone-${r.tone}`);
        if (b instanceof HTMLButtonElement) {
          b.type = "button";
          b.addEventListener("click", () => this.handlers.onDeparture?.(r));
        } else b.setAttribute("role", "group");
        b.dataset.dep = r.key;
        b.dataset.agency = r.agency;
        if (r.first === "now") b.classList.add("now");
        b.setAttribute("aria-label", label(r));
        const badge = el("span", "ln", r.badge);
        badge.style.background = r.color;
        badge.style.color = r.textColor;
        const what = el("span", "what");
        what.append(el("strong", "dep-title", r.title), el("span", "dep-sub", r.sub));
        const when = el("span", "when");
        const first = el("span", "first", r.first);
        if (r.live) first.prepend(el("span", "dot"));
        when.append(first);
        if (r.next) when.append(el("small", undefined, r.next));
        for (const c of [badge, what, when]) c.setAttribute("aria-hidden", "true");
        b.append(badge, what, when);
        sec.append(b);
      }
      parts.push(sec);
    }
    this.list.replaceChildren(...parts);
    if (focused) this.list.querySelector<HTMLElement>(`[data-dep="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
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
      const b = el("button", "primary", e.action);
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

  // ---------- height: snaps and dragging ----------

  private snaps(): Record<Snap, number> & { natural: number } {
    const parentH = this.root.parentElement?.clientHeight ?? innerHeight;
    const cs = getComputedStyle(this.root);
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const fixed = pad + this.grab.offsetHeight + this.head.offsetHeight;
    const natural = fixed + this.list.scrollHeight;
    // The first row, whatever comes above it inside the list (a departures heading).
    const first = this.list.querySelector<HTMLElement>(".row:not([hidden]), .dep");
    const listTop = this.list.getBoundingClientRect().top + parseFloat(getComputedStyle(this.list).paddingTop) - this.list.scrollTop;
    const firstBottom = first ? first.getBoundingClientRect().bottom - listTop : 0;
    const full = Math.max(fixed, parentH - this.handlers.topLimit() - 10);
    const peek = Math.min(natural, full, fixed + (first ? firstBottom + 6 : 0));
    const half = Math.min(natural, full, Math.max(peek, parentH * 0.5));
    return { peek, half, full: Math.min(full, natural), natural };
  }

  private setSnap(s: Snap): void {
    this.snap = s;
    this.applySnap();
  }

  private applySnap(): void {
    if (this.dragging) return;
    if (this.root.dataset.mode === "empty" || this.docked) {
      this.root.style.height = "";
      this.grab.disabled = true;
      this.grab.removeAttribute("aria-expanded");
      this.grab.setAttribute("aria-label", "");
      return;
    }
    const s = this.snaps();
    const expandable = s.natural > s.half + 2;
    this.grab.disabled = !expandable && this.snap !== "peek";
    if (!expandable && this.snap === "full") this.snap = "half";
    const h = Math.round(s[this.snap]);
    if (this.root.style.height !== `${h}px`) this.root.style.height = `${h}px`;
    this.root.dataset.snap = this.snap;
    const open = this.snap === "full";
    this.grab.setAttribute("aria-expanded", String(open));
    const what = this.root.dataset.mode === "departures" ? "departures" : "options";
    this.grab.setAttribute("aria-label", open ? `Show fewer ${what}` : this.snap === "peek" ? `Show more ${what}` : `Show all ${what}`);
  }

  /** Drag the sheet by `zone`: past a few px it follows the finger, then settles at a snap. */
  private dragOn(zone: HTMLElement): void {
    let start: { y: number; h: number; id: number } | null = null;
    let last: { y: number; t: number; v: number } = { y: 0, t: 0, v: 0 };
    zone.addEventListener("pointerdown", (e) => {
      if (this.root.dataset.mode === "empty" || this.docked || (e.pointerType === "mouse" && e.button !== 0)) return;
      start = { y: e.clientY, h: this.root.offsetHeight, id: e.pointerId };
      last = { y: e.clientY, t: e.timeStamp, v: 0 };
    });
    zone.addEventListener("pointermove", (e) => {
      if (!start || e.pointerId !== start.id) return;
      const dy = e.clientY - start.y;
      if (!this.dragging) {
        if (Math.abs(dy) < 6) return;
        this.dragging = true;
        this.root.classList.add("dragging");
        zone.setPointerCapture(e.pointerId);
      }
      const s = this.snaps();
      const h = Math.max(s.peek - 24, Math.min(s.full + 12, start.h - dy));
      this.root.style.height = `${h}px`;
      const dt = Math.max(1, e.timeStamp - last.t);
      last = { y: e.clientY, t: e.timeStamp, v: (last.y - e.clientY) / dt };
    });
    const end = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.id) return;
      start = null;
      if (!this.dragging) return;
      const s = this.snaps();
      this.snap = settle(this.root.offsetHeight, last.v, s);
      this.root.classList.remove("dragging");
      this.dragging = false;
      this.applySnap();
      // The click that ends a drag is not a tap on the handle.
      this.justDragged = true;
      setTimeout(() => (this.justDragged = false), 0);
    };
    zone.addEventListener("pointerup", end);
    zone.addEventListener("pointercancel", end);
  }
}
