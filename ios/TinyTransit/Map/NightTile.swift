import UIKit

/// One texture for a visible tile and its tunnel veil and skirt. No offscreen
/// scene passes. Water, track, vehicles and labels stay on their own layers.
@MainActor
enum NightTile {
  private static let glass = [0xfff1bb, 0xffca73, 0xed9654, 0xffe2bb].map { color($0) }
  private static let glow = CGGradient(
    colorsSpace: CGColorSpaceCreateDeviceRGB(),
    colors: [color(0xff9a38, alpha: 0.18), color(0xff8620, alpha: 0)] as CFArray,
    locations: nil)!

  private static func color(_ rgb: Int, alpha: CGFloat = 1) -> CGColor {
    CGColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255, blue: CGFloat(rgb & 255) / 255, alpha: alpha)
  }

  static func render(_ image: UIImage, tile: TileRef, scale: Double, windows: WindowIndex?) -> UIImage {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    format.preferredRange = .standard
    let size = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
    let bounds = CGRect(origin: .zero, size: size)
    return UIGraphicsImageRenderer(size: size, format: format).image { context in
      let g = context.cgContext
      image.draw(in: bounds)
      g.setBlendMode(.multiply)
      g.setFillColor(color(0x4c6086))
      g.fill(bounds)
      g.setBlendMode(.plusLighter)
      g.setFillColor(color(0x080e26))
      g.fill(bounds)
      g.scaleBy(x: scale, y: scale)
      g.translateBy(x: -tile.x, y: -tile.y)
      windows?.forEach(near: tile) { p in
        let centre = CGPoint(x: p.x, y: p.y)
        let radius = max(p.width, p.height) * 2
        g.saveGState()
        g.clip(to: CGRect(x: p.x - radius, y: p.y - radius, width: 2 * radius, height: 2 * radius))
        g.drawRadialGradient(glow, startCenter: centre, startRadius: 0, endCenter: centre, endRadius: radius, options: [])
        let face = CGAffineTransform(a: 1, b: p.drop / p.width, c: 0, d: 1, tx: p.x, ty: p.y)
        let pane = CGRect(x: -p.width / 2, y: -p.height / 2, width: p.width, height: p.height)
        g.concatenate(face)
        if p.tone == 4 {
          // Preserve the hands and numerals inside the clock.
          g.addEllipse(in: pane)
          g.clip()
          g.concatenate(face.inverted())
          g.translateBy(x: tile.x, y: tile.y)
          g.scaleBy(x: 1 / scale, y: 1 / scale)
          image.draw(in: bounds, blendMode: .normal, alpha: 1)
          g.setBlendMode(.multiply)
          g.setFillColor(color(0xffe49d))
          g.fill(bounds)
        } else {
          g.setBlendMode(.normal)
          g.setAlpha(0.88)
          g.setFillColor(glass[p.tone])
          g.fill(pane)
        }
        g.restoreGState()
      }
    }
  }
}
