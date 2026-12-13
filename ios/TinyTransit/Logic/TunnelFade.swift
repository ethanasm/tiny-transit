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

  /// The grid strength() makes for a mask `w` by `h` px at `scale` map px each, covering the whole
  /// map too: its size in cells, and map px per cell.
  static func grid(maskWidth w: Int, maskHeight h: Int, scale: Double, mapWidth: Double, mapHeight: Double) -> (width: Int, height: Int, cellPx: Double) {
    let cellPx = scale * Double(cell)
    return (Int((max(Double(w) * scale, mapWidth) / cellPx).rounded(.up)), Int((max(Double(h) * scale, mapHeight) / cellPx).rounded(.up)), cellPx)
  }
}
