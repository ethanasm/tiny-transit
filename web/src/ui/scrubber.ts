// The Market Street slider: a slim track down the right edge of the map. The thumb sits where along
// Market the camera is; dragging it, or tapping or dragging anywhere on the track, moves the camera
// along the street at the current zoom. Station labels appear while it is in use and jump there
// when tapped. The arrow keys move along the street too, from anywhere on the page.
import type { MapManifest, StaticData } from "@tms/shared";
import type { MapView } from "../map/view";
import {
  type Corridor,
  type Range,
  buildCorridor,
  cameraS,
  centreAtS,
  fitLabels,
  fractionOf,
  reachableRange,
  sAtFraction,
  stepStation,
  valueText,
  worthShowing,
} from "./market";

export interface ScrubberOptions {
  reducedMotion: boolean;
  /** Called when the slider or the keys move the map, as a hand drag does: stops following a vehicle. */
  onUse: () => void;
}

/** Space between the top bar and the track, clear of the "data is behind" note at top right. */
const GAP_TOP = 40;
const GAP_BOTTOM = 12;
/** The rail starts this far inside each end of the element, so the thumb fits at the ends. */
const PAD = 14;
/** Label centres closer than this would touch. */
const LABEL_GAP = 24;
/** How long labels stay up after the last touch or key, so one can be tapped. */
const LINGER_MS = 1600;
/** Held arrow keys glide at this many screen px a second, building up to the top speed. */
const GLIDE_START = 520;
const GLIDE_TOP = 1500;
const GLIDE_RAMP_MS = 600;
/** With reduced motion, each arrow press moves this share of the open screen at once. */
const REDUCED_STEP = 0.4;

const easeInOut = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Keys typed into a field, or meant for an open dialog, are not ours. */
function keysBelongElsewhere(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return true;
  const t = e.target instanceof Element ? e.target : null;
  if (t && (t.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])") || t.closest("[role='dialog']"))) return true;
  return document.querySelector(".picker-back") !== null;
}

export function marketScrubber(app: HTMLElement, view: MapView, staticData: StaticData, manifest: MapManifest, opts: ScrubberOptions): HTMLElement | null {
  const corridor = buildCorridor(staticData, manifest);
  if (!corridor) return null;
  return mount(app, view, corridor, opts);
}

function mount(app: HTMLElement, view: MapView, corridor: Corridor, opts: ScrubberOptions): HTMLElement {
  const cam = view.camera;
  const root = el("div", "scrub");
  root.hidden = true;
  const rail = el("div", "scrub-rail");
  const ticks = corridor.stations.map(() => el("span", "scrub-tick"));
  const labels = corridor.stations.map((st) => {
    const b = el("button", "scrub-label", st.name);
    b.type = "button";
    b.tabIndex = -1; // the slider's own keys reach every station
    b.setAttribute("aria-hidden", "true");
    b.dataset.station = st.id;
    b.addEventListener("click", () => {
      if (!range) return;
      wake();
      jumpTo(st.s, true);
    });
    return b;
  });
  const thumb = el("div", "scrub-thumb");
  thumb.tabIndex = 0;
  thumb.setAttribute("role", "slider");
  thumb.setAttribute("aria-label", "Position along Market Street");
  thumb.setAttribute("aria-orientation", "vertical");
  thumb.setAttribute("aria-valuemin", "0");
  thumb.setAttribute("aria-valuemax", "100");
  root.append(rail, ...ticks, ...labels, thumb);
  app.append(root);

  let range: Range | null = null;
  let shown = false;
  let height = 0;
  let layoutKey = "";
  let insetKey = "";
  let ariaKey = "";
  let lingerTimer = 0;
  let drag: { id: number; grab: number; top: number; len: number } | null = null;
  let anim: { from: number; to: number; t0: number; dur: number } | null = null;
  let glide: { dir: 1 | -1; t0: number; last: number; key: string } | null = null;
  /** Where the camera was left by our last move, to notice when something else moves it. */
  let lastSet: { ox: number; oy: number } | null = null;

  new ResizeObserver(() => {
    height = root.clientHeight;
  }).observe(root);

  const railLen = () => Math.max(1, height - 2 * PAD);
  const here = () => (range ? cameraS(corridor, cam, range) : 0);

  function moveTo(s: number): void {
    if (!range) return;
    centreAtS(corridor, cam, range, s);
    lastSet = { ox: cam.ox, oy: cam.oy };
  }

  function jumpTo(target: number, eased: boolean): void {
    if (!range) return;
    opts.onUse();
    glide = null;
    const from = here();
    if (!eased || opts.reducedMotion) {
      anim = null;
      moveTo(target);
      return;
    }
    const screenPx = Math.abs(target - from) * cam.scale;
    anim = { from, to: target, t0: performance.now(), dur: Math.min(650, 220 + screenPx * 0.12) };
    lastSet = null;
  }

  function wake(): void {
    root.classList.add("on");
    window.clearTimeout(lingerTimer);
  }
  function linger(): void {
    window.clearTimeout(lingerTimer);
    lingerTimer = window.setTimeout(() => {
      if (!drag && !glide) root.classList.remove("on");
    }, LINGER_MS);
  }

  // ---------- touch ----------
  root.addEventListener("pointerdown", (e) => {
    if (!range || (e.target instanceof Element && e.target.closest(".scrub-label"))) return;
    e.preventDefault();
    root.setPointerCapture(e.pointerId);
    anim = null;
    glide = null;
    opts.onUse();
    wake();
    const top = root.getBoundingClientRect().top + PAD;
    const len = railLen();
    const thumbY = top + fractionOf(range, here()) * len;
    // Grabbing the thumb keeps it where the finger took it; anywhere else on the track, it comes to the finger.
    const grab = Math.abs(e.clientY - thumbY) <= 24 ? e.clientY - thumbY : 0;
    drag = { id: e.pointerId, grab, top, len };
    moveTo(sAtFraction(range, (e.clientY - grab - top) / len));
  });
  root.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id || !range) return;
    moveTo(sAtFraction(range, (e.clientY - drag.grab - drag.top) / drag.len));
  });
  const release = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    linger();
  };
  root.addEventListener("pointerup", release);
  root.addEventListener("pointercancel", release);

  // ---------- the slider's own keys: station to station ----------
  thumb.addEventListener("keydown", (e) => {
    if (!range) return;
    const base = anim ? anim.to : here();
    let target: number;
    if (e.key === "ArrowUp" || e.key === "ArrowRight" || e.key === "PageUp") target = stepStation(corridor.stations, range, base, -1);
    else if (e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "PageDown") target = stepStation(corridor.stations, range, base, 1);
    else if (e.key === "Home") target = range.hi; // the minimum value: the bottom of the track
    else if (e.key === "End") target = range.lo;
    else return;
    e.preventDefault();
    e.stopPropagation();
    wake();
    linger();
    jumpTo(target, true);
  });
  thumb.addEventListener("focus", wake);
  thumb.addEventListener("blur", linger);

  // ---------- arrow keys anywhere on the page: glide along Market ----------
  document.addEventListener("keydown", (e) => {
    if (!range || range.hi - range.lo < 1 || keysBelongElsewhere(e)) return;
    const up = e.key === "ArrowUp";
    const down = e.key === "ArrowDown";
    const page = e.key === "PageUp" || e.key === "PageDown";
    if (!up && !down && !page) return;
    e.preventDefault();
    wake();
    if (page || e.shiftKey) {
      if (e.repeat && !page) return;
      const dir = e.key === "PageUp" || up ? -1 : 1;
      jumpTo(stepStation(corridor.stations, range, anim ? anim.to : here(), dir), true);
      linger();
      return;
    }
    const dir = up ? -1 : 1;
    if (opts.reducedMotion) {
      // No glide: each press (and each key repeat) moves a fixed step at once.
      const openH = cam.height - cam.insets.top - cam.insets.bottom;
      jumpTo(here() + (dir * openH * REDUCED_STEP) / cam.scale, false);
      linger();
      return;
    }
    if (e.repeat && glide?.dir === dir) return;
    opts.onUse();
    anim = null;
    const now = performance.now();
    glide = { dir, t0: now, last: now, key: e.key };
  });
  document.addEventListener("keyup", (e) => {
    if (glide && (e.key === glide.key || e.key === "Shift")) {
      glide = null;
      linger();
    }
  });
  window.addEventListener("blur", () => {
    glide = null;
    drag = null;
    linger();
  });

  // ---------- every frame: motion, then the thumb follows the camera ----------
  function step(now: number): void {
    if (!range) return;
    if (anim) {
      if (lastSet && (Math.abs(cam.ox - lastSet.ox) > 0.5 || Math.abs(cam.oy - lastSet.oy) > 0.5)) {
        anim = null; // the map was moved some other way: let go
      } else {
        const u = Math.min(1, (now - anim.t0) / anim.dur);
        moveTo(anim.from + (anim.to - anim.from) * easeInOut(u));
        if (u >= 1) anim = null;
      }
    }
    if (glide) {
      const dt = Math.min(50, now - glide.last);
      glide.last = now;
      const speed = GLIDE_START + (GLIDE_TOP - GLIDE_START) * Math.min(1, (now - glide.t0) / GLIDE_RAMP_MS);
      moveTo(here() + (glide.dir * speed * dt) / 1000 / cam.scale);
    }
  }

  function layout(r: Range): void {
    const len = railLen();
    const key = `${height}|${r.lo.toFixed(1)}|${r.hi.toFixed(1)}`;
    if (key === layoutKey) return;
    layoutKey = key;
    const ys = corridor.stations.map((st) => PAD + fractionOf(r, st.s) * len);
    ys.forEach((y, i) => {
      ticks[i]!.style.top = `${y}px`;
      labels[i]!.style.top = `${y}px`;
    });
    const fit = fitLabels(
      corridor.stations.map((st, i) => ({ id: st.id, y: ys[i]! })),
      LABEL_GAP,
    );
    corridor.stations.forEach((st, i) => {
      labels[i]!.hidden = !fit.has(st.id);
    });
  }

  view.onFrame(() => {
    const ik = `${cam.insets.top}|${cam.insets.bottom}`;
    if (ik !== insetKey) {
      insetKey = ik;
      root.style.top = `${cam.insets.top + GAP_TOP}px`;
      root.style.bottom = `${cam.insets.bottom + GAP_BOTTOM}px`;
    }
    range = reachableRange(corridor, cam);
    step(performance.now());
    const show = range !== null && range.hi - range.lo > 1 && worthShowing(corridor, cam, shown);
    if (show !== shown) {
      shown = show;
      root.hidden = !show;
      if (!show) drag = null;
    }
    if (!show || !range || !height) return;
    layout(range);
    const s = here();
    thumb.style.transform = `translateY(${PAD + fractionOf(range, s) * railLen()}px) translateY(-50%)`;
    // Screen readers hear where a move is going, not every station it passes on the way.
    const said = anim ? anim.to : s;
    const now = String(Math.round((1 - fractionOf(range, said)) * 100));
    const text = valueText(corridor.stations, said);
    if (`${now}|${text}` !== ariaKey) {
      ariaKey = `${now}|${text}`;
      thumb.setAttribute("aria-valuenow", now);
      thumb.setAttribute("aria-valuetext", text);
    }
  });

  return root;
}
