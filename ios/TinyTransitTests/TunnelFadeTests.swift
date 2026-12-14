import Foundation
import SpriteKit
import ImageIO
import Testing

@testable import TinyTransit

/// The tunnel band's fade over buildings: TunnelFade (Logic/TunnelFade.swift), a port of
/// bandStrength in web/src/vehicles/band.ts, and the tile copies that apply it (Map/TunnelVeil.swift).
struct TunnelFadeTests {
  /// A mask `w` by `h` px with a building (10 m) wherever `on(x, y)`.
  private func mask(_ w: Int, _ h: Int, _ on: (Int, Int) -> Bool) -> [UInt8] {
    var m = [UInt8](repeating: 0, count: w * h)
    for y in 0..<h { for x in 0..<w where on(x, y) { m[y * w + x] = 10 } }
    return m
  }

  /// The same mask and bytes as band.test.ts pins for the page.
  @Test func givesThePagesBytes() {
    var m = mask(8, 6) { x, y in x >= 2 && x <= 5 && y >= 1 && y <= 2 }
    m[5 * 8 + 7] = 3
    #expect(
      TunnelFade.strength(m, width: 8, height: 6, outWidth: 5, outHeight: 4) == [
        238, 226, 226, 236, 248, 234, 219, 217, 230, 245, 243, 232, 230, 237, 247, 251, 247, 245, 247, 251,
      ])
  }

  @Test func fullStrengthOnOpenGroundAndPastTheMask() {
    let out = TunnelFade.strength([UInt8](repeating: 0, count: 40 * 30), width: 40, height: 30, outWidth: 25, outHeight: 20)
    #expect(out.count == 25 * 20 && out.allSatisfy { $0 == 255 })
  }

  @Test func fadesInsideABuildingAndEasesOutAtItsEdge() {
    let (w, h) = (60, 20)
    let cells = w / TunnelFade.cell
    let out = TunnelFade.strength(mask(w, h) { x, _ in x >= 30 }, width: w, height: h, outWidth: cells, outHeight: h / TunnelFade.cell)
    let row = Array(out[(5 * cells)..<(6 * cells)])
    let edge = 30 / TunnelFade.cell
    let reach = 2 * TunnelFade.ease
    #expect(row[edge + reach] == UInt8(TunnelFade.overBuildings))
    #expect(row[edge - reach - 1] == 255)
    #expect(row[edge - 1] > UInt8(TunnelFade.overBuildings) && row[edge] < 255)
  }

  /// Rows `rowBytes` apart, as a decoded PNG may pad them, read the same as packed ones.
  @Test func readsPaddedRows() {
    let packed = mask(6, 4) { x, y in x >= 3 && y >= 1 }
    var padded = [UInt8](repeating: 99, count: 8 * 4)
    for y in 0..<4 { for x in 0..<6 { padded[y * 8 + x] = packed[y * 6 + x] } }
    #expect(
      TunnelFade.strength(padded, width: 6, height: 4, rowBytes: 8, outWidth: 3, outHeight: 2)
        == TunnelFade.strength(packed, width: 6, height: 4, outWidth: 3, outHeight: 2))
  }

  /// The art's own mask: read, and a grid that covers the map and fits one texture.
  @Test func shippedMaskLoads() throws {
    guard (try? Repo.data("web/public/map/occlusion.json")) != nil else { return }
    let m = try Repo.decode(MapManifest.self, "web/public/map/manifest.json")
    let map = Repo.root.appending(path: "web/public")
    let parts = try #require(
      TunnelFadeParts.load(
        json: map.appending(path: "map/occlusion.json"), file: { map.appending(path: $0) }, mapWidth: Double(m.width), mapHeight: Double(m.height)))
    #expect(parts.width <= TunnelFadeParts.maxSide && parts.height <= TunnelFadeParts.maxSide)
    #expect(Double(parts.width) * parts.cellPx >= Double(m.width) && Double(parts.height) * parts.cellPx >= Double(m.height))
    #expect(parts.strength.count == parts.width * parts.height)
    #expect(parts.strength.contains(UInt8(TunnelFade.overBuildings)) && parts.strength.contains(255))
  }

  /// SpriteKit turns `main` into a function that must return a value, so an early `return` there
  /// fails to compile on the phone and the copy is drawn as the bare tile, hiding the band.
  @Test func shaderHasOneWayOut() throws {
    let s = TunnelVeil.source()
    let main = s[try #require(s.range(of: "void main()")).lowerBound...]
    #expect(!main.contains("return"))
    #expect(main.components(separatedBy: "gl_FragColor").count == 2)
    #expect(s.contains("gl_FragColor = art * (1.0 - s);"))
  }

  @Test func bandCellsFindTheTilesUnderALine() {
    var c = BandCells()
    // A line 2000 image px long, two points only: every square along it is marked.
    c.add([Pt(x: 100, y: 100), Pt(x: 2100, y: 100)], pad: 20)
    #expect(c.touches(x: 1000, y: 0, width: 256, height: 256))
    #expect(c.touches(x: 2048, y: 60, width: 10, height: 10))
    #expect(!c.touches(x: 1000, y: 600, width: 256, height: 256))
    #expect(!c.touches(x: 2600, y: 0, width: 256, height: 256))
  }

  /// A copy lies exactly on its tile and tells the shader the tile's box in map px, y down, which is
  /// where the shader looks the fade up. The copies go in a plain node over the band, not a crop node.
  @MainActor @Test func aCopySitsOnItsTileAndNamesItsBoxInMapPx() throws {
    let parts = TunnelFadeParts(strength: [255, 31, 31, 255], width: 2, height: 2, cellPx: 8, texels: [UInt8](repeating: 255, count: 16))
    let veil = try #require(TunnelVeil(parts))
    let tile = SKSpriteNode(color: .red, size: CGSize(width: 512.25, height: 512.25))
    tile.anchorPoint = CGPoint(x: 0, y: 1)
    tile.position = CGPoint(x: 1024, y: -1536)  // map px (1024, 1536): the world node's y runs up
    let v = veil.veil(over: tile)
    #expect(v.position == tile.position && v.size == tile.size && v.anchorPoint == tile.anchorPoint)
    #expect(v.value(forAttributeNamed: "a_origin")?.vectorFloat2Value == vector_float2(1024, 1536))
    #expect(v.value(forAttributeNamed: "a_size")?.vectorFloat2Value == vector_float2(512.25, 512.25))
    #expect(veil.layer.zPosition == TunnelVeil.z && !(veil.layer is SKCropNode) && !(veil.layer is SKEffectNode))
  }

  // MARK: - BART's run to the bay

  /// The same grid and bytes as band.test.ts pins for fadeBartStretch: 16 by 8 cells of 8 px, 2 px a
  /// metre, BART along y 20 and Muni along y 50, the run's ends at x 40 and x 90.
  @Test func bartStretchGivesThePagesBytes() {
    var s = [UInt8](repeating: 255, count: 16 * 8)
    s[2 * 16 + 3] = 10
    let bodies = [
      TunnelFade.Body(level: .bart, pts: [Pt(x: 0, y: 20), Pt(x: 128, y: 20)]),
      TunnelFade.Body(level: .metro, pts: [Pt(x: 0, y: 50), Pt(x: 128, y: 50)]),
    ]
    TunnelFade.fadeBartStretch(&s, outWidth: 16, outHeight: 8, cellPx: 8, bodies: bodies, market: Pt(x: 40, y: 20), shore: Pt(x: 90, y: 20), pxPerMetre: 2)
    let top: [UInt8] = [255, 255, 255, 255, 199, 87, 31, 31, 31, 31, 59, 171, 255, 255, 255, 255]
    var third = top
    third[3] = 10
    let open = [UInt8](repeating: 255, count: 16)
    #expect(s == top + top + third + top + open + open + open + open)
  }

  /// On the shipped map, through the app's own band paths: BART's band is faded to overBuildings
  /// half way along the run, and Muni's band is left as the mask made it.
  @Test func shippedMapFadesBartsRunOnly() throws {
    guard (try? Repo.data("web/public/map/occlusion.json")) != nil else { return }
    let m = try Repo.decode(MapManifest.self, "web/public/map/manifest.json")
    let geo = MapGeometry(manifest: m, staticData: try Repo.recordedStatic)
    let paths = TunnelPaths(geometry: geo)
    let map = Repo.root.appending(path: "web/public")
    let json = map.appending(path: "map/occlusion.json")
    let market = project(m, TunnelFade.bartMarket)
    let shore = project(m, TunnelFade.bartShore)
    let run = TunnelFadeParts.BartRun(bodies: paths.bodies, market: market, shore: shore, pxPerMetre: m.pxPerMetre)
    let size = (Double(m.width), Double(m.height))
    let plain = try #require(TunnelFadeParts.load(json: json, file: { map.appending(path: $0) }, mapWidth: size.0, mapHeight: size.1))
    let faded = try #require(TunnelFadeParts.load(json: json, file: { map.appending(path: $0) }, mapWidth: size.0, mapHeight: size.1, bart: run))
    let cell = { (p: Pt) in Int(p.y / faded.cellPx) * faded.width + Int(p.x / faded.cellPx) }
    let mid = Pt(x: (market.x + shore.x) / 2, y: (market.y + shore.y) / 2)
    // The BART body point nearest the run's middle.
    let near = try #require(paths.bodies.filter { $0.level == .bart }.flatMap(\.pts).min { hypot($0.x - mid.x, $0.y - mid.y) < hypot($1.x - mid.x, $1.y - mid.y) })
    #expect(hypot(near.x - mid.x, near.y - mid.y) < 10 * m.pxPerMetre)
    #expect(faded.strength[cell(near)] == UInt8(TunnelFade.overBuildings))
    var changed = 0
    for b in paths.bodies where b.level == .metro {
      for p in b.pts where p.x >= 0 && p.y >= 0 && p.x < size.0 && p.y < size.1 {
        #expect(faded.strength[cell(p)] == plain.strength[cell(p)])
      }
    }
    for k in faded.strength.indices where faded.strength[k] != plain.strength[k] { changed += 1 }
    #expect(changed > 100)
  }

  /// Off the band, any cell with water in it opens; on the band, and on land, nothing changes.
  @Test func clearWaterOpensWaterOffTheBand() {
    // 6 x 2 cells of 8 map px; the water mask is 4 map px a px, wet from x = 20 (cell 2, half wet) on.
    var s = [UInt8](repeating: 31, count: 12)
    var water = [UInt8](repeating: 0, count: 12 * 4)
    for y in 0..<4 { for x in 5..<12 { water[y * 12 + x] = x == 5 ? 40 : 255 } }
    var band = [Bool](repeating: false, count: 12)
    band[4] = true
    band[10] = true
    TunnelFade.clearWater(&s, outWidth: 6, outHeight: 2, cellPx: 8, water: water, waterWidth: 12, waterHeight: 4, waterScale: 4, band: band)
    #expect(s == [31, 31, 255, 255, 31, 255, 31, 31, 255, 255, 31, 255])
  }

  @Test func bandCellsAreTheCellsTheBandsOutlineTouches() {
    // A body along y = 20 from x = 12 to 36, half 4 (so it reaches 4 + a half diagonal): rows 1 to 3.
    let cells = TunnelFade.bandCells(
      outWidth: 6, outHeight: 6, cellPx: 8, bodies: [TunnelFade.Body(level: .bart, pts: [Pt(x: 12, y: 20), Pt(x: 36, y: 20)])], half: 4)
    let rows = (0..<6).map { j in (0..<6).map { cells[j * 6 + $0] ? 1 : 0 } }
    #expect(rows[0] == [0, 0, 0, 0, 0, 0])
    #expect(rows[2] == [1, 1, 1, 1, 1, 1])  // the end cells are 8 px from the body's ends
    #expect(rows[1] == [0, 1, 1, 1, 1, 0])
    #expect(rows[3] == [0, 1, 1, 1, 1, 0])
    #expect(rows[4] == [0, 0, 0, 0, 0, 0])
    // Street bodies make no band.
    #expect(!TunnelFade.bandCells(outWidth: 6, outHeight: 6, cellPx: 8, bodies: [TunnelFade.Body(level: .street, pts: [Pt(x: 12, y: 20), Pt(x: 36, y: 20)])], half: 4).contains(true))
  }

  /// On the shipped map: the veil is off over every bit of open water away from the band, and the
  /// band's own cells (BART's run to the bay among them) keep the bytes they had with the crop node.
  @Test func shippedMapOpensTheWaterOffTheBandOnly() throws {
    guard (try? Repo.data("web/public/map/occlusion.json")) != nil, (try? Repo.data("web/public/map/water.json")) != nil else { return }
    let m = try Repo.decode(MapManifest.self, "web/public/map/manifest.json")
    let geo = MapGeometry(manifest: m, staticData: try Repo.recordedStatic)
    let paths = TunnelPaths(geometry: geo)
    let map = Repo.root.appending(path: "web/public")
    let json = map.appending(path: "map/occlusion.json")
    let run = TunnelFadeParts.BartRun(
      bodies: paths.bodies, market: project(m, TunnelFade.bartMarket), shore: project(m, TunnelFade.bartShore), pxPerMetre: m.pxPerMetre)
    let half = paths.bodyWidth / 2 + 2
    let water = TunnelFadeParts.WaterRun(json: map.appending(path: "map/water.json"), bodies: paths.bodies, half: half)
    let size = (Double(m.width), Double(m.height))
    let before = try #require(TunnelFadeParts.load(json: json, file: { map.appending(path: $0) }, mapWidth: size.0, mapHeight: size.1, bart: run))
    let after = try #require(
      TunnelFadeParts.load(json: json, file: { map.appending(path: $0) }, mapWidth: size.0, mapHeight: size.1, bart: run, water: water))
    let band = TunnelFade.bandCells(outWidth: after.width, outHeight: after.height, cellPx: after.cellPx, bodies: paths.bodies, half: half)
    var opened = 0
    var bandMoved = 0
    for k in after.strength.indices {
      if band[k] { if after.strength[k] != before.strength[k] { bandMoved += 1 } } else if after.strength[k] != before.strength[k] { opened += 1 }
      #expect(after.strength[k] >= before.strength[k])  // never more veil than before
    }
    #expect(bandMoved == 0)
    #expect(opened > 0)  // the shore by the pier sheds, where the building fade eases out over the water
    // Every cell whose middle is open water, off the band, is open.
    let wjson = try JSONSerialization.jsonObject(with: try Repo.data("web/public/map/water.json")) as? [String: Any]
    let wscale = try #require((wjson?["scale"] as? NSNumber)?.doubleValue)
    let source = try #require(CGImageSourceCreateWithURL(map.appending(path: "map/water.png") as CFURL, nil))
    let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
    let bytes = try #require(image.dataProvider?.data as Data?)
    var checked = 0
    for j in stride(from: 0, to: after.height, by: 7) {
      for i in stride(from: 0, to: after.width, by: 7) where !band[j * after.width + i] {
        let x = Int((Double(i) + 0.5) * after.cellPx / wscale)
        let y = Int((Double(j) + 0.5) * after.cellPx / wscale)
        guard x < image.width, y < image.height, bytes[y * image.bytesPerRow + x] == 255 else { continue }
        #expect(after.strength[j * after.width + i] == 255)
        checked += 1
      }
    }
    #expect(checked > 100)
  }

}
