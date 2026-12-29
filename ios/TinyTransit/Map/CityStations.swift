import UIKit

/// Every underground station's hall and exits, placed in the All SF artwork by
/// tools/city/build-stations.ts from the same coordinates as the Market Street map.
struct CityStation: Decodable, Sendable {
  struct Exit: Decodable, Sendable {
    let x, y: Double
    let landing: [Double]?
    let ref: String?
    let lift: Bool?
    /// Which side of the sign its reference goes on, and the zoom from which it covers no other sign.
    let side, refFrom: Double?
  }

  let placeIds: [String]
  let outline: [[Double]]
  let exits: [Exit]

  static let all = (try? BundleData.decode([CityStation].self, "Data/city-stations.json")) ?? []
}

/// Halls go under the tracks, exit signs under the names and vehicles. The zooms match the web page.
@MainActor
final class CityStations {
  /// Below these zooms a station is a few points long, and its exits are on top of each other.
  static let halls = 4.0, exits = 7.0
  /// One map unit is about 11 m, so 11 here is as close in as 1 on Market Street.
  private static let full = 12.0

  private let hall: CGPath
  private let stairs: CGPath
  private var images: [String: UIImage] = [:]

  init() {
    let hall = CGMutablePath(), stairs = CGMutablePath()
    func point(_ p: [Double]) -> CGPoint { CGPoint(x: p[0], y: p[1]) }
    for station in CityStation.all {
      hall.addLines(between: station.outline.map(point))
      hall.closeSubpath()
      for exit in station.exits {
        guard let landing = exit.landing else { continue }
        stairs.move(to: CGPoint(x: exit.x, y: exit.y))
        stairs.addLine(to: point(landing))
      }
    }
    self.hall = hall
    self.stairs = stairs
  }

  /// `ctx` is in map units.
  func drawHalls(_ ctx: CGContext, scale: Double) {
    guard scale >= Self.halls else { return }
    ctx.saveGState()
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)
    ctx.addPath(hall)
    ctx.setFillColor(UIColor(red: 102/255, green: 153/255, blue: 230/255, alpha: 0.56).cgColor)
    ctx.fillPath()
    for (path, width, color) in [
      (hall, 4, UIColor(red: 24/255, green: 56/255, blue: 114/255, alpha: 0.88)),
      (hall, 1.9, UIColor(red: 232/255, green: 245/255, blue: 1, alpha: 1)),
      (stairs, 3, .white),
    ] as [(CGPath, Double, UIColor)] {
      ctx.addPath(path)
      ctx.setLineWidth(width / scale)
      ctx.setStrokeColor(color.cgColor)
      ctx.strokePath()
    }
    ctx.restoreGState()
  }

  /// Draws the signs on screen in `bounds` and returns their boxes.
  func drawExits(camera: CityCamera, in bounds: CGRect) -> [CGRect] {
    guard camera.scale >= Self.exits else { return [] }
    let size = min(1, camera.scale / Self.full)
    var boxes: [CGRect] = []
    for exit in CityStation.all.flatMap(\.exits) {
      let at = camera.screen(exit.x, exit.y)
      guard bounds.insetBy(dx: -42, dy: -12).contains(at) else { continue }
      let ref = camera.scale >= (exit.refFrom ?? .infinity) ? exit.ref : nil
      let left = exit.side == -1
      let image = self.sign(ref, lift: exit.lift == true, left: left)
      let w = image.size.width * size, h = image.size.height * size
      let box = CGRect(x: at.x + ExitSign.offset(ref, left: left) * size - w / 2, y: at.y - h / 2, width: w, height: h)
      image.draw(in: box)
      boxes.append(box)
    }
    return boxes
  }

  private func sign(_ ref: String?, lift: Bool, left: Bool) -> UIImage {
    let key = ref.map { left ? "<" + $0 : $0 } ?? (lift ? "lift" : "stairs")
    if let image = images[key] { return image }
    let image = ExitSign.image(ref, lift: lift, dot: false, left: left)
    images[key] = image
    return image
  }
}
