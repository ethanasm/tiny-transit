// Port of chooseLevel and visibleTiles from web/src/map/tiles.ts.
import Foundation

struct ImageRect: Sendable, Hashable {
  var x0: Double
  var y0: Double
  var x1: Double
  var y1: Double
}

struct TileRef: Sendable, Hashable {
  var level: Int
  var col: Int
  var row: Int
  /// Relative to the bundle's resource folder, from the manifest's template.
  var path: String
  /// Footprint in full-resolution image px. Edge tiles may be cut short by the image itself.
  var x: Double
  var y: Double
  var size: Double
}

/// Index of the level whose scale is nearest (in ratio terms) to the device px per image px on screen.
func chooseLevel(_ levels: [MapLevel], devicePxPerImagePx: Double) -> Int {
  var best = 0
  var bestErr = Double.infinity
  for (i, l) in levels.enumerated() {
    let err = abs(log(l.scale / devicePxPerImagePx))
    if err < bestErr {
      best = i
      bestErr = err
    }
  }
  return best
}

/// Tiles of one level overlapping a rectangle given in full-resolution image px.
func visibleTiles(_ m: MapManifest, level index: Int, rect r: ImageRect) -> [TileRef] {
  let level = m.levels[index]
  let size = m.tileSize / level.scale
  let c0 = max(0, Int((r.x0 / size).rounded(.down)))
  let r0 = max(0, Int((r.y0 / size).rounded(.down)))
  let c1 = min(level.cols - 1, Int((r.x1 / size).rounded(.down)))
  let r1 = min(level.rows - 1, Int((r.y1 / size).rounded(.down)))
  guard c0 <= c1, r0 <= r1 else { return [] }
  var out: [TileRef] = []
  for row in r0...r1 {
    for col in c0...c1 {
      let path = level.path.replacingOccurrences(of: "{col}", with: String(col)).replacingOccurrences(of: "{row}", with: String(row))
      out.append(TileRef(level: index, col: col, row: row, path: path, x: Double(col) * size, y: Double(row) * size, size: size))
    }
  }
  return out
}
