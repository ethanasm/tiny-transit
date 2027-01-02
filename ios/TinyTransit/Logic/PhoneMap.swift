// What the phone's home draws on the map: the whole network, or the open stop's lines over a quiet one.
import CoreGraphics
import Foundation

struct PhoneMap: Equatable {
  /// A line that the open stop's sheet lists, one way or both.
  struct Route: Equatable {
    struct End: Equatable {
      let name: String
      let at: CityPlanner.Point
    }
    let line, mode, color: String
    /// The ways it is drawn, each in the order that vehicles go.
    let paths: [[CGPoint]]
    let stops: [CGPoint]
    let ends: [End]
  }
  struct Journey: Equatable {
    /// Where to board, change and get off. Those on the way matter less.
    struct Place: Equatable {
      let name: String
      let at: CGPoint
      let way: Bool
    }
    struct Badge: Equatable {
      let text, color, textColor: String
      let at: CGPoint
    }
    var walks: [[CGPoint]] = []
    var places: [Place] = []
    var badges: [Badge] = []
    /// The vehicle that the rider is on or waits for.
    var vehicle: String?
  }
  struct Pin: Equatable {
    let at: CityPlanner.Point
    let symbol, label: String
  }

  /// Nothing is picked out at home.
  var routes: [Route] = []
  var pin: Pin?
  /// One way: the routes have arrows on them, and the pin opens both.
  var oneWay = false
  /// An open vehicle leaves the other lines on the map.
  var whole = false
  /// Where the rider is, and the stop that their dot opens.
  var here: CityPlanner.Point?
  var nearest: String?
  /// Larger marks and more names, on an iPad.
  var large = false
  /// A trip under way, with its rides as the routes.
  var trip: Journey?
  /// What lies over the map, that its marks keep clear of.
  var covered: [CGRect] = []
}

/// What was pressed on that map.
enum PhoneTap: Equatable, Sendable {
  case here, pin, vehicle(String)
}

/// An arrival's direction has inbound first, but on BART, Caltrain and the T. The routes' is the feed's.
func routeDirection(line: String, mode: String, arrival direction: Int) -> Int {
  mode == "bart" || mode == "train" || line == "T" ? direction : 1 - direction
}

/// The open stop's lines, with both ways of each that has two rows.
func phoneRoutes(_ rows: [PhoneRow], rail: CityRail, bus: CityBus, color: (String) -> String) -> [PhoneMap.Route] {
  var order: [String] = []
  var byLine: [String: [PhoneRow]] = [:]
  for row in rows {
    if byLine[row.key.line] == nil { order.append(row.key.line) }
    byLine[row.key.line, default: []].append(row)
  }
  func points(_ path: [[Double]]) -> [CGPoint] { path.compactMap { $0.count == 2 ? CGPoint(x: $0[0], y: $0[1]) : nil } }
  return order.compactMap { line in
    guard let rows = byLine[line], let mode = rows.first?.mode else { return nil }
    let ways = Set(rows.map { routeDirection(line: line, mode: mode, arrival: $0.key.direction) })
    var paths: [[CGPoint]] = [], stops: [CGPoint] = [], ends: [PhoneMap.Route.End] = []
    func end(_ calls: [(name: String, at: CGPoint)], _ way: Int) {
      // A way with several signs has no one end.
      let signs = Set(rows.filter { routeDirection(line: line, mode: mode, arrival: $0.key.direction) == way }.map(\.key.sign))
      guard signs.count == 1, let sign = signs.first, let last = calls.last else { return }
      let folded = foldName(sign)
      let at = calls.last { let name = foldName($0.name); return name.hasPrefix(folded) || folded.hasPrefix(name) } ?? last
      ends.append(.init(name: sign, at: .init(x: at.at.x, y: at.at.y)))
    }
    if mode == "bus" {
      guard let route = bus.routes.first(where: { $0.line == line }) else { return nil }
      for way in ways.sorted() {
        let own = route.paths.indices.filter { route.directions?.indices.contains($0) == true && route.directions?[$0] == way }
        paths += own.map { points(route.paths[$0]) }
        let calls = route.stops?.filter { $0.direction == way && $0.variant != true }.map { (name: $0.name, at: CGPoint(x: $0.x, y: $0.y)) } ?? []
        stops += calls.map(\.at)
        end(calls, way)
      }
      if paths.isEmpty { paths = route.paths.map(points) }
    } else {
      let own = rail.routes.filter { $0.line == line }
      let known = rail.stops.filter { $0.lines.contains(line) }
      for way in ways.sorted() {
        guard let path = rail.mainPath(line, way: way) else { continue }
        paths.append(path)
        func along(_ p: CGPoint) -> Int { path.indices.min { hypot(path[$0].x - p.x, path[$0].y - p.y) < hypot(path[$1].x - p.x, path[$1].y - p.y) } ?? 0 }
        let calls = known.map { (name: $0.name, at: CGPoint(x: $0.x, y: $0.y)) }.map { (call: $0, i: along($0.at)) }
          .filter { hypot(path[$0.i].x - $0.call.at.x, path[$0.i].y - $0.call.at.y) < 24 }.sorted { $0.i < $1.i }.map(\.call)
        stops += calls.map(\.at)
        end(calls, way)
      }
      if paths.isEmpty { paths = own.flatMap(\.paths).map(points) }
    }
    return paths.isEmpty ? nil : PhoneMap.Route(line: line, mode: mode, color: color(line), paths: paths, stops: stops, ends: ends)
  }
}

/// The whole trip on the map. `now` is the ride that the rider is on or waits for.
func phoneJourney(_ trip: CityPlanner.Trip, now: CityPlanner.Leg?, rail: CityRail, badge: (CityPlanner.Leg) -> CityBadge) -> (routes: [PhoneMap.Route], journey: PhoneMap.Journey) {
  /// Map units from a line within which a station is on it.
  let onLine = 6.0
  var journey = PhoneMap.Journey(vehicle: now.flatMap { $0.vehicleId.isEmpty ? nil : $0.vehicleId }), routes: [PhoneMap.Route] = []
  func far(_ a: CGPoint, _ b: CGPoint) -> Double { hypot(a.x - b.x, a.y - b.y) }
  func path(_ leg: CityPlanner.Leg) -> [CGPoint] { leg.path.map { CGPoint(x: $0.x, y: $0.y) } }
  func add(_ name: String, _ at: CGPoint, way: Bool = false) {
    if !journey.places.contains(where: { foldName($0.name) == foldName(name) || far($0.at, at) < onLine }) { journey.places.append(.init(name: name, at: at, way: way)) }
  }
  let rides = trip.rides.filter { $0.path.count > 1 }
  for ride in rides {
    let own = path(ride)
    add(ride.from, own[0])
    add(ride.to, own[own.count - 1])
  }
  if let last = trip.legs.last, last.walking, let end = path(last).last { add(last.to, end) }
  for ride in rides {
    let own = path(ride), ends = [own[0], own[own.count - 1]], style = badge(ride)
    let stops = rail.stops.filter { stop in
      let at = CGPoint(x: stop.x, y: stop.y)
      return stop.lines.contains(ride.line) && own.contains { far($0, at) < onLine } && ends.allSatisfy { far($0, at) >= onLine }
    }
    for stop in stops { add(stop.name, CGPoint(x: stop.x, y: stop.y), way: true) }
    routes.append(.init(line: ride.line, mode: ride.mode, color: style.color, paths: [own], stops: stops.map { CGPoint(x: $0.x, y: $0.y) }, ends: []))
    if let at = middle(of: own) { journey.badges.append(.init(text: style.text, color: style.color, textColor: style.textColor, at: at)) }
  }
  journey.walks = trip.legs.filter { $0.walking && $0.path.count > 1 }.map(path)
  return (routes, journey)
}

/// Halfway along a line.
func middle(of path: [CGPoint]) -> CGPoint? {
  let steps = zip(path, path.dropFirst()).map { (a: $0, b: $1, length: hypot($1.x - $0.x, $1.y - $0.y)) }
  var left = steps.reduce(0) { $0 + $1.length } / 2
  for step in steps {
    if step.length > 0, left <= step.length {
      let t = left / step.length
      return CGPoint(x: step.a.x + (step.b.x - step.a.x) * t, y: step.a.y + (step.b.y - step.a.y) * t)
    }
    left -= step.length
  }
  return path.first
}

/// Where things go on the map, so that nothing covers anything else. On screen, in points.
enum PhoneMarks {
  /// One vehicle of each line, for VoiceOver over the whole city. It stays the same one for as long as it can, and the
  /// most different lines come first.
  static func pick(_ vehicles: [(id: String, line: String, at: CGPoint)], order: [String], keeping held: Set<String>,
                   avoiding taken: [CGPoint], in area: CGRect, apart: Double = 38) -> [String] {
    var placed = taken, out: [String] = []
    for line in order {
      let own = vehicles.filter { $0.line == line && area.contains($0.at) }
      func room(_ p: CGPoint) -> Double { placed.map { hypot($0.x - p.x, $0.y - p.y) }.min() ?? .infinity }
      let best = own.first { held.contains($0.id) && room($0.at) >= apart - 8 }
        ?? own.filter { room($0.at) >= apart }.max { (room($0.at), $1.id) < (room($1.at), $0.id) }
      guard let best else { continue }
      placed.append(best.at)
      out.append(best.id)
    }
    return out
  }

  /// The first lines to get a place. The others follow by name.
  static let order = ["N", "F", "Yellow", "Caltrain", "T", "L", "M", "J", "K"]

  /// Stops of a route far enough apart to tell them from each other.
  static func spaced(_ points: [CGPoint], apart: Double) -> [CGPoint] {
    var out: [CGPoint] = []
    for p in points where !out.contains(where: { hypot($0.x - p.x, $0.y - p.y) < apart }) { out.append(p) }
    return out
  }

  /// Places for arrows along a route, with the angle of each in radians.
  static func arrows(_ path: [CGPoint], every gap: Double, avoiding taken: [CGPoint]) -> [(at: CGPoint, angle: Double)] {
    var out: [(CGPoint, Double)] = [], left = gap / 2
    for (a, b) in zip(path, path.dropFirst()) {
      let length = hypot(b.x - a.x, b.y - a.y)
      guard length > 0 else { continue }
      var at = left
      while at <= length {
        let p = CGPoint(x: a.x + (b.x - a.x) * at / length, y: a.y + (b.y - a.y) * at / length)
        // Close to something else it goes a little further along.
        if taken.contains(where: { hypot($0.x - p.x, $0.y - p.y) < 20 }) { at += 4; continue }
        out.append((p, atan2(b.y - a.y, b.x - a.x)))
        at += gap
      }
      left = at - length
    }
    return out
  }

  /// The first of several places for a box that is inside the area and clear of everything else.
  static func place(_ size: CGSize, around p: CGPoint, offsets: [CGPoint], avoiding taken: [CGRect], in area: CGRect) -> CGRect? {
    guard size.width <= area.width else { return nil }
    return offsets.lazy.map { offset in
      let x = min(area.maxX - size.width, max(area.minX, p.x + offset.x - size.width / 2))
      return CGRect(x: x, y: p.y + offset.y - size.height / 2, width: size.width, height: size.height)
    }.first { box in area.contains(box) && !taken.contains { $0.intersects(box) } }
  }

  /// Where the names of a trip's stops go, each next to its own. The last is where the trip ends, which comes first and has
  /// a name whatever is in the way, but for the map's buttons: without one the trip looks as if it ends at the stop before.
  static func tripNames(_ stops: [(at: CGPoint, size: CGSize)], unit: Double = 1, avoiding taken: [CGRect], buttons: [CGRect], in area: CGRect) -> [CGRect?] {
    var out = [CGRect?](repeating: nil, count: stops.count), taken = taken
    for i in stops.indices.reversed().prefix(1) + stops.indices.dropLast() where area.contains(stops[i].at) {
      let (at, size) = stops[i], aside = size.width / 2 + 4 * unit, beside = size.width / 2 + 14 * unit
      let offsets = [(0, -27), (0, 27), (-20, -27), (20, -27), (-aside, -24), (aside, -24), (-beside, 0), (beside, 0), (-aside, 24), (aside, 24)].map { CGPoint(x: $0.0, y: $0.1 * unit) }
      let spot = place(size, around: at, offsets: offsets, avoiding: taken, in: area)
        ?? (i == stops.count - 1 ? place(size, around: at, offsets: offsets, avoiding: buttons, in: area) : nil)
      guard let spot else { continue }
      out[i] = spot
      taken.append(spot)
    }
    return out
  }
}
