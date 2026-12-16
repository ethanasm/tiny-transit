// Port of bandStrength in web/src/vehicles/band.ts: how strongly the tunnel band is drawn over each
// part of the map, from the art's building-height mask (lidar/occlusion.png). Whole numbers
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

  // MARK: - No veil off the band

  /// Which cells of a `cellPx` grid the band can read: within `half` map px of a body (the band's
  /// outline, as the veil once cut it) or a cell's diagonal more, since the fade texture is read
  /// smoothed and a pixel on the outline blends the cells round it. Top row first.
  static func bandCells(outWidth ow: Int, outHeight oh: Int, cellPx: Double, bodies: [Body], half: Double) -> [Bool] {
    var out = [Bool](repeating: false, count: max(0, ow * oh))
    guard ow > 0, oh > 0, cellPx > 0 else { return out }
    for b in bodies {
      let r = (b.half ?? half) + cellPx * 1.4143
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

  /// Opens `s` (255: the veil copies nothing) on every cell off the band (`band`, from bandCells),
  /// and leaves the band's own cells exactly as they were. Off the band a copy only puts a tile's art
  /// back over itself, except over the moving water, which sits between the two (WaterNode), so
  /// there it must copy nothing. This is what cutting the copies to the band's outline did, without
  /// the crop node, which SpriteKit draws off screen at the size of all it holds: with the whole band
  /// in view that was gigabytes on a phone.
  static func openOffBand(_ s: inout [UInt8], band: [Bool]) {
    guard band.count >= s.count else { return }
    for k in s.indices where !band[k] { s[k] = 255 }
  }

  // MARK: - BART's run to the bay (fadeBartStretch in band.ts)

  /// Market centres the only ease. The shore point sets the seaward direction.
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
    /// Surface rails use their own narrower stroke instead of the full tunnel width.
    var half: Double?
  }

  /// Fade BART from the foot of Market through the bay, even where the tube bends.
  /// Leave Metro's band alone and never raise a cell's strength.
  static func fadeBartStretch(
    _ s: inout [UInt8], outWidth ow: Int, outHeight oh: Int, cellPx: Double, bodies: [Body], market: Pt, shore: Pt, pxPerMetre: Double
  ) {
    let dx = shore.x - market.x
    let dy = shore.y - market.y
    let len = hypot(dx, dy)
    guard len >= 1, ow > 0, oh > 0, cellPx > 0, pxPerMetre > 0, s.count >= ow * oh else { return }
    let ux = dx / len
    let uy = dy / len
    let half = bandMetres / 2 * pxPerMetre
    let ease = stretchEaseMetres * pxPerMetre
    let reach = half + 2 * cellPx
    let clear = half + cellPx
    let pad = reach + ease / 2
    // The tube runs kilometres past the map. Bound the scan by its visible
    // segments, allowing for cells that can read a band just outside the grid.
    let grid = ImageBounds(x0: -reach, y0: -reach, x1: Double(ow) * cellPx + reach, y1: Double(oh) * cellPx + reach)
    func along(_ p: Pt) -> Double { (p.x - market.x) * ux + (p.y - market.y) * uy }
    var x0 = grid.x1, x1 = grid.x0
    var y0 = grid.y1, y1 = grid.y0
    var bart: [(Pt, Pt)] = []
    for b in bodies where b.level == .bart {
      for i in b.pts.indices.dropFirst() {
        let p = b.pts[i - 1], q = b.pts[i]
        guard max(along(p), along(q)) >= -pad, let visible = clipToRect([p, q], grid) else { continue }
        bart.append((p, q))
        for point in visible {
          x0 = min(x0, point.x - reach)
          x1 = max(x1, point.x + reach)
          y0 = min(y0, point.y - reach)
          y1 = max(y1, point.y + reach)
        }
      }
    }
    guard !bart.isEmpty else { return }
    var metro: [(Pt, Pt)] = []
    for b in bodies where b.level == .metro {
      for i in b.pts.indices.dropFirst() {
        let p = b.pts[i - 1], q = b.pts[i]
        if max(p.x, q.x) < x0 - clear || min(p.x, q.x) > x1 + clear ||
          max(p.y, q.y) < y0 - clear || min(p.y, q.y) > y1 + clear { continue }
        metro.append((p, q))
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
        let t = max(0, min(1, 0.5 - along(Pt(x: x, y: y)) / ease))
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
