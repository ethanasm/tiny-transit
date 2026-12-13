// Port of web/src/data/clock.ts.
import Foundation

/// The server's clock as seen from the phone: a snapshot's generatedAt plus the time elapsed on the
/// phone's monotonic clock since that snapshot arrived. The phone's wall clock may be minutes off,
/// or changed by the user; ages and freshness are never measured against it.
///
/// A snapshot is always late by the time it took to arrive, and by up to a second more for its
/// whole-second generatedAt; one the Worker fetched a feed for can be seconds late. Reading the clock
/// from the latest snapshot alone set it back by that much each time, which froze every moving
/// vehicle (MotionClock takes a step over 2 s at once, and a vehicle never moves backwards) and then
/// threw them all forward at the next snapshot. So it goes by the least late snapshot instead: the
/// one that puts the server's clock furthest on. That lead over the latest snapshot shrinks by
/// `leadDecay` seconds for every second the latest arrived after it, so a fast reply followed by
/// slow ones is let go of a little at each snapshot, slowly enough for MotionClock to slew, never
/// in one step.
struct ServerClock: Sendable {
  /// Seconds of lead lost per second of age: far under MotionClock.slew, so MotionClock absorbs the
  /// small step back at each snapshot (0.15 s every 15 s). A 3 s lead takes five minutes to go.
  static let leadDecay = 0.01
  /// Seconds on a clock that never jumps. The system one keeps counting while the phone sleeps.
  var monotonic: @Sendable () -> Double
  /// The phone's wall clock, unix seconds.
  var wall: @Sendable () -> Double
  /// The least late snapshot so far, as its generatedAt and the monotonic time it arrived.
  private var best: (server: Double, at: Double)?
  /// When the latest snapshot arrived, monotonic.
  private var latestAt = 0.0

  init(monotonic: @escaping @Sendable () -> Double, wall: @escaping @Sendable () -> Double) {
    self.monotonic = monotonic
    self.wall = wall
  }

  static let system = ServerClock(
    monotonic: { Double(clock_gettime_nsec_np(CLOCK_MONOTONIC)) / 1e9 },
    wall: { Date().timeIntervalSince1970 })

  /// Call when a snapshot arrives.
  mutating func sync(_ generatedAt: Double) {
    let at = monotonic()
    latestAt = at
    // Ranked by how far on each puts the clock, less its decayed lead: generatedAt - at + decay * at.
    let k = Self.leadDecay
    if let best, best.server - best.at + k * best.at > generatedAt - at + k * at { return }
    best = (generatedAt, at)
  }

  /// Server time in unix seconds. Before the first snapshot, the phone's clock is all there is.
  func now() -> Double {
    guard let best else { return wall() }
    return best.server + (monotonic() - best.at) - Self.leadDecay * (latestAt - best.at)
  }

  /// The phone wall-clock time (unix seconds) at which the server clock reads `t`: what timers and
  /// Live Activities, which count against the phone's clock, need.
  func wallTime(forServerTime t: Double) -> Double {
    wall() + (t - now())
  }

  func date(forServerTime t: Double) -> Date {
    Date(timeIntervalSince1970: wallTime(forServerTime: t))
  }
}
