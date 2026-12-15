import SpriteKit
import Testing
@testable import TinyTransit

@MainActor
struct MarketStationTests {
  @Test func bundledExitsStayOverTheSameSidewalkAtDifferentZooms() throws {
    let m = try BundleData.manifest()
    let places = try Repo.recordedStatic.places
    let exits = MarketStation.all.flatMap(\.exits)
    #expect(MarketStation.ids.count == 7)
    #expect(exits.count == 38)
    #expect(Set(exits.map(\.node)).count == exits.count)
    #expect(!MarketStation.ids.contains("union-square"))
    let layer = MarketStations(m, places: places)
    let entrance = try #require(exits.first { $0.node == 4343738965 })
    let projected = project(m, entrance)
    let sprite = try #require(layer.root.childNode(withName: "exit-4343738965") as? SKSpriteNode)
    var cam = MapCamera(imageWidth: m.width, imageHeight: m.height, width: 390, height: 844)
    for zoom in [0.8, 0.45, 1.0] {
      cam.zoom(by: zoom / cam.scale, at: cam.openMiddle)
      cam.centre(on: projected)
      layer.layout(cam)
      let at = cam.toScreen(projected)
      #expect(hypot(sprite.position.x - projected.x, sprite.position.y + projected.y) < 0.01)
      #expect(layer.boxes.contains { $0.contains(CGPoint(x: at.x, y: -at.y)) })
      if zoom >= 0.62 { #expect(abs(sprite.frame.width * cam.scale - 40) < 0.01) }
      #expect((sprite.anchorPoint.x > 0.5) == (cam.scale >= 0.62))
    }
  }
}
