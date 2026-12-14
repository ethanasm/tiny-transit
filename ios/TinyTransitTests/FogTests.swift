import Foundation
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

  @Test func zoomedFarOutTheBandIsHeldToMaxMetresSoANarrowPieceStillShows() {
    let ppm = 6.1
    let near = fogGrid(shape, scale: 0.8, ox: 204 - 1000 * 0.8, oy: 408 - 1500 * 0.8, width: w, height: h, pxPerMetre: ppm)
    #expect(abs(at(near, 156, 408) - 48) < 1e-6)
    let s = 0.06
    let far = fogGrid(shape, scale: s, ox: 204 - 1000 * s, oy: 408 - 1500 * s, width: w, height: h, pxPerMetre: ppm)
    let g = far.cell
    let j = Int(((204 - Fog.maxMetres * ppm * s - g) / g).rounded(.down))
    #expect(far.depth[Int((408 / g).rounded()) * far.cols + j] >= Fog.inner)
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
}
