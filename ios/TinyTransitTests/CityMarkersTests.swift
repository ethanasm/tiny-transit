import Foundation
import Testing
import UIKit
@testable import TinyTransit

/// Zoomed out, a vehicle can lose its badge but never its place on the map.
/// The cases and numbers match `web/src/map/sf-markers.test.ts`.
struct CityMarkersTests {
  private let bounds = CGRect(x: 0, y: 0, width: 390, height: 700)
  private let north = CGPoint(x: 0, y: -1)

  private func around(_ x: Double, _ y: Double, _ side: Double) -> CGRect {
    CGRect(x: x - side / 2, y: y - side / 2, width: side, height: side)
  }

  private func item(_ x: Double, _ y: Double, bus: Bool = false, forward: CGPoint? = nil) -> CityMarkers.Item {
    CityMarkers.Item(centre: CGPoint(x: x, y: y), forward: forward ?? north, isBus: bus,
                     full: around(x, y, 36), mini: around(x, y, 22))
  }

  private func place(_ items: [CityMarkers.Item], blocked: [CGRect] = []) -> [CityMarkers.Placement] {
    CityMarkers.place(items, bounds: bounds, blocked: blocked) { _ in true }
  }

  private func distance(_ p: CGPoint, _ x: Double, _ y: Double) -> Double {
    hypot(Double(p.x) - x, Double(p.y) - y)
  }

  @Test(arguments: [(60.0, [CityMarkers.Tier.full, .full]), (36.0, [.full, .mini]), (18.0, [.mini, .dot])])
  func badgesShrinkAndThenBecomeDots(gap: Double, tiers: [CityMarkers.Tier]) {
    #expect(place([item(100, 100), item(100 + gap, 100)]).map(\.tier) == tiers)
  }

  @Test func oneOfTwoCloseTrainsIsNamedWithTheOthersDotBesideIt() {
    let pair = place([item(100, 100), item(104, 100)])
    #expect(pair.map(\.tier) == [.mini, .dot])
    #expect(distance(pair[1].centre, 104, 100) <= 18.01)
    // Trim the edges, which are allowed to touch.
    #expect(!pair[1].frame.insetBy(dx: 0.01, dy: 0.01).intersects(pair[0].frame))
    // A third train there would be pushed too far, so all three are dots.
    let queue = place([item(100, 100), item(104, 100), item(108, 100)])
    #expect(queue.map(\.tier) == [.dot, .dot, .dot])
  }

  @Test func trainsAtOnePointGetADotEachOnTheirOwnSideOfTheTrack() {
    let east = CGPoint(x: 1, y: 0), west = CGPoint(x: -1, y: 0)
    let placed = place([item(200, 200, forward: east), item(200, 200, forward: west), item(200, 200, forward: east)])
    #expect(placed.map(\.tier) == [.dot, .dot, .dot])
    #expect(placed[0].centre == CGPoint(x: 200, y: 200))
    #expect(distance(placed[1].centre, 200, 193) < 0.01)
    #expect(distance(placed[2].centre, 200, 207) < 0.01)
  }

  @Test func aBusNeverCostsATrainItsBadge() {
    let placed = place([item(100, 100), item(110, 100, bus: true)])
    #expect(placed.map(\.tier) == [.full, .dot])
    #expect(placed[1].centre.x > 118)
  }

  @Test func edgesAndNamesUseASmallerMarker() {
    let name = CGRect(x: 290, y: 290, width: 40, height: 20)
    let placed = place([item(15, 300), item(2, 2), item(200, 300), item(300, 300)],
                       blocked: [CGRect(x: 215, y: 290, width: 60, height: 20), name])
    #expect(placed.map(\.tier) == [.mini, .dot, .mini, .dot])
    // Clear of the name, but still next to its real position.
    #expect(distance(placed[3].centre, 300, 300) <= 18.01)
    #expect(!name.contains(placed[3].centre))
  }

  @Test func aCrowdFallsBackToTheTruePosition() throws {
    let crowd = place([CityMarkers.Item](repeating: item(200, 200), count: 60))
    #expect(crowd.count == 60)
    let last = try #require(crowd.last)
    #expect(last.tier == .dot && last.centre == CGPoint(x: 200, y: 200))
    let buried = CityMarkers.place([item(200, 200)], bounds: bounds, blocked: [around(200, 200, 80)]) { _ in false }
    #expect(buried.map(\.centre) == [CGPoint(x: 200, y: 200)])
  }

  /// A weekday rush: trains in both directions on every line, all at once in
  /// the Market Street subway. The same fixes as `web/src/test/busy-city.ts`.
  private func busyCity(_ rail: CityRail) throws -> [CitySnapshot.Vehicle] {
    let trains = ["J": 6, "K": 8, "L": 10, "M": 10, "N": 16, "T": 10, "F": 10, "CA": 6, "PH": 10, "PM": 8,
                  "Blue": 5, "Green": 5, "Red": 5, "Yellow": 7, "Caltrain": 4]
    var fixes: [CitySnapshot.Vehicle] = []
    var seed = 7
    for route in rail.routes {
      let total = try #require(trains[route.line])
      for direction in [0, 1] {
        let index = try #require(route.directions?.firstIndex(of: direction))
        let path = try #require(CityMotion.lines([route.paths[index]]).first)
        let count = direction == 0 ? (total + 1) / 2 : total / 2
        for n in 0..<count {
          seed = seed * 16807 % 2147483647
          let random = Double(seed) / 2147483647
          let at = pointAt(path, path.length * (Double(n) + 0.1 + 0.8 * random) / Double(count))
          fixes.append(CitySnapshot.Vehicle(
            id: "\(route.line)-\(direction)-\(n)", destination: nil, mode: nil, line: route.line,
            x: at.p.e, y: -at.p.n, angle: atan2(at.t.e, at.t.n) * 180 / .pi, time: 1000, direction: direction))
        }
      }
    }
    return fixes
  }

  @MainActor
  @Test(arguments: [(390.0, 700.0, false), (390, 700, true), (1280, 800, false)])
  func everyTrainInABusyCityIsDrawnAndTappable(width: Double, height: Double, fit: Bool) throws {
    let rail = try BundleData.decode(CityRail.self, "sf/rail.json")
    let modes = Dictionary(rail.routes.map { ($0.line, $0.mode) }, uniquingKeysWith: { a, _ in a })
    let trains = try busyCity(rail)
    #expect(trains.count == 120)
    let fleet = CityVehicles(rail: rail, bus: CityBus(routes: []), styles: [:])
    fleet.separateTracks = true
    // The most markers the map can ever have to place.
    fleet.alwaysStreetRail = true
    var camera = CityCamera()
    camera.resize(CGSize(width: width, height: height))
    if fit { camera.fit() }
    fleet.frame = CGRect(origin: .zero, size: camera.size)
    fleet.update(camera: camera, selected: nil, vehicles: trains, now: 1000)
    _ = UIGraphicsImageRenderer(size: camera.size).image { _ in fleet.draw(fleet.bounds) }
    let visible = trains.filter {
      fleet.bounds.contains(camera.trackPoint($0.x, $0.y, mode: modes[$0.line] ?? "metro"))
        && camera.vehicleAlpha(CityPose($0)) > 0
    }
    #expect(visible.count > 60)
    let boxes = fleet.labelObstacles()
    #expect(boxes.count == visible.count)
    let tapped = boxes.compactMap { fleet.hit(at: CGPoint(x: $0.midX, y: $0.midY)) }
    #expect(Set(tapped) == Set(visible.map(\.key)))
  }

  @MainActor @Test func theNearestDotTakesATapBetweenTwoTrains() {
    let rail = CityRail(routes: [], stops: [], labels: [])
    let fleet = CityVehicles(rail: rail, bus: CityBus(routes: []), styles: [:])
    var camera = CityCamera()
    camera.resize(CGSize(width: 300, height: 200))
    camera.fit()
    camera.zoom(1 / camera.scale)
    fleet.frame = CGRect(origin: .zero, size: camera.size)
    func train(_ id: String, _ x: Double) -> CitySnapshot.Vehicle {
      CitySnapshot.Vehicle(id: id, destination: nil, mode: nil, line: "J", x: x, y: 516, angle: 0, time: 100)
    }
    let west = camera.screen(744, 516), east = camera.screen(756, 516)
    // A station name just above leaves no room for either badge.
    fleet.reserved = [CGRect(x: west.x - 30, y: west.y - 18, width: 72, height: 12)]
    fleet.update(camera: camera, selected: nil, vehicles: [train("west", 744), train("east", 756)], now: 100)
    _ = UIGraphicsImageRenderer(size: camera.size).image { _ in fleet.draw(fleet.bounds) }
    #expect(fleet.hit(at: west) == "west" && fleet.hit(at: east) == "east")
    #expect(fleet.hit(at: CGPoint(x: west.x + 5, y: west.y)) == "west")
    #expect(fleet.hit(at: CGPoint(x: east.x - 5, y: east.y)) == "east")
    // Both padded targets include these points below the dots.
    #expect(fleet.hit(at: CGPoint(x: west.x, y: west.y + 14)) == "west")
    #expect(fleet.hit(at: CGPoint(x: east.x, y: east.y + 14)) == "east")
  }
}
