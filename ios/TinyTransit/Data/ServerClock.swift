// Port of web/src/data/clock.ts.
import Foundation

/// The server's clock as seen from the phone: the last snapshot's generatedAt plus the time elapsed
/// on the phone's monotonic clock since that snapshot arrived. The phone's wall clock may be minutes
/// off, or changed by the user; ages and freshness are never measured against it.
struct ServerClock: Sendable {
  /// Seconds on a clock that never jumps. The system one keeps counting while the phone sleeps.
  var monotonic: @Sendable () -> Double
  /// The phone's wall clock, unix seconds.
  var wall: @Sendable () -> Double
  private var base: (server: Double, at: Double)?

  init(monotonic: @escaping @Sendable () -> Double, wall: @escaping @Sendable () -> Double) {
    self.monotonic = monotonic
    self.wall = wall
  }

  static let system = ServerClock(
    monotonic: { Double(clock_gettime_nsec_np(CLOCK_MONOTONIC)) / 1e9 },
    wall: { Date().timeIntervalSince1970 })

  /// Call when a snapshot arrives.
  mutating func sync(_ generatedAt: Double) {
    base = (generatedAt, monotonic())
  }

  /// Server time in unix seconds. Before the first snapshot, the phone's clock is all there is.
  func now() -> Double {
    guard let base else { return wall() }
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
