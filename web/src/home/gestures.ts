// How the home's map moves under a mouse, a trackpad and fingers. Scrolling moves it and a pinch zooms, as on today's map.
import { type Pt, wheelAction } from "../map/view";
import type { HomeCamera } from "./camera";

/**
 * How fast the map zooms on a computer: 1 is today's map, 0 a slow start. Halfway felt right.
 * Two fingers on a touch screen always keep what is under them.
 */
export const SPEED = 0.5;
const between = (slow: number, fast: number) => slow + (fast - slow) * SPEED;
/** What a pinch does, as a power of what today's map makes of it. */
const PINCH = between(0.2, 1);
/** What one press of a zoom button does. */
export const STEP = between(1.4, 1.6);

/** `vehicleAt` says which vehicle is at a point of the map, and `press` is told of one that was pressed. A press that moved the map is no press. `panned` is when it moved and didn't zoom. */
export function gestures(root: HTMLElement, camera: HomeCamera, moved: (panned: boolean) => void, vehicleAt: (p: Pt) => string | undefined, press: (id: string) => void): void {
  const fingers = new Map<number, Pt>();
  const local = (e: MouseEvent) => {
    const { left, top } = root.getBoundingClientRect();
    return { x: e.clientX - left, y: e.clientY - top };
  };
  const onControl = (e: Event) => !!(e.target as Element).closest(".h-controls, .h-scale");
  let dragged = false;
  /** Where nothing was pressed last. Twice there is closer: not every phone tells of a double tap. */
  let tapped = { x: 0, y: 0, at: -Infinity };
  root.addEventListener("wheel", (e) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? camera.height : 1;
    const action = wheelAction(e.deltaX * unit, e.deltaY * unit, e.ctrlKey || e.metaKey);
    if ("zoom" in action) camera.zoomBy(action.zoom ** PINCH, local(e));
    else camera.pan(action.dx, action.dy);
    moved(!("zoom" in action));
  }, { passive: false });

  root.addEventListener("pointerdown", (e) => {
    if (!fingers.size) dragged = false;
    if (e.button || onControl(e)) return;
    fingers.set(e.pointerId, local(e));
  });
  root.addEventListener("pointermove", (e) => {
    const before = fingers.get(e.pointerId), p = local(e);
    // Let go where the page couldn't see it.
    if (!e.buttons) return void fingers.delete(e.pointerId);
    if (!before || (!dragged && Math.hypot(p.x - before.x, p.y - before.y) < 4)) return;
    if (!dragged) root.setPointerCapture(e.pointerId);
    dragged = true;
    fingers.set(e.pointerId, p);
    const other = [...fingers].find(([id]) => id !== e.pointerId)?.[1];
    if (other) {
      const far = (q: Pt) => Math.max(1, Math.hypot(q.x - other.x, q.y - other.y));
      camera.zoomBy(far(p) / far(before), { x: (other.x + before.x) / 2, y: (other.y + before.y) / 2 });
      camera.pan((p.x - before.x) / 2, (p.y - before.y) / 2);
    } else camera.pan(p.x - before.x, p.y - before.y);
    moved(!other);
  });
  const lift = (e: PointerEvent) => fingers.delete(e.pointerId);
  addEventListener("pointerup", lift);
  addEventListener("pointercancel", lift);
  root.addEventListener("click", (e) => {
    if (!e.detail) return;
    if (dragged) {
      e.preventDefault();
      e.stopPropagation();
    } else if (!(e.target as Element).closest("button")) {
      const p = local(e), id = vehicleAt(p), twice = e.timeStamp - tapped.at < 350 && Math.hypot(p.x - tapped.x, p.y - tapped.y) < 30;
      tapped = { ...p, at: id || twice ? -Infinity : e.timeStamp };
      if (id) press(id);
      else if (twice) {
        camera.zoomBy(e.shiftKey || e.altKey ? 1 / STEP : STEP, p);
        moved(false);
      }
    }
  }, true);

  // Safari on a Mac sends these for a trackpad's pinch, and zooms the page where nobody takes them. On an iPhone the
  // two fingers above have done it already.
  let last = 1;
  root.addEventListener("gesturestart", (e) => {
    e.preventDefault();
    last = 1;
  });
  root.addEventListener("gesturechange", (e) => {
    e.preventDefault();
    const { scale } = e as MouseEvent & { scale: number };
    if (!(scale > 0)) return;
    if (!fingers.size) {
      camera.zoomBy((scale / last) ** PINCH, local(e as MouseEvent));
      moved(false);
    }
    last = scale;
  });
  root.addEventListener("gestureend", (e) => e.preventDefault());
}
