// A horizontal strip of chips (recent places) that fades overflowing edges and offers left/right
// step buttons for fine pointers, while keeping native touch swipe untouched on phones.
import "./chip-strip.css";

const EDGE_EPSILON = 1;
/** Share of the visible track width scrolled per step button click. */
const STEP_RATIO = 0.65;
/** Snap straight to the start or end if less than this many px would remain after a step. */
const SNAP_TAIL = 64;
const SNAP_RATIO = 0.2;

export interface ChipStripOptions {
  className?: string;
  label: string;
  prevLabel?: string;
  nextLabel?: string;
}

export interface ChipStrip {
  root: HTMLElement;
  track: HTMLElement;
  update: (items: readonly HTMLElement[]) => void;
  sync: () => void;
  destroy: () => void;
}

/** Whether a chip is cut off at the left or right edge. `pad` is the track's padding at each end: chips that only
 *  push that empty padding out of view still show whole, so they need no cue. */
export function scrollEdges(scrollLeft: number, clientWidth: number, scrollWidth: number, pad = 0): { prev: boolean; next: boolean } {
  if (clientWidth <= 0) return { prev: false, next: false };
  return {
    prev: scrollLeft > pad + EDGE_EPSILON,
    next: scrollLeft + clientWidth < scrollWidth - pad - EDGE_EPSILON,
  };
}

/** Target scrollLeft for one step left (-1) or right (+1), snapping to the edge when close. */
export function nextScrollLeft(scrollLeft: number, clientWidth: number, scrollWidth: number, direction: -1 | 1): number {
  const max = Math.max(0, scrollWidth - clientWidth);
  if (max <= EDGE_EPSILON || clientWidth <= 0) return 0;
  const step = Math.max(1, Math.round(clientWidth * STEP_RATIO));
  const snap = Math.min(SNAP_TAIL, Math.round(clientWidth * SNAP_RATIO));
  const target = scrollLeft + direction * step;
  if (direction > 0) return max - target <= snap ? max : target;
  return target <= snap ? 0 : target;
}

function chevron(direction: -1 | 1): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", direction < 0 ? "M14.5 6l-6 6 6 6" : "M9.5 6l6 6-6 6");
  svg.append(path);
  return svg;
}

export function chipStrip(options: ChipStripOptions): ChipStrip {
  const root = document.createElement("div");
  root.className = options.className ? `chip-strip ${options.className}` : "chip-strip";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", options.label);
  root.hidden = true;

  const track = document.createElement("div");
  track.className = "chip-strip-track";

  let pendingTarget: number | null = null;
  let pendingDirection: -1 | 1 | 0 = 0;
  let pendingTimer = 0;
  const clearPending = () => {
    pendingTarget = null;
    pendingDirection = 0;
    clearTimeout(pendingTimer);
    pendingTimer = 0;
  };

  const makeStep = (direction: -1 | 1, label: string) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `chip-strip-step ${direction < 0 ? "prev" : "next"}`;
    b.setAttribute("aria-label", label);
    b.disabled = true;
    b.append(chevron(direction));
    b.addEventListener("click", () => {
      const base = pendingTarget !== null && pendingDirection === direction ? pendingTarget : track.scrollLeft;
      const left = nextScrollLeft(base, track.clientWidth, track.scrollWidth, direction);
      const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
      clearPending();
      if (!reduced) {
        pendingTarget = left;
        pendingDirection = direction;
        pendingTimer = window.setTimeout(clearPending, 600);
      }
      track.scrollTo({ left, behavior: reduced ? "auto" : "smooth" });
    });
    return b;
  };

  const prevBtn = makeStep(-1, options.prevLabel ?? `Scroll ${options.label.toLowerCase()} left`);
  const nextBtn = makeStep(1, options.nextLabel ?? `Scroll ${options.label.toLowerCase()} right`);
  root.append(track, prevBtn, nextBtn);

  let canPrev = false;
  let canNext = false;
  let destroyed = false;

  const disableButton = (btn: HTMLButtonElement, fallback: HTMLElement | null) => {
    const keepFocus = document.activeElement === btn && btn.matches(":focus-visible");
    btn.disabled = true;
    if (keepFocus) fallback?.focus({ preventScroll: true });
  };

  function sync(): void {
    if (destroyed) return;
    if (pendingTarget !== null && Math.abs(track.scrollLeft - pendingTarget) <= EDGE_EPSILON) clearPending();
    const pad = Number.parseFloat(getComputedStyle(track).paddingInlineEnd) || 0;
    const edges = root.hidden ? { prev: false, next: false } : scrollEdges(track.scrollLeft, track.clientWidth, track.scrollWidth, pad);
    if (edges.prev !== canPrev) {
      canPrev = edges.prev;
      root.toggleAttribute("data-can-prev", canPrev);
      if (canPrev) prevBtn.disabled = false;
      else disableButton(prevBtn, edges.next ? nextBtn : (track.firstElementChild as HTMLElement | null));
    }
    if (edges.next !== canNext) {
      canNext = edges.next;
      root.toggleAttribute("data-can-next", canNext);
      if (canNext) nextBtn.disabled = false;
      else disableButton(nextBtn, edges.prev ? prevBtn : (track.lastElementChild as HTMLElement | null));
    }
  }

  // Tabbing to a chip under the fade or a step button doesn't scroll it clear by itself.
  const reveal = (e: FocusEvent) => {
    if (e.target instanceof HTMLElement && e.target.matches(":focus-visible")) {
      clearPending();
      e.target.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };

  track.addEventListener("focusin", reveal);
  track.addEventListener("scroll", sync, { passive: true });
  track.addEventListener("scrollend", clearPending, { passive: true });
  track.addEventListener("wheel", clearPending, { passive: true });
  track.addEventListener("touchstart", clearPending, { passive: true });
  const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
  observer?.observe(track);
  void document.fonts?.ready.then(sync);

  return {
    root,
    track,
    update(items) {
      clearPending();
      track.replaceChildren(...items);
      track.scrollLeft = 0;
      root.hidden = items.length === 0;
      sync();
    },
    sync,
    destroy() {
      destroyed = true;
      clearPending();
      track.removeEventListener("focusin", reveal);
      track.removeEventListener("scroll", sync);
      track.removeEventListener("scrollend", clearPending);
      track.removeEventListener("wheel", clearPending);
      track.removeEventListener("touchstart", clearPending);
      observer?.disconnect();
    },
  };
}
