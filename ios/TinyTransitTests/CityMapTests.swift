import Foundation
import Testing
import UIKit
@testable import TinyTransit

struct CityMapTests {
  @Test func zoomAnchorsThePinchAndFitCoversTheNetwork() {
    var camera = CityCamera()
    camera.resize(CGSize(width: 390, height: 844))
    let start = camera.screen(900, 624)
    camera.zoom(3, at: start)
    let end = camera.screen(900, 624)
    #expect(abs(start.x - end.x) < 0.001)
    #expect(abs(start.y - end.y) < 0.001)
    camera.pan(CGPoint(x: 24, y: -30))
    #expect(abs(camera.screen(900, 624).x - end.x - 24) < 0.001)
    camera.fit()
    for size in [CGSize(width: 390, height: 844), CGSize(width: 844, height: 390), CGSize(width: 1024, height: 1366)] {
      camera.resize(size)
      #expect(camera.scale == camera.fitScale)
      #expect(camera.centre == CGPoint(x: 750, y: 540))
      #expect(camera.screen(0, 0).x >= -0.001 && camera.screen(0, 0).y >= -0.001)
      #expect(camera.screen(1500, 1080).x <= size.width + 0.001)
      #expect(camera.screen(1500, 1080).y <= size.height + 0.001)
    }
  }

  @Test func tilesClampAtTheEdgeAndUseTheFullOverviewWhenZoomedOut() {
    var camera = CityCamera()
    camera.resize(CGSize(width: 390, height: 844))
    camera.fit()
    #expect(camera.tiles(pixelRatio: 3).isEmpty)
    camera.zoom(100)
    camera.pan(CGPoint(x: -1e5, y: -1e5))
    let visible = camera.tiles(pixelRatio: 3)
    let corner = CityCamera.Tile(level: 3, col: 23, row: 16)
    #expect(visible.contains(corner))
    #expect(corner.path == "sf/z3/23_16.jpg")
    #expect(corner.rect == CGRect(x: 1472, y: 1024, width: 28, height: 56))
    #expect(visible.allSatisfy { $0.level == 3 && $0.col <= 23 && $0.row <= 16 })
  }

  @Test func stopTapUsesTheCurrentProjectionAndPicksNearest() {
    let stop = CityRail.Stop(name: "4th & King", x: 1057, y: 487, lines: ["Caltrain"])
    let next = CityRail.Stop(name: "King", x: 1060, y: 489, lines: ["N"])
    let rail = CityRail(routes: [], stops: [next, stop], labels: [])
    var camera = CityCamera()
    camera.resize(CGSize(width: 390, height: 844))
    let point = camera.screen(stop.x, stop.y)
    camera.zoom(2, at: point)
    #expect(rail.closest(to: point, camera: camera) == stop)
    #expect(rail.closest(to: .zero, camera: camera) == nil)
  }

  @Test func cityVehiclesAreNotRetainedIndefinitelyDuringOutages() throws {
    let row = #"{"vehicles":[{"line":"Caltrain","x":123,"y":222,"angle":-120,"time":1000}]}"#
    let feed = try JSONDecoder().decode(CitySnapshot.self, from: Data(row.utf8))
    let car = try #require(feed.vehicles.first)
    #expect(car.opacity(at: 1179) == 1)
    #expect(car.opacity(at: 1180) == 0.45)
    #expect(car.opacity(at: 1600) == 0)
    #expect(LiveSource(baseURL: AppConfig.defaultBaseURL).url("sf-vehicles").path == "/api/sf-vehicles")
  }

  @MainActor @Test func bundledCityMapHasAllFiveModesAndStopsOnTheMap() throws {
    let network = try BundleData.decode(CityRail.self, "sf/rail.json")
    let lines = Set(network.routes.map(\.line))
    #expect(Set(network.routes.map(\.mode)) == ["metro", "f", "cable", "train", "bart"])
    #expect(network.stops.count > 200)
    #expect(network.stops.allSatisfy { stop in
      !stop.name.isEmpty && !stop.lines.isEmpty && lines.isSuperset(of: stop.lines)
        && (0...1500).contains(stop.x) && (0...1080).contains(stop.y)
    })
    #expect(network.routes.allSatisfy { !$0.paths.isEmpty && $0.paths.allSatisfy { $0.count >= 2 } })
    #expect(UIImage(named: "caltrain") != nil)
    let overview = try #require(UIImage(contentsOfFile: BundleData.url("sf/overview.jpg").path))
    #expect(overview.size == CityCamera.extent)
    for level in 0...3 {
      let key = CityCamera.Tile(level: level, col: (1500 << level) / 512, row: (1080 << level) / 512)
      let edge = try #require(UIImage(contentsOfFile: BundleData.url(key.path).path))
      #expect(edge.size.width == key.rect.width * Double(1 << level))
      #expect(edge.size.height == key.rect.height * Double(1 << level))
    }
  }
}
