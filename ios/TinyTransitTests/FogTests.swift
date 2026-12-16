import Foundation
import SpriteKit
import Testing
@testable import TinyTransit

/// The fog where the art ends, as on the page (web/src/map/fog.test.ts).
@Suite struct FogTests {
  let w = 390.0
  let h = 844.0
  // An L: a tall column and a strip along its foot to the right, like the side column and the
  // waterfront at Brannan. The corner above the strip is undrawn.
  let shape = drawnArea(
    [ImageRect(x0: 0, y0: 0, x1: 1000, y1: 3000), ImageRect(x0: 1000, y0: 2500, x1: 2000, y1: 3000)], width: 2000, height: 3000)

  func at(_ g: FogGrid, _ x: Double, _ y: Double) -> Double {
    g.depth[Int((y / g.cell).rounded()) * g.cols + Int((x / g.cell).rounded())]
  }

  @Test func theFogIsOpaquePastTheArtAndClearDeepInside() {
    for d in [-200.0, -1, 0, Fog.solid] { #expect(Fog.edgeAlpha(d) == 1) }
    #expect(Fog.edgeAlpha(Fog.solidReach) == 0)
    #expect(Fog.cloudAlpha(Fog.inner) == 0)
    var prev = 1.0
    for d in stride(from: 0.0, through: Fog.inner, by: 1) {
      #expect(Fog.edgeAlpha(d) <= prev)
      #expect(Fog.edgeAlpha(d) <= Fog.cloudAlpha(d))
      prev = Fog.edgeAlpha(d)
    }
  }

  @Test func noFogWhenTheArtCoversTheScreenWithTheBandToSpare() {
    let one = drawnArea(nil, width: 4000, height: 4000)
    #expect(!fogGrid(one, scale: 1, ox: -1000, oy: -1000, width: w, height: h).any)
  }

  @Test func theUndrawnCornerInsideTheImagesBoxIsFogged() {
    // The column's right edge at screen x 100, the corner above the strip beside it.
    let g = fogGrid(shape, scale: 0.5, ox: -400, oy: -900, width: w, height: h)
    #expect(at(g, 348, 96) < 0)  // map (1496, 1992): undrawn, inside the image's box
    #expect(Fog.edgeAlpha(at(g, 348, 96)) == 1)
    #expect(at(g, 348, 444) > 0)  // map (1496, 2688): on the strip
  }

  @Test func depthIsInPointsSoTheBandIsTheSameAtAnyZoom() {
    for scale in [0.1, 0.5, 2] {
      // The column's right edge at screen x 204, a grid line.
      let g = fogGrid(shape, scale: scale, ox: 204 - 1000 * scale, oy: 408 - 1500 * scale, width: w, height: h)
      #expect(abs(at(g, 156, 408) - 48) < 1e-6)
      #expect(abs(at(g, 252, 408) + 48) < 1e-6)
    }
  }

  @Test func zoomedFarOutTheEvenFogAndTheWispsAreHeldToTheirMetresSoANarrowPieceStillShows() {
    let ppm = 6.1
    let near = fogGrid(shape, scale: 0.8, ox: 204 - 1000 * 0.8, oy: 408 - 1500 * 0.8, width: w, height: h, pxPerMetre: ppm)
    #expect(abs(at(near, 156, 408) - 48) < 1e-6)
    #expect(near.even == 1)
    // At 3 px a metre and 0.12, the wisps would reach 104 / 0.12 / 3 = 289 m in. The column is
    // 333 m across, 120 points.
    let groundPx = 3.0
    let s = 0.12
    let far = fogGrid(shape, scale: s, ox: 204 - 1000 * s, oy: 408 - 1500 * s, width: w, height: h, pxPerMetre: groundPx)
    let g = far.cell
    let row = Int((408 / g).rounded()) * far.cols
    func metresIn(_ m: Double) -> Double { far.depth[row + Int(((204 - m * groundPx * s - g) / g).rounded(.down))] }
    #expect(Fog.edgeAlpha(metresIn(Fog.evenMetres) * far.even) == 0)
    #expect(Fog.cloudAlpha(metresIn(Fog.wispMetres)) == 0)
    // 12 points (33 m) in: wisps, but no even fog, so the edge breaks up into cloud.
    #expect(Fog.cloudAlpha(at(far, 192, 408)) > 0)
    #expect(Fog.edgeAlpha(at(far, 192, 408) * far.even) == 0)
  }

  @Test func waterfrontEdgeRunsStraightPastBroadwayAtEveryZoom() throws {
    let m = try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json")
    let data = try Repo.data("web/public/lidar/extent.json")
    let rects = try #require(parseExtent(data, width: m.width, height: m.height))
    let art = drawnArea(rects, width: m.width, height: m.height)
    func depth(_ x: Double, _ y: Double, _ scale: Double) -> Double {
      fogGrid(art, scale: scale, ox: -x * scale, oy: -y * scale, width: 1, height: 1, pxPerMetre: m.pxPerMetre).depth[0]
    }
    for scale in [0.06, 0.2, 0.35, 0.6, 1] {
      for y in [23000.0, 23428, 23800, 24282, 24900] {
        #expect(abs(depth(12900, y, scale)) < 1e-6)
        #expect(depth(12750, y, scale) > 0)
        #expect(depth(13200, y, scale) < 0)
      }
    }
    // Both Broadway platforms sit off the visible map. Aim at the edge when selected.
    for stop in [Pt(x: 13537, y: 24263), Pt(x: 14015, y: 24365)] {
      #expect(drawnDepth(art, stop) < 0)
      #expect(nearestDrawn(rects, stop) == Pt(x: 12900, y: stop.y))
    }
  }

  @Test func noStepAtAnInsideCorner() {
    let g = fogGrid(shape, scale: 1, ox: -800, oy: -2300, width: w, height: h)
    for j in 1..<g.rows {
      for i in 1..<g.cols {
        let d = g.depth[j * g.cols + i]
        #expect(abs(d - g.depth[j * g.cols + i - 1]) <= g.cell + 1e-6)
        #expect(abs(d - g.depth[(j - 1) * g.cols + i]) <= g.cell + 1e-6)
      }
    }
  }

  @Test func theCloudsAreThePagesCloudsByteForByte() {
    // From web/src/map/fog.ts: cloudTexture(64, 3).
    let t = Fog.cloudTexture(64, seed: 3)
    func px(_ x: Int, _ y: Int) -> [UInt8] { Array(t[((y * 64 + x) * 4)..<((y * 64 + x) * 4 + 4)]) }
    #expect(t.reduce(0) { $0 + Int($1) } == 3_215_400)
    #expect(px(0, 0) == [228, 233, 240, 255])
    #expect(px(17, 40) == [225, 231, 238, 0])
    #expect(px(63, 5) == [240, 243, 246, 255])
  }

  @Test func aLayersSquareStaysInItsSizeBandOnScreen() {
    for scale in [0.01, 0.3, 2] {
      let p = Fog.place(Fog.layers[0], scale: scale, pxPerMetre: 6.1, centre: Pt(x: 0, y: 0), mid: Pt(x: 195, y: 422), t: 3)
      #expect(p.size >= Fog.tileMin - 1e-9 && p.size <= Fog.tileMax + 1e-9)
      #expect(p.x >= 0 && p.x < p.size && p.y >= 0 && p.y < p.size)
    }
  }

  @MainActor @Test func theFogLayerBuildsAndShowsWhereTheArtEnds() throws {
    let layer = try #require(FogLayer(drawn: shape, pxPerMetre: 6.1, cloud: Fog.cloudTexture(Fog.texture)))
    let cam = MapCamera(imageWidth: 2000, imageHeight: 3000, width: w, height: h)
    layer.step(0, cam: cam, still: true)
    #expect(!layer.node.isHidden)
    #expect(layer.node.size == CGSize(width: w, height: h))
  }

  /// Draws the fog for real: a shader that fails to compile only shows at draw time, when SpriteKit
  /// quietly falls back to the sprite's own texture.
  @MainActor @Test func theFogDrawsOpaqueOverTheUndrawnCornerAndClearDeepInTheArt() throws {
    let layer = try #require(FogLayer(drawn: shape, pxPerMetre: 6.1, cloud: Fog.cloudTexture(Fog.texture)))
    // At scale 1, with the column's right edge (map x 1000) down the middle of the screen and the
    // strip's top edge (map y 2500) across its lower half.
    var cam = MapCamera(imageWidth: 2000, imageHeight: 3000, width: w, height: h)
    cam.zoom(by: 1 / cam.scale, at: Pt(x: w / 2, y: h / 2))
    cam.centre(on: Pt(x: 1000, y: 2300))
    layer.step(0, cam: cam, still: true)
    let scene = SKScene(size: CGSize(width: w, height: h))
    scene.anchorPoint = CGPoint(x: 0, y: 1)
    scene.backgroundColor = .black
    scene.addChild(layer.node)
    let view = SKView(frame: CGRect(x: 0, y: 0, width: w, height: h))
    view.presentScene(scene)
    let image = try #require(view.texture(from: scene)?.cgImage())
    let px = try #require(Pixels(image))
    func screen(_ m: Pt) -> Pt { cam.toScreen(m) }
    // 150 points into the undrawn corner; 150 into the column and 200 into the strip, past the
    // fog's reach. The strip's point is undrawn ground if the grid is read upside down.
    let corner = screen(Pt(x: 1150, y: 2100))
    for m in [Pt(x: 1150, y: 2100), Pt(x: 850, y: 2100), Pt(x: 1150, y: 2700)] {
      let p = screen(m)
      try #require(p.x > 0 && p.x < w && p.y > 0 && p.y < h)
    }
    let fog = px.at(corner.x / w, corner.y / h)
    #expect(fog.r > 190 && fog.g > 190 && fog.b > 190, "fog over the undrawn corner: \(fog)")
    for m in [Pt(x: 850, y: 2100), Pt(x: 1150, y: 2700)] {
      let p = screen(m)
      let clear = px.at(p.x / w, p.y / h)
      #expect(clear.r < 20 && clear.g < 20 && clear.b < 20, "the art at \(m) left clear: \(clear)")
    }
  }
}

/// An image's pixels as RGBA bytes, top row first.
private struct Pixels {
  let width: Int
  let height: Int
  let bytes: [UInt8]
  init?(_ image: CGImage) {
    width = image.width
    height = image.height
    var b = [UInt8](repeating: 0, count: width * height * 4)
    let ok = b.withUnsafeMutableBytes { raw -> Bool in
      guard let ctx = CGContext(
        data: raw.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      else { return false }
      ctx.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
      return true
    }
    guard ok else { return nil }
    bytes = b
  }
  /// The pixel at a fraction across and down.
  func at(_ fx: Double, _ fy: Double) -> (r: UInt8, g: UInt8, b: UInt8) {
    let x = min(width - 1, max(0, Int(fx * Double(width))))
    let y = min(height - 1, max(0, Int(fy * Double(height))))
    let i = (y * width + x) * 4
    return (bytes[i], bytes[i + 1], bytes[i + 2])
  }
}
