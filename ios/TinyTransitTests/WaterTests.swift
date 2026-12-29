import Foundation
import Testing

@testable import TinyTransit

// The app's water is the page's (web/src/map/water.ts). The textures are pinned to the same
// checksums as the page's in web/src/map/water.test.ts: change one side and the other must follow.
@Suite("Moving water")
struct WaterTests {
  /// FNV-1a over every byte, as the page's test computes it.
  private func fnv(_ d: [UInt8]) -> UInt32 {
    var h: UInt32 = 0x811c_9dc5
    for b in d { h = (h ^ UInt32(b)) &* 0x0100_0193 }
    return h
  }

  @Test func theRandomNumbersAreThePages() {
    let r = waterRng(11)
    #expect(r() == 0.5115870486479253)
    #expect(r() == 0.5299464082345366)
    #expect(r() == 0.6081185641232878)
  }

  @Test func theTexturesAreThePagesPixelForPixel() {
    #expect(fnv(Water.swellTexture()) == 637_180_744)
    #expect(fnv(Water.waveletTexture()) == 892_184_491)
    #expect(fnv(Water.fadeTexture()) == 848_556_773)
  }

  @Test func readsTheMasksPathAndScale() throws {
    let ok = try #require(parseWaterMeta(Data(#"{"path":"lidar/water.png","scale":4,"units":"..."}"#.utf8)))
    #expect(ok == WaterMeta(path: "lidar/water.png", scale: 4))
    for bad in ["<!doctype html>", "{}", #"{"path":"","scale":4}"#, #"{"path":"lidar/water.png","scale":0}"#, #"{"path":"lidar/water.png","scale":true}"#, #"{"path":3,"scale":4}"#, "null"] {
      #expect(parseWaterMeta(Data(bad.utf8)) == nil, "\(bad)")
    }
  }

  @Test func findsTheBoxThatHoldsTheWater() {
    // 6 x 4, water at (2,1), (4,1) and (3,2); a faint shore value counts.
    var mask = [UInt8](repeating: 0, count: 24)
    mask[1 * 6 + 2] = 255
    mask[1 * 6 + 4] = 1
    mask[2 * 6 + 3] = 128
    #expect(waterBounds(mask, width: 6, height: 4) == WaterBounds(x0: 2, y0: 1, x1: 5, y1: 3))
    #expect(waterBounds([UInt8](repeating: 0, count: 24), width: 6, height: 4) == nil)
    #expect(waterBounds([UInt8](repeating: 9, count: 24), width: 6, height: 4) == WaterBounds(x0: 0, y0: 0, x1: 6, y1: 4))
  }

  @Test func cutsTheMaskToItsWaterAndScalesALongBoxDownToFitOneTexture() {
    // 8 x 4 mask, water in columns 2...7 of rows 1...2, brighter to the right.
    var mask = [UInt8](repeating: 0, count: 32)
    for y in 1...2 { for x in 2...7 { mask[y * 8 + x] = UInt8(x * 30) } }
    let b = WaterBounds(x0: 2, y0: 1, x1: 8, y1: 3)
    #expect(waterBounds(mask, width: 8, height: 4) == b)
    // It fits: the box as it is, grey in every channel, opaque.
    let whole = waterMaskTexels(mask, width: 8, bounds: b, maxSide: 6)
    #expect(whole.width == 6 && whole.height == 2 && whole.factor == 1)
    #expect(Array(whole.pixels[0..<8]) == [60, 60, 60, 255, 90, 90, 90, 255])
    #expect(whole.pixels[(1 * 6 + 5) * 4] == 210)
    // Too long by half: every texel is the average of a 2 x 2 block.
    let half = waterMaskTexels(mask, width: 8, bounds: b, maxSide: 3)
    #expect(half.width == 3 && half.height == 1 && half.factor == 2)
    #expect(half.pixels[0] == 75 && half.pixels[4] == 135 && half.pixels[8] == 195)
    // A block cut short by the box's edge counts what is missing as land.
    let odd = waterMaskTexels(mask, width: 8, bounds: b, maxSide: 2)
    #expect(odd.width == 2 && odd.height == 1 && odd.factor == 3)
    let cut: Int = (2 * (60 + 90 + 120) + 4) / 9
    #expect(Int(odd.pixels[0]) == cut)
  }

  @Test func aTextureSquareIsTiedToTheGroundWithinASizeBandOnScreen() {
    let ppm = 6.1129
    // At the usual zoom 100 m is 489 points: inside the band, so one map px is 1 / ppm metres.
    #expect(abs(Water.groundScale(pxPerMetre: ppm, scale: 0.8) - 1 / ppm) < 1e-12)
    // Zoomed far in, 100 m of water would be 1200 points of blur: the square is held to 560.
    #expect(abs(Water.groundScale(pxPerMetre: ppm, scale: 2) - 100 * 2 / 560) < 1e-12)
    // Zoomed far out it is held to 150, so the wavelets do not turn to grain.
    #expect(abs(Water.groundScale(pxPerMetre: ppm, scale: 0.1) - 100 * 0.1 / 150) < 1e-12)
    // No scale in the manifest: one px per metre.
    #expect(Water.groundScale(pxPerMetre: 0, scale: 2) == 1)
  }

  @Test func theSwellIsPackedAsLightAndShade() {
    let rgba = Water.swellTexture(32)
    let packed = Water.swellChannels(rgba)
    var lit = 0
    var shade = 0
    for i in stride(from: 0, to: rgba.count, by: 4) {
      let isLit = rgba[i] == Water.lit[0]
      #expect(packed[i] == (isLit ? rgba[i + 3] : 0))
      #expect(packed[i + 1] == (isLit ? 0 : rgba[i + 3]))
      #expect(packed[i + 3] == 255)
      if packed[i] > 0 { lit += 1 }
      if packed[i + 1] > 0 { shade += 1 }
    }
    #expect(lit > 0 && shade > 0)
    let grey = Water.alphaChannel(rgba)
    #expect(grey[3] == 255 && grey[0] == rgba[3] && grey[1] == rgba[3] && grey[2] == rgba[3])
  }

  @Test func aPaddedSquareCarriesItsFarSidesRoundTheEdge() {
    // 3 x 3 with a different red value in every texel.
    var t = [UInt8](repeating: 0, count: 36)
    for i in 0..<9 { t[i * 4] = UInt8(10 * (i + 1)) }
    let p = Water.padded(t, size: 3)
    let red = { (x: Int, y: Int) in p[(y * 5 + x) * 4] }
    #expect(p.count == 100)
    // The middle is the square itself.
    #expect(red(1, 1) == 10 && red(3, 1) == 30 && red(1, 3) == 70 && red(3, 3) == 90)
    // Each border texel is the one that follows round the join.
    #expect(red(0, 1) == 30 && red(4, 1) == 10 && red(1, 0) == 70 && red(1, 4) == 10)
    #expect(red(0, 0) == 90 && red(4, 4) == 10)
  }
}
