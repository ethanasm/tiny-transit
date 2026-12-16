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
    var major: Bool? = nil

    func labelScale(modes: [String: String]) -> Double {
      if major == true || lines.contains(where: { ["bart", "train"].contains(modes[$0]) }) { return 0 }
      if lines.contains(where: { modes[$0] == "metro" }) { return 6 }
      return 12
    }
  }

  struct Label: Decodable, Sendable {
    let name: String
    let x, y: Double
  }

  let routes: [Route]
  let stops: [Stop]
  let labels: [Label]

  func lines(at stop: Stop) -> [String] {
    Array(Set(stops.filter { $0.name == stop.name }.flatMap(\.lines))).sorted()
  }

  func closest(to touch: CGPoint, camera: CityCamera) -> Stop? {
    var best: Stop?
    var radius = 22.0
    for stop in stops where CityCamera.contains(stop.x, stop.y) {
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

struct CityBus: Decodable, Sendable {
  struct Route: Decodable, Sendable {
    let line, name: String
    let paths: [[[Double]]]
  }
  let routes: [Route]
}

struct CitySnapshot: Decodable, Sendable {
  struct Vehicle: Decodable, Sendable, Equatable {
    struct Previous: Decodable, Sendable, Equatable {
      let x, y, angle, time: Double
    }

    let id: String?
    let destination: String?
    let mode: String?
    let line: String
    let x, y, angle, time: Double
    var previous: Previous? = nil

    // Older servers lack stable ids. Keep those reports tappable, without
    // borrowing another vehicle's position for the next animation.
    var key: String { id ?? "\(line):\(x):\(y)" }
    var isBus: Bool { mode == "bus" }
    var heading: String {
      let names = ["North", "Northeast", "East", "Southeast", "South", "Southwest", "West", "Northwest"]
      let index = Int((angle.truncatingRemainder(dividingBy: 360) / 45).rounded())
      return names[(index + 8) % 8] + "bound"
    }

    func opacity(at now: Double) -> Double {
      let age = now - time
      return age >= 600 ? 0 : age >= liveSeconds ? 0.45 : 1
    }
  }

  let vehicles: [Vehicle]
}

struct CityCamera: Equatable {
  // Tile dimensions and the route projections use the original 1500 × 1080
  // artwork. Cut the camera off just south of Bayshore without scaling the art.
  static let extent = CGSize(width: 1500, height: 1080)
  static let visible = CGSize(width: extent.width, height: 1032)
  static let south = 1016.0

  // Fog starts just beyond the southern stations and covers the blank Marin
  // corner. Keep the Golden Gate and Treasure Island on the drawing.
  static let artwork = drawnArea([
    ImageRect(x0: 0, y0: 143, x1: 270, y1: south),
    ImageRect(x0: 270, y0: 116, x1: 415, y1: south),
    ImageRect(x0: 415, y0: 0, x1: visible.width, y1: south),
  ], width: visible.width, height: visible.height)

  static func contains(_ x: Double, _ y: Double) -> Bool {
    isDrawn(artwork.rects, Pt(x: x, y: y))
  }

  func vehicleAlpha(_ pose: CityPose) -> Double {
    let depth = drawnDepth(Self.artwork, Pt(x: pose.x, y: pose.y))
    return max(0, min(1, depth / min(18, 36 / scale)))
  }

  static let maximum = 64.0
  var showBusesAndBadges: Bool { scale >= 2.5 }
  var pulseOpacity: Double { showBusesAndBadges ? 0 : min(1, (2.5 - scale) / 0.3) }
  var showBusRoutes: Bool { scale >= 9 }
  private var initial = true
  private(set) var size = CGSize.zero
  private(set) var centre = CGPoint(x: visible.width / 2, y: visible.height / 2)
  private(set) var scale = 1.0

  var fitScale: Double { min(size.width / Self.visible.width, size.height / Self.visible.height) }

  mutating func resize(_ newSize: CGSize) {
    guard newSize.width > 0, newSize.height > 0, size != newSize else { return }
    let wasFit = scale == fitScale
    size = newSize
    if initial {
      // Match the web framing. Portrait opens on the north-south rail spine.
      let portrait = size.height > size.width
      scale = portrait ? size.height / Self.visible.height : min(size.width / 1440, size.height / 915)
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

  func containsOnMap(_ point: CGPoint) -> Bool {
    Self.contains(centre.x + (point.x - size.width / 2) / scale, centre.y + (point.y - size.height / 2) / scale)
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
    let extent = Self.visible
    let dx = min(extent.width / 2, size.width / (2 * scale))
    // The sixteen-unit margin below Bayshore never grows beyond sixteen
    // screen points, even at street scale.
    let bottom = Self.south + (extent.height - Self.south) / max(1, scale)
    let dy = min(bottom / 2, size.height / (2 * scale))
    centre.x = min(extent.width - dx, max(dx, centre.x))
    centre.y = min(bottom - dy, max(dy, centre.y))
    let p = nearestDrawn(Self.artwork.rects, Pt(x: centre.x, y: centre.y))
    centre = CGPoint(x: p.x, y: p.y)
  }

  struct Tile: Hashable, Sendable {
    let level, col, row: Int
    var detail: Bool { level > 3 }
    var name: String { "\(col)_\(row)" }
    var path: String { "sf/z\(level)/\(name).\(detail ? "webp" : "jpg")" }

    static func side(_ level: Int) -> Double {
      (level > 3 ? 1024.0 : 512.0) / Double(1 << level)
    }

    var rect: CGRect {
      let side = Self.side(level)
      return CGRect(x: Double(col) * side, y: Double(row) * side, width: side, height: side)
        .intersection(CGRect(origin: .zero, size: CityCamera.extent))
    }
  }

  func tiles(pixelRatio: Double, detail: CityDetail? = nil, viewportHeight: Double? = nil) -> Set<Tile> {
    guard size != .zero, scale * pixelRatio > 1 else { return [] } // overview.jpg is already 1:1
    // Choose the closest resolution in ratio terms, as on the web. Going
    // straight to the next tier doubles the width and height on a small pinch.
    let level = min(6, Int(log2(scale * pixelRatio).rounded()))
    guard level > 0 else { return [] }
    let height = max(size.height, viewportHeight ?? size.height)
    // Draw the bundled layer under every detail tile, even when offline or outside coverage.
    var result = visibleTiles(at: min(3, level), height: height)
    if level > 3, let detail {
      for tile in visibleTiles(at: level, height: height) {
        if let best = detail.available(tile) { result.insert(best) }
      }
    }
    return result
  }

  private func visibleTiles(at level: Int, height: Double) -> Set<Tile> {
    let side = Tile.side(level)
    let dx = size.width / (2 * scale), dy = size.height / (2 * scale)
    let left = Int(max(0, centre.x - dx) / side), top = Int(max(0, centre.y - dy) / side)
    let right = Int(ceil(min(Self.visible.width, centre.x + dx) / side))
    let bottom = Int(ceil(min(Self.visible.height, centre.y + (height - size.height / 2) / scale) / side))
    var tiles = Set<Tile>()
    for col in left..<right {
      for row in top..<bottom { tiles.insert(Tile(level: level, col: col, row: row)) }
    }
    return tiles
  }
}

/// Each sparse level has only the tile names that are actually published.
/// Fall back to the parent in gaps, avoiding a network request for a missing child.
struct CityDetail: Decodable, Sendable {
  struct Level: Decodable, Sendable {
    let z: Int
    let tiles: Set<String>
  }
  let levels: [Level]

  func available(_ key: CityCamera.Tile) -> CityCamera.Tile? {
    var tile = key
    while tile.detail {
      if levels.first(where: { $0.z == tile.level })?.tiles.contains(tile.name) == true { return tile }
      tile = CityCamera.Tile(level: tile.level - 1, col: tile.col / 2, row: tile.row / 2)
    }
    return nil
  }
}
