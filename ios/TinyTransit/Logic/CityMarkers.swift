import CoreGraphics
import Foundation

/// Fits every vehicle on the zoomed-out city map. A badge that has no room
/// shrinks and then becomes a dot, so a crowded junction never drops a train.
/// The web page places its markers by the same rules in `sf-markers.ts`.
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
    /// The badge and its pointer at the normal and the small size.
    let full, mini: CGRect
    /// Lower numbers claim space first.
    var priority = 0
    /// Nil for a vehicle that has just come on screen.
    var held: Hold? = nil
  }

  enum Tier: Int { case full, mini, dot }

  struct Placement {
    let tier: Tier
    let centre: CGPoint
    let frame: CGRect
    /// The other vehicles leave room for a bigger marker than this.
    var wants = false
  }

  static let miniScale = 0.62
  static let dotSize = 8.0
  /// The outline of a mode's smallest mark, the same as its badge's. All of them take the room of one dot.
  static func outline(_ mode: String) -> (size: CGSize, corner: Double) {
    switch mode {
    case "bart": (CGSize(width: 8, height: 8), 0.8)
    case "train": (CGSize(width: 13, height: 7), 3.5)
    case "f": (CGSize(width: 8, height: 8), 2.75)
    case "cable": (CGSize(width: 11, height: 8), 2)
    case "bus": (CGSize(width: 11, height: 8), 2.4)
    default: (CGSize(width: 8, height: 8), 4)
    }
  }

  private static let rings = [7.0, 11.0, 14.0, 18.0]
  private static let separation = 7.0
  /// Leave this much of a neighbour's dot clear beside a badge.
  private static let clearance = 4.0
  /// Extra room that a vehicle needs before it changes to a better marker or place.
  private static let spare = 3.0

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
    var taken: [CGRect] = []
    // Vehicles whose dot must move out from under a mini badge.
    var beside = Set<Int>()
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
      let sizes: [(tier: Tier, frame: CGRect, room: Int)] = [(.full, item.full, 0), (.mini, item.mini, 1)]
      for size in sizes {
        let keeps = item.held.map { $0.tier.rawValue <= size.tier.rawValue } ?? false
        let gains = item.held != nil && !keeps
        let extra = gains ? spare : 0
        let padded = keeps ? size.frame : size.frame.insetBy(dx: -4 - extra, dy: -3 - extra)
        guard bounds.contains(size.frame), !taken.contains(where: { overlap($0, padded) }) else { continue }
        // Rail comes first. A bus never costs a train its badge.
        let clear = clearance + (keeps ? -spare / 2 : extra)
        let area = size.frame.insetBy(dx: -clear, dy: -clear)
        let under = items.indices.filter {
          $0 != index && (item.isBus || !items[$0].isBus) && area.contains(items[$0].centre)
        }
        // Of two trains side by side, name one. The other's dot has room
        // beside the mini badge, but a queue would be pushed too far away.
        guard under.count <= size.room, beside.isDisjoint(with: under) else { continue }
        if gains {
          // Station names don't count here: they make way once it is ready.
          wants.insert(index)
          guard item.held?.ready == true else { continue }
        }
        guard !blocked.contains(where: { overlap($0, padded) }) else { continue }
        beside.formUnion(under)
        taken.append(size.frame)
        badges[index] = Placement(tier: size.tier, centre: item.centre, frame: size.frame, wants: wants.contains(index))
        break
      }
    }

    let rest = items.indices.filter { badges[$0] == nil }
    let centres = dots(rest.map { items[$0] }, bounds: bounds, avoiding: blocked + taken, isOpen: isOpen)
    for (index, centre) in zip(rest, centres) {
      badges[index] = Placement(tier: .dot, centre: centre, frame: dotFrame(centre), wants: wants.contains(index))
    }
    return badges.compactMap { $0 }
  }

  /// A centre for each item that has no badge. A dot stays where it is while
  /// that spot is clear. One that has to move takes the reported point if it's
  /// clear, else the nearest free spot beside it, starting on the right of the
  /// direction of travel. Opposing trains then move to opposite sides. With no
  /// free spot, stay on the reported point.
  static func dots(_ items: [Item], bounds: CGRect, avoiding taken: [CGRect], isOpen: (CGRect) -> Bool) -> [CGPoint] {
    var dots: [CGPoint] = []
    /// `extra` is the room needed on top of a bare fit.
    func fits(_ c: CGPoint, extra: Double = 0) -> Bool {
      let body = dotFrame(c), room = body.insetBy(dx: -extra, dy: -extra)
      return bounds.contains(body)
        && !dots.contains(where: { hypot($0.x - c.x, $0.y - c.y) < separation + extra })
        && !taken.contains(where: { overlap($0, room) })
        && isOpen(body)
    }
    // Settle the ones that can stay first, so no other dot takes their spot.
    var centres = [CGPoint?](repeating: nil, count: items.count)
    var staying: [Int] = []
    for (index, item) in items.enumerated() {
      // A follower's badge can stand much further off than a dot may.
      guard let held = item.held, held.tier == .dot || held.offset == .zero else { continue }
      let at = CGPoint(x: item.centre.x + held.offset.x, y: item.centre.y + held.offset.y)
      guard fits(at, extra: -spare / 2) else { continue }
      centres[index] = at
      dots.append(at)
      staying.append(index)
    }
    // Then let those that stand aside go back to their position, if none of
    // the others is near it.
    for (own, index) in staying.enumerated() where items[index].held?.offset != .zero {
      let at = dots.remove(at: own)
      let home = fits(items[index].centre, extra: spare) ? items[index].centre : at
      dots.insert(home, at: own)
      centres[index] = home
    }
    return items.indices.map { index in
      if let stay = centres[index] { return stay }
      let item = items[index]
      let centre = fits(item.centre) ? item.centre : spot(beside: item) { fits($0) } ?? item.centre
      dots.append(centre)
      return centre
    }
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
