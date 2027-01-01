// The Market Street slider: a slim track down the right edge of the map. The thumb sits where along
// Market the camera is; dragging it, or tapping or dragging anywhere on the track, moves the camera
// along the street, zooming in near Castro if needed. Station labels appear while it is in use and jump there
// when tapped. The arrow keys move along the street too, from anywhere on the page.
//
// With Market on or near the middle of the screen, the slider and the arrows run the camera down
// the street itself. When the map has been panned well to one side (on a wide map: along the
// Embarcadero, or a few blocks off Market), dragging the slider and gliding with the arrows keep
// that offset and travel parallel to Market. Going to a station (a label, Page Up or Down, Shift
// and an arrow, the slider's own keys) always centres on it.
import type { MapManifest, StaticData } from "@tms/shared";
import type { MapView } from "../map/view";
import {
  type Corridor,
  type Range,
  buildCorridor,
  cameraLateral,
  cameraS,
  centreAtS,
  fitLabels,
  fractionOf,
  sliderRange,
  sliderScale,
  sAtFraction,
  stepStation,
  travelTo,
  valueText,
  worthShowing,
} from "./market";

export interface ScrubberOptions {
  /** Called when the slider or the keys move the map, as a hand drag does: stops following a vehicle. */
  onUse: () => void;
}

const GAP_BOTTOM = 48;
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
/** Market further than this share of the screen's width from the middle counts as panned aside. */
const ASIDE_SHARE = 0.4;

const easeInOut = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Keys typed into a field, or meant for an open dialog, are not ours. */
export function keysBelongElsewhere(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return true;
  const t = e.target instanceof Element ? e.target : null;
  if (t && (t.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])") || t.closest("[role='dialog'], dialog"))) return true;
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
  let sizeKey = "";
  let rangeKey = "";
  let ariaKey = "";
  let lingerTimer = 0;
  /** `aside`: the map was to one side of Market when this began, and stays there as it moves. */
  let drag: { id: number; grab: number; y: number; box: string; aside: boolean } | null = null;
  let anim: { from: number; to: number; lateral: number; t0: number; dur: number } | null = null;
  let glide: { dir: 1 | -1; t0: number; last: number; key: string; aside: boolean } | null = null;
  /** Where the camera was left by our last move, to notice when something else moves it. */
  let lastSet: { ox: number; oy: number; scale: number; s: number } | null = null;
  // Keep the track stable during a drag and give back any extra zoom on the way down.
  let baseScale = cam.scale;

  new ResizeObserver(() => {
    height = root.clientHeight;
  }).observe(root);

  const railLen = () => Math.max(1, height - 2 * PAD);
  const here = () => (range ? cameraS(corridor, cam, range) : 0);
  /** How far to the side of Market the view is, in map px; a hair off the street counts as on it. */
  const offStreet = () => {
    const l = range ? cameraLateral(corridor, cam, range) : 0;
    return Math.abs(l) * cam.scale < 1 ? 0 : l;
  };
  /** Whether the map has been panned well to one side of Market. */
  const aside = () => Math.abs(offStreet()) * cam.scale > ASIDE_SHARE * cam.width;

  function moveTo(s: number, lateral = 0): void {
    if (!range) return;
    s = Math.max(range.lo, Math.min(range.hi, s));
    const scale = sliderScale(corridor, cam, baseScale, s);
    if (scale !== cam.scale) cam.zoomAt(scale / cam.scale, 0, 0);
    centreAtS(corridor, cam, range, s, lateral);
    lastSet = { ox: cam.ox, oy: cam.oy, scale: cam.scale, s };
  }

  /** Along Market from where the view is, staying to whichever side of the street it is on. */
  function slideTo(s: number, keepAside: boolean): void {
    if (!range) return;
    // A sideways view can run out of art before it reaches Castro.
    if (!keepAside || (corridor.stations[0]?.id === "castro" &&
      (s <= range.lo || cam.scale !== baseScale || sliderScale(corridor, cam, baseScale, s) > baseScale))) {
      return moveTo(s);
    }
    travelTo(corridor, cam, range, s);
    lastSet = { ox: cam.ox, oy: cam.oy, scale: cam.scale, s };
  }

  /** Go to a point on Market itself, eased unless told otherwise: any sideways offset closes on the way. */
  function jumpTo(target: number, eased: boolean): void {
    if (!range) return;
    opts.onUse();
    glide = null;
    const from = here();
    if (!eased || view.reducedMotion) {
      anim = null;
      moveTo(target);
      return;
    }
    const lateral = offStreet();
    const screenPx = Math.hypot(target - from, lateral) * cam.scale;
    anim = { from, to: target, lateral, t0: performance.now(), dur: Math.min(650, 220 + screenPx * 0.12) };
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
    drag = { id: e.pointerId, grab, y: e.clientY, box: "", aside: aside() };
    followFinger();
  });
  root.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.y = e.clientY;
    followFinger();
  });
  /**
   * Bring the map to where the finger holds the thumb. The track is measured afresh each time: the
   * sheet below can change height in the middle of a drag (the place in view changes, and with it
   * the list), which moves and resizes the track under a finger that has not moved.
   */
  function followFinger(): void {
    if (!drag || !range) return;
    const top = root.getBoundingClientRect().top + PAD;
    const len = Math.max(1, root.clientHeight - 2 * PAD);
    drag.box = boxKey();
    slideTo(sAtFraction(range, (drag.y - drag.grab - top) / len), drag.aside);
  }
  const boxKey = () => `${insetKey}|${height}|${rangeKey}`;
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
    if (view.canvas.inert || !range || range.hi - range.lo < 1 || keysBelongElsewhere(e)) return;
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
    if (view.reducedMotion) {
      glide = null;
      // No glide: each press (and each key repeat) moves a fixed step at once.
      const openH = cam.height - cam.insets.top - cam.insets.bottom;
      opts.onUse();
      anim = null;
      slideTo(here() + (dir * openH * REDUCED_STEP) / cam.scale, aside());
      linger();
      return;
    }
    if (e.repeat && glide?.dir === dir) return;
    opts.onUse();
    anim = null;
    const now = performance.now();
    glide = { dir, t0: now, last: now, key: e.key, aside: aside() };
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
    // Stop free travel, but complete an explicit station selection.
    if (glide && view.reducedMotion) {
      glide = null;
      linger();
    }
    if (anim) {
      const u = view.reducedMotion ? 1 : Math.min(1, (now - anim.t0) / anim.dur);
      const k = easeInOut(u);
      moveTo(u >= 1 ? anim.to : anim.from + (anim.to - anim.from) * k, anim.lateral * (1 - k));
      if (u >= 1) anim = null;
    }
    if (drag && drag.box !== boxKey()) followFinger();
    if (glide) {
      const dt = Math.min(50, now - glide.last);
      glide.last = now;
      const speed = GLIDE_START + (GLIDE_TOP - GLIDE_START) * Math.min(1, (now - glide.t0) / GLIDE_RAMP_MS);
      slideTo(here() + (glide.dir * speed * dt) / 1000 / cam.scale, glide.aside);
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
      root.style.bottom = `calc(${cam.insets.bottom + GAP_BOTTOM}px + var(--zoom-room, 0px))`;
    }
    // A resize also changes camera offsets. Keep the slider's target and zoom
    // through layout changes, but release them on a manual pan or zoom.
    const size = `${cam.width}|${cam.height}`;
    if (lastSet && size === sizeKey && (cam.scale !== lastSet.scale || Math.abs(cam.ox - lastSet.ox) > 0.5 || Math.abs(cam.oy - lastSet.oy) > 0.5)) {
      lastSet = null;
      anim = null;
    }
    sizeKey = size;
    if (!lastSet) baseScale = cam.scale;
    const zoom = Math.max(cam.minScale, baseScale);
    const rk = `${zoom}|${size}|${ik}`;
    if (rk !== rangeKey) {
      rangeKey = rk;
      range = sliderRange(corridor, cam, zoom);
      // The departures sheet can change height as the station changes.
      if (range && lastSet && !drag && !anim && corridor.stations[0]?.id === "castro" && (lastSet.s === range.lo || lastSet.scale > baseScale)) {
        moveTo(lastSet.s);
      }
    }
    step(performance.now());
    const show = range !== null && range.hi - range.lo > 1 && worthShowing(range, cam, shown);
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
