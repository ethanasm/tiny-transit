import Foundation
import SpriteKit
import Testing
@testable import TinyTransit

struct BundledMapTests {
  @Test func bundledArtMatchesTheBuildAndProjection() throws {
    let base = try BundleData.manifest()
    let reference = try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json")
    #expect(base == reference)
    #expect(!base.levels.isEmpty)
    #expect(base.levels.allSatisfy { $0.path.hasPrefix("lidar/") })
    #expect((try? BundleData.url("map")) == nil)
    let extent = try Repo.data("web/public/lidar/extent.json")
    let expected = try #require(parseExtent(extent, width: reference.width, height: reference.height))
    #expect(BundleData.extent(base) == expected)
  }

  @Test func nightWindowsIncludeTheFerryBuildingClock() throws {
    let art = try BundleData.manifest()
    let windows = BundleData.windows(art)
    let ferry = ImageRect(x0: 10300, y0: 23900, x1: 10500, y1: 24300)
    var clock = false
    var panes = 0
    for tile in visibleTiles(art, level: 0, rect: ferry) {
      windows.forEach(near: tile) { pane in
        if pane.tone == 4 { clock = true } else { panes += 1 }
      }
    }
    #expect(clock)
    #expect(panes > 0)
  }

  @MainActor @Test func lightingChangesKeepCameraVehiclesAndRails() async throws {
    let m = try BundleData.manifest()
    let f = try Repo.fixture("recorded")
    let geo = MapGeometry(manifest: m, staticData: f.staticData)
    let tracks = Tracks(geometry: geo)
    let drawn = try #require(BundleData.extent(m))
    let layers = try Repo.railLayers(geo, drawn: drawn, tracks: tracks, deck: FourthStreetDeck(tracks))
    let scene = MapScene(geometry: geo, size: CGSize(width: 390, height: 844), extent: drawn, reduceMotion: true)
    scene.receive(layers)
    func checkRailLayers() throws {
      let rails = try #require(scene.childNode(withName: "//surfaceRails"))
      let strokes = rails.children.compactMap { $0 as? SKShapeNode }
      let portals = rails.children.filter { !($0 is SKShapeNode) }
      #expect(!strokes.isEmpty)
      #expect(strokes.allSatisfy {
        let z = rails.zPosition + $0.zPosition
        return z > 2.3 && z < TunnelVeil.z
      })
      #expect(portals.count == 3)  // Only Muni has surface portals.
      #expect(portals.allSatisfy { rails.zPosition + $0.zPosition > TunnelVeil.z })
    }
    scene.serverNow = { f.snapshot.generatedAt }
    scene.take(f.snapshot)
    scene.pan(by: 42, 60)
    let before = scene.cam
    let vehicles = Set(scene.drawnVehicles.keys)
    try checkRailLayers()
    await scene.setNight(true)
    #expect(scene.night)
    try checkRailLayers()
    #expect(scene.cam == before)
    #expect(Set(scene.drawnVehicles.keys) == vehicles)
    await scene.setNight(false)
    #expect(!scene.night)
    try checkRailLayers()
    #expect(scene.cam == before)
    #expect(Set(scene.drawnVehicles.keys) == vehicles)
  }
}
