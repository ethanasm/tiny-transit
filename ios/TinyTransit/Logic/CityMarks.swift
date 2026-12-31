import CoreGraphics
import Foundation

/// The shapes that stand for a vehicle on the city map until the vehicle itself shows: a large
/// one with the line's name and a small one with an arrow in it. Each service has one outline.
/// The web page draws the same ones in `sf-marks.ts`. Sizes are for the colour alone, which
/// has a white edge around it, and the origin is in the middle.
enum CityMarks {
  static let largeEdge = 2.0
  static let smallEdge = 1.5
  /// The shadow is the outline this much larger than the edge, and this much lower.
  static let shadow = 0.75
  /// From the outline to the base of a large marker's arrowhead.
  static let gap = 4.0

  static func small(_ mode: String) -> CGSize {
    switch mode {
    case "bart": CGSize(width: 11.5, height: 11.5)
    case "train": CGSize(width: 18, height: 11)
    case "f": CGSize(width: 16.5, height: 16.5)
    case "cable": CGSize(width: 14, height: 12)
    case "bus": CGSize(width: 15, height: 11)
    default: CGSize(width: 12, height: 12)
    }
  }

  /// `width` is what the text of a bus or Caltrain needs. The others have one size.
  static func large(_ mode: String, width: Double) -> CGSize {
    switch mode {
    case "bart": CGSize(width: 23.5, height: 23.5)
    case "train", "bus": CGSize(width: width, height: 23)
    case "f": CGSize(width: 33, height: 33)
    case "cable": CGSize(width: 32, height: 25)
    default: CGSize(width: 25, height: 25)
    }
  }

  /// The corners above and below, for a size `h` high. A diamond has the same on all its tips.
  private static func corners(_ mode: String, _ h: Double) -> (top: Double, bottom: Double) {
    switch mode {
    case "bart": (h * 0.1, h * 0.1)
    case "bus": (h * 0.28, h * 0.28)
    case "cable": (h * 0.5, h * 0.12)
    case "f": (h * 0.14, h * 0.14)
    default: (h / 2, h / 2)
    }
  }

  /// The outline, `grown` larger all round. A diamond's tips move out that far, and its sides a little less.
  static func outline(_ mode: String, _ size: CGSize, grown: Double = 0) -> CGPath {
    let corner = corners(mode, size.height)
    let rect = CGRect(x: -size.width / 2, y: -size.height / 2, width: size.width, height: size.height).insetBy(dx: -grown, dy: -grown)
    if mode == "f" {
      return BadgeShape.diamond(.zero, reach: size.width / 2 + grown, radius: corner.top + grown)
    }
    if mode == "cable" { return BadgeShape.dome(rect, top: corner.top + grown, bottom: corner.bottom + grown) }
    // Rounding may not make a corner larger than half the shape.
    let radius = min(corner.top + grown, Double(rect.width / 2), Double(rect.height / 2))
    return CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
  }

  /// How far the outline is from the middle in the direction `forward`, a unit vector on screen.
  static func reach(_ mode: String, _ size: CGSize, toward forward: CGPoint) -> Double {
    let x = abs(Double(forward.x)), y = abs(Double(forward.y))
    let corner = corners(mode, size.height)
    if mode == "f" { return size.width / 2 / (x + y) }
    let radius = forward.y < 0 ? corner.top : corner.bottom
    let w = size.width / 2, h = size.height / 2
    if x * h <= y * (w - radius) { return h / y }
    if y * w <= x * (h - radius) { return w / x }
    // Where it leaves the circle of that corner.
    let cx = w - radius, cy = h - radius, along = x * cx + y * cy
    return along + max(0, radius * radius - cx * cx - cy * cy + along * along).squareRoot()
  }

  /// The arrow inside a small marker, pointing up.
  static var arrow: CGPath { path([(0, -4), (3.2, 3.1), (0, 1.5), (-3.2, 3.1)]) }
  /// The arrowhead outside a large one, with its base on the origin.
  static var head: CGPath { path([(-4, 0), (0, -5), (4, 0)]) }
  /// What the layout keeps clear around a large marker, and as far as its arrowhead's tip.
  static let margin = 3.0
  static let headBox = CGRect(x: -0.5, y: -8, width: 1, height: 8)

  private static func path(_ points: [(Double, Double)]) -> CGPath {
    let path = CGMutablePath()
    path.addLines(between: points.map { CGPoint(x: $0.0, y: $0.1) })
    path.closeSubpath()
    return path
  }
}
