// Zoom by steps on Market Street, from the buttons over the map and from the plus and minus keys: the
// wheel scrolls the map, so a mouse without a pinch needs another way to zoom.
import type { MapView } from "../map/view";
import { Camera } from "../map/view";
import { keysBelongElsewhere } from "./scrubber";

export interface ZoomOptions {
  reducedMotion: boolean;
  /** Called when a button or key zooms the map, as a pinch does. */
  onUse: () => void;
  /** Called on every frame with whether the map is at either end of its zoom. */
  limits: (atMax: boolean, atMin: boolean) => void;
}

/** One press zooms by this much. */
export const ZOOM_STEP = 1.6;
const EASE_MS = 180;

/** The scale a press leads to, held within the camera's limits. */
export function steppedScale(scale: number, dir: 1 | -1, min: number, max: number): number {
  return Math.min(max, Math.max(min, dir > 0 ? scale * ZOOM_STEP : scale / ZOOM_STEP));
}

/** Returns what a button does: one step in or out. */
export function stepZoom(view: MapView, opts: ZoomOptions): (dir: 1 | -1) => void {
  const cam = view.camera;
  let anim: { from: number; to: number; t0: number } | null = null;

  function press(dir: 1 | -1): void {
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
    opts.limits(cam.scale >= Camera.MAX_SCALE - 1e-9, cam.scale <= cam.minScale + 1e-9);
  });

  return press;
}
