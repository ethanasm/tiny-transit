import CoreGraphics
import Foundation

/// Fits every vehicle on the zoomed-out city map. A marker that has no room for
/// its letters is a small one with an arrow, so a crowded junction never drops
/// a train. The web page places its markers by the same rules in `sf-markers.ts`.
///
/// This runs on every frame, and two trains creeping along can sit right at the
/// limit of what fits for a long time. So a vehicle holds on to the marker it
/// has until something really covers it, and needs room to spare for a bigger
/// one (`Hold`). `CityMarkerMotion` then eases what is drawn to each change.
enum CityMarkers {
  /// The marker a vehicle has now.
  struct Hold: Equatable {
    var tier: Tier
    /// How far it stands off the vehicle's position.
    var offset = CGPoint.zero
    /// There has been room for a bigger marker for a while, so it may take it.
    var ready = false
  }

  /// Screen positions, listed in the order that vehicles are painted.
  struct Item {
    let centre: CGPoint
    /// Unit vector in the direction of travel.
    let forward: CGPoint
    let isBus: Bool
    /// The large marker and its arrowhead.
    let full: CGRect
    /// The small one.
    let small: CGSize
    /// Lower numbers claim space first.
    var priority = 0
    /// Nil for a vehicle that has just come on screen.
    var held: Hold? = nil
  }

  /// The large marker, with the line's letters, and the small one, with an arrow.
  enum Tier: Int { case full, dot }

  struct Placement {
    let tier: Tier
    let centre: CGPoint
    let frame: CGRect
    /// The other vehicles leave room for a bigger marker than this.
    var wants = false
  }

  private static let rings = [10.0, 14.0, 18.0, 23.0, 28.0]
  private static let separation = 12.0
  /// Leave this much of a neighbour's dot clear beside a badge.
  private static let clearance = 4.0
  /// Extra room that a vehicle needs before it changes to a better marker or place.
  private static let spare = 3.0

  static func dotFrame(_ p: CGPoint, _ size: CGSize) -> CGRect {
    CGRect(x: p.x - size.width / 2, y: p.y - size.height / 2, width: size.width, height: size.height)
  }

  // Frames that only share an edge don't overlap.
  private static func overlap(_ a: CGRect, _ b: CGRect) -> Bool {
    a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY
  }

  /// One placement per item, in the same order and never fewer. `blocked`
  /// holds station names and controls. `isOpen` is false under the fog. A large
  /// marker covers no other vehicle's position.
  static func place(_ items: [Item], bounds: CGRect, blocked: [CGRect], isOpen: (CGRect) -> Bool) -> [Placement] {
    var taken: [CGRect] = []
    var wants = Set<Int>()
    var badges = [Placement?](repeating: nil, count: items.count)
    // Among equals, the one with the bigger marker keeps it. This is only
    // about who claims space: the items keep their order, so they are always
    // painted in the same one.
    let turns = items.indices.sorted {
      let a = items[$0], b = items[$1]
      return (a.priority, a.held?.tier.rawValue ?? 3, $0) < (b.priority, b.held?.tier.rawValue ?? 3, $1)
    }
    for index in turns {
      let item = items[index]
      let keeps = item.held?.tier == .full
      let gains = item.held != nil && !keeps
      let extra = gains ? spare : 0
      let padded = keeps ? item.full : item.full.insetBy(dx: -4 - extra, dy: -3 - extra)
      guard bounds.contains(item.full), !taken.contains(where: { overlap($0, padded) }) else { continue }
      // Rail comes first. A bus never costs a train its badge.
      let clear = clearance + (keeps ? -spare / 2 : extra)
      let area = item.full.insetBy(dx: -clear, dy: -clear)
      guard !items.indices.contains(where: {
        $0 != index && (item.isBus || !items[$0].isBus) && area.contains(items[$0].centre)
      }) else { continue }
      if gains {
        // Station names don't count here: they make way once it is ready.
        wants.insert(index)
        guard item.held?.ready == true else { continue }
      }
      guard !blocked.contains(where: { overlap($0, padded) }) else { continue }
      taken.append(item.full)
      badges[index] = Placement(tier: .full, centre: item.centre, frame: item.full, wants: false)
    }

    let rest = items.indices.filter { badges[$0] == nil }
    let centres = dots(rest.map { items[$0] }, bounds: bounds, avoiding: blocked + taken, isOpen: isOpen)
    for (index, centre) in zip(rest, centres) {
      badges[index] = Placement(tier: .dot, centre: centre, frame: dotFrame(centre, items[index].small), wants: wants.contains(index))
    }
    return badges.compactMap { $0 }
  }

  /// A centre for each item that has no badge. A dot stays where it is while
  /// that spot is clear. One that has to move takes the reported point if it's
  /// clear, else the nearest free spot beside it, starting on the right of the
  /// direction of travel. Opposing trains then move to opposite sides.
  static func dots(_ items: [Item], bounds: CGRect, avoiding taken: [CGRect], isOpen: (CGRect) -> Bool) -> [CGPoint] {
    var dots: [CGPoint] = []
    /// Whether only other dots could be in the way. `extra` is the room needed on top of a bare fit.
    func clear(_ c: CGPoint, _ size: CGSize, extra: Double = 0) -> Bool {
      let body = dotFrame(c, size), room = body.insetBy(dx: -extra, dy: -extra)
      return bounds.contains(body) && !taken.contains(where: { overlap($0, room) }) && isOpen(body)
    }
    func fits(_ c: CGPoint, _ size: CGSize, extra: Double = 0) -> Bool {
      !dots.contains(where: { hypot($0.x - c.x, $0.y - c.y) < separation + extra }) && clear(c, size, extra: extra)
    }
    // Settle the ones that can stay first, so no other dot takes their spot.
    var centres = [CGPoint?](repeating: nil, count: items.count)
    var staying: [Int] = []
    for (index, item) in items.enumerated() {
      // A follower's badge can stand much further off than a dot may.
      guard let held = item.held, held.tier == .dot || held.offset == .zero else { continue }
      let at = CGPoint(x: item.centre.x + held.offset.x, y: item.centre.y + held.offset.y)
      guard fits(at, item.small, extra: -spare / 2) else { continue }
      centres[index] = at
      dots.append(at)
      staying.append(index)
    }
    // Then let those that stand aside go back to their position, if none of
    // the others is near it.
    for (own, index) in staying.enumerated() where items[index].held?.offset != .zero {
      let at = dots.remove(at: own)
      let home = fits(items[index].centre, items[index].small, extra: spare) ? items[index].centre : at
      dots.insert(home, at: own)
      centres[index] = home
    }
    return items.indices.map { index in
      if let stay = centres[index] { return stay }
      let item = items[index]
      let centre = fits(item.centre, item.small) ? item.centre
        : spot(beside: item) { fits($0, item.small) } ?? crowded(item, dots) { clear($0, item.small) }
      dots.append(centre)
      return centre
    }
  }

  /// No spot is clear. Stay where it is, or start where the others leave the most of it to see.
  private static func crowded(_ item: Item, _ dots: [CGPoint], fits: (CGPoint) -> Bool) -> CGPoint {
    if let held = item.held, held.tier == .dot, held.offset != .zero {
      let stay = CGPoint(x: item.centre.x + held.offset.x, y: item.centre.y + held.offset.y)
      if fits(stay) { return stay }
    }
    func room(_ c: CGPoint) -> Double { dots.map { hypot($0.x - c.x, $0.y - c.y) }.min() ?? .infinity }
    let right = atan2(Double(item.forward.x), Double(-item.forward.y))
    var best = item.centre, most = room(best)
    for radius in rings {
      for i in 0..<8 {
        let angle = right + Double(i) * .pi / 4
        let c = CGPoint(x: item.centre.x + cos(angle) * radius, y: item.centre.y + sin(angle) * radius)
        guard room(c) > most, fits(c) else { continue }
        best = c
        most = room(c)
      }
    }
    return best
  }

  private static func spot(beside item: Item, fits: (CGPoint) -> Bool) -> CGPoint? {
    let right = atan2(Double(item.forward.x), Double(-item.forward.y))
    var best: CGPoint?
    var least = Double.infinity
    for radius in rings {
      for i in 0..<8 {
        let angle = right + Double(i) * .pi / 4
        let dx = cos(angle) * radius, dy = sin(angle) * radius
        // One that is already beside its position moves on to the next spot
        // along, not across to the other side.
        let shift = item.held.map { hypot(dx - Double($0.offset.x), dy - Double($0.offset.y)) } ?? 0
        let c = CGPoint(x: item.centre.x + dx, y: item.centre.y + dy)
        guard radius + shift < least, fits(c) else { continue }
        if item.held == nil { return c }
        best = c
        least = radius + shift
      }
    }
    return best
  }
}
