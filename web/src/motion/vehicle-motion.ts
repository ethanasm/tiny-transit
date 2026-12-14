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
/**
 * Catching up with a glide plan from behind, no faster than this times the plan's pace (later than
 * the plan, if that is too slow to get there in time). Any faster reads as a sprint: unlimited, the
 * Metro trains in the live recording ran at their speed cap for up to 38 s, and a train held at the
 * next stop or GLIDE_MAX_METRES sprinted from it to catch the plan beyond. At 1.5 the trains in the
 * live recording lag their fixes more (a mean of 554 m against 522 m) and stand as long.
 */
export const GLIDE_CATCH_UP = 2;
/**
 * Drawn ahead of its new plan, a vehicle is held where it is drawn for at most this many seconds,
 * about one fix interval, even if the plan never gets there: by then a vehicle still that far
 * behind where it is drawn has stopped, or is slower than it was drawn, and is brought back to its
 * plan (EASE_BACK_MPS).
 */
export const HOLD_AHEAD_SEC = 90;
/**
 * Held so (HOLD_AHEAD_SEC) up to this far ahead of its new plan, in metres: as far as a glide may
 * draw a vehicle past its fix (fleet.ts GLIDE_MAX_METRES). Further ahead, it fades unless holding
 * works the gap off within ABSORB_SEC.
 */
export const HOLD_AHEAD_METRES = 600;
/**
 * But only this far, in metres, where its trip's plan, not a guess, ran it on. A trip's predicted
 * departure often comes before the real one (a held train, a layover, a long dwell): its plan
 * draws a train standing at a station on past it, and held that far, it would be drawn up to
 * HOLD_AHEAD_METRES past the station for HOLD_AHEAD_SEC. 2088 on the side-columns map needs 190 m.
 * Further ahead, it fades unless holding works the gap off within ABSORB_SEC.
 */
export const HOLD_TRIP_METRES = 200;
/**
 * Brought back to its plan after a hold, a vehicle up to FADE_METRES ahead of it eases back no
 * faster than this, in m/s, eased in and out: slowly enough not to read as reversing. Further
 * ahead, it fades across.
 */
export const EASE_BACK_MPS = 1;
export const FADE_SEC = 0.4;
/** With no fix for this long a vehicle stops and is hidden. */
export const HIDE_AFTER_SEC = 600;
/** With reduced motion, positions change at most once per step of this many seconds. */
export const REDUCED_STEP_SEC = 3;
/** A stop this far behind the fix still holds the vehicle until its departure: it is standing at it. */
export const AT_STOP_METRES = 15;
/**
 * Two fixes at least this many seconds apart give a vehicle's pace (see `pace`). Closer than this,
 * GPS noise of a few metres is a large share of the distance between them. Muni's fixes come about
 * every 90 s, BART's estimated ones every 20 s.
 */
export const PACE_MIN_SEC = 5;
/** And at most this many seconds apart: over five minutes, the pace between them says little about now. */
export const PACE_MAX_SEC = 300;

export interface PlanStop {
  /** Map px along the track. */
  s: number;
  arrive: number;
  depart: number;
  /** The fastest it goes on its way to this stop, in m/s, where that is less than its mode's speed cap. */
  cruise?: number;
  /**
   * Not a stop the feed predicted: where the vehicle would be if it kept up its recent pace, for a
   * vehicle with no stops ahead (fleet.ts, glide()). A new fix behind where that put it never sends
   * it back: it holds there until its new plan catches up.
   */
  guess?: boolean;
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

/**
 * Start at v0 (0: at rest), change speed to vc (speeding up at ACCELERATION or slowing at BRAKING),
 * cruise, and brake at BRAKING to rest at the end.
 */
interface Move {
  t0: number;
  t1: number;
  m0: number;
  m1: number;
  vc: number;
  v0: number;
}

const K = 1 / (2 * ACCELERATION) + 1 / (2 * BRAKING); // distance covered speeding up and braking = K * v²

/**
 * The cruise speed and duration for `d` metres from rest to rest, arriving in `tau` seconds if that
 * can be done under the cap, else as fast as the cap allows (late).
 */
function profile(d: number, tau: number, vmax: number, v0 = 0): { vc: number; dur: number; v0: number } {
  if (v0 > 0) {
    const moving = profileFrom(d, tau, vmax, Math.min(v0, vmax));
    if (moving) return moving;
  }
  return { ...profileFromRest(d, tau, vmax), v0: 0 };
}

/** As profile(), from rest. */
function profileFromRest(d: number, tau: number, vmax: number): { vc: number; dur: number } {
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

/** The phases of a move from v0 through vc to rest: how long and how far the first and last take. */
function phases(v0: number, vc: number): { ta: number; da: number; tb: number; db: number } {
  const ta = vc >= v0 ? (vc - v0) / ACCELERATION : (v0 - vc) / BRAKING;
  return { ta, da: ((v0 + vc) / 2) * ta, tb: vc / BRAKING, db: (vc * vc) / (2 * BRAKING) };
}

/**
 * As profile(), already moving at v0: null when that can't be done with these rates (it would have
 * to brake harder than BRAKING to stop in time), so the caller starts from rest instead.
 */
function profileFrom(d: number, tau: number, vmax: number, v0: number): { vc: number; dur: number; v0: number } | null {
  const fits = (vc: number, dur: number) => {
    if (!(vc > 0) || vc > vmax + 1e-9) return false;
    const { ta, da, tb, db } = phases(v0, vc);
    return ta + tb <= dur + 1e-9 && da + db <= d + 1e-6;
  };
  if (tau > 0) {
    // Speeding up to vc >= v0: K vc² - (tau + v0 / A) vc + (d + v0² / 2A) = 0.
    const b = tau + v0 / ACCELERATION;
    const c = d + (v0 * v0) / (2 * ACCELERATION);
    const disc = b * b - 4 * K * c;
    if (disc >= 0) {
      const vc = (b - Math.sqrt(disc)) / (2 * K);
      if (vc >= v0 && fits(vc, tau)) return { vc, dur: tau, v0 };
    }
    // Slowing to vc < v0: d = v0² / 2B + vc (tau - v0 / B).
    if (tau > v0 / BRAKING) {
      const vc = (d - (v0 * v0) / (2 * BRAKING)) / (tau - v0 / BRAKING);
      if (vc < v0 && fits(vc, tau)) return { vc, dur: tau, v0 };
    }
  }
  // Late: as fast as the cap and the distance allow.
  const vp = Math.min(vmax, Math.sqrt((d + (v0 * v0) / (2 * ACCELERATION)) / K));
  if (vp < v0) return null;
  const { ta, da, tb, db } = phases(v0, vp);
  if (da + db > d) return null;
  return { vc: vp, dur: ta + tb + (d - da - db) / vp, v0 };
}

function moveAt(mv: Move, t: number): { m: number; v: number } {
  const d = mv.m1 - mv.m0;
  const dur = mv.t1 - mv.t0;
  const tau = t - mv.t0;
  const { ta, da, tb } = phases(mv.v0, mv.vc);
  const rate = mv.vc >= mv.v0 ? ACCELERATION : -BRAKING;
  if (tau < ta) return { m: mv.m0 + mv.v0 * tau + 0.5 * rate * tau * tau, v: mv.v0 + rate * tau };
  if (tau < dur - tb) return { m: mv.m0 + da + mv.vc * (tau - ta), v: mv.vc };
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

  /** Where it ends at rest, in ground metres: its last stop ahead, or its fix. */
  get end(): number {
    return this.moves.length > 0 ? this.moves[this.moves.length - 1]!.m1 : this.fixM;
  }

  constructor(
    private readonly fixM: number,
    fixTime: number,
    stops: { m: number; arrive: number; depart: number; cruise?: number }[],
    vmax: number,
    /** Its speed at the fix, if moving: the first move starts at it instead of from rest. */
    v0 = 0,
  ) {
    let m = fixM;
    let t = fixTime;
    for (const stop of stops) {
      // At or just past it: standing at it. So is a stop just ahead of the fix that it was due at
      // already (the fix projects a little short of it); moving to it would count its whole dwell
      // again from the fix time.
      const dueHere = t === fixTime && stop.arrive <= t && stop.m - m <= AT_STOP_METRES;
      if (stop.m <= m || dueHere) {
        if (stop.m >= m - AT_STOP_METRES) t = Math.max(t, stop.depart);
        continue;
      }
      const first = this.moves.length === 0 && t === fixTime;
      const { vc, dur, v0: from } = profile(stop.m - m, stop.arrive - t, Math.min(vmax, stop.cruise ?? vmax), first ? v0 : 0);
      this.moves.push({ t0: t, t1: t + dur, m0: m, m1: stop.m, vc, v0: from });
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

/**
 * How far a vehicle `room` metres short of where it must stop may go in the next `dt` seconds, so
 * that it can still stop there braking at BRAKING: the step d from which steps each B dt² shorter
 * (d, d - c, d - 2c, ..., with c = B dt²) add up to the room, d² / 2c + d / 2 = room. Frame after
 * frame at that rate it slows by BRAKING and no more, also in the frame where it first has to.
 */
function brakingStep(room: number, dt: number): number {
  if (room <= 0) return 0;
  const c = BRAKING * dt * dt;
  return Math.min(room, c * (Math.sqrt(0.25 + (2 * room) / c) - 0.5));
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
 * instead of sliding. It can be held short of a place, as behind a vehicle in front: it slows and
 * waits there, and never steps back if the place does. With reduced motion the position changes at most every REDUCED_STEP_SEC,
 * jumping straight to where it should be.
 */
export class VehicleMotion {
  private readonly vmax: number;
  private readonly easeSec: number;
  private readonly fadeSec: number;
  private fix: { s: number; t: number } | null = null;
  /** Its pace from its last two fixes (see `pace`). */
  private paced: { mps: number; sec: number } | null = null;
  /** Its trajectory was built from a plan with a guess stop in it. */
  private onGuess = false;
  /**
   * Held where it is drawn, ahead of its plan, since `since`: it waits there until its plan comes up
   * to it, for at most HOLD_AHEAD_SEC.
   */
  private ahead: { since: number } | null = null;
  /**
   * Whether it is in sight at s (map px) on its track, as the page draws it (Fleet: on the map art,
   * and short of a tube's fade). Unset, it is taken to be in sight everywhere.
   */
  seen: ((s: number) => boolean) | null = null;
  /** Easing back to its plan after a hold (EASE_BACK_MPS) until this time: not held, though going back. */
  private backUntil = -Infinity;
  /**
   * Running out from a glide (runOn): its trajectory starts from where it was drawn (map px), when,
   * at the speed it was going, instead of from its fix. A new fix or plan ends it.
   */
  private runFrom: { s: number; t: number; v: number } | null = null;
  private plan: PlanStop[] = [];
  private dirty = false;
  /** A new fix arrived since the last rebuild (not only a new plan). */
  private newFix = false;
  private traj: Trajectory | null = null;
  /** A correction of `e` metres eased in from `start`, over `sec` seconds if given, else over EASE_SEC. */
  private corr: { e: number; start: number; sec?: number } = { e: 0, start: 0 };
  private fade: { from: number; start: number } | null = null;
  /** The furthest the vehicle has been shown, in metres. */
  private high = -Infinity;
  /** Where and when it was last shown, in metres: the speed cap limits the next step from here. */
  private prev: { m: number; t: number } | null = null;
  private last: { at: number; limit: number; state: MotionState } | null = null;
  /** The furthest it may be shown this frame, in metres (see at()). */
  private limit = Infinity;
  /** Fading across a correction or a jump, or has jumped and not been shown since: it is on its way to its plan. */
  private landing = false;
  /**
   * How many times it has faded across a correction or jumped. Across one it is somewhere else, so
   * its order behind or ahead of other vehicles is decided afresh (spacing.ts).
   */
  jumps = 0;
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

  /**
   * Carry on past the plan to `to` (map px) at no more than `mps`, setting off at `now` or, if
   * later, when the plan's last stop lets it go: a vehicle the feed has stopped reporting, on its
   * way out. `to` may be past the end of the track, which carries on straight.
   */
  runOn(to: number, mps: number, now: number): void {
    if (this.glideStop() && this.last && !this.last.state.hidden) {
      // Gliding (Fleet glide()): it runs on from where it is drawn, as fast as it is going, not from
      // its guess stop. Its guess is not a stop, so it does not brake to one on its way out.
      const from = this.last.state.s;
      if (to <= from) return;
      this.setPlan([{ s: to, arrive: now, depart: now, cruise: mps }]);
      this.runFrom = { s: from, t: this.last.at, v: this.last.state.speed };
      return;
    }
    const last = this.plan[this.plan.length - 1];
    const from = Math.max(this.fix?.s ?? 0, last?.s ?? 0, this.last?.state.s ?? 0);
    if (to <= from) return;
    // Standing where it is until now: without this stop the run would be counted from the old fix.
    // At the plan's last stop it changes nothing, and the trajectory holds the train there until it is due out.
    this.setPlan([...this.plan, { s: from, arrive: now, depart: now }, { s: to, arrive: now, depart: now, cruise: mps }]);
  }

  /** Where it was last shown, in map px along the track, or null before its first frame. */
  get shownAt(): number | null {
    return this.last?.state.s ?? null;
  }

  /** Where it will be shown at its first frame, before any hold: where startFrom put it, or its fix (map px). */
  get startAt(): number {
    return this.start ?? this.fix?.s ?? 0;
  }

  /** Where its fix and plan have it at `now`, ignoring any easing, hold or fade: ground metres along the track. Null before its first frame. */
  plannedAt(now: number): number | null {
    return this.traj ? this.traj.at(now).m : null;
  }

  /**
   * As plannedAt(), but where a guess has it on (PlanStop.guess) it is at its fix: where the feed
   * last put it. A guess never lets it past another vehicle on its track (spacing.ts, settle()).
   */
  reportedAt(now: number): number | null {
    if (!this.traj) return null;
    return this.onGuess ? this.track.metresAt(this.fix!.s) : this.traj.at(now).m;
  }

  /** Fading across a correction or a jump, or jumped and not shown since: on its way to where its plan has it. */
  get isLanding(): boolean {
    return this.landing && this.traj !== null;
  }

  /**
   * Where it is for keeping vehicles apart, in ground metres: while landing, where its plan has it
   * at `now`, which is where it lands; else where it was last shown, or will be at its first frame.
   */
  placeFor(now: number): number {
    if (this.landing && this.traj) return this.traj.at(now).m;
    return this.track.metresAt(this.last?.state.s ?? this.startAt);
  }

  /**
   * Fade from where it is shown to where its plan has it now, as a correction too large to slide
   * does: a vehicle held behind one that is stuck goes past it this way, never through it.
   */
  jump(now: number): void {
    if (!this.traj || !this.last) return;
    this.corr = { e: 0, start: now };
    // A jump, not a slide: neither the hold nor the speed cap counts from where it was shown. A
    // frame that comes after the fade is over, with none during it, puts it where it lands.
    this.high = -Infinity;
    this.prev = null;
    this.fade = this.fadeSec > 0 ? { from: this.track.metresAt(this.last.state.s), start: now } : null;
    this.landing = true;
    this.jumps++;
  }

  /** When its plan lets it leave its last stop, or null with no stops. */
  get planEnd(): number | null {
    return this.plan[this.plan.length - 1]?.depart ?? null;
  }

  /** The trip's predicted stops, in travel order. The same plan again changes nothing. */
  setPlan(stops: PlanStop[]): void {
    const same = stops.length === this.plan.length && stops.every((x, i) => x.s === this.plan[i]!.s && x.arrive === this.plan[i]!.arrive && x.depart === this.plan[i]!.depart && x.cruise === this.plan[i]!.cruise && !!x.guess === !!this.plan[i]!.guess);
    if (same) return;
    this.plan = stops.map((x) => ({ ...x }));
    this.dirty = true;
    this.runFrom = null;
  }

  /**
   * The vehicle was at s when fixTime. The same fix again changes nothing. A new one gives its pace
   * from the one before (see `pace`).
   */
  setFix(s: number, fixTime: number): void {
    if (this.fix && this.fix.s === s && this.fix.t === fixTime) return;
    // Older than the one it has: it says nothing new, and would wipe its pace.
    if (this.fix && fixTime < this.fix.t) return;
    const old = this.fix;
    this.fix = { s, t: fixTime };
    this.runFrom = null;
    this.paced = null;
    const sec = old ? fixTime - old.t : 0;
    if (old && sec >= PACE_MIN_SEC && sec <= PACE_MAX_SEC) {
      const mps = (this.track.metresAt(s) - this.track.metresAt(old.s)) / sec;
      // Faster than its speed cap: not a run along the track but a jump (GPS error, or a fix put on
      // the wrong stretch). Run on at the cap from it, it would only overshoot further.
      if (mps <= this.vmax) this.paced = { mps: Math.max(0, mps), sec };
    }
    this.dirty = true;
    this.newFix = true;
  }

  /**
   * How fast it has been going along its track, in ground metres per second, from its last two
   * fixes, and the seconds between them. Null with only one fix on this motion, or two too close
   * together or too far apart in time (PACE_MIN_SEC, PACE_MAX_SEC), or so far apart in place that it
   * would have gone faster than its speed cap. 0 if it went back.
   *
   * Only the last two fixes count, with no smoothing over earlier ones. Fixes come about 90 s
   * apart, so the pace between two already takes in the stops and dwells in that time. Averaged
   * with the pace before, a train that has stopped would be run on at half its old pace, past
   * where it stands, and a new fix behind it holds it (it is never drawn going back).
   */
  get pace(): { mps: number; sec: number } | null {
    return this.paced ? { ...this.paced } : null;
  }

  /**
   * Where to draw it at `nowSec`. `limit`: the furthest along its track it may be shown, in ground
   * metres, as behind a vehicle in front. It slows to stay short of it, braking no harder than
   * BRAKING if it has the room; if the limit is already behind where it is shown, it holds where it is.
   */
  at(nowSec: number, limit = Infinity): MotionState {
    let now = nowSec;
    if (this.opts.reducedMotion) {
      now = stepped(nowSec, REDUCED_STEP_SEC);
      if (this.last && this.last.at === now && this.last.limit === limit) return this.last.state;
    }
    this.limit = limit;
    const state = this.compute(now);
    this.last = { at: now, limit, state };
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
      const at = traj.at(now);
      const m = Math.min(at.m, this.limit);
      this.high = Math.max(this.high, m);
      this.prev = { m, t: now };
      return this.out(m, m < at.m ? 0 : at.v, 2 * u - 1, hidden);
    }
    this.fade = null;
    this.landing = false;

    // (Not while a new fix or plan waits to be built in: that decides whether it is still held.)
    if (this.ahead && !this.dirty) {
      const ahead = this.ahead;
      if (traj.at(now).m >= this.high - 1e-6) {
        // Its plan has come up to where it is held. Following the plan from here, it would go from
        // standing to the plan's speed in a frame. On a glide plan it glides from here instead, from
        // rest, to the same stop at the same time: slower than the plan at first, it falls in just
        // behind it and meets it at the stop, and is never ahead of it.
        this.ahead = null;
        if (this.glideFrom(this.high, now, 0)) return this.show(now);
      } else if (now - ahead.since >= HOLD_AHEAD_SEC) {
        // Held as long as it may be: back to its plan, not drawn waiting where it is not. (Held so
        // even if its plan never gets there: a new fix may yet show it moving on from there.)
        this.ahead = null;
        this.comeBack(now);
        return this.show(now);
      }
    }

    // Easing back to its plan after a hold (comeBack), and its plan has come up to where it is
    // drawn: the ease is over, and it goes on with its plan from there.
    if (now < this.backUntil && this.prev !== null && traj.at(now).m >= this.prev.m - 1e-6) {
      this.backUntil = -Infinity;
      this.corr = { e: 0, start: now };
    }
    const corrSec = this.corr.sec ?? this.easeSec;
    const shown = (t: number) => {
      const w = this.easeSec > 0 ? 1 - smooth((t - this.corr.start) / corrSec) : 0;
      return Math.min(traj.at(t).m - this.corr.e * w, traj.limit(t));
    };
    const free = shown(now);
    // Held short of the limit: it waits there, and goes on when the limit moves on.
    let want = Math.min(free, this.limit);
    const p = this.prev;
    // And it slows down to it: no faster than it could still stop from by the limit, braking at
    // BRAKING, so it does not run up at speed and stop dead. (Pairs form far enough apart for a
    // vehicle at its speed cap to stop in time: spacing.ts.) Reduced motion jumps by design.
    if (this.easeSec > 0 && p !== null && now > p.t && this.limit < Infinity) want = Math.min(want, p.m + brakingStep(this.limit - p.m, now - p.t));
    const held = want < free;
    // An eased correction must not outrun the mode's speed cap either: a big one takes longer
    // than EASE_SEC instead. Nor may setting off again once a hold lifts. Reduced motion jumps by
    // design, so it is not limited.
    const capped = this.easeSec > 0 && p !== null && now >= p.t && want > p.m + this.vmax * (now - p.t);
    if (capped) want = p.m + this.vmax * (now - p.t);
    // Easing back, it never moves on while it is still ahead of its plan: the ease is a correction
    // on the plan, and a plan that sets off during it would carry it on with it.
    const still = now < this.backUntil && p !== null && want > p.m;
    if (still) want = p.m;
    if (want < this.high - 1e-6 && now >= this.backUntil) {
      this.prev = { m: this.high, t: now };
      return this.out(this.high, 0, 1, hidden); // holding: never backwards
    }
    this.high = want;
    this.prev = { m: want, t: now };
    if (still) return this.out(want, 0, 1, hidden);
    if (capped) return this.out(want, this.vmax, 1, hidden);
    // Held: as fast as it has just moved, which is as fast as what holds it.
    if (held) return this.out(want, p !== null && now > p.t ? Math.max(0, Math.min(this.vmax, (want - p.m) / (now - p.t))) : 0, 1, hidden);
    const easing = this.corr.e !== 0 && now < this.corr.start + corrSec;
    const h = 0.01;
    // Forward: just before the fix time the trajectory is at rest at the fix, which isn't its speed.
    const speed = easing ? Math.max(0, (shown(now + h) - want) / h) : want < traj.at(now).m ? 0 : traj.at(now).v;
    return this.out(want, Math.min(speed, this.vmax), 1, hidden);
  }

  private rebuild(now: number): void {
    const fix = this.fix!;
    const was = this.traj ? this.show(now) : null; // where and how fast it is shown under the old plan
    const before = was ? was.s : this.start;
    this.start = null;
    const metres = (s: number) => this.track.metresAt(s);
    const run = this.runFrom;
    this.traj = new Trajectory(
      metres(run ? run.s : fix.s),
      run ? run.t : fix.t,
      this.plan.map((x) => ({ m: metres(x.s), arrive: x.arrive, depart: x.depart, cruise: x.cruise })),
      this.vmax,
      // Moving when the fix came in: keep moving rather than restarting from rest at the fix. An
      // estimated BART train gets a new fix every 20 s; from rest each time, it surged and slowed.
      run ? run.v : was && !was.hidden ? was.speed : 0,
    );
    this.dirty = false;
    const newFix = this.newFix;
    this.newFix = false;
    const ranOnGuess = this.onGuess; // a guess, not its trip, put it where it is drawn
    this.onGuess = this.plan.some((x) => x.guess);
    const target = this.traj.at(now).m;
    // Fading, or easing back to its plan after a hold (comeBack), as the new plan comes: it goes on
    // doing so, to the new plan, rather than being held afresh where it is drawn.
    const fading = this.fade && now < this.fade.start + this.fadeSec ? this.fade : null;
    const backing = now < this.backUntil;
    this.corr = { e: 0, start: now };
    this.fade = null;
    this.backUntil = -Infinity;
    const ahead = this.ahead;
    this.ahead = null;
    if (before === null) {
      // Not shown yet: nothing to hold to. Its first frame puts it at its fix, or short of the limit.
      this.high = -Infinity;
      return;
    }
    if (fading) {
      // It lands where the new plan has it.
      this.fade = fading;
      this.high = -Infinity;
      this.prev = null;
      return;
    }
    const from = metres(before);
    const e = target - from;
    if (backing && e < 0) {
      this.comeBack(now);
      return;
    }
    // A glide plan (Fleet glide(): a guess stop and no real ones) that has it further on than it is
    // drawn: it glides from where it is drawn, now, from the speed it is drawn at, to the same stop
    // (glideFrom). No correction to ease, so no run at the speed cap to catch a plan that runs on,
    // and no fade. (Drawn further on than the plan has it, it is held, as below.)
    if (e > 0 && this.glideFrom(from, now, was && !was.hidden ? was.speed : 0)) return;
    // A new fix or plan that has it up to HOLD_AHEAD_METRES behind where it is drawn, where a guess
    // (PlanStop.guess) ran it on, or HOLD_TRIP_METRES where its trip's own stops did, never sends it
    // back at once: it holds where it is shown until its new plan, or a newer one, comes up to it, for at most
    // HOLD_AHEAD_SEC from when it was first held, however many fixes come. (Replayed from the old
    // fix, a stop dropping out of the predictions threw trains hundreds of metres back; faded back
    // at once, a train whose fix came at the end of a dwell was drawn going backwards.)
    // (Not one last drawn hidden for a stale fix: it is not drawn anywhere to be held.) Nor one drawn
    // out of sight that its new plan has in sight: held, it would stay unseen though the feed has it
    // on the map, and eased back it would come into sight going backwards. It fades in where its
    // plan has it at once, as a new vehicle does (Fleet).
    const intoSight = e < 0 && this.seen !== null && !this.seen(before) && this.seen(this.track.sAt(target));
    const holds = e < 0 && -e <= (ranOnGuess ? HOLD_AHEAD_METRES : HOLD_TRIP_METRES) && !this.last?.state.hidden && !intoSight;
    if (holds) this.ahead = { since: ahead?.since ?? now };
    const fade = intoSight || (Math.abs(e) > FADE_METRES && (newFix || e > 0) && !holds && this.absorbSec(from, e, now) > ABSORB_SEC);
    if (fade) {
      // A fade may land behind, or further on than the speed cap goes from where it was shown: it
      // is a jump, not a slide, even when no frame comes during it.
      this.high = -Infinity;
      this.prev = null;
      if (this.fadeSec > 0) this.fade = { from, start: now };
      this.landing = true;
      this.jumps++;
    } else this.corr = { e, start: now };
  }

  /** The guess stop of a glide plan (Fleet glide(): one guess stop and no real ones), or null. */
  private glideStop(): PlanStop | null {
    return this.plan.length === 1 && this.plan[0]!.guess ? this.plan[0]! : null;
  }

  /**
   * On a glide plan, a trajectory from `m` metres at `now`, moving at v0, to its guess stop when the
   * plan gets there (at the stop's time, or a little after it: the plan cruises at its pace all the
   * way and brakes on top): as fast as that takes, but no faster than GLIDE_CATCH_UP times the plan's pace
   * (nor slower than v0, nor faster than the speed cap). Further back than that gets it there in
   * time, it gets there later. More than ABSORB_SEC later, it goes as fast as getting there
   * ABSORB_SEC late takes, up to the speed cap. False, changing nothing, on any other plan, or if
   * even the speed cap gets it there more than ABSORB_SEC late: then it is a jump, and fades.
   */
  private glideFrom(m: number, now: number, v0: number): boolean {
    const g = this.glideStop();
    if (!g) return false;
    const to = this.track.metresAt(g.s);
    const arrives = (traj: Trajectory) => (traj.moves.length > 0 ? traj.moves[0]!.t1 : now);
    const due = Math.max(g.arrive, arrives(this.traj!));
    const most = Math.min(this.vmax, Math.max(v0, GLIDE_CATCH_UP * (g.cruise ?? this.vmax)));
    let traj = new Trajectory(m, now, [{ m: to, arrive: due, depart: Math.max(due, g.depart), cruise: most }], this.vmax, v0);
    if (arrives(traj) > due + ABSORB_SEC + 1e-6) {
      const late = due + ABSORB_SEC;
      traj = new Trajectory(m, now, [{ m: to, arrive: late, depart: Math.max(late, g.depart) }], this.vmax, v0);
      if (arrives(traj) > late + 1e-6) return false;
    }
    this.traj = traj;
    this.corr = { e: 0, start: now };
    return true;
  }

  /**
   * From where it is held, back to where its plan has it now: eased back no faster than
   * EASE_BACK_MPS if that is no more than FADE_METRES, else faded across. With reduced motion it
   * jumps there, as it does to any correction.
   */
  private comeBack(now: number): void {
    const gap = this.high - this.traj!.at(now).m;
    if (gap > FADE_METRES) {
      this.jump(now);
      return;
    }
    // Eased in and out (smooth), its speed peaks at 1.5 times the average.
    const sec = Math.max(this.easeSec, (1.5 * gap) / EASE_BACK_MPS);
    this.corr = { e: -gap, start: now, sec };
    // With reduced motion it jumps back (no ease), so nothing is going back to be let off the hold.
    if (this.easeSec > 0) this.backUntil = now + sec;
    this.high = -Infinity;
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
