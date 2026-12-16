import Foundation

/// All SF uses its own north-up drawing plane. These coordinates are independent of
/// the oblique Market Street camera, trip geometry and station identifiers.
struct CityRail: Decodable, Sendable {
  struct Route: Decodable, Sendable {
    let line, mode, color: String
    let paths: [[[Double]]]

    func stroke(night: Bool) -> String {
      guard night else { return color }
      return switch mode {
      case "metro": "#41e0bc"
      case "cable": "#eea1fa"
      case "f": "#ffc26d"
      case "bart": "#6ccaff"
      case "train": "#ff8580"
      default: color
      }
    }
  }

  struct Stop: Decodable, Sendable, Equatable {
    let name: String
    let x, y: Double
    let lines: [String]
  }

  struct Label: Decodable, Sendable {
    let name: String
    let x, y: Double
  }

  let routes: [Route]
  let stops: [Stop]
  let labels: [Label]

  func closest(to touch: CGPoint, camera: CityCamera) -> Stop? {
    var best: Stop?
    var radius = 22.0
    for stop in stops {
      let point = camera.screen(stop.x, stop.y)
      let distance = hypot(point.x - touch.x, point.y - touch.y)
      if distance < radius {
        best = stop
        radius = distance
      }
    }
    return best
  }
}

struct CitySnapshot: Decodable, Sendable {
  struct Vehicle: Decodable, Sendable {
    let line: String
    let x, y, angle, time: Double

    func opacity(at now: Double) -> Double {
      let age = now - time
      return age >= 600 ? 0 : age >= liveSeconds ? 0.45 : 1
    }
  }

  let vehicles: [Vehicle]
}

struct CityCamera: Equatable {
  static let extent = CGSize(width: 1500, height: 1080)
  static let maximum = 8.0
  private var initial = true
  private(set) var size = CGSize.zero
  private(set) var centre = CGPoint(x: 750, y: 540)
  private(set) var scale = 1.0

  var fitScale: Double { min(size.width / Self.extent.width, size.height / Self.extent.height) }

  mutating func resize(_ newSize: CGSize) {
    guard newSize.width > 0, newSize.height > 0, size != newSize else { return }
    let wasFit = scale == fitScale
    size = newSize
    if initial {
      // Match the web framing. Portrait opens on the north-south rail spine.
      let portrait = size.height > size.width
      scale = portrait ? size.height / Self.extent.height : min(size.width / 1440, size.height / 915)
      centre = CGPoint(x: portrait ? 865 : 750, y: 587)
    } else if wasFit {
      scale = fitScale
    }
    constrain()
  }

  mutating func fit() {
    initial = false
    scale = fitScale
    constrain()
  }

  func screen(_ x: Double, _ y: Double) -> CGPoint {
    CGPoint(x: (x - centre.x) * scale + size.width / 2, y: (y - centre.y) * scale + size.height / 2)
  }

  mutating func pan(_ movement: CGPoint) {
    initial = false
    centre.x -= movement.x / scale
    centre.y -= movement.y / scale
    constrain()
  }

  mutating func zoom(_ factor: Double, at touch: CGPoint? = nil) {
    initial = false
    let old = scale
    scale = min(Self.maximum, max(fitScale, factor * scale))
    if let touch {
      centre.x += (touch.x - size.width / 2) * (1 / old - 1 / scale)
      centre.y += (touch.y - size.height / 2) * (1 / old - 1 / scale)
    }
    constrain()
  }

  private mutating func constrain() {
    scale = min(Self.maximum, max(fitScale, scale))
    let extent = Self.extent
    let dx = min(extent.width / 2, size.width / (2 * scale))
    let dy = min(extent.height / 2, size.height / (2 * scale))
    centre.x = min(extent.width - dx, max(dx, centre.x))
    centre.y = min(extent.height - dy, max(dy, centre.y))
  }

  struct Tile: Hashable {
    let level, col, row: Int
    var path: String { "sf/z\(level)/\(col)_\(row).jpg" }
    var rect: CGRect {
      let side = 512.0 / Double(1 << level)
      return CGRect(x: Double(col) * side, y: Double(row) * side, width: side, height: side)
        .intersection(CGRect(origin: .zero, size: CityCamera.extent))
    }
  }

  func tiles(pixelRatio: Double) -> Set<Tile> {
    guard size != .zero, scale * pixelRatio > 1 else { return [] } // overview.jpg is already 1:1
    let level = min(3, Int(ceil(log2(scale * pixelRatio))))
    let side = 512.0 / Double(1 << level)
    let dx = size.width / (2 * scale), dy = size.height / (2 * scale)
    let left = Int(max(0, centre.x - dx) / side), top = Int(max(0, centre.y - dy) / side)
    let right = Int(ceil(min(Self.extent.width, centre.x + dx) / side))
    let bottom = Int(ceil(min(Self.extent.height, centre.y + dy) / side))
    var tiles = Set<Tile>()
    for col in left..<right {
      for row in top..<bottom { tiles.insert(Tile(level: level, col: col, row: row)) }
    }
    return tiles
  }
}
