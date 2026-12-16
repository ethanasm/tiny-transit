import Foundation
import SpriteKit
import Testing
@testable import TinyTransit

struct MapStyleTests {
  @Test func bundledArtMatchesTheBuildAndProjection() throws {
    let base = try BundleData.manifest()
    let art = try BundleData.decode(MapManifest.self, "lidar/manifest.json")
    let reference = try Repo.decode(MapManifest.self, "web/public/map/manifest.json")
    #expect(MapStyle.aligned(art, with: reference))
    let extent = try Repo.data("web/public/map/extent.json")
    let expected = try #require(parseExtent(extent, width: reference.width, height: reference.height))
    #expect(BundleData.extent(base) == expected)
    #if DEBUG
    #expect(MapStyle.base == .classic)
    #expect(base == reference)
    #else
    #expect(MapStyle.base == .lidar)
    #expect(MapStyle(rawValue: "classic") == nil)
    #expect(base == art)
    #expect((try? BundleData.url("map")) == nil)
    #endif
  }

  @Test func sameGeometryAndSeparateTileTree() throws {
    let base = try Repo.decode(MapManifest.self, "web/public/map/manifest.json")
    var art = base
    for i in art.levels.indices {
      art.levels[i].path = base.levels[i].path.replacingOccurrences(of: "map/", with: "lidar/")
    }
    #expect(MapStyle.aligned(art, with: base))
    #expect(!MapStyle.aligned(base, with: base))
    art.georef[2] += 1
    #expect(!MapStyle.aligned(art, with: base))
    art.georef = base.georef
    art.levels[0].scale /= 2
    #expect(!MapStyle.aligned(art, with: base))
  }

  @MainActor @Test func savedStyleIsUsedBeforeTheFirstFrame() throws {
    let m = try BundleData.manifest()
    let geo = MapGeometry(manifest: m, staticData: try Repo.recordedStatic)
    let scene = MapScene(geometry: geo, size: CGSize(width: 390, height: 844),
                         extent: BundleData.extent(m), initialStyle: .lidar)
    let art = try #require(scene.lidarManifest)
    #expect(scene.style == .lidar)
    let windows = MapStyle.lidar.windows(art)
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
    #expect(scene.manifest.levels.allSatisfy { $0.path.hasPrefix(scene.style.folder + "/") })
  }

  #if DEBUG
  @MainActor @Test func missingExtentFallsBackToClassic() throws {
    let m = try BundleData.manifest()
    let geo = MapGeometry(manifest: m, staticData: try Repo.recordedStatic)
    let scene = MapScene(geometry: geo, size: CGSize(width: 390, height: 844), extent: nil, initialStyle: .lidar)
    #expect(scene.style == .classic)
  }

  @MainActor @Test func styleChangesKeepCameraAndVehicles() async throws {
    let m = try BundleData.manifest()
    let f = try Repo.fixture("recorded")
    let scene = MapScene(geometry: MapGeometry(manifest: m, staticData: f.staticData),
                         size: CGSize(width: 390, height: 844), extent: BundleData.extent(m), reduceMotion: true)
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
    await scene.setNight(true)
    let applied = await scene.applyAppearance(MapAppearance(style: .lidar, night: true))
    #expect(applied)
    #expect(scene.style == .lidar)
    #expect(scene.night)
    try checkRailLayers()
    #expect(scene.cam == before)
    #expect(Set(scene.drawnVehicles.keys) == vehicles)
    let restored = await scene.applyAppearance(MapAppearance(style: .classic, night: true))
    #expect(restored)
    #expect(scene.style == .classic)
    #expect(scene.night)
    try checkRailLayers()
    #expect(scene.cam == before)
    #expect(Set(scene.drawnVehicles.keys) == vehicles)
  }
  #endif
}
