import CoreGraphics
import Foundation

/// A critically damped spring. It sets off gently, never overshoots and is
/// there in about 0.4 s. A new goal on the way only bends its course.
struct Spring: Equatable {
  var at: Double
  var velocity = 0.0

  func moved(to goal: Double, after seconds: Double) -> Spring {
    let pull = 12.0
    let off = at - goal, push = (velocity + pull * off) * seconds, fade = exp(-pull * seconds)
    return Spring(at: goal + (off + push) * fade, velocity: (velocity - pull * push) * fade)
  }

  /// The time to move on by, `gap` after the last frame. Once all is still no
  /// frames are drawn, so the first change after a rest starts from now
  /// instead of being over at once.
  static func elapsed(_ gap: Double, moving: Bool) -> Double {
    max(0, moving ? gap : min(gap, 1.0 / 30))
  }

  func settled(at goal: Double, within: Double) -> Bool {
    abs(at - goal) < within && abs(velocity) * 0.05 < within
  }
}

/// Remembers the marker each vehicle has on the zoomed-out city map from frame
/// to frame, and eases what is drawn. Mirrors `MarkerMotion` in `sf-markers.ts`.
struct CityMarkerMotion {
  struct Item {
    let id: String
    let centre: CGPoint
    /// Its position on the map, to notice a correction.
    let world: CGPoint
    /// The scale of its full badge.
    let full: Double
    let placement: CityMarkers.Placement
  }

  struct Drawn: Equatable {
    var centre: CGPoint
    var scale: Double
  }

  /// The scale of a dot next to the badges'.
  static let dotScale = 0.3
  /// Halfway between the two, both are solid. From here down a marker is
  /// tapped as a dot, so there is exactly one of the two targets at any moment.
  static let tapsAsDot = 0.42
  /// There must be room for a bigger marker for this long before a vehicle takes it.
  private static let dwell = 0.9
  /// Keep drawing this much longer, for one that is ready to have its turn.
  /// Names are only laid out when the map updates, so one that is held back by
  /// a name takes its turn then.
  private static let turn = 0.3
  /// A corrected position up to this many points away is slid to. A longer one
  /// is not: it would cross the map.
  private static let slide = 40.0

  private struct State {
    var hold: CityMarkers.Hold
    var x, y: Spring
    /// From 0, a dot, through 1, the mini badge, to 2, the full one.
    var grown: Spring
    /// When there first was room for a bigger marker.
    var since: Double?
    var world: CGPoint
  }

  private var states: [String: State] = [:]
  private var last = 0.0
  private var scale = 0.0
  private var shown = ""
  private var reduced = false
  /// Something still has to move, so another frame is needed.
  private(set) var moving = false

  /// Whether the zoom went from `a` to `b` in one go, unlike in a pinch.
  static func jumped(_ a: Double, _ b: Double) -> Bool { a > 0 && abs(log(b / a)) > 0.2 }

  /// Forget every marker when something else is shown, or the zoom jumps.
  mutating func show(_ what: String, scale: Double, reduced: Bool) {
    if what != shown || Self.jumped(self.scale, scale) { states.removeAll() }
    shown = what
    self.reduced = reduced
  }

  /// What a vehicle holds, going into the layout at `clock`.
  func held(_ id: String, at clock: Double, scale: Double) -> CityMarkers.Hold? {
    guard let state = states[id] else { return nil }
    var hold = state.hold
    // Zooming makes and takes room for everything at once, so don't wait then.
    // With reduced motion there may be no other frame until the next report.
    hold.ready = reduced || scale != self.scale || state.since.map { clock - $0 >= Self.dwell } ?? false
    return hold
  }

  /// Take in the layout for `clock` and say what to draw for each item. A
  /// vehicle that was not there before starts out in its place.
  mutating func step(_ items: [Item], at clock: Double, scale: Double, reduced: Bool) -> [Drawn] {
    let seconds = Spring.elapsed(clock - last, moving: moving)
    var next: [String: State] = [:]
    moving = false
    var drawn: [Drawn] = []
    for item in items {
      let placement = item.placement
      let dx = Double(placement.centre.x - item.centre.x), dy = Double(placement.centre.y - item.centre.y)
      let grown = Double(2 - placement.tier.rawValue)
      let was = states[item.id]
      var state = State(hold: .init(tier: placement.tier, offset: CGPoint(x: dx, y: dy)), x: Spring(at: dx),
                        y: Spring(at: dy), grown: Spring(at: grown), since: nil, world: item.world)
      if placement.wants { state.since = was?.since ?? clock }
      if let was, !reduced {
        var x = was.x, y = was.y
        let slipX = Double(was.world.x - item.world.x) * scale, slipY = Double(was.world.y - item.world.y) * scale
        let far = hypot(slipX, slipY)
        if far > 3 && far <= Self.slide {
          x.at += slipX
          y.at += slipY
        }
        x = x.moved(to: dx, after: seconds)
        y = y.moved(to: dy, after: seconds)
        let size = was.grown.moved(to: grown, after: seconds)
        if !x.settled(at: dx, within: 0.2) || !y.settled(at: dy, within: 0.2) || !size.settled(at: grown, within: 0.02) {
          state.x = x
          state.y = y
          state.grown = size
          moving = true
        }
      }
      if let since = state.since, !reduced, clock - since < Self.dwell + Self.turn { moving = true }
      next[item.id] = state
      drawn.append(Drawn(centre: CGPoint(x: item.centre.x + state.x.at, y: item.centre.y + state.y.at),
                         scale: Self.size(state.grown.at, full: item.full)))
    }
    states = next
    last = clock
    self.scale = scale
    return drawn
  }

  private static func size(_ grown: Double, full: Double) -> Double {
    let mini = CityMarkers.miniScale
    return grown < 1 ? dotScale + (mini - dotScale) * grown : mini + (full - mini) * (grown - 1)
  }
}

/// The route badges beside full-size vehicles at street zoom. Each keeps its
/// place until something is in the way, slides to a new one nearby, and fades
/// in and out. Mirrors `SignMotion` in `sf-signs.ts`.
struct CitySignMotion {
  struct Spot {
    let id: String
    /// Which car and which side of it: the same place from one frame to the next.
    let key: Int
    let frame: CGRect
    /// The front of the vehicle, which the badge moves along with.
    let head: CGPoint
    /// Rail comes first: a bus never costs a train its badge.
    var isBus = false
  }

  struct Sign {
    /// Index into the spots given for this frame. Nil while it fades out.
    let spot: Int?
    let id: String
    let centre: CGPoint
    let opacity: Double
  }

  /// A badge that lost its place needs this much to spare around a new one.
  private static let spare = 2.0
  /// It slides to a place this close and fades across to one further off.
  private static let slide = 70.0
  private static let fade = 0.2

  private struct State {
    var key: Int?
    var x = Spring(at: 0), y = Spring(at: 0)
    var opacity = 1.0
  }

  private var states: [String: State] = [:]
  private var last = 0.0
  private var scale = 0.0
  private(set) var moving = false

  /// `spots` come best first for each vehicle. `heads` has every vehicle in
  /// view, also one without a single spot. `isFree` checks a frame against the
  /// names and vehicles for the given id.
  mutating func step(_ spots: [Spot], heads: [(id: String, at: CGPoint)], at clock: Double, scale: Double, reduced: Bool,
                     isFree: (CGRect, String) -> Bool) -> [Sign] {
    if CityMarkerMotion.jumped(self.scale, scale) { states.removeAll() }
    var chosen: [String: Int] = [:]
    var taken: [CGRect] = []
    func clear(_ frame: CGRect, _ id: String) -> Bool {
      isFree(frame, id) && !taken.contains { $0.intersects(frame) }
    }
    let places = Dictionary(grouping: spots.indices) { spots[$0].id }
    for isBus in [false, true] {
      for (index, spot) in spots.enumerated() where spot.isBus == isBus {
        guard let key = states[spot.id]?.key, key == spot.key,
              clear(spot.frame.insetBy(dx: 3, dy: 3), spot.id) else { continue }
        chosen[spot.id] = index
        taken.append(spot.frame)
      }
      for (id, _) in heads where chosen[id] == nil {
        guard var all = places[id], spots[all[0]].isBus == isBus else { continue }
        let was = states[id]
        if let was, was.key != nil {
          // Of the other places, a badge moves to the closest.
          func away(_ i: Int) -> Double {
            let spot = spots[i]
            return hypot(Double(spot.frame.midX - spot.head.x) - was.x.at, Double(spot.frame.midY - spot.head.y) - was.y.at)
          }
          all.sort { (away($0), $0) < (away($1), $1) }
        }
        let lost = was != nil && was?.key == nil && scale == self.scale
        let inset = lost ? 1 - Self.spare : 1
        guard let index = all.first(where: { clear(spots[$0].frame.insetBy(dx: inset, dy: inset), id) }) else { continue }
        chosen[id] = index
        taken.append(spots[index].frame)
      }
    }

    let seconds = Spring.elapsed(clock - last, moving: moving)
    let step = reduced ? 1 : seconds / Self.fade
    let opening = states.isEmpty
    var next: [String: State] = [:]
    var signs: [Sign] = []
    moving = false
    for (id, head) in heads {
      let was = states[id]
      guard let index = chosen[id] else {
        // Remember that it has none, and fade out the badge it had.
        var state = was ?? State(opacity: 0)
        state.key = nil
        state.opacity = max(0, state.opacity - step)
        next[id] = state
        guard state.opacity > 0 else { continue }
        moving = true
        signs.append(Sign(spot: nil, id: id, centre: CGPoint(x: head.x + state.x.at, y: head.y + state.y.at), opacity: state.opacity))
        continue
      }
      let spot = spots[index]
      let x = Double(spot.frame.midX - head.x), y = Double(spot.frame.midY - head.y)
      var state = State(key: spot.key, x: Spring(at: x), y: Spring(at: y))
      if let was {
        let far = hypot(x - was.x.at, y - was.y.at) > Self.slide
        state.opacity = min(1, (far ? 0 : was.opacity) + step)
        // The gap grows with the zoom, and has to keep up with it.
        if was.opacity > 0, !far, !reduced, was.key != spot.key || scale == self.scale {
          let easedX = was.x.moved(to: x, after: seconds), easedY = was.y.moved(to: y, after: seconds)
          if !easedX.settled(at: x, within: 0.2) || !easedY.settled(at: y, within: 0.2) {
            state.x = easedX
            state.y = easedY
            moving = true
          }
        }
      } else if !opening {
        state.opacity = min(1, step)
      }
      if state.opacity < 1 { moving = true }
      next[id] = state
      signs.append(Sign(spot: index, id: id, centre: CGPoint(x: head.x + state.x.at, y: head.y + state.y.at), opacity: state.opacity))
    }
    states = next
    last = clock
    self.scale = scale
    return signs
  }
}
