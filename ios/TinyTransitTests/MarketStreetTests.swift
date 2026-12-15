import SpriteKit
import Testing
@testable import TinyTransit

@MainActor
struct MarketStreetTests {
  @Test func thirdAndKearnyYieldToTransit() throws {
    let m = try BundleData.manifest()
    var cam = MapCamera(imageWidth: m.width, imageHeight: m.height, width: 390, height: 844)
    let at = project(m, LatLon(lat: 37.7876758, lon: -122.4034364))
    let signs = MarketStreetSigns(m)
    let overlay = SKNode()
    cam.centre(on: at)
    signs.layout(cam, in: overlay, occupied: [])
    #expect(overlay.children.isEmpty)
    cam.zoom(by: 0.8 / cam.scale, at: cam.openMiddle)
    cam.centre(on: at)
    signs.layout(cam, in: overlay, occupied: [])
    let third = try #require(overlay.childNode(withName: "3rd St"))
    let kearny = try #require(overlay.childNode(withName: "Kearny St"))
    #expect(!third.isHidden && !kearny.isHidden)
    #expect(third.position.x < 195 && kearny.position.x > 195)
    signs.layout(cam, in: overlay, occupied: [third.frame])
    #expect(third.isHidden && !kearny.isHidden)
    cam.zoom(by: 0.1, at: cam.openMiddle)
    signs.layout(cam, in: overlay, occupied: [])
    #expect(overlay.children.allSatisfy { $0.isHidden })
  }
}
