import CoreGraphics
import Foundation

/// Solar altitude at San Francisco from the UTC instant. Like web/src/map/lighting.ts,
/// this follows Pacific sunrise and sunset across DST and in any device time zone.
enum Lighting: String {
  case auto, day, night

  func isNight(at date: Date) -> Bool {
    guard self == .auto else { return self == .night }
    let rad = Double.pi / 180
    let days = date.timeIntervalSince1970 / 86400 - 10957.5  // since J2000 noon
    let anomaly = rad * (357.529 + 0.98560028 * days)
    let longitude = rad * (280.459 + 0.98564736 * days + 1.915 * sin(anomaly) + 0.02 * sin(2 * anomaly))
    let tilt = rad * (23.439 - 0.00000036 * days)
    let declination = asin(sin(tilt) * sin(longitude))
    let ascension = atan2(cos(tilt) * sin(longitude), cos(longitude))
    let hour = rad * (280.4606 + 360.98564737 * days - 122.4194) - ascension
    let lat = rad * 37.7749
    let altitude = sin(lat) * sin(declination) + cos(lat) * cos(declination) * cos(hour)
    return altitude < sin(-0.833 * rad)  // upper limb at the horizon, including refraction
  }
}

/// Optional lidar/windows.json. The same full-size image coordinates at every zoom.
/// The drop from left to right shears the pane along a facade. Tone 4 is a clock.
struct WindowIndex: Sendable {
  struct File: Decodable {
    let width, height: Double
    let panes: [[Int]]
  }
  struct Pane: Sendable {
    let x, y, width, height, drop: Double
    let tone: Int
  }

  private var cells: [SIMD2<Int>: [Pane]] = [:]
  private static let cell = 512

  init(_ file: File?, manifest: MapManifest) {
    guard let file, file.width == manifest.width, file.height == manifest.height else { return }
    for p in file.panes where p.count == 6 {
      guard p[0] >= 0, Double(p[0]) < file.width, p[1] >= 0, Double(p[1]) < file.height,
        (1...40).contains(p[2]), (1...40).contains(p[3]), (-p[2]...p[2]).contains(p[4]), (0...4).contains(p[5])
      else { continue }
      let key = SIMD2(p[0] / Self.cell, p[1] / Self.cell)
      cells[key, default: []].append(Pane(x: Double(p[0]), y: Double(p[1]), width: Double(p[2]), height: Double(p[3]), drop: Double(p[4]), tone: p[5]))
    }
  }

  /// Pad by the largest glow so panes continue over tile joins.
  func forEach(near tile: TileRef, draw: (Pane) -> Void) {
    let r = CGRect(x: tile.x, y: tile.y, width: tile.size, height: tile.size).insetBy(dx: -80, dy: -80)
    for row in Int(r.minY) / Self.cell...Int(r.maxY) / Self.cell {
      for col in Int(r.minX) / Self.cell...Int(r.maxX) / Self.cell {
        for pane in cells[SIMD2(col, row)] ?? [] where r.contains(CGPoint(x: pane.x, y: pane.y)) { draw(pane) }
      }
    }
  }
}
