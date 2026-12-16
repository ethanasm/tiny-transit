import UIKit

/// Small compositor animations under the overview sprites. A stationary train
/// never needs an extra vehicle draw just to keep its location visible.
@MainActor
final class CityPulses {
  struct Mark {
    let id: String
    let centre: CGPoint
    let opacity: Double
    let reported: Double
  }

  private struct Ring {
    let layer: CALayer
    let reported: Double
    let reduced: Bool
  }

  let layer = CALayer()
  private var rings: [String: Ring] = [:]
  static let period = 2.4

  /// FNV-1a keeps each phase stable across redraws, feed order and launches.
  static func phase(_ id: String) -> Double {
    let hash = id.utf8.reduce(UInt32(2166136261)) { ($0 ^ UInt32($1)) &* 16777619 }
    return Double(hash % 2400) / 1000
  }

  func update(_ marks: [Mark], clock: Double, now: Double, reduced: Bool) {
    guard !marks.isEmpty || !rings.isEmpty else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    var visible = Set<String>()
    for mark in marks {
      let life = liveSeconds - (now - mark.reported)
      guard life > 0, mark.opacity > 0 else { continue }
      visible.insert(mark.id)
      let current = rings[mark.id]
      if current?.reported != mark.reported || current?.reduced != reduced {
        current?.layer.removeFromSuperlayer()
        let ring = makeRing(id: mark.id, clock: clock, life: life, reduced: reduced)
        rings[mark.id] = Ring(layer: ring, reported: mark.reported, reduced: reduced)
        layer.addSublayer(ring)
      }
      rings[mark.id]?.layer.position = mark.centre
      rings[mark.id]?.layer.opacity = Float(mark.opacity)
    }
    for id in rings.keys where !visible.contains(id) {
      rings.removeValue(forKey: id)?.layer.removeFromSuperlayer()
    }
  }

  private static func circle(_ radius: Double) -> CGPath {
    CGPath(ellipseIn: CGRect(x: -radius, y: -radius, width: radius * 2, height: radius * 2), transform: nil)
  }

  private func makeRing(id: String, clock: Double, life: Double, reduced: Bool) -> CALayer {
    let anchor = CALayer()
    let animation = Self.animation(id: id, clock: clock, life: life, reduced: reduced)
    for (width, color) in [(3.0, UIColor(white: 0.04, alpha: 0.85)), (1.6, .white)] {
      let stroke = CAShapeLayer()
      stroke.fillColor = nil
      stroke.strokeColor = color.cgColor
      stroke.lineWidth = width
      stroke.path = Self.circle(reduced ? 11 : 17)
      // Return to transparent at the stale deadline, even between server polls.
      stroke.opacity = 0
      anchor.addSublayer(stroke)
      stroke.add(animation, forKey: "pulse")
    }
    return anchor
  }

  static func animation(id: String, clock: Double, life: Double, reduced: Bool) -> CAAnimation {
    if reduced {
      let steady = CABasicAnimation(keyPath: "opacity")
      steady.fromValue = 0.65
      steady.toValue = 0.65
      steady.duration = life
      return steady
    }
    // Grow the path rather than scaling the stroke, keeping the hairline
    // visible over pale streets even at its smallest radius.
    let expand = CABasicAnimation(keyPath: "path")
    expand.fromValue = circle(7)
    expand.toValue = circle(17)
    expand.duration = period
    let fade = CAKeyframeAnimation(keyPath: "opacity")
    fade.values = [0, 0.9, 0]
    fade.keyTimes = [0, 0.2, 1]
    fade.duration = period
    let pulse = CAAnimationGroup()
    pulse.animations = [expand, fade]
    pulse.duration = period
    let elapsed = (clock + phase(id)).truncatingRemainder(dividingBy: period)
    pulse.beginTime = clock - elapsed
    pulse.repeatDuration = life + elapsed
    return pulse
  }
}
