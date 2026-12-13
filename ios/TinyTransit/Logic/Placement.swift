// Port of the placement half of web/src/vehicles/place.ts: snap a vehicle to its line's shape and
// put underground trains in their tunnel lane. The tracks half is in Tracks.swift.
import Foundation

enum VehicleView: String, Codable, Sendable, Hashable {
  case front
  case tail
  case sideLeft = "side-left"
  case sideRight = "side-right"
}

struct Placement: Sendable, Hashable {
  /// Full-resolution image px.
  var x: Double
  var y: Double
  /// Direction of travel on screen, degrees clockwise from up.
  var screenAngle: Double
  var view: VehicleView
  var level: Level
  /// Metres left of the street centreline, facing outbound. 0 for street vehicles, which keep their GPS lane.
  var lane: Double

  var point: Pt { Pt(x: x, y: y) }
}

/// A vehicle farther than this from every shape of its line is drawn from its raw position and bearing.
let snapMetres = 40.0

/// Tunnel lanes, metres left of the street centreline when facing outbound.
func tunnelLane(_ level: Level, _ direction: Direction) -> Double {
  switch (level, direction) {
  case (.metro, .inbound): 10.5
  case (.metro, .outbound): 7.5
  case (.bart, .inbound): 4.5
  case (.bart, .outbound): 1.5
  case (.street, _): 0
  }
}

struct ShapeMatch: Sendable, Hashable {
  var shape: Shape
  /// The shape's place in staticData.shapes.
  var index: Int
  var line: Line
  var on: OnLine
}

/// One corridor drawn on one map: every shape as a line in ground metres, built once.
final class MapGeometry: Sendable {
  let manifest: MapManifest
  let staticData: StaticData
  /// Parallel to staticData.shapes.
  let lines: [Line]
  private let stops: [String: Stop]

  init(manifest: MapManifest, staticData: StaticData) {
    self.manifest = manifest
    self.staticData = staticData
    lines = staticData.shapes.map { shape in Line(shape.points.map { toMetres(manifest.origin, $0) }) }
    stops = Dictionary(staticData.places.flatMap { $0.stops.map { ($0.id, $0) } }, uniquingKeysWith: { a, _ in a })
  }

  func toEN(_ p: some Located) -> EN { toMetres(manifest.origin, p) }

  func stop(_ id: String) -> Stop? { stops[id] }

  func line(of shape: Shape) -> Line? {
    staticData.shapes.firstIndex(of: shape).map { lines[$0] }
  }

  /// The outbound shape of a level passing nearest a point, within 150 m: a station's platforms and
  /// label go by it (nearestOutbound in web/src/vehicles/layer.ts). Nearest, not first, so a station
  /// of another tunnel a block off Market (Union Square) goes on its own line.
  func nearestOutbound(_ level: Level, _ p: EN) -> (shape: Shape, line: Line, on: OnLine)? {
    var best: (shape: Shape, line: Line, on: OnLine)?
    for (i, shape) in staticData.shapes.enumerated() where shape.level == level && shape.direction == .outbound {
      guard let on = nearestOnLine(lines[i], p) else { continue }
      if best == nil || on.dist < best!.on.dist { best = (shape, lines[i], on) }
    }
    guard let best, best.on.dist <= 150 else { return nil }
    return best
  }

  /// The shape this vehicle is running on: the nearest of its line's shapes within snapMetres,
  /// preferring its reported direction, then the one whose travel matches its bearing.
  func matchShape(_ v: Vehicle) -> ShapeMatch? {
    let p = toEN(v)
    var best: (match: ShapeMatch, score: Double)?
    for (i, shape) in staticData.shapes.enumerated() {
      if shape.line != v.line || shape.agency != v.agency { continue }
      guard let on = nearestOnLine(lines[i], p), on.dist <= snapMetres else { continue }
      var score = on.dist
      if let d = v.direction, shape.direction != d { score += 1000 }
      if let bearing = v.bearing {
        let b = bearingVector(bearing)
        score += (1 - (b.e * on.t.e + b.n * on.t.n)) * 10  // up to 20 m penalty for running the wrong way
      }
      if best == nil || score < best!.score { best = (ShapeMatch(shape: shape, index: i, line: lines[i], on: on), score) }
    }
    return best?.match
  }

  /// Screen angle (clockwise from up) of a ground direction.
  func screenAngle(of t: EN) -> Double {
    let g = manifest.georef
    let dx = g[0] * t.e + g[1] * t.n
    let dy = g[3] * t.e + g[4] * t.n
    let a = (atan2(dx, -dy) * 180) / Double.pi
    return (a + 360).truncatingRemainder(dividingBy: 360)
  }

  func placeVehicle(_ v: Vehicle) -> Placement? {
    let match = matchShape(v)
    var ground = toEN(v)
    let dir: EN
    var level = Level.street
    var lane = 0.0
    if let match {
      level = match.shape.level
      dir = match.on.t
      if level != .street {
        lane = tunnelLane(level, match.shape.direction)
        // Left of outbound: for an inbound shape that is the right of its own direction of travel.
        let l = leftOf(match.on.t)
        let k = match.shape.direction == .outbound ? lane : -lane
        ground = EN(e: match.on.e + l.e * k, n: match.on.n + l.n * k)
      }
    } else {
      dir = bearingVector(v.bearing ?? 0)
    }
    let px = enToPx(manifest, ground)
    guard px.x >= 0 && px.x <= manifest.width && px.y >= 0 && px.y <= manifest.height else { return nil }
    let angle = screenAngle(of: dir)
    return Placement(x: px.x, y: px.y, screenAngle: angle, view: viewFor(angle), level: level, lane: lane)
  }
}

func bearingVector(_ deg: Double) -> EN {
  let r = (deg * Double.pi) / 180
  return EN(e: sin(r), n: cos(r))
}

func viewFor(_ screenAngle: Double) -> VehicleView {
  if screenAngle >= 135 && screenAngle < 225 { return .front }  // coming down the screen, toward the camera
  if screenAngle >= 315 || screenAngle < 45 { return .tail }
  return screenAngle < 135 ? .sideRight : .sideLeft
}
