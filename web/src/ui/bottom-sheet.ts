// The one shape every panel over the map has. On a phone it comes up from the bottom edge and stands
// at one of three heights: low, middle or tall. On a wide screen, or a phone on its side, it is a
// panel at the left edge, as tall as its contents, and none of this applies (panel.css).
import "./panel.css";

export type Level = "low" | "middle" | "tall";
const ORDER: Level[] = ["low", "middle", "tall"];

/** The panel stands beside the map, not over the bottom of it. The same query as in panel.css. */
export const BESIDE = matchMedia("(min-width: 960px), (min-width: 600px) and (max-height: 500px)");

/** The heights that a panel of this natural height can stand at. */
export function heights(natural: number, screen: number, { low = 150, middle = 0.54, top = 60 }: { low?: number; middle?: number; top?: number } = {}): Record<Level, number> {
  const tall = Math.min(natural, Math.max(low, screen - top));
  const mid = Math.min(tall, Math.max(low, Math.round(screen * middle)));
  return { low: Math.min(mid, low), middle: mid, tall };
}

/** The level to settle at after a drag: the nearest, or the next one the way of a quick flick (px per ms, up is positive). */
export function settle(h: number, velocity: number, at: Record<Level, number>): Level {
  const nearest = ORDER.reduce((a, b) => (Math.abs(at[b] - h) < Math.abs(at[a] - h) ? b : a));
  if (Math.abs(velocity) < 0.45) return nearest;
  if (velocity > 0) return ORDER.find((s) => at[s] > h + 4) ?? "tall";
  return [...ORDER].reverse().find((s) => at[s] < h - 4) ?? "low";
}

export interface BottomSheetOptions {
  /** The part that scrolls, if it is there. */
  scroller: () => HTMLElement | null;
  /** The height it opens at. */
  level?: Level;
  /** The middle height as a share of the screen. */
  middle?: number;
  /** Its list is only part of itself now, as with one direction chosen. It stays as tall as for all of it, so that what was tapped stays put. */
  part?: () => boolean;
  /** It has another height now, or shows or hides. The map makes room for it (`room`). */
  changed?: () => void;
}

const sheets: BottomSheet[] = [];
/** Tells the style sheet how much of the screen's bottom the open panel takes, for what floats just above it. */
function show(): void {
  const open = sheets.filter((s) => s.root.offsetHeight && getComputedStyle(s.root).visibility !== "hidden");
  const app = document.getElementById("app")!;
  const h = BESIDE.matches ? 0 : Math.max(0, ...open.map((s) => s.box.h));
  app.style.setProperty("--sheet-h", `${h}px`);
  // Then the panel is where the buttons are.
  app.toggleAttribute("data-tall", !!h && open.some((s) => s.box.y < 140));
}

/** What stands at the top of the map and has to stay readable, as word that the data is late. */
const notes: HTMLElement[] = [];
/** A tall panel stops below `note` while it shows, with room for the credit between them. */
export function keepClear(note: HTMLElement): void {
  notes.push(note);
  new ResizeObserver(() => sheets.forEach((s) => s.fit())).observe(note);
}
/** The room above a tall panel: the phone's own bar, the credit and any note. */
function above(root: HTMLElement): number {
  const safe = parseFloat(getComputedStyle(root).getPropertyValue("--safe-top")) || 0;
  return Math.max(safe + 60, ...notes.map((n) => (n.offsetHeight ? n.offsetTop + n.offsetHeight + 48 : 0)));
}

export class BottomSheet {
  level: Level;
  middle: number;
  private readonly grab = document.createElement("button");
  private at: Record<Level, number> = { low: 0, middle: 0, tall: 0 };
  private dragging = false;
  private dragged = false;
  private queued = false;
  private said = "";
  /** How tall its contents were when last measured. */
  private natural = 0;
  /** How tall it was with its whole list. */
  private whole = 0;

  constructor(readonly root: HTMLElement, private readonly o: BottomSheetOptions) {
    this.level = o.level ?? "middle";
    this.middle = o.middle ?? 0.54;
    sheets.push(this);
    root.classList.add("panel");
    this.grab.type = "button";
    this.grab.className = "panel-grab";
    this.grab.dataset.focus = "grab";
    this.grab.append(document.createElement("span"));
    this.grab.addEventListener("click", () => {
      if (!this.dragged) this.set(this.next);
    });
    this.keepGrab();
    // The contents change under it: other rows, other words, an open switch.
    new MutationObserver(() => {
      this.keepGrab();
      this.queue();
    }).observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["hidden", "aria-expanded", "class"] });
    const sizes = new ResizeObserver(() => this.queue());
    sizes.observe(root);
    sizes.observe(root.parentElement!);
    BESIDE.addEventListener("change", () => this.fit());
    this.drag();
  }

  /**
   * What the map gives up to it: never more than at the middle height, so the map holds still under a
   * tall panel. `steady` leaves out how much is in the panel now, for a list that grows and shrinks.
   */
  room(steady = false): { left: number; bottom: number } {
    const { root } = this;
    if (!root.offsetHeight) return { left: 0, bottom: 0 };
    if (BESIDE.matches) return { left: root.offsetLeft + root.offsetWidth, bottom: 0 };
    const { at, under } = this.measure(steady);
    return { left: 0, bottom: Math.min(at[this.level], at.middle) + under };
  }

  /** Where it stands or is on its way to, in CSS px of its parent. */
  get box(): { x: number; y: number; w: number; h: number } {
    const { root } = this, x = root.offsetLeft, w = root.offsetWidth;
    // Put away, as while the demo takes over.
    if (!root.offsetParent) return { x: 0, y: 0, w: 0, h: 0 };
    if (BESIDE.matches) return { x, y: root.offsetTop, w, h: root.offsetHeight };
    const { at, under } = this.measure(), h = at[this.level];
    return { x, y: root.offsetParent!.clientHeight - under - h, w, h };
  }

  /** Other contents, below a handle that stays where it is and keeps its focus. */
  fill(...parts: HTMLElement[]): void {
    for (const old of [...this.root.children]) if (old !== this.grab) old.remove();
    this.root.append(...parts);
    this.keepGrab();
  }

  /** Stand at `level` from now on. */
  set(level: Level): void {
    this.level = level;
    this.fit();
  }

  private get next(): Level {
    const h = this.at[this.level];
    return ORDER.find((s) => this.at[s] > h + 4) ?? "low";
  }

  private queue(): void {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.fit();
    });
  }

  /** A panel that fills itself anew each time loses its handle. */
  private keepGrab(): void {
    if (this.root.firstElementChild !== this.grab) this.root.prepend(this.grab);
  }

  private measure(steady = false): { at: Record<Level, number>; under: number } {
    const { root } = this, parent = root.offsetParent ?? document.body;
    const css = getComputedStyle(root), pad = parseFloat(css.paddingBottom);
    // What is laid out, and what the scroller keeps out of sight.
    const last = Math.max(0, ...[...root.children].filter((c): c is HTMLElement => c instanceof HTMLElement && !!c.offsetHeight && getComputedStyle(c).position !== "absolute").map((c) => c.offsetTop + c.offsetHeight));
    const s = this.o.scroller();
    let now = Math.ceil(last + (s?.offsetHeight ? s.scrollHeight - s.clientHeight : 0) + pad);
    // Rounding can say 1 px less at each height it asks for, back and forth without end.
    if (this.natural - now === 1) now = this.natural;
    this.natural = now;
    if (!this.o.part?.()) this.whole = now;
    const natural = steady ? Infinity : Math.max(now, this.whole);
    const under = parseFloat(css.bottom) || 0;
    return { under, at: heights(natural, parent.clientHeight - under, { low: 150 + pad, middle: this.middle, top: above(root) }) };
  }

  /** Bring its height in line with its level and its contents. */
  fit(): void {
    const { root } = this;
    if (this.dragging) return;
    if (!root.offsetHeight) this.whole = 0;
    if (BESIDE.matches) root.style.height = "";
    else if (root.offsetHeight) {
      // Measured at the height it has: a panel that is too short scrolls, and one too tall has a gap at its end.
      this.at = this.measure().at;
      const h = `${this.at[this.level]}px`;
      if (root.style.height !== h) root.style.height = h;
      root.dataset.level = this.level;
      const up = this.at[this.next] > this.at[this.level];
      const label = up ? "Make the panel taller" : "Make the panel smaller";
      if (this.grab.getAttribute("aria-label") !== label) this.grab.setAttribute("aria-label", label);
    }
    show();
    const { left, bottom } = this.room();
    // A short panel can be as tall at two levels, and `room(true)` still differs.
    const now = `${left} ${bottom} ${this.room(true).bottom}`;
    if (now === this.said) return;
    this.said = now;
    this.o.changed?.();
  }

  /** Follow a finger on the handle or the header, or on a list that is at its end that way, then settle. */
  private drag(): void {
    const { root } = this;
    let from: { x: number; y: number; h: number; list: HTMLElement | null } | undefined;
    let last = { y: 0, t: 0, v: 0 };
    const down = (x: number, y: number, t: number, target: EventTarget | null) => {
      if (BESIDE.matches) return;
      const s = this.o.scroller();
      from = { x, y, h: root.offsetHeight, list: s?.contains(target as Node) ? s : null };
      last = { y, t, v: 0 };
    };
    /** True once the panel has taken the gesture. */
    const move = (x: number, y: number, t: number): boolean => {
      if (!from) return false;
      const up = from.y - y;
      if (!this.dragging) {
        if (Math.hypot(up, x - from.x) < 6) return false;
        const sideways = Math.abs(x - from.x) > Math.abs(up);
        // The list itself scrolls once the panel is as tall as it goes, and down as far as its start.
        const lists = from.list && (up > 0 ? root.offsetHeight >= this.at.tall - 1 : from.list.scrollTop > 0);
        if (sideways || lists) {
          from = undefined;
          return false;
        }
        this.dragging = true;
        root.classList.add("dragging");
      }
      const h = Math.max(this.at.low - 24, Math.min(this.at.tall + 12, from.h + up));
      root.style.height = `${h}px`;
      last = { y, t, v: (last.y - y) / Math.max(1, t - last.t) };
      return true;
    };
    const end = () => {
      from = undefined;
      if (!this.dragging) return;
      this.level = settle(root.offsetHeight, last.v, this.at);
      this.dragging = false;
      root.classList.remove("dragging");
      this.fit();
      // The click that ends a drag is not a tap on what is under the finger.
      this.dragged = true;
      setTimeout(() => (this.dragged = false), 50);
    };
    root.addEventListener("click", (e) => {
      if (!this.dragged) return;
      e.stopPropagation();
      e.preventDefault();
    }, true);
    root.addEventListener("touchstart", (e) => {
      if (e.touches.length === 1) down(e.touches[0]!.clientX, e.touches[0]!.clientY, e.timeStamp, e.target);
    }, { passive: true });
    root.addEventListener("touchmove", (e) => {
      if (move(e.touches[0]!.clientX, e.touches[0]!.clientY, e.timeStamp) && e.cancelable) e.preventDefault();
    }, { passive: false });
    for (const name of ["touchend", "touchcancel"]) root.addEventListener(name, end);
    // A mouse drags the handle alone: elsewhere it selects and presses.
    this.grab.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      this.grab.setPointerCapture(e.pointerId);
      down(e.clientX, e.clientY, e.timeStamp, e.target);
    });
    this.grab.addEventListener("pointermove", (e) => {
      if (e.pointerType === "mouse") move(e.clientX, e.clientY, e.timeStamp);
    });
    for (const name of ["pointerup", "pointercancel"] as const) this.grab.addEventListener(name, (e) => {
      if (e.pointerType === "mouse") end();
    });
  }
}
