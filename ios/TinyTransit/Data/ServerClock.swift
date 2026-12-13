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
/// one that puts the server's clock furthest on. Its lead over the later snapshots shrinks by
/// `leadDecay` seconds for every second between snapshots, but by no more than `maxLostPerSnapshot`
/// at any one, so a fast reply followed by slow ones is let go of a little at each snapshot. Even
/// after the app has been away for minutes (no polls while in the background) the clock goes back
/// at most half a second at once, which MotionClock slews, never a step it would take whole.
struct ServerClock: Sendable {
  /// Seconds of lead lost per second between snapshots: far under MotionClock.slew, so MotionClock
  /// absorbs the small step back at each snapshot (0.15 s every 15 s). A 3 s lead takes five minutes to go.
  static let leadDecay = 0.01
  /// The most lead lost at one snapshot, however long since the one before: a quarter of
  /// MotionClock's 2 s rebase, and slewed in 5 s.
  static let maxLostPerSnapshot = 0.5
  /// Seconds on a clock that never jumps. The system one keeps counting while the phone sleeps.
  var monotonic: @Sendable () -> Double
  /// The phone's wall clock, unix seconds.
  var wall: @Sendable () -> Double
  /// The least late snapshot so far, as its generatedAt and the monotonic time it arrived.
  private var best: (server: Double, at: Double)?
  /// Seconds of the best snapshot's lead lost so far.
  private var lost = 0.0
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
    if let best {
      lost += min(Self.leadDecay * (at - latestAt), Self.maxLostPerSnapshot)
      latestAt = at
      // Kept while, less what it has lost, it still puts the clock further on than this one.
      if best.server + (at - best.at) - lost > generatedAt { return }
    }
    best = (generatedAt, at)
    lost = 0
    latestAt = at
  }

  /// Server time in unix seconds. Before the first snapshot, the phone's clock is all there is.
  func now() -> Double {
    guard let best else { return wall() }
    return best.server + (monotonic() - best.at) - lost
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
