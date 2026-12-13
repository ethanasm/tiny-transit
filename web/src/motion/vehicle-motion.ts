// How one transit vehicle moves along its track between feed updates.
import type { Mode } from "@tms/shared";
import { stepped } from "./clock";
import type { Track } from "./track";

/** Speed caps in km/h. */
export const SPEED_CAP_KMH: Record<Mode, number> = { bus: 40, streetcar: 40, metro: 70, bart: 110, cablecar: 15 };
/** m/s². */
export const ACCELERATION = 1.0;
export const BRAKING = 1.2;
/** A new fix is eased into over this many seconds. */
export const EASE_SEC = 4;
/**
 * A correction larger than this, in metres, fades out and in instead of sliding, unless the
 * vehicle can work it off within ABSORB_SEC (see below).
 */
export const FADE_METRES = 150;
/**
 * A large correction that holding (when the vehicle is shown ahead) or catching up at the speed
 * cap (when it is shown behind) works off within this many seconds slides instead of fading.
 * Metro trains get a fix about every 90 s and cover 700 m or more in that time, so a fix 150 to
 * 600 m from where the train is shown is routine for them; fading each one made every train blink
 * at every fix.
 */
export const ABSORB_SEC = 60;
export const FADE_SEC = 0.4;
/** With no fix for this long a vehicle stops and is hidden. */
export const HIDE_AFTER_SEC = 600;
/** With reduced motion, positions change at most once per step of this many seconds. */
export const REDUCED_STEP_SEC = 3;
/** A stop this far behind the fix still holds the vehicle until its departure: it is standing at it. */
const AT_STOP_METRES = 15;

export interface PlanStop {
  /** Map px along the track. */
  s: number;
  arrive: number;
  depart: number;
}

export interface MotionState {
  /** Map px along the track. */
  s: number;
  /** Ground metres per second. */
  speed: number;
  /** 1, except while fading across a large correction. */
  alpha: number;
  /** No fix for HIDE_AFTER_SEC: do not draw it. */
  hidden: boolean;
}

/** Start and end at rest: speed up at ACCELERATION to vc, cruise, brake at BRAKING. */
interface Move {
  t0: number;
  t1: number;
  m0: number;
  m1: number;
  vc: number;
}

const K = 1 / (2 * ACCELERATION) + 1 / (2 * BRAKING); // distance covered speeding up and braking = K * v²

/**
 * The cruise speed and duration for `d` metres from rest to rest, arriving in `tau` seconds if that
 * can be done under the cap, else as fast as the cap allows (late).
 */
function profile(d: number, tau: number, vmax: number): { vc: number; dur: number } {
  if (tau > 0) {
    const disc = tau * tau - 4 * K * d;
    if (disc >= 0) {
      const vc = (tau - Math.sqrt(disc)) / (2 * K);
      if (vc <= vmax) return { vc, dur: tau };
    }
  }
  const vp = Math.min(vmax, Math.sqrt(d / K));
  return { vc: vp, dur: vp * (1 / ACCELERATION + 1 / BRAKING) + Math.max(0, d - K * vp * vp) / vp };
}

function moveAt(mv: Move, t: number): { m: number; v: number } {
  const d = mv.m1 - mv.m0;
  const dur = mv.t1 - mv.t0;
  const tau = t - mv.t0;
  const ta = mv.vc / ACCELERATION;
  const tb = mv.vc / BRAKING;
  if (tau < ta) return { m: mv.m0 + 0.5 * ACCELERATION * tau * tau, v: ACCELERATION * tau };
  if (tau < dur - tb) return { m: mv.m0 + 0.5 * ACCELERATION * ta * ta + mv.vc * (tau - ta), v: mv.vc };
  const left = Math.max(0, dur - tau);
  return { m: mv.m0 + d - 0.5 * BRAKING * left * left, v: BRAKING * left };
}

/**
 * Where the fix and the plan say the vehicle is at each moment, in ground metres: it leaves its
 * fix at the fix time, reaches each stop ahead at its predicted arrival (later if the speed cap
 * will not allow it), stands until departure, and stops at the last stop it has a time for.
 */
class Trajectory {
  readonly moves: Move[] = [];
  /** Stops ahead of the fix, which the vehicle may not pass before their departure. */
  readonly caps: { m: number; until: number }[] = [];

  constructor(
    private readonly fixM: number,
    fixTime: number,
    stops: { m: number; arrive: number; depart: number }[],
    vmax: number,
  ) {
    let m = fixM;
    let t = fixTime;
    for (const stop of stops) {
      if (stop.m <= m) {
        if (stop.m >= m - AT_STOP_METRES) t = Math.max(t, stop.depart); // standing at it
        continue;
      }
      const { vc, dur } = profile(stop.m - m, stop.arrive - t, vmax);
      this.moves.push({ t0: t, t1: t + dur, m0: m, m1: stop.m, vc });
      this.caps.push({ m: stop.m, until: Math.max(stop.arrive, stop.depart) });
      t = Math.max(t + dur + Math.max(0, stop.depart - stop.arrive), stop.depart); // late: still dwells
      m = stop.m;
    }
  }

  at(t: number): { m: number; v: number } {
    let m = this.fixM;
    for (const mv of this.moves) {
      if (t < mv.t0) return { m, v: 0 };
      if (t < mv.t1) return moveAt(mv, t);
      m = mv.m1;
    }
    return { m, v: 0 };
  }

  /**
   * The furthest the vehicle may be shown at time t: not past a stop before it is due to leave it.
   * The plan itself never does; this holds back an eased correction that would.
   */
  limit(t: number): number {
    let lim = Infinity;
    for (const c of this.caps) if (c.until > t && c.m < lim) lim = c.m;
    return lim;
  }
}

const smooth = (u: number) => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};

/**
 * One vehicle's displayed position along its track. Give it the latest fix and the trip's
 * predicted stops; ask it where to draw the vehicle at any moment. Times are unix seconds.
 *
 * A new fix or plan is eased in over EASE_SEC from where the vehicle is shown, a vehicle is never
 * shown moving backwards (it holds until the plan catches up), it never passes a stop before that
 * stop's predicted arrival, and a correction over FADE_METRES fades out and back in over FADE_SEC
 * instead of sliding. With reduced motion the position changes at most every REDUCED_STEP_SEC,
 * jumping straight to where it should be.
 */
export class VehicleMotion {
  private readonly vmax: number;
  private readonly easeSec: number;
  private readonly fadeSec: number;
  private fix: { s: number; t: number } | null = null;
  private plan: PlanStop[] = [];
  private dirty = false;
  /** A new fix arrived since the last rebuild (not only a new plan). */
  private newFix = false;
  private traj: Trajectory | null = null;
  private corr = { e: 0, start: 0 };
  private fade: { from: number; start: number } | null = null;
  /** The furthest the vehicle has been shown, in metres. */
  private high = -Infinity;
  /** Where and when it was last shown, in metres: the speed cap limits the next step from here. */
  private prev: { m: number; t: number } | null = null;
  private last: { at: number; state: MotionState } | null = null;
  /** Where to show the vehicle before its first fix is eased in, if not at the fix. */
  private start: number | null = null;

  constructor(
    readonly track: Track,
    readonly mode: Mode,
    private readonly opts: { reducedMotion?: boolean } = {},
  ) {
    this.vmax = SPEED_CAP_KMH[mode] / 3.6;
    this.easeSec = opts.reducedMotion ? 0 : EASE_SEC;
    this.fadeSec = opts.reducedMotion ? 0 : FADE_SEC;
  }

  /**
   * Show the vehicle at s (map px) when it first appears and run it up to its first fix from there,
   * at no more than its speed cap, instead of starting at the fix: a train coming out of a tunnel
   * mouth. Only before the first frame; later calls change nothing.
   */
  startFrom(s: number): void {
    if (!this.traj) this.start = s;
  }

  /** The trip's predicted stops, in travel order. The same plan again changes nothing. */
  setPlan(stops: PlanStop[]): void {
    const same = stops.length === this.plan.length && stops.every((x, i) => x.s === this.plan[i]!.s && x.arrive === this.plan[i]!.arrive && x.depart === this.plan[i]!.depart);
    if (same) return;
    this.plan = stops.map((x) => ({ ...x }));
    this.dirty = true;
  }

  /** The vehicle was at s when fixTime. The same fix again changes nothing. */
  setFix(s: number, fixTime: number): void {
    if (this.fix && this.fix.s === s && this.fix.t === fixTime) return;
    this.fix = { s, t: fixTime };
    this.dirty = true;
    this.newFix = true;
  }

  at(nowSec: number): MotionState {
    let now = nowSec;
    if (this.opts.reducedMotion) {
      now = stepped(nowSec, REDUCED_STEP_SEC);
      if (this.last && this.last.at === now) return this.last.state;
    }
    const state = this.compute(now);
    this.last = { at: now, state };
    return state;
  }

  private compute(now: number): MotionState {
    if (!this.fix) return { s: 0, speed: 0, alpha: 0, hidden: true };
    if (this.dirty || !this.traj) this.rebuild(now);
    return this.show(now);
  }

  /** Where the current plan and correction put the vehicle at `now`. */
  private show(now: number): MotionState {
    const traj = this.traj!;
    const hidden = now - this.fix!.t > HIDE_AFTER_SEC;

    if (this.fade && now < this.fade.start + this.fadeSec) {
      const u = (now - this.fade.start) / this.fadeSec;
      if (u < 0.5) return this.out(this.fade.from, 0, 1 - 2 * u, hidden);
      const { m, v } = traj.at(now);
      this.high = Math.max(this.high, m);
      this.prev = { m, t: now };
      return this.out(m, v, 2 * u - 1, hidden);
    }
    this.fade = null;

    const shown = (t: number) => {
      const w = this.easeSec > 0 ? 1 - smooth((t - this.corr.start) / this.easeSec) : 0;
      return Math.min(traj.at(t).m - this.corr.e * w, traj.limit(t));
    };
    let want = shown(now);
    // An eased correction must not outrun the mode's speed cap either: a big one takes longer
    // than EASE_SEC instead. Reduced motion jumps by design, so it is not limited.
    const p = this.prev;
    const capped = this.easeSec > 0 && p !== null && now >= p.t && want > p.m + this.vmax * (now - p.t);
    if (capped) want = p.m + this.vmax * (now - p.t);
    if (want < this.high) {
      this.prev = { m: this.high, t: now };
      return this.out(this.high, 0, 1, hidden); // holding: never backwards
    }
    this.high = want;
    this.prev = { m: want, t: now };
    if (capped) return this.out(want, this.vmax, 1, hidden);
    const easing = this.corr.e !== 0 && now < this.corr.start + this.easeSec;
    const h = 0.01;
    const speed = easing ? Math.max(0, (want - shown(now - h)) / h) : want < traj.at(now).m ? 0 : traj.at(now).v;
    return this.out(want, Math.min(speed, this.vmax), 1, hidden);
  }

  private rebuild(now: number): void {
    const fix = this.fix!;
    const before = this.traj ? this.show(now).s : this.start; // where it is shown under the old plan
    this.start = null;
    const metres = (s: number) => this.track.metresAt(s);
    this.traj = new Trajectory(
      metres(fix.s),
      fix.t,
      this.plan.map((x) => ({ m: metres(x.s), arrive: x.arrive, depart: x.depart })),
      this.vmax,
    );
    this.dirty = false;
    const newFix = this.newFix;
    this.newFix = false;
    const target = this.traj.at(now).m;
    this.corr = { e: 0, start: now };
    this.fade = null;
    if (before === null) {
      this.high = target;
      return;
    }
    const from = metres(before);
    const e = target - from;
    // A new plan with no new fix says nothing new about where the vehicle is, only when it gets to
    // its stops, so it never sends the vehicle back: it holds where it is shown instead. (Replayed
    // from the old fix, a stop dropping out of the predictions threw trains hundreds of metres back.)
    const fade = Math.abs(e) > FADE_METRES && (newFix || e > 0) && this.absorbSec(from, e, now) > ABSORB_SEC;
    if (fade) {
      this.high = -Infinity; // a fade may land behind: it is a jump, not a slide back
      if (this.fadeSec > 0) this.fade = { from, start: now };
    } else this.corr = { e, start: now };
  }

  /**
   * Seconds until a vehicle shown at `from` (metres) would be back on the new plan: holding, if the
   * plan is behind it (e < 0), or chasing at the speed cap, if the plan is ahead. Infinity past ABSORB_SEC.
   */
  private absorbSec(from: number, e: number, now: number): number {
    const traj = this.traj!;
    for (let t = 0; t <= ABSORB_SEC; t++) {
      const m = traj.at(now + t).m;
      if (e < 0 ? m >= from : from + this.vmax * t >= Math.min(m, traj.limit(now + t))) return t;
    }
    return Infinity;
  }

  private out(m: number, speed: number, alpha: number, hidden: boolean): MotionState {
    return { s: this.track.sAt(m), speed, alpha, hidden };
  }
}
