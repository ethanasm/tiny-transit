import UIKit

/// Market's soft edge in the Core Graphics map. Cache the low-resolution mask
/// between camera changes so tile and vehicle updates do not recompute it.
@MainActor
final class CityFog {
  var cloud: [UInt8] = [] { didSet { camera = nil } }
  private var camera: CityCamera?
  private var bounds = CGRect.zero
  private var night = false
  private var image: UIImage?
  private var frame = CGRect.zero

  func draw(camera: CityCamera, bounds: CGRect, night: Bool) {
    if camera != self.camera || bounds != self.bounds || night != self.night {
      self.camera = camera
      self.bounds = bounds
      self.night = night
      image = makeImage(camera, bounds, night)
    }
    image?.draw(in: frame)
  }

  private func makeImage(_ camera: CityCamera, _ bounds: CGRect, _ night: Bool) -> UIImage? {
    let origin = camera.screen(0, 0)
    // At Fit, keep at least 18 screen points of feathering. At street
    // scale use Market's normal 68-point band, independent of zoom.
    let cell = min(5, max(3, camera.scale * 7))
    let density = max(1, 0.6 / camera.scale)
    let grid = fogGrid(CityCamera.artwork, scale: camera.scale, ox: origin.x, oy: origin.y,
                       width: bounds.width, height: bounds.height, cell: cell, pxPerMetre: density)
    guard grid.any else { return nil }
    let base = night ? [40.0, 60.0, 96.0] : Fog.base.map(Double.init)
    let tint = [52.0, 80.0, 128.0]
    let side = Fog.texture
    let size = min(Fog.tileMax, max(Fog.tileMin, camera.scale * Fog.layers[0].metres))
    let detail = size * Fog.layers[1].metres / Fog.layers[0].metres
    func texel(_ i: Int, _ offset: Double, _ period: Double) -> Int {
      let n = Int(floor((Double(i) * cell - offset) * Double(side) / period))
      return (n % side + side) % side
    }
    let columns = (0..<grid.cols).map { texel($0, origin.x, size) }
    let finer = (0..<grid.cols).map { texel($0, origin.x, detail) }
    var rgba = [UInt8](repeating: 0, count: grid.depth.count * 4)
    for j in 0..<grid.rows {
      let row = texel(j, origin.y, size) * side
      let detailRow = texel(j, origin.y, detail) * side
      for i in 0..<grid.cols {
        let index = j * grid.cols + i
        let depth = grid.depth[index]
        if depth >= Fog.inner { continue }
        let pixel = 4 * (row + columns[i])
        let fine = 4 * (detailRow + finer[i])
        let reach = cloud.isEmpty ? 0 : Fog.cloudAlpha(depth)
        let top = reach > 0 ? Double(cloud[fine + 3]) / 255 * Fog.layers[1].alpha : 0
        let wisp = reach > 0 ? Double(cloud[pixel + 3]) / 255 * reach * (1 - top) : 0
        let mist = reach * top
        let even = Fog.edgeAlpha(depth * grid.even) * (1 - wisp - mist)
        let alpha = even + wisp + mist
        for channel in 0..<3 {
          var value = base[channel] * even
          if wisp > 0 { value += Double(cloud[pixel + channel]) * wisp }
          if mist > 0 { value += Double(cloud[fine + channel]) * mist }
          if night { value = value * 0.28 + tint[channel] * alpha * 0.72 }
          rgba[4 * index + channel] = UInt8(clamping: Int(value.rounded()))
        }
        rgba[4 * index + 3] = UInt8(clamping: Int((alpha * 255).rounded()))
      }
    }
    guard let bytes = CGDataProvider(data: Data(rgba) as CFData),
          let result = CGImage(width: grid.cols, height: grid.rows, bitsPerComponent: 8, bitsPerPixel: 32,
                               bytesPerRow: grid.cols * 4, space: CGColorSpaceCreateDeviceRGB(),
                               bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                               provider: bytes, decode: nil, shouldInterpolate: true, intent: .defaultIntent) else { return nil }
    frame = CGRect(x: -cell / 2, y: -cell / 2, width: Double(grid.cols) * cell, height: Double(grid.rows) * cell)
    return UIImage(cgImage: result)
  }
}
