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
/// threw them all forward at the next snapshot. So it goes by the least late of the snapshots of
/// the last `windowSec`: the one that puts the server's clock furthest on.
struct ServerClock: Sendable {
  /// Snapshots that arrived this many seconds ago or less count.
  static let windowSec = 120.0
  /// Seconds on a clock that never jumps. The system one keeps counting while the phone sleeps.
  var monotonic: @Sendable () -> Double
  /// The phone's wall clock, unix seconds.
  var wall: @Sendable () -> Double
  /// Each snapshot's generatedAt and the monotonic time it arrived, oldest first.
  private var samples: [(server: Double, at: Double)] = []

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
    samples.removeAll { at - $0.at > Self.windowSec }
    samples.append((generatedAt, at))
  }

  /// Server time in unix seconds. Before the first snapshot, the phone's clock is all there is.
  func now() -> Double {
    guard let base = samples.max(by: { $0.server - $0.at < $1.server - $1.at }) else { return wall() }
    return base.server + (monotonic() - base.at)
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
