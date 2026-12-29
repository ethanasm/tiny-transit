import CoreGraphics
import Foundation

/// Fits every vehicle on the zoomed-out city map. A badge that has no room
/// shrinks and then becomes a dot, so a crowded junction never drops a train.
/// The web page places its markers by the same rules in `sf-markers.ts`.
enum CityMarkers {
  /// Screen positions, listed in the order that vehicles claim space.
  struct Item {
    let centre: CGPoint
    /// Unit vector in the direction of travel.
    let forward: CGPoint
    let isBus: Bool
    /// The badge and its pointer at the normal and the small size.
    let full, mini: CGRect
  }

  enum Tier { case full, mini, dot }

  struct Placement {
    let tier: Tier
    let centre: CGPoint
    let frame: CGRect
  }

  static let miniScale = 0.62
  static let dotSize = 8.0
  private static let rings = [7.0, 11.0, 14.0, 18.0]
  private static let separation = 7.0
  /// Leave this much of a neighbour's dot clear beside a badge.
  private static let clearance = 4.0

  static func dotFrame(_ p: CGPoint) -> CGRect {
    CGRect(x: p.x - dotSize / 2, y: p.y - dotSize / 2, width: dotSize, height: dotSize)
  }

  // Frames that only share an edge don't overlap.
  private static func overlap(_ a: CGRect, _ b: CGRect) -> Bool {
    a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY
  }

  /// One placement per item, in the same order and never fewer. `blocked`
  /// holds station names and controls. `isOpen` is false under the fog. A full
  /// badge covers no other vehicle's position and a mini badge at most one.
  static func place(_ items: [Item], bounds: CGRect, blocked: [CGRect], isOpen: (CGRect) -> Bool) -> [Placement] {
    var taken = blocked
    // Vehicles whose dot must move out from under a mini badge.
    var beside = Set<Int>()
    var badges = [Placement?](repeating: nil, count: items.count)
    for (index, item) in items.enumerated() {
      let sizes: [(tier: Tier, frame: CGRect, room: Int)] = [(.full, item.full, 0), (.mini, item.mini, 1)]
      for size in sizes {
        let padded = size.frame.insetBy(dx: -4, dy: -3)
        guard bounds.contains(size.frame), !taken.contains(where: { overlap($0, padded) }) else { continue }
        // Rail comes first. A bus never costs a train its badge.
        let area = size.frame.insetBy(dx: -clearance, dy: -clearance)
        let under = items.indices.filter {
          $0 != index && (item.isBus || !items[$0].isBus) && area.contains(items[$0].centre)
        }
        // Of two trains side by side, name one. The other's dot has room
        // beside the mini badge, but a queue would be pushed too far away.
        guard under.count <= size.room, beside.isDisjoint(with: under) else { continue }
        beside.formUnion(under)
        taken.append(size.frame)
        badges[index] = Placement(tier: size.tier, centre: item.centre, frame: size.frame)
        break
      }
    }

    var dots: [CGPoint] = []
    var placed: [Placement] = []
    for (index, item) in items.enumerated() {
      if let badge = badges[index] {
        placed.append(badge)
        continue
      }
      let centre = dot(at: item.centre, forward: item.forward, bounds: bounds, avoiding: taken, dots: dots, isOpen: isOpen)
      dots.append(centre)
      placed.append(Placement(tier: .dot, centre: centre, frame: dotFrame(centre)))
    }
    return placed
  }

  /// The reported point if it's clear, else the nearest free spot beside it,
  /// starting on the right of the direction of travel. Opposing trains then
  /// move to opposite sides. With no free spot, stay on the reported point.
  static func dot(at p: CGPoint, forward: CGPoint, bounds: CGRect, avoiding taken: [CGRect], dots: [CGPoint],
                  isOpen: (CGRect) -> Bool) -> CGPoint {
    func fits(_ c: CGPoint) -> Bool {
      let body = dotFrame(c)
      return bounds.contains(body)
        && !dots.contains(where: { hypot($0.x - c.x, $0.y - c.y) < separation })
        && !taken.contains(where: { overlap($0, body) })
        && isOpen(body)
    }
    if fits(p) { return p }
    let right = atan2(Double(forward.x), Double(-forward.y))
    for radius in rings {
      for i in 0..<8 {
        let angle = right + Double(i) * .pi / 4
        let dx = cos(angle) * radius, dy = sin(angle) * radius
        let c = CGPoint(x: p.x + dx, y: p.y + dy)
        if fits(c) { return c }
      }
    }
    return p
  }
}
