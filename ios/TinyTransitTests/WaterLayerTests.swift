import Foundation
import Testing

@testable import TinyTransit

/// The water's shader and its mask (Map/WaterNode.swift). How it looks is checked by eye; these
/// catch the slips that every other test would let through.
struct WaterLayerTests {
  private static let layers = Water.swells + Water.wavelets.flatMap { [$0.marks, $0.fade] }

  /// SpriteKit turns `main` into a function that must return a value, so an early `return` there
  /// fails to compile on the phone and the sprite is drawn as its bare mask.
  @Test func shaderHasOneWayOut() throws {
    let s = WaterLayer.source()
    let main = s[try #require(s.range(of: "void main()")).lowerBound...]
    let code = main.split(separator: "\n").map { $0.split(separator: "//", omittingEmptySubsequences: false)[0] }.joined(separator: "\n")
    #expect(!code.contains("return"))
    #expect(main.components(separatedBy: "gl_FragColor").count == 2)
    #expect(s.trimmingCharacters(in: .whitespacesAndNewlines).hasSuffix("gl_FragColor = o * m;\n}"))
  }

  @Test func shaderReadsEachLayerWhereItHasDrifted() {
    let s = WaterLayer.source()
    #expect(s.components(separatedBy: "tile((g - vec2(").count - 1 == Self.layers.count)
    for l in Self.layers {
      #expect(s.contains(String(format: "tile((g - vec2(%.6f, %.6f) * u_t) / %.6f)", l.drift.x, l.drift.y, l.metres)))
    }
    // The page's numbers (web/src/map/water.ts): the first wavelets roll up the screen, to the shore.
    #expect(s.contains("texture2D(u_marks, tile((g - vec2(0.500000, -1.700000) * u_t) / 84.000000))"))
    #expect(s.contains("texture2D(u_swell, tile((g - vec2(1.500000, -0.800000) * u_t) / 190.000000))"))
    #expect(s.contains("g.y /= 0.720000;"))
  }

  /// The art's own mask, if it ships one: read, cut to its water and packed for the shader.
  @Test func shippedMaskLoads() throws {
    guard let json = try? Repo.data("web/public/map/water.json") else { return }
    let meta = try #require(parseWaterMeta(json))
    let m = try Repo.decode(MapManifest.self, "web/public/map/manifest.json")
    let map = Repo.root.appending(path: "web/public")
    let parts = try #require(WaterParts.load(json: map.appending(path: "map/water.json"), file: { map.appending(path: $0) }))
    #expect(parts.flatWater == ImageRect(x0: 6940, y0: 23940, x1: 7780, y1: 24028))
    #expect(parts.maskWidth > 0 && parts.maskWidth <= WaterParts.maxSide)
    #expect(parts.maskHeight > 0 && parts.maskHeight <= WaterParts.maxSide)
    #expect(parts.mask.count == parts.maskWidth * parts.maskHeight * 4)
    let grey = stride(from: 0, to: parts.mask.count, by: 4).map { parts.mask[$0] }
    #expect(grey.contains(255) && grey.contains(0))
    // The box is on the map, and each mask px covers a whole number of the mask's own px.
    #expect(parts.x >= 0 && parts.y >= 0 && parts.x < Double(m.width) && parts.y < Double(m.height))
    let factor = parts.width / (Double(parts.maskWidth) * meta.scale)
    #expect(factor >= 1 && factor == factor.rounded())
    #expect(parts.height == Double(parts.maskHeight) * meta.scale * factor)
    let padded = (Water.texture + 2) * (Water.texture + 2) * 4
    #expect(parts.swell.count == padded && parts.marks.count == padded && parts.fade.count == padded)
  }

  @Test func aMaskThatCannotBeReadGivesNoWater() throws {
    let dir = FileManager.default.temporaryDirectory.appending(path: "water-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let json = dir.appending(path: "water.json")
    try Data(#"{"path":"map/water.png","scale":4}"#.utf8).write(to: json)
    #expect(WaterParts.load(json: json, file: { _ in nil }) == nil)
    let notAnImage = dir.appending(path: "water.png")
    try Data("not a png".utf8).write(to: notAnImage)
    #expect(WaterParts.load(json: json, file: { _ in notAnImage }) == nil)
  }
}
