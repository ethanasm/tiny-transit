// Port of web/src/motion/vehicle-motion.ts: how one transit vehicle moves along its track between
// feed updates.
import Foundation

/// A predicted stop as a place on a vehicle's track.
struct PlanStop: Sendable, Hashable {
  /// Map px along the track.
  var s: Double
  var arrive: Double
  var depart: Double
  /// The fastest it goes on its way to this stop, in m/s, where that is less than its mode's speed cap.
  var cruise: Double? = nil
  /// Not a stop the feed predicted: where the vehicle would be if it kept up its recent pace, for a
  /// vehicle with no stops ahead (Fleet, glide()). A new fix behind where that put it never sends
  /// it back: it holds there until its new plan catches up.
  var guess = false
}

struct MotionState: Sendable, Hashable {
  /// Map px along the track.
  var s: Double
  /// Ground metres per second.
  var speed: Double
  /// 1, except while fading across a large correction.
  var alpha: Double
  /// No fix for hideAfterSec: do not draw it.
  var hidden: Bool
}

/// Start at v0 (0: at rest), change speed to vc (speeding up at `acceleration` or slowing at
/// `braking`), cruise, and brake at `braking` to rest at the end.
private struct Move {
  var t0: Double
  var t1: Double
  var m0: Double
  var m1: Double
  var vc: Double
  var v0: Double
}

private let acceleration = VehicleMotion.acceleration
private let braking = VehicleMotion.braking
/// Distance covered speeding up and braking = rampK * v².
private let rampK = 1 / (2 * acceleration) + 1 / (2 * braking)

/// The cruise speed and duration for `d` metres from rest to rest, arriving in `tau` seconds if that
/// can be done under the cap, else as fast as the cap allows (late).
private func profile(_ d: Double, _ tau: Double, _ vmax: Double, _ v0: Double = 0) -> (vc: Double, dur: Double, v0: Double) {
  if v0 > 0, let moving = profileFrom(d, tau, vmax, min(v0, vmax)) { return moving }
  let rest = profileFromRest(d, tau, vmax)
  return (rest.vc, rest.dur, 0)
}

/// As profile(), from rest.
private func profileFromRest(_ d: Double, _ tau: Double, _ vmax: Double) -> (vc: Double, dur: Double) {
  if tau > 0 {
    let disc = tau * tau - 4 * rampK * d
    if disc >= 0 {
      let vc = (tau - disc.squareRoot()) / (2 * rampK)
      if vc <= vmax { return (vc, tau) }
    }
  }
  let vp = min(vmax, (d / rampK).squareRoot())
  return (vp, vp * (1 / acceleration + 1 / braking) + max(0, d - rampK * vp * vp) / vp)
}

/// The phases of a move from v0 through vc to rest: how long and how far the first and last take.
private func phases(_ v0: Double, _ vc: Double) -> (ta: Double, da: Double, tb: Double, db: Double) {
  let ta = vc >= v0 ? (vc - v0) / acceleration : (v0 - vc) / braking
  return (ta, ((v0 + vc) / 2) * ta, vc / braking, (vc * vc) / (2 * braking))
}

/// As profile(), already moving at v0: nil when that can't be done with these rates (it would have
/// to brake harder than `braking` to stop in time), so the caller starts from rest instead.
private func profileFrom(_ d: Double, _ tau: Double, _ vmax: Double, _ v0: Double) -> (vc: Double, dur: Double, v0: Double)? {
  func fits(_ vc: Double, _ dur: Double) -> Bool {
    if !(vc > 0) || vc > vmax + 1e-9 { return false }
    let (ta, da, tb, db) = phases(v0, vc)
    return ta + tb <= dur + 1e-9 && da + db <= d + 1e-6
  }
  if tau > 0 {
    // Speeding up to vc >= v0: K vc² - (tau + v0 / A) vc + (d + v0² / 2A) = 0.
    let b = tau + v0 / acceleration
    let c = d + (v0 * v0) / (2 * acceleration)
    let disc = b * b - 4 * rampK * c
    if disc >= 0 {
      let vc = (b - disc.squareRoot()) / (2 * rampK)
      if vc >= v0 && fits(vc, tau) { return (vc, tau, v0) }
    }
    // Slowing to vc < v0: d = v0² / 2B + vc (tau - v0 / B).
    if tau > v0 / braking {
      let vc = (d - (v0 * v0) / (2 * braking)) / (tau - v0 / braking)
      if vc < v0 && fits(vc, tau) { return (vc, tau, v0) }
    }
  }
  // Late: as fast as the cap and the distance allow.
  let vp = min(vmax, ((d + (v0 * v0) / (2 * acceleration)) / rampK).squareRoot())
  if vp < v0 { return nil }
  let (ta, da, tb, db) = phases(v0, vp)
  if da + db > d { return nil }
  return (vp, ta + tb + (d - da - db) / vp, v0)
}

private func moveAt(_ mv: Move, _ t: Double) -> (m: Double, v: Double) {
  let d = mv.m1 - mv.m0
  let dur = mv.t1 - mv.t0
  let tau = t - mv.t0
  let (ta, da, tb, _) = phases(mv.v0, mv.vc)
  let rate = mv.vc >= mv.v0 ? acceleration : -braking
  if tau < ta { return (mv.m0 + mv.v0 * tau + 0.5 * rate * tau * tau, mv.v0 + rate * tau) }
  if tau < dur - tb { return (mv.m0 + da + mv.vc * (tau - ta), mv.vc) }
  let left = max(0, dur - tau)
  return (mv.m0 + d - 0.5 * braking * left * left, braking * left)
}

/// A plan stop in ground metres along the track.
private struct TrajectoryStop {
  var m: Double
  var arrive: Double
  var depart: Double
  var cruise: Double?
}

/// Where the fix and the plan say the vehicle is at each moment, in ground metres: it leaves its
/// fix at the fix time, reaches each stop ahead at its predicted arrival (later if the speed cap
/// will not allow it), stands until departure, and stops at the last stop it has a time for.
private struct Trajectory {
  private(set) var moves: [Move] = []
  /// Where it ends at rest, in ground metres: its last stop ahead, or its fix.
  var end: Double { moves.last?.m1 ?? fixM }
  /// Stops ahead of the fix, which the vehicle may not pass before their departure.
  private(set) var caps: [(m: Double, until: Double)] = []
  private let fixM: Double

  /// `v0`: its speed at the fix, if moving: the first move starts at it instead of from rest.
  init(fixM: Double, fixTime: Double, stops: [TrajectoryStop], vmax: Double, v0: Double = 0) {
    self.fixM = fixM
    var m = fixM
    var t = fixTime
    for stop in stops {
      // At or just past it: standing at it. So is a stop just ahead of the fix that it was due at
      // already (the fix projects a little short of it); moving to it would count its whole dwell
      // again from the fix time.
      let dueHere = t == fixTime && stop.arrive <= t && stop.m - m <= VehicleMotion.atStopMetres
      if stop.m <= m || dueHere {
        if stop.m >= m - VehicleMotion.atStopMetres { t = max(t, stop.depart) }
        continue
      }
      let first = moves.isEmpty && t == fixTime
      let p = profile(stop.m - m, stop.arrive - t, min(vmax, stop.cruise ?? vmax), first ? v0 : 0)
      moves.append(Move(t0: t, t1: t + p.dur, m0: m, m1: stop.m, vc: p.vc, v0: p.v0))
      caps.append((stop.m, max(stop.arrive, stop.depart)))
      t = max(t + p.dur + max(0, stop.depart - stop.arrive), stop.depart)  // late: still dwells
      m = stop.m
    }
  }

  func at(_ t: Double) -> (m: Double, v: Double) {
    var m = fixM
    for mv in moves {
      if t < mv.t0 { return (m, 0) }
      if t < mv.t1 { return moveAt(mv, t) }
      m = mv.m1
    }
    return (m, 0)
  }

  /// The furthest the vehicle may be shown at time t: not past a stop before it is due to leave it.
  /// The plan itself never does; this holds back an eased correction that would.
  func limit(_ t: Double) -> Double {
    var lim = Double.infinity
    for c in caps where c.until > t && c.m < lim { lim = c.m }
    return lim
  }
}

/// 0 to 1 with no slope at either end: the shape of every fade and ease here.
/// How far a vehicle `room` metres short of where it must stop may go in the next `dt` seconds, so
/// that it can still stop there braking at `braking`: the step d from which steps each B dt² shorter
/// (d, d - c, d - 2c, ..., with c = B dt²) add up to the room, d² / 2c + d / 2 = room. Frame after
/// frame at that rate it slows by `braking` and no more, also in the frame where it first has to.
private func brakingStep(_ room: Double, _ dt: Double) -> Double {
  if room <= 0 { return 0 }
  let c = braking * dt * dt
  return min(room, c * ((0.25 + (2 * room) / c).squareRoot() - 0.5))
}

func smoothStep(_ u: Double) -> Double {
  let x = max(0, min(1, u))
  return x * x * (3 - 2 * x)
}

/// One vehicle's displayed position along its track. Give it the latest fix and the trip's
/// predicted stops; ask it where to draw the vehicle at any moment. Times are unix seconds.
///
/// A new fix or plan is eased in over easeSec from where the vehicle is shown, a vehicle is never
/// shown moving backwards (it holds until the plan catches up), it never passes a stop before that
/// stop's predicted arrival, and a correction over fadeMetres fades out and back in over fadeSec
/// instead of sliding. It can be held short of a place, as behind a vehicle in front: it slows and
/// waits there, and never steps back if the place does. With reduced motion the position changes at
/// most every reducedStepSec, jumping straight to where it should be.
final class VehicleMotion {
  /// Speed caps in km/h.
  static func speedCapKmh(_ mode: Mode) -> Double {
    switch mode {
    case .bus: 40
    case .streetcar: 40
    case .metro: 70
    case .bart: 110
    case .cablecar: 15
    }
  }
  /// m/s².
  static let acceleration = 1.0
  static let braking = 1.2
  /// A new fix is eased into over this many seconds.
  static let easeSec = 4.0
  /// A correction larger than this, in metres, fades out and in instead of sliding, unless the
  /// vehicle can work it off within absorbSec (see below).
  static let fadeMetres = 150.0
  /// A large correction that holding (when the vehicle is shown ahead) or catching up at the speed
  /// cap (when it is shown behind) works off within this many seconds slides instead of fading.
  /// Metro trains get a fix about every 90 s and cover 700 m or more in that time, so a fix 150 to
  /// 600 m from where the train is shown is routine for them.
  static let absorbSec = 60
  /// Catching up with a glide plan from behind, no faster than this times the plan's pace (later than
  /// the plan, if that is too slow to get there in time). See GLIDE_CATCH_UP in
  /// web/src/motion/vehicle-motion.ts for why.
  static let glideCatchUp = 2.0
  /// Drawn ahead of its new plan, a vehicle is held where it is drawn for at most this many seconds,
  /// about one fix interval, even if the plan never gets there: by then a vehicle still that far
  /// behind where it is drawn has stopped, or is slower than it was drawn, and is brought back to its
  /// plan (easeBackMps).
  static let holdAheadSec = 90.0
  /// Held so (holdAheadSec) up to this far ahead of its new plan, in metres: as far as a glide may
  /// draw a vehicle past its fix (Fleet.glideMaxMetres). Further ahead, it fades unless holding
  /// works the gap off within absorbSec.
  static let holdAheadMetres = 600.0
  /// But only this far, in metres, where its trip's plan, not a guess, ran it on. A trip's predicted
  /// departure often comes before the real one (a held train, a layover, a long dwell): its plan
  /// draws a train standing at a station on past it, and held that far, it would be drawn up to
  /// holdAheadMetres past the station for holdAheadSec. 2088 on the side-columns map needs 190 m.
  /// Further ahead, it fades unless holding works the gap off within absorbSec.
  static let holdTripMetres = 200.0
  /// Brought back to its plan after a hold, a vehicle up to fadeMetres ahead of it eases back no
  /// faster than this, in m/s, eased in and out: slowly enough not to read as reversing. Further
  /// ahead, it fades across.
  static let easeBackMps = 1.0
  static let fadeSec = 0.4
  /// With no fix for this long a vehicle stops and is hidden.
  static let hideAfterSec = 600.0
  /// With reduced motion, positions change at most once per step of this many seconds.
  static let reducedStepSec = 3.0
  /// A stop this far behind the fix still holds the vehicle until its departure: it is standing at it.
  static let atStopMetres = 15.0
  /// Two fixes at least this many seconds apart give a vehicle's pace (see `pace`). Closer than this,
  /// GPS noise of a few metres is a large share of the distance between them. Muni's fixes come about
  /// every 90 s, BART's estimated ones every 20 s.
  static let paceMinSec = 5.0
  /// And at most this many seconds apart: over five minutes, the pace between them says little about now.
  static let paceMaxSec = 300.0

  let track: Track
  let mode: Mode
  private let reducedMotion: Bool
  private let vmax: Double
  private let easeSec: Double
  private let fadeSec: Double
  private var fix: (s: Double, t: Double)?
  /// Its pace from its last two fixes (see `pace`).
  private var paced: (mps: Double, sec: Double)?
  /// Its trajectory was built from a plan with a guess stop in it.
  private var onGuess = false
  /// Held where it is drawn, ahead of its plan, since this time: it waits there until its plan comes
  /// up to it, for at most holdAheadSec.
  private var aheadSince: Double?
  /// Whether it is in sight at s (map px) on its track, as the page draws it (Fleet: on the map art,
  /// and short of a tube's fade). Unset, it is taken to be in sight everywhere.
  var seen: ((Double) -> Bool)?
  /// Easing back to its plan after a hold (easeBackMps) until this time: not held, though going back.
  private var backUntil = -Double.infinity
  /// Running out from a glide (runOn): its trajectory starts from where it was drawn (map px), when,
  /// at the speed it was going, instead of from its fix. A new fix or plan ends it.
  private var runFrom: (s: Double, t: Double, v: Double)?
  private var plan: [PlanStop] = []
  private var dirty = false
  /// A new fix arrived since the last rebuild (not only a new plan).
  private var newFix = false
  private var traj: Trajectory?
  /// A correction of `e` metres eased in from `start`, over `sec` seconds if given, else over easeSec.
  private var corr: (e: Double, start: Double, sec: Double?) = (0, 0, nil)
  private var fade: (from: Double, start: Double)?
  /// The furthest the vehicle has been shown, in metres.
  private var high = -Double.infinity
  /// Where and when it was last shown, in metres: the speed cap limits the next step from here.
  private var prev: (m: Double, t: Double)?
  private var last: (at: Double, limit: Double, state: MotionState)?
  /// The furthest it may be shown this frame, in metres (see at()).
  private var limit = Double.infinity
  /// Fading across a correction or a jump, or has jumped and not been shown since: it is on its way to its plan.
  private var landing = false
  /// How many times it has faded across a correction or jumped. Across one it is somewhere else, so
  /// its order behind or ahead of other vehicles is decided afresh (Spacing).
  private(set) var jumps = 0
  /// Where to show the vehicle before its first fix is eased in, if not at the fix.
  private var start: Double?

  init(_ track: Track, _ mode: Mode, reducedMotion: Bool = false) {
    self.track = track
    self.mode = mode
    self.reducedMotion = reducedMotion
    vmax = VehicleMotion.speedCapKmh(mode) / 3.6
    easeSec = reducedMotion ? 0 : VehicleMotion.easeSec
    fadeSec = reducedMotion ? 0 : VehicleMotion.fadeSec
  }

  /// Show the vehicle at s (map px) when it first appears and run it up to its first fix from there,
  /// at no more than its speed cap, instead of starting at the fix: a train coming out of a tunnel
  /// mouth. Only before the first frame; later calls change nothing.
  func startFrom(_ s: Double) {
    if traj == nil { start = s }
  }

  /// Carry on past the plan to `to` (map px) at no more than `mps`, setting off at `now` or, if
  /// later, when the plan's last stop lets it go: a vehicle the feed has stopped reporting, on its
  /// way out. `to` may be past the end of the track, which carries on straight.
  func runOn(to: Double, mps: Double, now: Double) {
    if glideStop != nil, let last, !last.state.hidden {
      // Gliding (Fleet glide()): it runs on from where it is drawn, as fast as it is going, not from
      // its guess stop. Its guess is not a stop, so it does not brake to one on its way out.
      let from = last.state.s
      if to <= from { return }
      setPlan([PlanStop(s: to, arrive: now, depart: now, cruise: mps)])
      runFrom = (from, last.at, last.state.speed)
      return
    }
    let from = max(fix?.s ?? 0, plan.last?.s ?? 0, last?.state.s ?? 0)
    if to <= from { return }
    // Standing where it is until now: without this stop the run would be counted from the old fix.
    // At the plan's last stop it changes nothing, and the trajectory holds the train there until it is due out.
    setPlan(plan + [PlanStop(s: from, arrive: now, depart: now), PlanStop(s: to, arrive: now, depart: now, cruise: mps)])
  }

  /// Where it was last shown, in map px along the track, or nil before its first frame.
  var shownAt: Double? { last?.state.s }

  /// Where it will be shown at its first frame, before any hold: where startFrom put it, or its fix (map px).
  var startAt: Double { start ?? fix?.s ?? 0 }

  /// Where its fix and plan have it at `now`, ignoring any easing, hold or fade: ground metres along
  /// the track. Nil before its first frame.
  func plannedAt(_ now: Double) -> Double? {
    traj?.at(now).m
  }

  /// As plannedAt(), but where a guess has it on (PlanStop.guess) it is at its fix: where the feed
  /// last put it. A guess never lets it past another vehicle on its track (Spacing, settle()).
  func reportedAt(_ now: Double) -> Double? {
    guard let traj else { return nil }
    return onGuess ? track.metresAt(fix!.s) : traj.at(now).m
  }

  /// Fading across a correction or a jump, or jumped and not shown since: on its way to where its plan has it.
  var isLanding: Bool { landing && traj != nil }

  /// Where it is for keeping vehicles apart, in ground metres: while landing, where its plan has it
  /// at `now`, which is where it lands; else where it was last shown, or will be at its first frame.
  func placeFor(_ now: Double) -> Double {
    if landing, let traj { return traj.at(now).m }
    return track.metresAt(last?.state.s ?? startAt)
  }

  /// Fade from where it is shown to where its plan has it now, as a correction too large to slide
  /// does: a vehicle held behind one that is stuck goes past it this way, never through it.
  func jump(_ now: Double) {
    guard traj != nil, let last else { return }
    corr = (0, now, nil)
    // A jump, not a slide: neither the hold nor the speed cap counts from where it was shown. A
    // frame that comes after the fade is over, with none during it, puts it where it lands.
    high = -Double.infinity
    prev = nil
    fade = fadeSec > 0 ? (track.metresAt(last.state.s), now) : nil
    landing = true
    jumps += 1
  }

  /// When its plan lets it leave its last stop, or nil with no stops.
  var planEnd: Double? { plan.last?.depart }

  /// The trip's predicted stops, in travel order. The same plan again changes nothing.
  func setPlan(_ stops: [PlanStop]) {
    if stops == plan { return }
    plan = stops
    dirty = true
    runFrom = nil
  }

  /// The vehicle was at s when fixTime. The same fix again changes nothing. A new one gives its pace
  /// from the one before (see `pace`).
  func setFix(_ s: Double, _ fixTime: Double) {
    if let fix, fix.s == s, fix.t == fixTime { return }
    // Older than the one it has: it says nothing new, and would wipe its pace.
    if let fix, fixTime < fix.t { return }
    let old = fix
    fix = (s, fixTime)
    runFrom = nil
    paced = nil
    if let old {
      let sec = fixTime - old.t
      if sec >= VehicleMotion.paceMinSec && sec <= VehicleMotion.paceMaxSec {
        let mps = (track.metresAt(s) - track.metresAt(old.s)) / sec
        // Faster than its speed cap: not a run along the track but a jump (GPS error, or a fix put on
        // the wrong stretch). Run on at the cap from it, it would only overshoot further.
        if mps <= vmax { paced = (max(0, mps), sec) }
      }
    }
    dirty = true
    newFix = true
  }

  /// How fast it has been going along its track, in ground metres per second, from its last two
  /// fixes, and the seconds between them. Nil with only one fix on this motion, or two too close
  /// together or too far apart in time (paceMinSec, paceMaxSec), or so far apart in place that it
  /// would have gone faster than its speed cap. 0 if it went back.
  ///
  /// Only the last two fixes count, with no smoothing over earlier ones. Fixes come about 90 s
  /// apart, so the pace between two already takes in the stops and dwells in that time. Averaged
  /// with the pace before, a train that has stopped would be run on at half its old pace, past
  /// where it stands, and a new fix behind it holds it (it is never drawn going back).
  var pace: (mps: Double, sec: Double)? { paced }

  /// Where to draw it at `nowSec`. `limit`: the furthest along its track it may be shown, in ground
  /// metres, as behind a vehicle in front. It slows to stay short of it, braking no harder than
  /// `braking` if it has the room; if the limit is already behind where it is shown, it holds where it is.
  func at(_ nowSec: Double, limit: Double = .infinity) -> MotionState {
    var now = nowSec
    if reducedMotion {
      now = stepped(nowSec, VehicleMotion.reducedStepSec)
      if let last, last.at == now, last.limit == limit { return last.state }
    }
    self.limit = limit
    let state = compute(now)
    last = (now, limit, state)
    return state
  }

  private func compute(_ now: Double) -> MotionState {
    if fix == nil { return MotionState(s: 0, speed: 0, alpha: 0, hidden: true) }
    if dirty || traj == nil { rebuild(now) }
    return show(now)
  }

  /// Where the current plan and correction put the vehicle at `now`.
  private func show(_ now: Double) -> MotionState {
    let traj = self.traj!
    let hidden = now - fix!.t > VehicleMotion.hideAfterSec

    if let fade, now < fade.start + fadeSec {
      let u = (now - fade.start) / fadeSec
      if u < 0.5 { return out(fade.from, 0, 1 - 2 * u, hidden) }
      let at = traj.at(now)
      let m = min(at.m, limit)
      high = max(high, m)
      prev = (m, now)
      return out(m, m < at.m ? 0 : at.v, 2 * u - 1, hidden)
    }
    fade = nil
    landing = false

    // (Not while a new fix or plan waits to be built in: that decides whether it is still held.)
    if let since = aheadSince, !dirty {
      if traj.at(now).m >= high - 1e-6 {
        // Its plan has come up to where it is held. Following the plan from here, it would go from
        // standing to the plan's speed in a frame. On a glide plan it glides from here instead, from
        // rest, to the same stop at the same time: slower than the plan at first, it falls in just
        // behind it and meets it at the stop, and is never ahead of it.
        aheadSince = nil
        if glideFrom(high, now, 0) { return show(now) }
      } else if now - since >= VehicleMotion.holdAheadSec {
        // Held as long as it may be: back to its plan, not drawn waiting where it is not. (Held so
        // even if its plan never gets there: a new fix may yet show it moving on from there.)
        aheadSince = nil
        comeBack(now)
        return show(now)
      }
    }

    // Easing back to its plan after a hold (comeBack), and its plan has come up to where it is
    // drawn: the ease is over, and it goes on with its plan from there.
    if now < backUntil, let p = prev, traj.at(now).m >= p.m - 1e-6 {
      backUntil = -Double.infinity
      self.corr = (0, now, nil)
    }
    let corr = self.corr
    let easeSec = self.easeSec
    let corrSec = corr.sec ?? easeSec
    func shown(_ t: Double) -> Double {
      let w = easeSec > 0 ? 1 - smoothStep((t - corr.start) / corrSec) : 0
      return min(traj.at(t).m - corr.e * w, traj.limit(t))
    }
    let free = shown(now)
    // Held short of the limit: it waits there, and goes on when the limit moves on.
    var want = min(free, limit)
    let p = prev
    // And it slows down to it: no faster than it could still stop from by the limit, braking at
    // `braking`, so it does not run up at speed and stop dead. (Pairs form far enough apart for a
    // vehicle at its speed cap to stop in time: Spacing.) Reduced motion jumps by design.
    if easeSec > 0, let p, now > p.t, limit < .infinity { want = min(want, p.m + brakingStep(limit - p.m, now - p.t)) }
    let held = want < free
    // An eased correction must not outrun the mode's speed cap either: a big one takes longer
    // than easeSec instead. Nor may setting off again once a hold lifts. Reduced motion jumps by
    // design, so it is not limited.
    var capped = false
    if easeSec > 0, let p, now >= p.t, want > p.m + vmax * (now - p.t) {
      capped = true
      want = p.m + vmax * (now - p.t)
    }
    // Easing back, it never moves on while it is still ahead of its plan: the ease is a correction
    // on the plan, and a plan that sets off during it would carry it on with it.
    var still = false
    if now < backUntil, let p, want > p.m {
      still = true
      want = p.m
    }
    if want < high - 1e-6 && now >= backUntil {
      prev = (high, now)
      return out(high, 0, 1, hidden)  // holding: never backwards
    }
    high = want
    prev = (want, now)
    if still { return out(want, 0, 1, hidden) }
    if capped { return out(want, vmax, 1, hidden) }
    // Held: as fast as it has just moved, which is as fast as what holds it.
    if held {
      guard let p, now > p.t else { return out(want, 0, 1, hidden) }
      return out(want, max(0, min(vmax, (want - p.m) / (now - p.t))), 1, hidden)
    }
    let easing = corr.e != 0 && now < corr.start + corrSec
    let h = 0.01
    // Forward: just before the fix time the trajectory is at rest at the fix, which isn't its speed.
    let speed = easing ? max(0, (shown(now + h) - want) / h) : want < traj.at(now).m ? 0 : traj.at(now).v
    return out(want, min(speed, vmax), 1, hidden)
  }

  private func rebuild(_ now: Double) {
    let fix = self.fix!
    let was = traj != nil ? show(now) : nil  // where and how fast it is shown under the old plan
    let before = was != nil ? was!.s : start
    start = nil
    let track = self.track
    func metres(_ s: Double) -> Double { track.metresAt(s) }
    let run = runFrom
    let traj = Trajectory(
      fixM: metres(run?.s ?? fix.s),
      fixTime: run?.t ?? fix.t,
      stops: plan.map { TrajectoryStop(m: metres($0.s), arrive: $0.arrive, depart: $0.depart, cruise: $0.cruise) },
      vmax: vmax,
      // Moving when the fix came in: keep moving rather than restarting from rest at the fix. An
      // estimated BART train gets a new fix every 20 s; from rest each time, it surged and slowed.
      v0: run?.v ?? (was != nil && !was!.hidden ? was!.speed : 0))
    self.traj = traj
    dirty = false
    let newFix = self.newFix
    self.newFix = false
    let ranOnGuess = onGuess  // a guess, not its trip, put it where it is drawn
    onGuess = plan.contains { $0.guess }
    let target = traj.at(now).m
    // Fading, or easing back to its plan after a hold (comeBack), as the new plan comes: it goes on
    // doing so, to the new plan, rather than being held afresh where it is drawn.
    let wasFading = fade.flatMap { now < $0.start + fadeSec ? $0 : nil }
    let backing = now < backUntil
    corr = (0, now, nil)
    fade = nil
    backUntil = -Double.infinity
    let wasAheadSince = aheadSince
    aheadSince = nil
    guard let before else {
      // Not shown yet: nothing to hold to. Its first frame puts it at its fix, or short of the limit.
      high = -Double.infinity
      return
    }
    if let wasFading {
      // It lands where the new plan has it.
      fade = wasFading
      high = -Double.infinity
      prev = nil
      return
    }
    let from = metres(before)
    let e = target - from
    if backing && e < 0 {
      comeBack(now)
      return
    }
    // A glide plan (Fleet glide(): a guess stop and no real ones) that has it further on than it is
    // drawn: it glides from where it is drawn, now, from the speed it is drawn at, to the same stop
    // (glideFrom). No correction to ease, so no run at the speed cap to catch a plan that runs on,
    // and no fade. (Drawn further on than the plan has it, it is held, as below.)
    if e > 0, glideFrom(from, now, was != nil && !was!.hidden ? was!.speed : 0) { return }
    // A new fix or plan that has it up to holdAheadMetres behind where it is drawn, where a guess
    // (PlanStop.guess) ran it on, or holdTripMetres where its trip's own stops did, never sends it
    // back at once: it holds where it is shown until its new plan, or a newer one, comes up to it, for at most
    // holdAheadSec from when it was first held, however many fixes come. (Replayed from the old
    // fix, a stop dropping out of the predictions threw trains hundreds of metres back; faded back
    // at once, a train whose fix came at the end of a dwell was drawn going backwards.)
    // (Not one last drawn hidden for a stale fix: it is not drawn anywhere to be held.) Nor one drawn
    // out of sight that its new plan has in sight: held, it would stay unseen though the feed has it
    // on the map, and eased back it would come into sight going backwards. It fades in where its
    // plan has it at once, as a new vehicle does (Fleet).
    var intoSight = false
    if e < 0, let seen { intoSight = !seen(before) && seen(track.sAt(target)) }
    let holds = e < 0 && -e <= (ranOnGuess ? VehicleMotion.holdAheadMetres : VehicleMotion.holdTripMetres) && !(last?.state.hidden ?? false) && !intoSight
    if holds { aheadSince = wasAheadSince ?? now }
    let fading = intoSight || (abs(e) > VehicleMotion.fadeMetres && (newFix || e > 0) && !holds && absorbSec(from, e, now) > Double(VehicleMotion.absorbSec))
    if fading {
      // A fade may land behind, or further on than the speed cap goes from where it was shown: it
      // is a jump, not a slide, even when no frame comes during it.
      high = -Double.infinity
      prev = nil
      if fadeSec > 0 { fade = (from, now) }
      landing = true
      jumps += 1
    } else {
      corr = (e, now, nil)
    }
  }

  /// The guess stop of a glide plan (Fleet glide(): one guess stop and no real ones), or nil.
  private var glideStop: PlanStop? { plan.count == 1 && plan[0].guess ? plan[0] : nil }

  /// On a glide plan, a trajectory from `m` metres at `now`, moving at v0, to its guess stop when the
  /// plan gets there (at the stop's time, or a little after it: the plan cruises at its pace all the
  /// way and brakes on top): as fast as that takes, but no faster than glideCatchUp times the plan's pace (nor
  /// slower than v0, nor faster than the speed cap). Further back than that gets it there in time,
  /// it gets there later. More than absorbSec later, it goes as fast as getting there absorbSec late
  /// takes, up to the speed cap. False, changing nothing, on any other plan, or if even the speed cap
  /// gets it there more than absorbSec late: then it is a jump, and fades.
  private func glideFrom(_ m: Double, _ now: Double, _ v0: Double) -> Bool {
    guard let g = glideStop else { return false }
    let to = track.metresAt(g.s)
    func arrives(_ traj: Trajectory) -> Double { traj.moves.first?.t1 ?? now }
    let due = max(g.arrive, arrives(self.traj!))
    let most = min(vmax, max(v0, VehicleMotion.glideCatchUp * (g.cruise ?? vmax)))
    var traj = Trajectory(fixM: m, fixTime: now, stops: [TrajectoryStop(m: to, arrive: due, depart: max(due, g.depart), cruise: most)], vmax: vmax, v0: v0)
    if arrives(traj) > due + Double(VehicleMotion.absorbSec) + 1e-6 {
      let late = due + Double(VehicleMotion.absorbSec)
      traj = Trajectory(fixM: m, fixTime: now, stops: [TrajectoryStop(m: to, arrive: late, depart: max(late, g.depart))], vmax: vmax, v0: v0)
      if arrives(traj) > late + 1e-6 { return false }
    }
    self.traj = traj
    corr = (0, now, nil)
    return true
  }

  /// From where it is held, back to where its plan has it now: eased back no faster than easeBackMps
  /// if that is no more than fadeMetres, else faded across. With reduced motion it jumps there, as
  /// it does to any correction.
  private func comeBack(_ now: Double) {
    let gap = high - traj!.at(now).m
    if gap > VehicleMotion.fadeMetres {
      jump(now)
      return
    }
    // Eased in and out (smoothStep), its speed peaks at 1.5 times the average.
    let sec = max(easeSec, 1.5 * gap / VehicleMotion.easeBackMps)
    corr = (-gap, now, sec)
    // With reduced motion it jumps back (no ease), so nothing is going back to be let off the hold.
    if easeSec > 0 { backUntil = now + sec }
    high = -Double.infinity
  }

  /// Seconds until a vehicle shown at `from` (metres) would be back on the new plan: holding, if the
  /// plan is behind it (e < 0), or chasing at the speed cap, if the plan is ahead. Infinity past absorbSec.
  private func absorbSec(_ from: Double, _ e: Double, _ now: Double) -> Double {
    let traj = self.traj!
    for i in 0...VehicleMotion.absorbSec {
      let t = Double(i)
      let m = traj.at(now + t).m
      if e < 0 ? m >= from : from + vmax * t >= min(m, traj.limit(now + t)) { return t }
    }
    return .infinity
  }

  private func out(_ m: Double, _ speed: Double, _ alpha: Double, _ hidden: Bool) -> MotionState {
    MotionState(s: track.sAt(m), speed: speed, alpha: alpha, hidden: hidden)
  }
}
