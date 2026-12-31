import CoreGraphics
import Foundation
import Testing
@testable import TinyTransit

/// Close vehicles keep their markers calm on the city map. The cases and
/// numbers match `sf-markers.test.ts` and `sf-signs.test.ts` on the web.
struct CityMarkerMotionTests {
  private typealias Hold = CityMarkers.Hold
  private let bounds = CGRect(x: 0, y: 0, width: 390, height: 700)

  private func around(_ p: CGPoint, _ side: Double) -> CGRect {
    CGRect(x: p.x - side / 2, y: p.y - side / 2, width: side, height: side)
  }

  private func item(_ x: Double, _ y: Double, held: Hold? = nil, east: Double = 0) -> CityMarkers.Item {
    let p = CGPoint(x: x, y: y)
    return CityMarkers.Item(centre: p, forward: CGPoint(x: east, y: east == 0 ? -1 : 0), isBus: false,
                            full: around(p, 36), small: CGSize(width: 11, height: 11), held: held)
  }

  private func place(_ items: [CityMarkers.Item], blocked: [CGRect] = []) -> [CityMarkers.Placement] {
    CityMarkers.place(items, bounds: bounds, blocked: blocked) { _ in true }
  }

  @Test func aBadgeStaysUntilItIsCoveredAndGrowsOnlyWithRoomToSpare() {
    func second(_ gap: Double, _ held: Hold?) -> CityMarkers.Placement {
      place([item(100, 100, held: Hold(tier: .full)), item(100 + gap, 100, held: held)])[1]
    }
    #expect(second(38, Hold(tier: .dot, ready: true)).tier == .dot)
    #expect(second(38, Hold(tier: .full)).tier == .full)
    #expect(second(35, Hold(tier: .full)).tier == .dot)
    let tight = second(41, Hold(tier: .dot, ready: true))
    #expect(tight.tier == .dot && !tight.wants)
    let waiting = second(44, Hold(tier: .dot))
    #expect(waiting.tier == .dot && waiting.wants)
    #expect(second(44, Hold(tier: .dot, ready: true)).tier == .full)
  }

  @Test func theVehicleWithTheBadgeKeepsItWhateverTheOrder() {
    let pair = place([item(100, 100, held: Hold(tier: .dot, ready: true)), item(130, 100, held: Hold(tier: .full))])
    #expect(pair.map(\.tier) == [.dot, .full])
  }

  @Test func aDotStaysOnItsSideUntilItsPositionIsWellClear() {
    func dots(_ items: [CityMarkers.Item]) -> [CGPoint] {
      CityMarkers.dots(items, bounds: bounds, avoiding: []) { _ in true }
    }
    let first = item(200, 200, held: Hold(tier: .dot))
    let beside = Hold(tier: .dot, offset: CGPoint(x: 0, y: 12))
    #expect(dots([first, item(205, 200, held: beside)])[1] == CGPoint(x: 205, y: 212))
    #expect(dots([first, item(213, 200, held: beside)])[1] == CGPoint(x: 213, y: 212))
    #expect(dots([first, item(216, 200, held: beside)])[1] == CGPoint(x: 216, y: 200))
    let moved = dots([first, item(200, 212, held: Hold(tier: .dot)), item(200, 200, held: beside)])[2]
    #expect(moved.y > 199.99)
    // A badge that stood far off leaves no dot out there.
    let home = dots([first, item(200, 200, held: Hold(tier: .full, offset: CGPoint(x: 120, y: 0)))])[1]
    #expect(hypot(Double(home.x) - 200, Double(home.y) - 200) < 28.01)
    // One on its way back never pushes out a dot that is there, whichever comes first.
    #expect(dots([item(205, 200, held: beside), first]) == [CGPoint(x: 205, y: 212), CGPoint(x: 200, y: 200)])
  }

  @Test func twoTrainsCreepPastEachOtherWithoutAJump() {
    var motion = CityMarkerMotion()
    var last: [(offset: CGPoint, scale: Double, tier: CityMarkers.Tier)] = []
    var changes = 0, step = 0.0, growth = 0.0
    for f in 0..<1800 {
      let clock = Double(f) / 30, travel = Double(f) / 15
      let xs = [60 - travel, travel - 60]
      let items = xs.indices.map { i in
        item(200 + xs[i] + sin(Double(f) / 3 + 3 * Double(i)) / 2, 200 + Double(i),
             held: motion.held("\(i)", at: clock, scale: 1), east: i == 0 ? -1 : 1)
      }
      let placed = place(items)
      let drawn = motion.step(items.indices.map {
        CityMarkerMotion.Item(id: "\($0)", centre: items[$0].centre, world: items[$0].centre, full: 1, placement: placed[$0])
      }, at: clock, scale: 1, reduced: false)
      let now = items.indices.map { i in
        (offset: CGPoint(x: drawn[i].centre.x - items[i].centre.x, y: drawn[i].centre.y - items[i].centre.y),
         scale: drawn[i].scale, tier: placed[i].tier)
      }
      for (a, b) in zip(last, now) {
        if a.tier != b.tier { changes += 1 }
        step = max(step, hypot(Double(a.offset.x - b.offset.x), Double(a.offset.y - b.offset.y)))
        growth = max(growth, abs(a.scale - b.scale))
      }
      last = now
    }
    #expect(changes > 0 && changes <= 8)
    #expect(step > 0 && step < 4)
    #expect(growth < 0.1)
  }

  @Test func aSmallCorrectionIsSlidToUnlessMotionIsReduced() {
    func draw(_ x: Double, _ clock: Double, _ motion: inout CityMarkerMotion, reduced: Bool = false) -> Double {
      let marker = item(x, 100)
      let items = [CityMarkerMotion.Item(id: "a", centre: marker.centre, world: marker.centre, full: 1, placement: place([marker])[0])]
      return Double(motion.step(items, at: clock, scale: 1, reduced: reduced)[0].centre.x)
    }
    var near = CityMarkerMotion()
    #expect(draw(100, 0, &near) == 100 && !near.moving)
    #expect(draw(120, 0.033, &near) < 105)
    #expect(near.moving)
    for n in 2..<30 { _ = draw(120, Double(n) * 0.033, &near) }
    #expect(draw(120, 1, &near) == 120 && !near.moving)
    #expect(draw(200, 1.033, &near) == 200)
    // No frames are drawn while nothing moves. The next change still glides.
    #expect(draw(220, 16, &near) < 205)
    #expect(near.moving)
    var reduced = CityMarkerMotion()
    _ = draw(100, 0, &reduced, reduced: true)
    #expect(draw(120, 0.033, &reduced, reduced: true) == 120 && !reduced.moving)
  }

  /// Reduce Motion draws no frames to wait for.
  @Test func aMarkerGrowsAtTheNextReportWithReducedMotion() {
    var motion = CityMarkerMotion()
    func second(_ x: Double, at clock: Double) -> CityMarkers.Tier {
      motion.show("", scale: 1, reduced: true)
      let items = [100, x].enumerated().map { item($1, 100, held: motion.held("\($0)", at: clock, scale: 1)) }
      let placed = place(items)
      _ = motion.step(items.indices.map {
        CityMarkerMotion.Item(id: "\($0)", centre: items[$0].centre, world: items[$0].centre, full: 1, placement: placed[$0])
      }, at: clock, scale: 1, reduced: true)
      #expect(!motion.moving)
      return placed[1].tier
    }
    #expect(second(104, at: 0) != .full)
    #expect(second(200, at: 15) == .full)
  }

  @Test func aVehicleThatCannotHaveMoreRoomStopsAskingForFrames() {
    var motion = CityMarkerMotion()
    let name = CGRect(x: 90, y: 85, width: 40, height: 8)
    func moving(at clock: Double) -> Bool {
      let marker = item(100, 100, held: motion.held("a", at: clock, scale: 1) ?? Hold(tier: .dot))
      let placed = place([marker], blocked: [name])[0]
      _ = motion.step([.init(id: "a", centre: marker.centre, world: marker.centre, full: 1, placement: placed)],
                      at: clock, scale: 1, reduced: false)
      return motion.moving
    }
    #expect(moving(at: 0))
    #expect(moving(at: 1))
    #expect(!moving(at: 1.3))
  }

  private static let head = CGPoint(x: 100, y: 100)
  private static func spot(_ key: Int, _ dx: Double, _ dy: Double) -> CitySignMotion.Spot {
    .init(id: "a", key: key, frame: CGRect(x: 90 + dx, y: 90 + dy, width: 20, height: 20), head: head)
  }
  private let spots = [spot(0, 0, -30), spot(1, 30, 0), spot(4, 30, 120)]

  private func sign(_ motion: inout CitySignMotion, _ clock: Double, covered: Set<Int> = [], reduced: Bool = false) -> CitySignMotion.Sign? {
    let frames = spots.indices.filter { covered.contains($0) }.map { spots[$0].frame }
    return motion.step(spots, heads: [(id: "a", at: Self.head)], at: clock, scale: 8, reduced: reduced) { frame, _ in
      !frames.contains { $0.intersects(frame) }
    }.first
  }

  @Test func aStreetBadgeKeepsItsPlaceThenSlidesOrFades() throws {
    var motion = CitySignMotion()
    let first = try #require(sign(&motion, 0))
    #expect(first.spot == 0 && first.opacity == 1 && !motion.moving)
    let slid = try #require(sign(&motion, 0.033, covered: [0]))
    #expect(slid.spot == 1 && slid.opacity == 1 && motion.moving)
    #expect(hypot(Double(slid.centre.x) - 100, Double(slid.centre.y) - 70) < 6)
    for n in 2..<30 { _ = sign(&motion, Double(n) * 0.033, covered: [0]) }
    // It doesn't hurry back once its first place is free again.
    let settled = try #require(sign(&motion, 1))
    #expect(settled.spot == 1 && settled.centre == CGPoint(x: 130, y: 100) && !motion.moving)
    let far = try #require(sign(&motion, 1.02, covered: [0, 1]))
    #expect(far.spot == 2 && far.opacity < 0.2)
    let gone = try #require(sign(&motion, 1.03, covered: [0, 1, 2]))
    #expect(gone.spot == nil)
    #expect(sign(&motion, 1.4, covered: [0, 1, 2]) == nil)
    #expect(!motion.moving)
  }

  @Test func aStreetBadgeStillSlidesAfterARest() throws {
    var motion = CitySignMotion()
    _ = sign(&motion, 0)
    let slid = try #require(sign(&motion, 15, covered: [0]))
    #expect(motion.moving)
    #expect(hypot(Double(slid.centre.x) - 100, Double(slid.centre.y) - 70) < 6)
  }

  @Test func aBusNeverCostsATrainItsStreetBadge() {
    var motion = CitySignMotion()
    func spot(_ id: String, _ key: Int, _ dx: Double) -> CitySignMotion.Spot {
      .init(id: id, key: key, frame: CGRect(x: 90 + dx, y: 90, width: 20, height: 20), head: Self.head, isBus: id == "bus")
    }
    let bus = [spot("bus", 0, 10), spot("bus", 1, 60)], train = spot("train", 0, 0)
    _ = motion.step(bus, heads: [(id: "bus", at: Self.head)], at: 0, scale: 8, reduced: false) { _, _ in true }
    let signs = motion.step(bus + [train], heads: [(id: "bus", at: Self.head), (id: "train", at: Self.head)],
                            at: 0.033, scale: 8, reduced: false) { _, _ in true }
    #expect(signs.map(\.spot) == [1, 2])
  }

  @Test func aStreetBadgeMovesAtOnceWithReducedMotion() throws {
    var motion = CitySignMotion()
    _ = sign(&motion, 0, reduced: true)
    let moved = try #require(sign(&motion, 0.033, covered: [0], reduced: true))
    #expect(moved.spot == 1 && moved.centre == CGPoint(x: 130, y: 100) && !motion.moving)
  }
}
