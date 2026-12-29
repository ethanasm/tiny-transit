import SpriteKit
import UIKit

struct MarketStation: Decodable, Sendable {
  struct Exit: Decodable, Sendable, Located {
    let node: Int?
    let id: String?
    var key: String { node.map(String.init) ?? id ?? "\(lat),\(lon)" }
    let lat, lon: Double
    let landing: ShapePoint?
    let ref: String?
    let lift: Bool?
  }

  let placeIds: [String]
  let outline: [ShapePoint]
  let exits: [Exit]

  static let all = (try? BundleData.decode([MarketStation].self, "Data/market-stations.json")) ?? []
  static let ids = Set(all.flatMap(\.placeIds))
}

/// The halls sit below the tunnel, with exit signs above the tiles and
/// below moving vehicles. Both use the same ground anchors as the web map.
@MainActor
final class MarketStations {
  private let casing: SKShapeNode
  private let edge: SKShapeNode
  private let stairs: SKShapeNode
  private var signs: [(node: SKSpriteNode, at: Pt, exit: MarketStation.Exit)] = []
  private var textures: [String: SKTexture] = [:]
  private var lastScale = 0.0
  private(set) var boxes: [CGRect] = []
  let root = SKNode()

  init(_ m: MapManifest, places: [Place]) {
    let ids = Set(places.filter { $0.station && $0.stops.contains { $0.level != .street } }.map(\.id))
    let halls = CGMutablePath()
    let links = CGMutablePath()
    func point(_ p: some Located) -> CGPoint {
      let at = project(m, p)
      return CGPoint(x: at.x, y: -at.y)
    }
    for station in MarketStation.all where !ids.isDisjoint(with: station.placeIds) {
      halls.addLines(between: station.outline.map { point($0) })
      halls.closeSubpath()
      for exit in station.exits {
        let at = project(m, exit)
        if let landing = exit.landing {
          links.move(to: point(exit))
          links.addLine(to: point(landing))
        }
        let sign = SKSpriteNode()
        sign.name = "exit-\(exit.key)"
        sign.position = point(exit)
        sign.zPosition = 4
        signs.append((sign, at, exit))
        root.addChild(sign)
      }
    }
    casing = SKShapeNode(path: halls)
    edge = SKShapeNode(path: halls)
    stairs = SKShapeNode(path: links)
    casing.zPosition = 1.6
    edge.zPosition = 1.7
    stairs.zPosition = 1.8
    casing.fillColor = UIColor(red: 102/255, green: 153/255, blue: 230/255, alpha: 0.56)
    casing.strokeColor = UIColor(red: 24/255, green: 56/255, blue: 114/255, alpha: 0.88)
    edge.strokeColor = UIColor(red: 232/255, green: 245/255, blue: 1, alpha: 1)
    stairs.strokeColor = .white
    for shape in [casing, edge, stairs] {
      shape.lineJoin = .round
      shape.lineCap = .round
      root.addChild(shape)
    }
  }

  func layout(_ cam: MapCamera) {
    let size = min(1, cam.scale / 0.6)
    if cam.scale != lastScale {
      lastScale = cam.scale
      casing.lineWidth = 4 / cam.scale
      edge.lineWidth = 1.9 / cam.scale
      stairs.lineWidth = 3 / cam.scale
      for (node, _, exit) in signs {
        let ref = cam.scale >= 0.62 ? exit.ref : nil
        let offset = ExitSign.offset(ref)
        let dot = size < 0.55
        let key = dot ? "dot" : ref ?? (exit.lift == true ? "lift" : "stairs")
        let texture = textures[key] ?? SKTexture(image: ExitSign.image(ref, lift: exit.lift == true, dot: dot))
        textures[key] = texture
        node.texture = texture
        let dimensions = texture.size()
        // Only the text extends sideways. The icon stays over its entrance.
        node.anchorPoint = CGPoint(x: 0.5 - offset / dimensions.width, y: 0.5)
        node.size = CGSize(width: dimensions.width * size / cam.scale, height: dimensions.height * size / cam.scale)
      }
    }
    boxes.removeAll(keepingCapacity: true)
    for (node, at, _) in signs {
      let p = cam.toScreen(at)
      guard p.x > -42, p.x < cam.width + 42, p.y > -12, p.y < cam.height + 12 else { continue }
      let w = node.size.width * cam.scale, h = node.size.height * cam.scale
      boxes.append(CGRect(x: p.x - w * node.anchorPoint.x, y: -p.y - h / 2, width: w, height: h))
    }
  }
}

/// The blue exit sign both maps draw. The icon sits over the entrance and the reference beside it.
@MainActor
enum ExitSign {
  /// On Market Street the B exits are on the left and the A exits on the right.
  static func offset(_ ref: String?, left: Bool? = nil) -> Double {
    guard let ref else { return 0 }
    return (left ?? ref.hasPrefix("B")) ? -8.5 : 8.5
  }

  static func image(_ ref: String?, lift: Bool, dot: Bool, left: Bool? = nil) -> UIImage {
    let offset = Self.offset(ref, left: left)
    let width = 23 + abs(offset) * 2
    return UIGraphicsImageRenderer(size: CGSize(width: width, height: 23)).image { renderer in
      let ctx = renderer.cgContext
      let path = UIBezierPath(roundedRect: CGRect(x: 1, y: 1, width: width - 2, height: 21), cornerRadius: 6)
      UIColor(red: 19/255, green: 82/255, blue: 172/255, alpha: 1).setFill()
      path.fill()
      UIColor.white.setStroke()
      path.lineWidth = 1.6
      path.stroke()
      ctx.translateBy(x: width / 2 - offset, y: 11.5)
      if let ref {
        let attrs: [NSAttributedString.Key: Any] = [
          .font: UIFont.systemFont(ofSize: 10, weight: .bold), .foregroundColor: UIColor.white
        ]
        let size = (ref as NSString).size(withAttributes: attrs)
        (ref as NSString).draw(at: CGPoint(x: 2 * offset - size.width / 2, y: -size.height / 2), withAttributes: attrs)
      }
      if dot {
        UIColor.white.setFill()
        ctx.fillEllipse(in: CGRect(x: -4, y: -4, width: 8, height: 8))
      } else {
        ctx.setLineWidth(1.8)
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)
        func line(_ points: [(Double, Double)]) {
          ctx.addLines(between: points.map { CGPoint(x: $0.0, y: $0.1) })
        }
        if lift {
          line([(-3,5), (-3,-5)])
          line([(-6,-2), (-3,-5), (0,-2)])
          line([(3,-5), (3,5)])
          line([(0,2), (3,5), (6,2)])
        } else {
          line([(-6,5), (-2,5), (-2,1), (2,1), (2,-3), (6,-3)])
          line([(-5,0), (0,-5)])
          line([(-4,-5), (0,-5), (0,-1)])
        }
        ctx.strokePath()
      }
    }
  }
}
