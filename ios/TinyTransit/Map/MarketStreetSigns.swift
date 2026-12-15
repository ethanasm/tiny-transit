import SpriteKit
import UIKit

struct MarketStreet: Decodable, Located {
  let name: String
  let lat, lon: Double
  let end: LatLon
  let minScale: Double
}

/// Horizontal cross-street signs in overlay coordinates (screen points, y up).
/// A sign yields to station names, rolling stock and trip callouts.
@MainActor
final class MarketStreetSigns {
  private struct Sign {
    let street: MarketStreet
    let at: Pt
    let side: Double
    let offsetY: Double
  }
  private let signs: [Sign]
  private let pixelsPerMetre: Double
  private var nodes: [String: SKSpriteNode] = [:]

  init(_ manifest: MapManifest) {
    pixelsPerMetre = manifest.pxPerMetre
    let rows = (try? BundleData.decode([MarketStreet].self, "Data/market-streets.json")) ?? []
    signs = rows.map { row in
      let at = project(manifest, row)
      let end = project(manifest, row.end)
      let dy: Double = row.name == "Golden Gate Ave" ? (end.y < at.y ? -28 : 28) : 0
      return Sign(street: row, at: at, side: end.x < at.x ? -1 : 1, offsetY: dy)
    }
  }

  func layout(_ cam: MapCamera, in overlay: SKNode, occupied: [CGRect]) {
    for node in nodes.values { node.isHidden = true }
    guard cam.scale > 0.4 else { return }
    var used = occupied
    let edge = max(54, 17 * pixelsPerMetre * cam.scale)
    for sign in signs where cam.scale > sign.street.minScale {
      let point = cam.toScreen(sign.at)
      guard point.y >= 12, point.y <= cam.height - 12, point.x > -360, point.x < cam.width + 360 else { continue }
      let name = sign.street.name
      let compact = cam.width < 500
      let key = compact ? name + "-small" : name
      let node = nodes[key] ?? {
        let n = Self.makeNode(name, compact: compact)
        n.name = name
        n.zPosition = -1
        overlay.addChild(n)
        nodes[key] = n
        return n
      }()
      let half = node.size.width / 2
      let x = (point.x + sign.side * (edge + half)).rounded()
      guard x >= half + 6, x + half <= cam.width - 6 else { continue }
      let y = (point.y + sign.offsetY).rounded()
      guard y >= 12, y <= cam.height - 12 else { continue }
      node.position = CGPoint(x: x, y: -y)
      let rect = node.frame
      let padded = rect.insetBy(dx: -5, dy: -4)
      guard !used.contains(where: { padded.intersects($0) }) else { continue }
      node.alpha = min(1, (cam.scale - sign.street.minScale) / 0.1)
      node.isHidden = false
      used.append(rect)
    }
  }

  private static func makeNode(_ name: String, compact: Bool) -> SKSpriteNode {
    let attributes: [NSAttributedString.Key: Any] = [
      .font: UIFont.systemFont(ofSize: compact ? 11 : 12, weight: .semibold), .foregroundColor: UIColor.white
    ]
    let size = (name as NSString).size(withAttributes: attributes)
    let w = ceil(size.width / 2) * 2 + (compact ? 14 : 18)
    let image = UIGraphicsImageRenderer(size: CGSize(width: w, height: 22)).image { _ in
      let path = UIBezierPath(roundedRect: CGRect(x: 0.5, y: 0.5, width: w - 1, height: 21), cornerRadius: 6)
      UIColor(red: 23/255, green: 38/255, blue: 53/255, alpha: 0.89).setFill()
      path.fill()
      UIColor(white: 1, alpha: 0.56).setStroke()
      path.stroke()
      (name as NSString).draw(at: CGPoint(x: (w - size.width) / 2, y: (22 - size.height) / 2), withAttributes: attributes)
    }
    return SKSpriteNode(texture: SKTexture(image: image))
  }
}
