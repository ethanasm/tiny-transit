// Port of TunnelBand in web/src/vehicles/layer.ts: the see-through band along the street that holds
// the underground tracks, BART nearest the centreline and Metro outside it.
import CoreGraphics
import Foundation

/// A station is one lighter stretch across the band, this long along the street.
private let stationMetres = 100.0
/// Half the distance between the two rails of one track.
private let gaugeHalf = 0.72

struct TunnelPaths {
  var body = CGMutablePath()
  var rails = CGMutablePath()
  var edges = CGMutablePath()
  var divider = CGMutablePath()
  var platforms = CGMutablePath()
  /// Width of the band body, in image px.
  var bodyWidth: Double

  /// Paths in world-node coordinates: image px with y flipped (SpriteKit's y runs up).
  init(geometry geo: MapGeometry) {
    let m = geo.manifest
    bodyWidth = 6 * m.pxPerMetre
    for (i, shape) in geo.staticData.shapes.enumerated() where shape.level != .street {
      let line = geo.lines[i]
      let sign = shape.direction == .outbound ? 1.0 : -1.0  // offsets are to the left facing outbound
      let near = shape.level == .bart ? 0.0 : 6.0
      Self.add(body, offsetLine(line, sign * (near + 3)), m)
      for lane in [tunnelLane(shape.level, .inbound), tunnelLane(shape.level, .outbound)] {
        for r in [-gaugeHalf, gaugeHalf] { Self.add(rails, offsetLine(line, sign * (lane + r)), m) }
      }
      Self.add(edges, offsetLine(line, sign * near), m)
      Self.add(edges, offsetLine(line, sign * (near + 6)), m)
      if shape.level == .metro { Self.add(divider, offsetLine(line, sign * 6), m) }
    }
    for place in geo.staticData.places { addPlatforms(place, geo) }
  }

  static func world(_ m: MapManifest, _ p: EN) -> CGPoint {
    let q = enToPx(m, p)
    return CGPoint(x: q.x, y: -q.y)
  }

  private static func add(_ path: CGMutablePath, _ pts: [EN], _ m: MapManifest) {
    for (i, p) in pts.enumerated() {
      if i == 0 { path.move(to: world(m, p)) } else { path.addLine(to: world(m, p)) }
    }
  }

  private mutating func addPlatforms(_ place: Place, _ geo: MapGeometry) {
    guard place.station else { return }
    let levels = [Level.bart, .metro].filter { l in place.stops.contains { $0.level == l } }
    guard let first = levels.first, let stop = place.stops.first(where: { $0.level == first }) else { return }
    // Measure along whichever underground shape passes nearest the station.
    guard let i = geo.staticData.shapes.firstIndex(where: { $0.level == first && $0.direction == .outbound }) else { return }
    let line = geo.lines[i]
    guard let on = nearestOnLine(line, geo.toEN(stop)), on.dist <= 150 else { return }
    let inner = levels.contains(.bart) ? 0.0 : 6.0
    let outer = levels.contains(.metro) ? 12.0 : 6.0
    addStrip(line, on.s - stationMetres / 2, on.s + stationMetres / 2, inner + 0.3, outer - 0.3, geo.manifest)
  }

  private mutating func addStrip(_ line: Line, _ s0: Double, _ s1: Double, _ off0: Double, _ off1: Double, _ m: MapManifest) {
    var inner: [EN] = []
    var outer: [EN] = []
    var s = s0
    while s <= s1 + 0.01 {
      let (p, t) = pointAt(line, s)
      let l = leftOf(t)
      inner.append(EN(e: p.e + l.e * off0, n: p.n + l.n * off0))
      outer.append(EN(e: p.e + l.e * off1, n: p.n + l.n * off1))
      s += max(2, (s1 - s0) / 40)
    }
    let ring = inner + outer.reversed()
    for (i, p) in ring.enumerated() {
      if i == 0 { platforms.move(to: Self.world(m, p)) } else { platforms.addLine(to: Self.world(m, p)) }
    }
    platforms.closeSubpath()
  }
}
