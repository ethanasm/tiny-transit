// Port of web/src/motion/clock.ts.
import Foundation

/// Time for animation: the server clock as the app sees it, but smooth. A snapshot that arrives less
/// late than the ones before moves the server clock on (by under a second, for its whole-second
/// generatedAt), and a fading lead moves it back by a little at a time (ServerClock). Positions are
/// worked out from time, so a step would make every vehicle freeze or skip. Instead
/// this clock runs on the device's own monotonic time and is pulled toward the server clock at most
/// `slew` of a second per second, so it never runs backwards and never jumps. A gap over
/// `rebaseSec` (the phone's clock replaced by the server's on the first snapshot, say) is taken at
/// once; VehicleMotion still never shows a vehicle moving backwards.
final class MotionClock {
  static let slew = 0.1
  private let source: () -> Double
  private let rebaseSec: Double
  private let real: () -> Double
  private var last: (t: Double, real: Double)?

  /// `source`: the server clock, unix seconds. `real`: a clock that only runs forwards, in seconds;
  /// by default the time since the device started.
  init(_ source: @escaping () -> Double, rebaseSec: Double = 2, real: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime }) {
    self.source = source
    self.rebaseSec = rebaseSec
    self.real = real
  }

  func now() -> Double {
    let target = source()
    let r = real()
    guard let last else {
      self.last = (target, r)
      return target
    }
    let dt = max(0, r - last.real)
    let predicted = last.t + dt
    let err = target - predicted
    let t = abs(err) > rebaseSec ? target : predicted + max(-MotionClock.slew * dt, min(MotionClock.slew * dt, err))
    self.last = (t, r)
    return t
  }
}

/// The start of the `every`-second step that t falls in.
func stepped(_ t: Double, _ every: Double) -> Double {
  (t / every).rounded(.down) * every
}
