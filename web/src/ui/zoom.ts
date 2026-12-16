// Zoom buttons for a mouse: the wheel scrolls the map, so a mouse without a pinch needs another way
// to zoom. Plus and minus keys do the same from anywhere on the page. Hidden on touch screens, where
// two fingers pinch.
import type { MapView } from "../map/view";
import { Camera } from "../map/view";
import { keysBelongElsewhere } from "./scrubber";

export interface ZoomOptions {
  reducedMotion: boolean;
  /** Called when a button or key zooms the map, as a pinch does. */
  onUse: () => void;
}

/** One press zooms by this much. */
export const ZOOM_STEP = 1.6;
const EASE_MS = 180;

/** The scale a press leads to, held within the camera's limits. */
export function steppedScale(scale: number, dir: 1 | -1, min: number, max: number): number {
  return Math.min(max, Math.max(min, dir > 0 ? scale * ZOOM_STEP : scale / ZOOM_STEP));
}

export function zoomControl(app: HTMLElement, view: MapView, opts: ZoomOptions): HTMLElement {
  const cam = view.camera;
  const root = document.createElement("div");
  root.className = "zoom";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "Zoom");
  const button = (label: string, text: string, dir: 1 | -1) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "zoom-btn";
    b.setAttribute("aria-label", label);
    b.textContent = text;
    b.addEventListener("click", () => press(dir));
    return b;
  };
  const plus = button("Zoom in", "+", 1);
  const minus = button("Zoom out", "−", -1);
  root.append(plus, minus);
  app.append(root);

  let anim: { from: number; to: number; t0: number } | null = null;

  function press(dir: 1 | -1): void {
    if ((dir > 0 ? plus : minus).getAttribute("aria-disabled") === "true") return;
    const to = steppedScale(anim ? anim.to : cam.scale, dir, cam.minScale, Camera.MAX_SCALE);
    if (Math.abs(to - cam.scale) < 1e-9) return;
    opts.onUse();
    const mid = cam.openMiddle();
    if (opts.reducedMotion) {
      anim = null;
      view.zoomAt(to / cam.scale, mid.x, mid.y);
      return;
    }
    anim = { from: cam.scale, to, t0: performance.now() };
  }

  document.addEventListener("keydown", (e) => {
    if (view.canvas.inert || keysBelongElsewhere(e)) return;
    const dir = e.key === "+" || e.key === "=" ? 1 : e.key === "-" || e.key === "_" ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    press(dir);
  });

  view.onFrame(() => {
    if (anim) {
      const u = Math.min(1, (performance.now() - anim.t0) / EASE_MS);
      const k = 1 - (1 - u) ** 3;
      const mid = cam.openMiddle();
      // Even steps in ratio, so the zoom feels the same speed all the way.
      view.zoomAt((anim.from * (anim.to / anim.from) ** k) / cam.scale, mid.x, mid.y);
      if (u >= 1) anim = null;
    }
    const atMax = cam.scale >= Camera.MAX_SCALE - 1e-9;
    const atMin = cam.scale <= cam.minScale + 1e-9;
    // aria-disabled, not disabled: a button that is switched off while it has focus would take
    // the keyboard with it in some browsers, the page's + and - and arrow keys included.
    if (plus.getAttribute("aria-disabled") !== String(atMax)) plus.setAttribute("aria-disabled", String(atMax));
    if (minus.getAttribute("aria-disabled") !== String(atMin)) minus.setAttribute("aria-disabled", String(atMin));
  });

  return root;
}
