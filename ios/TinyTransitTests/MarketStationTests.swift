import SpriteKit
import Testing
@testable import TinyTransit

@MainActor
struct MarketStationTests {
  @Test func powellAndUnionSquareShareOneConcourse() throws {
    let halls = MarketStation.all.filter { $0.placeIds.contains("union-square") || $0.placeIds.contains("powell") }
    #expect(halls.count == 1)
    let hall = try #require(halls.first)
    #expect(Set(hall.placeIds) == ["powell", "union-square"])
    #expect(hall.exits.filter { $0.ref == "A3" }.count == 1)
    #expect(hall.exits.contains { $0.node == 12799054507 && $0.lift == true })
    let m = try BundleData.manifest()
    let places = try Repo.recordedStatic.places.filter { $0.id == "union-square" }
    let layer = MarketStations(m, places: places)
    #expect(layer.root.childNode(withName: "exit-1677844637") != nil)
    #expect(layer.root.childNode(withName: "exit-10185148562") != nil)
  }

  @Test func vanNessNortheastStairIsOnTheLowerRightSidewalk() throws {
    let hall = try #require(MarketStation.all.first { $0.placeIds.contains("van-ness") })
    let stairs = hall.exits.filter { $0.lift != true }
    #expect(stairs.count == 4)
    let stair = try #require(stairs.first { $0.node == 389458156 })
    let m = try BundleData.manifest()
    let at = project(m, stair)
    let others = stairs.filter { $0.node != 389458156 }.map { project(m, $0) }
    #expect(others.allSatisfy { at.y > $0.y })
    let places = try Repo.recordedStatic.places.filter { $0.id == "van-ness" }
    let layer = MarketStations(m, places: places)
    #expect(layer.root.childNode(withName: "exit-389458156") != nil)
  }

  @Test func bundledExitsStayOverTheSameSidewalkAtDifferentZooms() throws {
    let m = try BundleData.manifest()
    let places = try Repo.recordedStatic.places
    let exits = MarketStation.all.flatMap(\.exits)
    #expect(MarketStation.ids.count == 16)
    #expect(exits.count == 66)
    #expect(Set(exits.map(\.key)).count == exits.count)
    let layer = MarketStations(m, places: places)
    #expect(layer.root.childNode(withName: "exit-church-market-lift") != nil)
    #expect(exits.contains { $0.key == "church-market-lift" && $0.lift == true })
    #expect(exits.contains { $0.node == 5318199030 && $0.ref == "A1" && $0.landing != nil })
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

  @Test func theCityMapHasEveryStationAndExit() throws {
    #expect(CityStation.all.map(\.placeIds) == MarketStation.all.map(\.placeIds))
    #expect(CityStation.all.map(\.exits.count) == MarketStation.all.map(\.exits.count))
    let stations = CityStations()
    let glen = try #require(CityStation.all.first { $0.placeIds == ["glen-park"] }?.exits.first)
    var camera = CityCamera()
    camera.resize(to: CGSize(width: 390, height: 844))
    let bounds = CGRect(x: 0, y: 0, width: 390, height: 844)
    let renderer = UIGraphicsImageRenderer(size: bounds.size)
    for (scale, count) in [(6.0, 0), (20, 1)] {
      camera.focus([.init(x: glen.x, y: glen.y)], in: bounds, maxScale: scale)
      var boxes: [CGRect] = []
      _ = renderer.image { _ in boxes = stations.drawExits(camera: camera, in: bounds) }
      #expect(boxes.count == count)
      if let box = boxes.first { #expect(box.contains(camera.screen(glen.x, glen.y))) }
    }
  }
}
