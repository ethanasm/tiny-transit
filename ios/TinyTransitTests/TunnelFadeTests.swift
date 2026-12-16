import Foundation
import SpriteKit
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
    #expect(s.contains("gl_FragColor = art * (k * k);"))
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
  /// metre, BART along y 20 and Muni along y 50, Market at x 40 and the shore at x 90.
  @Test func bartStretchGivesThePagesBytes() {
    var s = [UInt8](repeating: 255, count: 16 * 8)
    s[2 * 16 + 3] = 10
    let bodies = [
      TunnelFade.Body(level: .bart, pts: [Pt(x: 0, y: 20), Pt(x: 128, y: 20)]),
      TunnelFade.Body(level: .metro, pts: [Pt(x: 0, y: 50), Pt(x: 128, y: 50)]),
      // Surface rails do not protect the BART stretch from its separate fade.
      TunnelFade.Body(level: .street, pts: [Pt(x: 0, y: 20), Pt(x: 128, y: 20)]),
    ]
    TunnelFade.fadeBartStretch(&s, outWidth: 16, outHeight: 8, cellPx: 8, bodies: bodies, market: Pt(x: 40, y: 20), shore: Pt(x: 90, y: 20), pxPerMetre: 2)
    let top: [UInt8] = [255, 255, 255, 255, 199, 87, 31, 31, 31, 31, 31, 31, 31, 31, 31, 31]
    var third = top
    third[3] = 10
    let open = [UInt8](repeating: 255, count: 16)
    #expect(s == top + top + third + top + open + open + open + open)
  }

  @Test func bartFadeFollowsBendsPastTheShore() {
    var s = [UInt8](repeating: 255, count: 48 * 20)
    let bodies = [
      // The offshore segment runs far past the grid, with both endpoints beyond the shore.
      TunnelFade.Body(level: .bart, pts: [Pt(x: 40000, y: 100), Pt(x: 244, y: 100), Pt(x: 120, y: 20), Pt(x: 0, y: 20)]),
      TunnelFade.Body(level: .metro, pts: [Pt(x: 308, y: 0), Pt(x: 308, y: 160)]),
    ]
    TunnelFade.fadeBartStretch(&s, outWidth: 48, outHeight: 20, cellPx: 8, bodies: bodies, market: Pt(x: 40, y: 20), shore: Pt(x: 90, y: 20), pxPerMetre: 2)
    #expect(s[12 * 48 + 47] == UInt8(TunnelFade.overBuildings))
    #expect(s[12 * 48 + 38] == 255) // Protected Metro crossing
    #expect(s[2 * 48 + 47] == 255) // Off the band
  }

  /// On both shipped maps, BART fades from Market to the edge. Muni keeps its original strength.
  @Test(arguments: ["map", "lidar"]) func shippedMapFadesBartsRunOnly(_ folder: String) throws {
    guard (try? Repo.data("web/public/\(folder)/occlusion.json")) != nil else { return }
    let m = try Repo.decode(MapManifest.self, "web/public/\(folder)/manifest.json")
    let geo = MapGeometry(manifest: m, staticData: try Repo.recordedStatic)
    let paths = TunnelPaths(geometry: geo)
    let map = Repo.root.appending(path: "web/public")
    let json = map.appending(path: "\(folder)/occlusion.json")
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
    // The tube crosses the edge between vertices. Sample along it at cell intervals.
    var farthestY = shore.y
    for b in paths.bodies where b.level == .bart {
      for (p, q) in zip(b.pts, b.pts.dropFirst()) {
        let steps = max(1, Int(ceil(hypot(q.x - p.x, q.y - p.y) / faded.cellPx)))
        for i in 0...steps {
          let t = Double(i) / Double(steps)
          let pt = Pt(x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t)
          guard pt.x >= 0, pt.x < m.width, pt.y >= shore.y, pt.y < m.height else { continue }
          #expect(faded.strength[cell(pt)] == UInt8(TunnelFade.overBuildings))
          farthestY = max(farthestY, pt.y)
        }
      }
    }
    #expect(farthestY >= m.height - faded.cellPx)
    var changed = 0
    for b in paths.bodies where b.level == .metro {
      for p in b.pts where p.x >= 0 && p.y >= 0 && p.x < size.0 && p.y < size.1 {
        #expect(faded.strength[cell(p)] == plain.strength[cell(p)])
      }
    }
    for k in faded.strength.indices where faded.strength[k] != plain.strength[k] { changed += 1 }
    #expect(changed > 100)
  }

  /// Off the band every cell opens; on the band nothing changes.
  @Test func openOffBandOpensEveryCellOffTheBand() {
    var s: [UInt8] = [31, 120, 255, 31, 0, 31]
    TunnelFade.openOffBand(&s, band: [true, false, false, true, false, true])
    #expect(s == [31, 255, 255, 31, 255, 31])
  }

  @Test func bandCellsAreTheCellsTheBandsOutlineTouches() {
    // A body along y = 20 from x = 12 to 36, half 4: it reaches 4 + a cell's diagonal (15.3 px), so
    // rows 1 to 3, and on row 1 and 3 the corner cells too (11.3 px from the body's ends).
    let cells = TunnelFade.bandCells(
      outWidth: 6, outHeight: 6, cellPx: 8, bodies: [TunnelFade.Body(level: .bart, pts: [Pt(x: 12, y: 20), Pt(x: 36, y: 20)])], half: 4)
    let rows = (0..<6).map { j in (0..<6).map { cells[j * 6 + $0] ? 1 : 0 } }
    #expect(rows[0] == [0, 0, 0, 0, 0, 0])
    #expect(rows[1] == [1, 1, 1, 1, 1, 1])
    #expect(rows[2] == [1, 1, 1, 1, 1, 1])
    #expect(rows[3] == [1, 1, 1, 1, 1, 1])
    #expect(rows[4] == [0, 0, 0, 0, 0, 0])
    // A surface rail keeps its own width even when the tunnel outline is wider.
    let street = TunnelFade.Body(level: .street, pts: [Pt(x: 12, y: 20), Pt(x: 36, y: 20)], half: 4)
    #expect(TunnelFade.bandCells(outWidth: 6, outHeight: 6, cellPx: 8, bodies: [street], half: 24) == cells)
  }

  /// On the shipped map: the veil is off everywhere off the band, so over all the moving water
  /// there, and every cell the band can read (BART's run to the bay among them) keeps the bytes it
  /// had with the crop node.
  @Test func shippedMapOpensEverythingOffTheBandOnly() throws {
    guard (try? Repo.data("web/public/map/occlusion.json")) != nil else { return }
    let m = try Repo.decode(MapManifest.self, "web/public/map/manifest.json")
    let geo = MapGeometry(manifest: m, staticData: try Repo.recordedStatic)
    let paths = TunnelPaths(geometry: geo)
    let map = Repo.root.appending(path: "web/public")
    let json = map.appending(path: "map/occlusion.json")
    let run = TunnelFadeParts.BartRun(
      bodies: paths.bodies, market: project(m, TunnelFade.bartMarket), shore: project(m, TunnelFade.bartShore), pxPerMetre: m.pxPerMetre)
    let size = (Double(m.width), Double(m.height))
    let before = try #require(TunnelFadeParts.load(json: json, file: { map.appending(path: $0) }, mapWidth: size.0, mapHeight: size.1, bart: run))
    let after = try #require(
      TunnelFadeParts.load(
        json: json, file: { map.appending(path: $0) }, mapWidth: size.0, mapHeight: size.1, bart: run,
        band: TunnelFadeParts.BandRun(bodies: paths.bodies, half: paths.outlineHalf)))
    let band = TunnelFade.bandCells(outWidth: after.width, outHeight: after.height, cellPx: after.cellPx, bodies: paths.bodies, half: paths.outlineHalf)
    var bandMoved = 0
    var shut = 0
    var opened = 0
    for k in after.strength.indices {
      if band[k] {
        if after.strength[k] != before.strength[k] { bandMoved += 1 }
      } else {
        if after.strength[k] != 255 { shut += 1 }
        if before.strength[k] != 255 { opened += 1 }
      }
    }
    #expect(bandMoved == 0)
    #expect(shut == 0)
    #expect(opened > 0)
    // Every pixel of the band's outline reads only band cells: the cell under it and its neighbours.
    let ow = after.width
    for b in paths.bodies where b.level != .street {
      for p in b.pts where p.x >= 0 && p.y >= 0 && p.x < size.0 && p.y < size.1 {
        for (dx, dy) in [(paths.outlineHalf, 0.0), (-paths.outlineHalf, 0.0), (0.0, paths.outlineHalf), (0.0, -paths.outlineHalf)] {
          let x = p.x + dx
          let y = p.y + dy
          // The four cells the smoothed read blends at (x, y).
          let i0 = Int((x / after.cellPx - 0.5).rounded(.down))
          let j0 = Int((y / after.cellPx - 0.5).rounded(.down))
          for (i, j) in [(i0, j0), (i0 + 1, j0), (i0, j0 + 1), (i0 + 1, j0 + 1)] where i >= 0 && j >= 0 && i < ow && j < after.height {
            #expect(band[j * ow + i])
          }
        }
      }
    }
  }


}
