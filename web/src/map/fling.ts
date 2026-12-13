// Momentum after a one-finger drag: let go while moving and the map carries on and slows down, as a
// scrolled page does. Pure maths; view.ts feeds it pointer samples and applies the steps.

export interface Sample {
  x: number;
  y: number;
  /** Milliseconds. */
  t: number;
}

export const FLING = {
  /** Only the last stretch of the drag counts towards the release speed. */
  windowMs: 100,
  /** A finger that rested this long before lifting was placing the map, not throwing it. */
  restMs: 60,
  /** Slower than this at release (CSS px a second): no glide. */
  minSpeed: 160,
  maxSpeed: 4200,
  /** The speed falls to 1/e of itself in this long. */
  tauMs: 325,
  /** The glide ends below this speed. */
  stopSpeed: 24,
} as const;

/**
 * Drop samples too old to matter, in place. By age, not by count: a mouse can report thousands of
 * moves a second, and a short list of those would span too little time to read a speed from.
 */
export function trimSamples(samples: Sample[]): void {
  const newest = samples[samples.length - 1];
  if (!newest) return;
  let drop = 0;
  while (drop < samples.length - 1 && newest.t - samples[drop]!.t > 2 * FLING.windowMs) drop++;
  if (drop) samples.splice(0, drop);
}

/** The finger's velocity when it lifted at `now`, in px a second; zero if it had come to rest. */
export function releaseVelocity(samples: Sample[], now: number): { vx: number; vy: number } {
  const last = samples[samples.length - 1];
  if (!last || now - last.t > FLING.restMs) return { vx: 0, vy: 0 };
  const first = samples.find((s) => last.t - s.t <= FLING.windowMs)!;
  const dt = last.t - first.t;
  if (dt < 12) return { vx: 0, vy: 0 };
  let vx = ((last.x - first.x) / dt) * 1000;
  let vy = ((last.y - first.y) / dt) * 1000;
  const speed = Math.hypot(vx, vy);
  if (speed < FLING.minSpeed) return { vx: 0, vy: 0 };
  if (speed > FLING.maxSpeed) {
    vx *= FLING.maxSpeed / speed;
    vy *= FLING.maxSpeed / speed;
  }
  return { vx, vy };
}

/** A glide under way: where the camera was left by its last frame, and when. */
export interface Gliding {
  glide: Fling;
  /** Time of the last frame, or of the release, in ms. */
  last: number;
  ox: number;
  oy: number;
}

/**
 * One frame of a glide: move the camera on, and say whether the glide carries on. It ends once it
 * has slowed to a stop, when the map's edge holds the camera, or when something else has moved the
 * map since the last frame. A frame in the same instant as the release has no time to cover and
 * moves nothing: it is left for the next, since a camera that did not move would pass for the
 * map's edge.
 */
export function glideFrame(f: Gliding, cam: { ox: number; oy: number; panBy(dx: number, dy: number): void }, now: number): boolean {
  if (cam.ox !== f.ox || cam.oy !== f.oy) return false;
  if (now - f.last <= 0) return true;
  const step = f.glide.step(Math.min(50, now - f.last));
  if (!step) return false;
  cam.panBy(step.dx, step.dy);
  if (cam.ox === f.ox && cam.oy === f.oy) return false; // held by the edge
  f.last = now;
  f.ox = cam.ox;
  f.oy = cam.oy;
  return true;
}

/** A glide that starts at a velocity and decays exponentially. */
export class Fling {
  constructor(
    private vx: number,
    private vy: number,
  ) {}

  get speed(): number {
    return Math.hypot(this.vx, this.vy);
  }

  /** How far to move over the next dtMs, or null once it has all but stopped. */
  step(dtMs: number): { dx: number; dy: number } | null {
    if (this.speed < FLING.stopSpeed) return null;
    const k = Math.exp(-dtMs / FLING.tauMs);
    // The exact integral of the decaying speed over the step, so the distance covered does not depend on the frame rate.
    const travel = (FLING.tauMs / 1000) * (1 - k);
    const d = { dx: this.vx * travel, dy: this.vy * travel };
    this.vx *= k;
    this.vy *= k;
    return d;
  }
}
