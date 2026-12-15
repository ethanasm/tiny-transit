import Foundation
import Testing
@testable import TinyTransit

struct LightingTests {
  @Test func pacificSunriseAndSunset() throws {
    let iso = ISO8601DateFormatter()
    for (stamp, night) in [
      ("2026-12-14T15:15:00Z", true), ("2026-12-14T15:20:00Z", false),
      ("2026-12-15T00:50:00Z", false), ("2026-12-15T00:57:00Z", true),
      ("2026-06-21T12:45:00Z", true), ("2026-06-21T12:51:00Z", false),
      ("2026-06-22T03:32:00Z", false), ("2026-06-22T03:38:00Z", true),
    ] {
      let date = try #require(iso.date(from: stamp))
      #expect(Lighting.auto.isNight(at: date) == night, "\(stamp)")
      #expect(!Lighting.day.isNight(at: date))
      #expect(Lighting.night.isNight(at: date))
    }
  }

  @Test func panesCrossJoinsAndStayAtTheSameCoordinates() throws {
    let m = try Repo.decode(MapManifest.self, "web/public/map/manifest.json")
    let file = WindowIndex.File(width: m.width, height: m.height, panes: [[510, 60, 8, 10, 2, 1], [5], [510, 60, 0, 10, 2, 1]])
    let windows = WindowIndex(file, manifest: m)
    let other = WindowIndex(file, manifest: try Repo.placeholderManifest)
    for level in m.levels.indices {
      for tile in visibleTiles(m, level: level, rect: ImageRect(x0: 508, y0: 50, x1: 515, y1: 70)) {
        var x: [Double] = []
        windows.forEach(near: tile) { x.append($0.x) }
        #expect(x == [510])
        other.forEach(near: tile) { _ in Issue.record("windows for different art") }
      }
    }
  }

  @MainActor @Test func changingLightingKeepsCameraAndVehicles() async throws {
    let m = try Repo.decode(MapManifest.self, "web/public/map/manifest.json")
    let f = try Repo.fixture("recorded")
    let scene = MapScene(geometry: MapGeometry(manifest: m, staticData: f.staticData), size: CGSize(width: 390, height: 844), reduceMotion: true)
    scene.serverNow = { f.snapshot.generatedAt }
    scene.take(f.snapshot)
    scene.pan(by: 42, 60)
    let before = scene.cam
    let vehicles = Set(scene.drawnVehicles.keys)
    #expect(!vehicles.isEmpty)
    for night in [true, false, true] {
      await scene.setNight(night)
      #expect(scene.night == night)
      #expect(scene.cam == before)
      #expect(Set(scene.drawnVehicles.keys) == vehicles)
    }
  }
}
