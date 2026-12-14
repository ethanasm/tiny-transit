// Port of bandStrength in web/src/vehicles/band.ts: how strongly the tunnel band is drawn over each
// part of the map, from the art's building-height mask (map/occlusion.png). Whole numbers
// throughout, so it gives the page's bytes.
import Foundation

enum TunnelFade {
  /// Over a drawn building the band keeps this much of its strength, of 255...
  static let overBuildings = 31
  /// ...worked out on a grid this many mask px a side...
  static let cell = 2
  /// ...and eased between the two over a box this many cells either side of a building's edge, twice.
  static let ease = 1

  /// One byte per cell of `cell` by `cell` mask px (255 = full, on open ground), on a grid
  /// `outWidth` by `outHeight` cells that may reach past the mask, where nothing is a building.
  /// `heights` is the mask, `rowBytes` apart, 0 on open ground.
  static func strength(_ heights: [UInt8], width w: Int, height h: Int, rowBytes: Int? = nil, outWidth ow: Int, outHeight oh: Int) -> [UInt8] {
    guard ow > 0, oh > 0 else { return [] }
    let stride = rowBytes ?? w
    var a = [UInt8](repeating: 0, count: ow * oh)
    let per = cell * cell
    // How much of each cell is building, 0 to 255, then blurred twice along each axis. The mask is
    // read once, a row at a time, counting each building px into its cell.
    heights.withUnsafeBufferPointer { hp in
      a.withUnsafeMutableBufferPointer { ap in
        let cols = min(w, ow * cell)
        for j in 0..<min(h, oh * cell) {
          let row = j * stride
          let cells = (j / cell) * ow
          for i in 0..<cols where hp[row + i] > 0 { ap[cells + i / cell] += 1 }
        }
        for k in 0..<ap.count { ap[k] = UInt8((255 * Int(ap[k]) + per / 2) / per) }
        var line = [UInt8](repeating: 0, count: max(ow, oh))
        line.withUnsafeMutableBufferPointer { lp in
          for _ in 0..<2 {
            for j in 0..<oh { blur(ap, lp, start: j * ow, step: 1, len: ow) }  // along each row
            for i in 0..<ow { blur(ap, lp, start: i, step: ow, len: oh) }  // down each column
          }
        }
        let keep = 255 - overBuildings
        for k in 0..<ap.count { ap[k] = UInt8(255 - (keep * Int(ap[k]) + 127) / 255) }
      }
    }
    return a
  }

  /// Blurs `len` samples of `a`, from `start`, `step` apart, in place with a box of radius `ease`,
  /// rounding to whole numbers. Past the ends counts as 0 (open ground).
  private static func blur(_ a: UnsafeMutableBufferPointer<UInt8>, _ line: UnsafeMutableBufferPointer<UInt8>, start: Int, step: Int, len: Int) {
    let r = ease
    let n = 2 * r + 1
    for k in 0..<len { line[k] = a[start + k * step] }
    var sum = 0
    for k in 0...min(r, len - 1) { sum += Int(line[k]) }
    for k in 0..<len {
      a[start + k * step] = UInt8((sum + r) / n)
      if k + r + 1 < len { sum += Int(line[k + r + 1]) }
      if k - r >= 0 { sum -= Int(line[k - r]) }
    }
  }

  // MARK: - No veil over the water

  /// Which cells of a `cellPx` grid touch the band: within `half` map px of a body (the band's
  /// outline, as the veil once cut it) or a cell's half diagonal more. Top row first.
  static func bandCells(outWidth ow: Int, outHeight oh: Int, cellPx: Double, bodies: [Body], half: Double) -> [Bool] {
    var out = [Bool](repeating: false, count: max(0, ow * oh))
    guard ow > 0, oh > 0, cellPx > 0 else { return out }
    let r = half + cellPx * 0.7072
    for b in bodies where b.level != .street {
      for k in b.pts.indices.dropFirst() {
        let a = b.pts[k - 1]
        let q = b.pts[k]
        let sx = q.x - a.x
        let sy = q.y - a.y
        let l2 = sx * sx + sy * sy
        let i0 = max(0, Int(((min(a.x, q.x) - r) / cellPx).rounded(.down)))
        let i1 = min(ow - 1, Int(((max(a.x, q.x) + r) / cellPx).rounded(.down)))
        let j0 = max(0, Int(((min(a.y, q.y) - r) / cellPx).rounded(.down)))
        let j1 = min(oh - 1, Int(((max(a.y, q.y) + r) / cellPx).rounded(.down)))
        guard i0 <= i1, j0 <= j1 else { continue }
        for j in j0...j1 {
          let y = (Double(j) + 0.5) * cellPx
          for i in i0...i1 where !out[j * ow + i] {
            let x = (Double(i) + 0.5) * cellPx
            let f = l2 > 0 ? max(0, min(1, ((x - a.x) * sx + (y - a.y) * sy) / l2)) : 0
            if hypot(x - a.x - f * sx, y - a.y - f * sy) <= r { out[j * ow + i] = true }
          }
        }
      }
    }
    return out
  }

  /// Opens `s` (255: the veil copies nothing) over the water away from the band: every cell off the
  /// band (`band`, from bandCells) with any water in it, from the art's water mask (map/water.png,
  /// `waterScale` map px per mask px). Off the band the veil only puts a tile's art back over itself,
  /// except over the moving water, which sits between the two (WaterNode); the band's own cells are
  /// left exactly as they were. This is what cutting the copies to the band's outline did, without
  /// the crop node, which SpriteKit draws off screen at the size of all it holds: with the whole band
  /// in view that was gigabytes on a phone.
  static func clearWater(
    _ s: inout [UInt8], outWidth ow: Int, outHeight oh: Int, cellPx: Double, water: [UInt8], waterWidth ww: Int, waterHeight wh: Int,
    waterRowBytes: Int? = nil, waterScale: Double, band: [Bool]
  ) {
    let rb = waterRowBytes ?? ww
    guard s.count >= ow * oh, band.count >= ow * oh, ww > 0, wh > 0, waterScale > 0, water.count >= rb * (wh - 1) + ww else { return }
    for j in 0..<oh {
      let y0 = max(0, Int((Double(j) * cellPx / waterScale).rounded(.down)))
      let y1 = min(wh, Int((Double(j + 1) * cellPx / waterScale).rounded(.up)))
      guard y0 < y1 else { continue }
      for i in 0..<ow where !band[j * ow + i] && s[j * ow + i] != 255 {
        let x0 = max(0, Int((Double(i) * cellPx / waterScale).rounded(.down)))
        let x1 = min(ww, Int((Double(i + 1) * cellPx / waterScale).rounded(.up)))
        guard x0 < x1 else { continue }
        var wet = false
        for y in y0..<y1 where !wet {
          for x in x0..<x1 where water[y * rb + x] > 0 {
            wet = true
            break
          }
        }
        if wet { s[j * ow + i] = 255 }
      }
    }
  }

  // MARK: - BART's run to the bay (fadeBartStretch in band.ts)

  /// Where BART's band has drawn clear of Muni's at the foot of Market, and where it meets the drawn
  /// shoreline: the middles of the eases at each end of the run along which BART keeps overBuildings.
  /// Copies of BART_STRETCH and STRETCH_EASE_METRES in band.ts; band.test.ts fails if they differ.
  static let bartMarket = LatLon(lat: 37.794874, lon: -122.394048)
  static let bartShore = LatLon(lat: 37.795982, lon: -122.391441)
  static let stretchEaseMetres = 8.0
  /// The band is this wide (BAND_METRES).
  static let bandMetres = 6.0

  /// A band body's middle line in map px, and whose it is.
  struct Body: Sendable {
    var level: Level
    var pts: [Pt]
  }

  /// Fades BART's band between `market` and `shore` (map px) in `s`, strength()'s grid of `cellPx` map
  /// px cells, to overBuildings, never raising a cell: cells within half a band and two cells of a
  /// BART body, and more than half a band and a cell from every Metro body. Eased linearly over
  /// stretchEaseMetres centred on each end. Same bytes as the page.
  static func fadeBartStretch(
    _ s: inout [UInt8], outWidth ow: Int, outHeight oh: Int, cellPx: Double, bodies: [Body], market: Pt, shore: Pt, pxPerMetre: Double
  ) {
    let dx = shore.x - market.x
    let dy = shore.y - market.y
    let len = hypot(dx, dy)
    guard len >= 1, s.count >= ow * oh else { return }
    let ux = dx / len
    let uy = dy / len
    let half = bandMetres / 2 * pxPerMetre
    let ease = stretchEaseMetres * pxPerMetre
    let reach = half + 2 * cellPx
    let clear = half + cellPx
    let pad = ease + reach
    let x0 = min(market.x, shore.x) - pad
    let x1 = max(market.x, shore.x) + pad
    let y0 = min(market.y, shore.y) - pad
    let y1 = max(market.y, shore.y) + pad
    var bart: [(Pt, Pt)] = []
    var metro: [(Pt, Pt)] = []
    for b in bodies where b.level != .street {
      for i in b.pts.indices.dropFirst() {
        let p = b.pts[i - 1]
        let q = b.pts[i]
        if max(p.x, q.x) < x0 || min(p.x, q.x) > x1 || max(p.y, q.y) < y0 || min(p.y, q.y) > y1 { continue }
        if b.level == .bart { bart.append((p, q)) } else { metro.append((p, q)) }
      }
    }
    func within(_ segs: [(Pt, Pt)], _ x: Double, _ y: Double, _ r: Double) -> Bool {
      for (a, b) in segs {
        let sx = b.x - a.x
        let sy = b.y - a.y
        let l2 = sx * sx + sy * sy
        let f = l2 > 0 ? max(0, min(1, ((x - a.x) * sx + (y - a.y) * sy) / l2)) : 0
        if hypot(x - a.x - f * sx, y - a.y - f * sy) <= r { return true }
      }
      return false
    }
    let keep = Double(255 - overBuildings)
    let jEnd = min(oh, Int((y1 / cellPx).rounded(.up)))
    let iEnd = min(ow, Int((x1 / cellPx).rounded(.up)))
    var j = max(0, Int((y0 / cellPx).rounded(.down)))
    while j < jEnd {
      var i = max(0, Int((x0 / cellPx).rounded(.down)))
      while i < iEnd {
        defer { i += 1 }
        let x = (Double(i) + 0.5) * cellPx
        let y = (Double(j) + 0.5) * cellPx
        let u = (x - market.x) * ux + (y - market.y) * uy
        let t = max(0, min(1, max(-u, u - len) / ease + 0.5))  // 0 at the full fade, 1 past either end's ease
        if t >= 1 { continue }
        if !within(bart, x, y, reach) || within(metro, x, y, clear) { continue }
        let v = UInt8(overBuildings + Int((keep * t).rounded()))
        let k = j * ow + i
        if v < s[k] { s[k] = v }
      }
      j += 1
    }
  }

  /// The grid strength() makes for a mask `w` by `h` px at `scale` map px each, covering the whole
  /// map too: its size in cells, and map px per cell.
  static func grid(maskWidth w: Int, maskHeight h: Int, scale: Double, mapWidth: Double, mapHeight: Double) -> (width: Int, height: Int, cellPx: Double) {
    let cellPx = scale * Double(cell)
    return (Int((max(Double(w) * scale, mapWidth) / cellPx).rounded(.up)), Int((max(Double(h) * scale, mapHeight) / cellPx).rounded(.up)), cellPx)
  }
}
