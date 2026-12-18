import CoreGraphics
import Foundation
import Testing
@testable import TinyTransit

/// The map scene moves its vehicles itself, every frame, from the fleet. It used to redraw them
/// where the feed had them when a snapshot came, and they stood still in between.
@MainActor
@Suite("Vehicles on the map")
struct MapSceneMotionTests {
  /// A clock the test moves. It stands for both the server's clock and the device's own: the motion
  /// clock runs on the device's and is pulled toward the server's.
  private final class TestClock {
    var t = 0.0
  }

  /// The scene on the recorded corridor and the shipped map, the recorded snapshot taken at its own time.
  private func scene() throws -> (scene: MapScene, clock: TestClock, snapshot: Snapshot) {
    let f = try Repo.fixture("recorded")
    let manifest = try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json")
    let clock = TestClock()
    clock.t = f.snapshot.generatedAt
    let scene = MapScene(
      geometry: MapGeometry(manifest: manifest, staticData: f.staticData), size: CGSize(width: 390, height: 844), realClock: { clock.t })
    scene.serverNow = { clock.t }
    scene.take(f.snapshot)
    return (scene, clock, f.snapshot)
  }

  private func dist(_ a: Pt, _ b: Pt) -> Double { hypot(a.x - b.x, a.y - b.y) }

  @Test func drawsTheSnapshotsVehiclesAsSoonAsItIsTaken() throws {
    let s = try scene()
    #expect(s.scene.drawnVehicles.count > 20)
  }

  @Test func marketBusFixesUseTheStreetMapAndStopAtTheLastReport() throws {
    let s = try scene()
    let geo = s.scene.geometry
    let area = drawnArea(s.scene.cam.drawn, width: geo.manifest.width, height: geo.manifest.height)
    func report(_ x: Double, _ time: Double) -> MarketBus {
      let p = unproject(geo.manifest, Pt(x: x, y: 4_000))
      return MarketBus(id: "ggt:1", line: "GG:101", destination: nil, time: time, lat: p.lat, lon: p.lon, bearing: 90)
    }
    let first = try #require(MarketBusRun(report(10_000, 10), previous: nil, geometry: geo, area: area, now: 10, reduced: false))
    let next = try #require(MarketBusRun(report(10_100, 20), previous: first, geometry: geo, area: area, now: 20, reduced: false))
    #expect(abs(next.position(25).x - 10_050) < 0.001)
    #expect(abs(next.position(60).x - 10_100) < 0.001)
    #expect(next.target.level == .street)
    #expect(next.target.screenAngle == geo.screenAngle(of: bearingVector(90)))
    let reduced = try #require(MarketBusRun(report(10_100, 20), previous: first, geometry: geo, area: area, now: 20, reduced: true))
    #expect(reduced.position(20) == next.target)
  }

  @Test func regionalBusFeedAndSpriteVariants() throws {
    let client = LiveSource(baseURL: AppConfig.defaultBaseURL)
    #expect(client.url("sf-vehicles", buses: "regional").query == "buses=regional")
    let data = Data(#"{"vehicles":[{"id":"samtrans:1","line":"SM:292","time":33,"lat":37.78,"lon":-122.4,"bearing":90}]}"#.utf8)
    let feed = try JSONDecoder().decode(MarketBusFeed.self, from: data)
    let bus = try #require(feed.vehicles.first)
    #expect(bus.agency == .samTrans)
    #expect(bus.route == "292")
    let variants: [(RegionalBus, [SpriteName])] = [
      (.goldenGate, [.gg, .ggRear, .ggSide]), (.samTrans, [.sm, .smRear, .smSide])
    ]
    for (agency, sprites) in variants {
      let names = [180.0, 0.0, 90.0].flatMap { angle in
        trainLook(mode: .bus, cars: 1, view: viewFor(angle), screenAngle: angle, regional: agency).cars
      }
      #expect(names == sprites)
    }
  }

  @Test func vehiclesMoveBetweenSnapshots() throws {
    let s = try scene()
    s.scene.update(0)
    let before = s.scene.drawnVehicles
    // No new snapshot: only time passes, on both clocks.
    var moved = Set<String>()
    var last = before
    let pxPerSec = 31.0 * s.scene.manifest.pxPerMetre  // BART's cap, 110 km/h, on the map
    for _ in 0..<4 {
      s.clock.t += 2.5
      s.scene.update(0)
      let now = s.scene.drawnVehicles
      for (id, p) in now {
        guard let was = last[id] else { continue }
        let d = dist(was.at, p.at)
        if d > 0.5 { moved.insert(id) }
        #expect(d <= pxPerSec * 2.5, "\(id) moved \(d) px in 2.5 s")
      }
      last = now
    }
    #expect(moved.count >= 10, "only \(moved.count) of \(before.count) vehicles moved in 10 s")
  }

  @Test func theVehiclesTheCardReadsAreWhereTheMapDrawsThem() throws {
    // The card, the results and the strip go by movedVehicles: where each is drawn, not its last fix.
    let s = try scene()
    s.clock.t += 10
    s.scene.update(0)
    let moved = s.scene.movedVehicles
    let feed = Dictionary(s.snapshot.vehicles.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    #expect(Set(moved.keys) == Set(s.scene.drawnVehicles.keys))
    let off = moved.values.filter { v in
      guard let f = feed[v.id] else { return false }
      return abs(v.lat - f.lat) + abs(v.lon - f.lon) > 1e-6
    }
    #expect(off.count >= 10, "only \(off.count) of \(moved.count) are drawn away from their fix after 10 s")
  }

  @Test func theSameInstantDrawsTheSamePlaces() throws {
    let s = try scene()
    s.scene.update(0)
    let a = s.scene.drawnVehicles
    s.scene.update(0)
    let b = s.scene.drawnVehicles
    #expect(a.count == b.count)
    for (id, p) in a {
      let q = try #require(b[id])
      #expect(dist(p.at, q.at) < 0.01)
    }
  }
}
