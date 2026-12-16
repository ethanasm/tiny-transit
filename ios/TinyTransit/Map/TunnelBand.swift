// Port of TunnelBand in web/src/vehicles/layer.ts: the see-through band along the street that holds
// the underground tracks, BART nearest the centreline and Metro outside it.
import CoreGraphics
import Foundation

/// A station is one lighter stretch across the band, this long along the street.
private let stationMetres = 100.0
/// Half the distance between the two rails of one track.
private let gaugeHalf = 0.72

struct TunnelPaths {
  /// The N runs alone at the waterfront. Cancel the Metro band's lateral
  /// offset at the street join, easing back into the shared tunnel layout
  /// underground. Shift the source for both the track and the band so the
  /// train, its rails and the portal all follow the same curve.
  static func alignWaterfront(_ geo: MapGeometry) -> MapGeometry {
    let mouth = LatLon(lat: 37.792059, lon: -122.390761)
    let middle = (tunnelLane(.metro, .outbound) + tunnelLane(.metro, .inbound)) / 2
    var data = geo.staticData
    var changed = false
    for (i, shape) in geo.staticData.shapes.enumerated()
    where shape.agency == .muni && shape.line == "N" && shape.level == .metro {
      let outbound = shape.direction == .outbound
      guard let end = outbound ? shape.points.first : shape.points.last, metresBetween(end, mouth) < 5 else { continue }
      let line = geo.lines[i]
      let shifted = offsetLine(line, outbound ? -middle : middle)
      for j in line.pts.indices {
        let distance = outbound ? line.cum[j] : line.length - line.cum[j]
        guard distance < 120 else { continue }
        let t = distance / 120
        let weight = 1 - t * t * (3 - 2 * t)
        let p = line.pts[j]
        let at = fromMetres(geo.manifest.origin, p.e + (shifted[j].e - p.e) * weight, p.n + (shifted[j].n - p.n) * weight)
        data.shapes[i].points[j] = ShapePoint(lat: at.lat, lon: at.lon)
      }
      changed = true
    }
    return changed ? MapGeometry(manifest: geo.manifest, staticData: data) : geo
  }

  var body = CGMutablePath()
  var rails = CGMutablePath()
  var edges = CGMutablePath()
  var divider = CGMutablePath()
  var platforms = CGMutablePath()
  /// Width of the band body, in image px.
  var bodyWidth: Double
  /// Half the band's outline: half the body and 2 px, so its edge lines are inside.
  var outlineHalf: Double { bodyWidth / 2 + 2 }
  /// The squares of the map the band passes through, to find the tiles under it (TunnelVeil).
  var cells = BandCells()
  /// Each body's middle line in image px, for the fade along BART's run to the bay.
  var bodies: [TunnelFade.Body] = []

  /// Paths in world-node coordinates: image px with y flipped (SpriteKit's y runs up).
  init(geometry geo: MapGeometry) {
    let m = geo.manifest
    bodyWidth = 6 * m.pxPerMetre
    for (i, shape) in geo.staticData.shapes.enumerated() where shape.level != .street {
      let line = geo.lines[i]
      let sign = shape.direction == .outbound ? 1.0 : -1.0  // offsets are to the left facing outbound
      let near = shape.level == .bart ? 0.0 : 6.0
      let mid = offsetLine(line, sign * (near + 3))
      Self.add(body, mid, m)
      bodies.append(TunnelFade.Body(level: shape.level, pts: mid.map { enToPx(m, $0) }))
      cells.add(mid.map { enToPx(m, $0) }, pad: outlineHalf)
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
    guard place.station, !MarketStation.ids.contains(place.id) else { return }
    let levels = [Level.bart, .metro].filter { l in place.stops.contains { $0.level == l } }
    guard let first = levels.first, let stop = place.stops.first(where: { $0.level == first }) else { return }
    // Measure along whichever underground shape passes nearest the station.
    guard let near = geo.nearestOutbound(first, geo.toEN(stop)) else { return }
    let (line, on) = (near.line, near.on)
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

/// The squares of the map, `side` image px each, that a band passes through.
struct BandCells {
  static let side = 256.0
  private var keys = Set<Int>()

  /// Marks the squares within `pad` image px of a line through these points.
  mutating func add(_ pts: [Pt], pad: Double) {
    guard var last = pts.first else { return }
    mark(last, pad)
    for p in pts.dropFirst() {
      // Points along the line no more than a quarter square apart, so none is skipped.
      let n = Int((hypot(p.x - last.x, p.y - last.y) / (Self.side / 4)).rounded(.up))
      for k in 1...max(1, n) {
        let u = Double(k) / Double(max(1, n))
        mark(Pt(x: last.x + (p.x - last.x) * u, y: last.y + (p.y - last.y) * u), pad)
      }
      last = p
    }
  }

  /// Whether the band passes through any square this rectangle of image px touches.
  func touches(x: Double, y: Double, width: Double, height: Double) -> Bool {
    for j in Self.index(y)...Self.index(y + height) {
      for i in Self.index(x)...Self.index(x + width) where keys.contains(Self.key(i, j)) { return true }
    }
    return false
  }

  private mutating func mark(_ p: Pt, _ pad: Double) {
    for j in Self.index(p.y - pad)...Self.index(p.y + pad) {
      for i in Self.index(p.x - pad)...Self.index(p.x + pad) { keys.insert(Self.key(i, j)) }
    }
  }

  private static func index(_ v: Double) -> Int { Int((v / side).rounded(.down)) }
  private static func key(_ i: Int, _ j: Int) -> Int { i &* 1_000_003 &+ j }
}
