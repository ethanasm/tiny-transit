import Foundation

/// All SF uses its own north-up drawing plane. These coordinates are independent of
/// the oblique Market Street camera, trip geometry and station identifiers.
struct CityRail: Decodable, Sendable {
  struct Route: Decodable, Sendable {
    let line, mode, color: String
    let paths: [[[Double]]]
    var directions: [Int]? = nil
  }

  struct Stop: Decodable, Sendable, Equatable {
    let name: String
    let x, y: Double
    let lines: [String]
    var major: Bool? = nil
    /// BART's code for it.
    var bart: String? = nil
    /// For a line whose trains stop here only one way, which.
    var oneWay: [String: Int]? = nil
    /// For a line that passes here, the ways in which only a few trains stop.
    var rarely: [String: [Int]]? = nil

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

  /// The stop that a row of the nearby list is about. A bus stop elsewhere can share a station's name.
  func stop(for place: CityPlanner.Place, corners: [Stop]) -> Stop? {
    ((stop(for: place).map { [$0] } ?? []) + corners.filter { $0.name == place.name })
      .min { hypot($0.x - place.x, $0.y - place.y) < hypot($1.x - place.x, $1.y - place.y) }
  }

  /// The platform of a station found by the search, as the map draws it.
  func stop(for place: CityPlanner.Place) -> Stop? {
    aligningStops().stops.filter { $0.name == place.name }
      .min { hypot($0.x - place.x, $0.y - place.y) < hypot($1.x - place.x, $1.y - place.y) }
  }

  // BART shares a single alignment, including the bay crossing. Some
  // services terminate at Daly City, so prefer a through service. Also
  // draw Caltrain once to avoid doubling the sleepers out of phase.
  func displayPaths(for mode: String) -> [[[Double]]] {
    let paths = routes.filter { $0.mode == mode }.flatMap(\.paths)
    guard let first = paths.first else { return [] }
    if mode == "bart" {
      return [paths.first { $0.first?.last == CityCamera.extent.height } ?? first]
    }
    return mode == "train" ? [first] : paths
  }

  /// A platform location can be a sidewalk or a station entrance. At
  /// maximum zoom even a one-unit error puts its dot 64 points away.
  /// Snap only the display copy, once, to the serving track.
  func aligningStops() -> CityRail {
    let bart = CityMotion.lines(displayPaths(for: "bart"))
    let train = CityMotion.lines(displayPaths(for: "train"))
    var tracks: [String: [Line]] = [:]
    for route in routes {
      switch route.mode {
      case "bart": tracks[route.line] = bart
      case "train": tracks[route.line] = train
      default: tracks[route.line, default: []] += CityMotion.lines(route.paths)
      }
    }
    let aligned = stops.map { stop in
      let point = EN(e: stop.x, n: -stop.y)
      var nearest: OnLine?
      for line in stop.lines {
        for track in tracks[line] ?? [] {
          if let match = nearestOnLine(track, point), match.dist <= 2, match.dist < (nearest?.dist ?? .infinity) {
            nearest = match
          }
        }
      }
      guard let nearest else { return stop }
      return Stop(name: stop.name, x: nearest.e, y: -nearest.n, lines: stop.lines, major: stop.major, bart: stop.bart)
    }
    return CityRail(routes: routes, stops: aligned, labels: labels)
  }

  static func isStreetRail(_ mode: String) -> Bool { mode == "f" || mode == "cable" }

  static func serviceName(_ mode: String) -> String {
    ["metro": "Muni Metro", "bart": "BART", "train": "Caltrain", "cable": "Cable car", "f": "Streetcar", "bus": "Muni bus"][mode] ?? mode
  }

  func lines(at stop: Stop) -> [String] {
    Array(Set(stops.filter { $0.name == stop.name }.flatMap(\.lines))).sorted()
  }

  func isBusStop(_ stop: Stop) -> Bool { !routes.contains { stop.lines.contains($0.line) } }

  func services(at stop: Stop, hidden: HiddenAgencies) -> [Route] {
    guard !isBusStop(stop) else { return [] }
    let lines = lines(at: stop)
    return routes.filter { lines.contains($0.line) && !hidden.hidesRailMode($0.mode) }
  }

  func closest(to touch: CGPoint, camera: CityCamera, corners: [Stop] = [], project: ((Stop) -> CGPoint?)? = nil) -> Stop? {
    var best: Stop?
    var radius = 22.0
    let position = project ?? { camera.screen($0.x, $0.y) }
    for stop in stops + corners where CityCamera.contains(stop.x, stop.y) {
      guard let point = position(stop) else { continue }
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
  struct Stop: Decodable, Sendable {
    let name: String
    let x, y: Double
    let direction: Int
    var variant: Bool? = nil
  }

  struct Route: Decodable, Sendable {
    let line, name: String
    let paths: [[[Double]]]
    var directions: [Int]? = nil
    var stops: [Stop]? = nil
    /// Its scheduled daytime speed, in map units a minute.
    var pace: Double? = nil
  }
  let routes: [Route]

  /// Every Muni bus stop, once for all its lines. One that shares its corner with a rail stop of the
  /// same name is on that stop's board.
  func corners(beside rail: CityRail) -> [CityRail.Stop] {
    struct Pole: Hashable { let name: String; let x, y: Double }
    var order: [Pole] = []
    var lines: [Pole: [String]] = [:]
    for route in routes where !route.line.contains(":") {
      for stop in route.stops ?? [] where stop.variant != true {
        let pole = Pole(name: stop.name, x: stop.x, y: stop.y)
        if lines[pole] == nil { order.append(pole) }
        if lines[pole]?.contains(route.line) != true { lines[pole, default: []].append(route.line) }
      }
    }
    let platforms = Dictionary(grouping: rail.stops, by: \.name)
    return order.compactMap { pole in
      if platforms[pole.name]?.contains(where: { hypot($0.x - pole.x, $0.y - pole.y) <= 8 }) == true { return nil }
      return CityRail.Stop(name: pole.name, x: pole.x, y: pole.y, lines: lines[pole] ?? [])
    }
  }
}

enum CaltrainService: String, Sendable {
  case local = "Local"
  case limited = "Limited"
  case express = "Express"

  var name: String { "Caltrain " + rawValue }
  var symbol: String {
    switch self {
    case .local: "•"
    case .limited: "›"
    case .express: "»"
    }
  }
}

struct CitySnapshot: Decodable, Sendable {
  /// A BART train with times to list that can't be drawn yet: still outside the city, or due later.
  struct Upcoming: Decodable, Sendable, Equatable {
    let id, line: String
    let direction: Int
    var destination: String? = nil
    let time: Double
    let stops: [String: Double]

    /// For the planner, which goes by its times alone: the corner of the map is far from every track.
    var vehicle: Vehicle {
      Vehicle(id: id, destination: destination, mode: nil, line: line, x: 0, y: 0, angle: 0, time: time,
              direction: direction, stops: stops)
    }
  }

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
    var service: String? = nil
    var direction: Int? = nil
    /// It reported no heading, so `angle` is only the way its trip goes.
    var idle: Bool? = nil
    /// Predicted arrival in Unix seconds at each stop ahead, by the stop's name. Trains only.
    var stops: [String: Double]? = nil
    /// When a Caltrain waiting at 4th & King is due at each stop, by its timetable. Unix seconds.
    var timetable: [String: Double]? = nil
    /// The trip this vehicle makes after the current one.
    var next: NextTrip? = nil
    /// A Muni bus's predictions at the stops ahead, packed for the planner. See shared/src/city-bus-times.ts.
    var due: [Double?]? = nil
    /// Those of the trip it makes next.
    var later: LaterTrip? = nil

    struct LaterTrip: Decodable, Sendable, Equatable {
      let direction: Int
      var destination: String? = nil
      let due: [Double?]
    }

    struct NextTrip: Decodable, Sendable, Equatable {
      let line: String
      let direction: Int
      var destination: String? = nil
      let stops: [String: Double]
    }

    // Accept older reports and unfamiliar service types without dropping the feed.
    var caltrainService: CaltrainService? {
      guard line == "Caltrain", let service else { return nil }
      return CaltrainService(rawValue: service)
    }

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
      return age >= 600 ? 0 : age >= liveSeconds(line) ? 0.45 : 1
    }
  }

  let vehicles: [Vehicle]
  /// Empty from a server that doesn't send them.
  let upcoming: [Upcoming]
  /// Which agencies' feeds are behind, or nil from a server that doesn't say.
  let stale: Snapshot.Stale?
  /// Muni's buses that won't run, for the timetable. Nil when there are none.
  let cancelled: Cancelled?
  /// Unix seconds. Only the free map's data has it.
  let generatedAt: Double?

  struct Cancelled: Codable, Sendable, Equatable {
    struct Trip: Codable, Sendable, Equatable {
      let line: String
      let direction: Int
      let start, end: Double
    }
    let expires: Double
    let trips: [Trip]
  }

  private enum CodingKeys: String, CodingKey { case vehicles, upcoming, stale, cancelled, generatedAt }

  init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    vehicles = try c.decode(Readable<Vehicle>.self, forKey: .vehicles).elements
    upcoming = (try? c.decode(Readable<Upcoming>.self, forKey: .upcoming).elements) ?? []
    stale = try? c.decode(Snapshot.Stale.self, forKey: .stale)
    cancelled = try? c.decode(Cancelled.self, forKey: .cancelled)
    generatedAt = try? c.decode(Double.self, forKey: .generatedAt)
  }
}

/// The part of the map that a list leaves open, and how wide the art is drawn to fill it with the whole city.
struct CityCover: Equatable, Sendable {
  let area: CGRect
  /// How much of the art's width the window shows, and what is in the middle of it.
  let span, middle: Double
  /// The whole window, with the page beside the map.
  let window: CGSize
  /// The art is taller than the area, which it only has to fill. It can go up until its bottom edge is at the area's.
  var slides = false
  /// Where the map ends while the sheet under the area is pulled down. Nothing else changes with it, so that the map stays where it is.
  var lowered: Double?
  /// The map comes just close enough then to fill that room. Not one that is fitted to a trip, whose ends that would cut off.
  var fills = false

  var raised: CityCover {
    var next = self
    (next.lowered, next.fills) = (nil, false)
    return next
  }

  /// The same map with the sheet pulled down or not.
  func isSame(as other: CityCover) -> Bool {
    var next = self
    (next.lowered, next.fills) = (other.lowered, other.fills)
    return next == other
  }
}

struct CityCamera: Equatable {
  // Tile dimensions and the route projections use the original 1500 × 1080
  // artwork. Cut the camera off just south of Bayshore without scaling the art.
  static let extent = CGSize(width: 1500, height: 1080)
  static let visible = CGSize(width: extent.width, height: 1032)
  static let south = 1016.0

  // The headlands and the bay share one northern edge. Fog still starts
  // just beyond the southern stations, inside the camera's bottom margin.
  static let artwork = drawnArea(nil, width: visible.width, height: south)

  static func contains(_ x: Double, _ y: Double) -> Bool {
    isDrawn(artwork.rects, Pt(x: x, y: y))
  }

  func vehicleAlpha(_ pose: CityPose) -> Double {
    let depth = drawnDepth(Self.artwork, Pt(x: pose.x, y: pose.y))
    return max(0, min(1, depth / min(18, 36 / scale)))
  }

  static let maximum = 64.0
  /// Match the web framing. Portrait opens on the north-south rail spine.
  private var openingScale: Double {
    // The same on every map in one window, so that vehicles come in at the same scale.
    let size = cover?.window ?? size
    return size.height > size.width ? size.height / Self.visible.height : min(size.width / 1440, size.height / 915)
  }
  /// Streetcars and cable cars come in one zoom step from the opening view, and never after buses.
  var showStreetRail: Bool { scale >= min(2.5, openingScale * 1.25) }
  var showBuses: Bool { scale >= 2.5 }
  /// How near the map goes to the rider: their street, with the buses.
  static let nearby = 3.0
  var pulseOpacity: Double { max(0, min(1, (6 - scale) / 0.3)) }
  var showBusRoutes: Bool { scale >= 9 }
  private var initial = true
  private var focusArea: CGRect?
  /// Where pulling the sheet down found the map, and where it left it.
  private struct Lowering: Equatable { let before, after: CGPoint; let scaleBefore, scale: Double }
  private var lowering: Lowering?
  private(set) var size = CGSize.zero
  private(set) var centre = CGPoint(x: visible.width / 2, y: visible.height / 2)
  private(set) var scale = 1.0

  /// The phone's home: the part of the window that its list leaves to the map. The art covers the window from side to
  /// side and its top edge stays at or above this one's, so the map has no edges to show. Nil for every other map.
  private(set) var cover: CityCover?
  /// As far out as the map goes.
  var least: Double {
    guard let cover else { return fitScale }
    return max(cover.slides ? 0 : 0.284, size.width / cover.span)
  }
  /// The whole city is in view, or nearly, where there is only room for a few names and vehicles.
  var isOverview: Bool { cover != nil && scale < least * 1.6 }
  /// All of it is in view, rather than a small screen's first look at downtown.
  var isWhole: Bool { scale <= least * 1.02 }
  /// The city's names fade out before that ends, and the stations fade in after it.
  var overviewNames: Double { max(0, min(1, (1.6 - scale / least) / 0.25)) }
  var stationNames: Double { cover == nil ? 1 : max(0, min(1, (scale / least - 1.6) / 0.25)) }

  /// Show the whole city over the phone's list, or let the map go back to how the others work.
  mutating func cover(_ next: CityCover?) {
    lowering = nil
    guard let next else {
      cover = nil
      return constrain()
    }
    (cover, focusArea, initial) = (next, nil, false)
    scale = least
    centre = CGPoint(x: next.middle, y: (size.height / 2 - next.area.minY) / scale)
    constrain()
  }

  /// In the same window, with as much of it left to the map.
  func hasRoom(of other: CityCamera) -> Bool { size == other.size && cover == other.cover }

  /// The list takes another part of the window. The map stays where it was, or the whole city stays whole.
  mutating func keepCover(_ next: CityCover) {
    guard cover != next else { return }
    if let cover, cover.isSame(as: next) {
      let untouched = isLowered, first = cover.lowered == nil
      if untouched, let back = lowering { (centre, scale) = (back.before, back.scaleBefore) }
      let (before, scaleBefore) = (centre, scale)
      self.cover = next
      lowering = nil
      // Once the rider has moved it, another height of the strip changes nothing.
      let low = next.lowered != nil && (first || untouched)
      if low { fill() }
      constrain()
      if low { lowering = Lowering(before: before, after: centre, scaleBefore: scaleBefore, scale: scale) }
      return
    }
    if cover == nil || scale <= least * 1.001 { return cover(next) }
    cover = next
    constrain()
  }

  /// The map is as the sheet left it on its way down.
  private var isLowered: Bool { lowering.map { $0.after == centre && $0.scale == scale } ?? false }

  /// As it is once the sheet comes up again. What the list is about goes by this, as the rider hasn't moved the map.
  var raised: CityCamera {
    guard isLowered, let cover else { return self }
    var next = self
    next.keepCover(cover.raised)
    return next
  }

  /// Bring a place that is out of `area` into it. The sheet's way back up still leads to where the map was.
  mutating func keepInView(_ point: CityPlanner.Point, in area: CGRect) {
    guard !area.contains(screen(point.x, point.y)) else { return }
    let back = isLowered ? lowering : nil
    focus([point], in: area, maxScale: scale)
    lowering = back.map { Lowering(before: $0.before, after: centre, scaleBefore: $0.scaleBefore, scale: scale) }
  }

  /// Over a lowered sheet, art that would end above it comes closer, around the middle of the map.
  private mutating func fill() {
    guard let cover, cover.fills, let low = cover.lowered else { return }
    let needed = (low - cover.area.minY) / Self.extent.height
    if scale < needed { zoom(needed / scale, at: CGPoint(x: size.width / 2, y: cover.area.midY)) }
  }

  var fitScale: Double { min(size.width / Self.visible.width, size.height / Self.visible.height) }

  mutating func resize(_ newSize: CGSize) {
    guard newSize.width > 0, newSize.height > 0, size != newSize else { return }
    let wasFit = scale == fitScale, wasWhole = cover != nil && scale <= least * 1.001
    focusArea = nil
    size = newSize
    if initial {
      scale = openingScale
      centre = CGPoint(x: size.height > size.width ? 865 : 750, y: 587)
    } else if wasWhole {
      scale = least
    } else if wasFit, cover == nil {
      scale = fitScale
    }
    constrain()
  }

  /// Centre a station or fit a trip between the planner and the top bar. Let
  /// map margins extend behind the sheet at the southern terminals.
  mutating func focus(_ points: [CityPlanner.Point], in area: CGRect, maxScale: Double) {
    guard !points.isEmpty, area.width > 0, area.height > 0 else { return }
    let box = points.reduce(CGRect.null) {
      $0.union(CGRect(x: $1.x, y: $1.y, width: 0, height: 0))
    }
    initial = false
    focusArea = area
    let width = max(1, area.width - 68), height = max(1, area.height - 68)
    scale = min(Self.maximum, maxScale, width / max(1, box.width), height / max(1, box.height))
    scale = max(scale, least)
    centre = CGPoint(x: box.midX + (size.width / 2 - area.midX) / scale,
                     y: box.midY + (size.height / 2 - area.midY) / scale)
    constrain()
  }

  /// Until the rider or a place moves the map, show downtown and the Mission in the part that the sheet leaves open.
  mutating func open(in area: CGRect) {
    guard initial else { return }
    showDowntown(in: area)
  }

  /// The phone's home as it opens: around the rider, or where the other home opens until they are found.
  mutating func open(_ next: CityCover, at rider: CityPlanner.Point?, in area: CGRect) {
    cover(next.raised)
    if let rider { focus([rider], in: area, maxScale: Self.nearby) } else { showDowntown(in: area) }
    keepCover(next)
  }

  private mutating func showDowntown(in area: CGRect) {
    guard size != .zero, area.width > 0, area.height > 0 else { return }
    focusArea = area
    scale = max(fitScale, min(openingScale, area.height / 560, area.width / 420))
    centre = CGPoint(x: 880 + (size.width / 2 - area.midX) / scale, y: 520 + (size.height / 2 - area.midY) / scale)
    constrain()
  }

  /// Let every part of the city come to the middle of `area`, the map left open by a list, without moving to it.
  mutating func keepOpen(_ area: CGRect) {
    guard area.width > 0, area.height > 0 else { return }
    focusArea = area
    constrain()
  }

  mutating func fit() {
    if let cover { return self.cover(cover) }
    focusArea = nil
    initial = false
    scale = fitScale
    constrain()
  }

  func screen(_ x: Double, _ y: Double) -> CGPoint {
    CGPoint(x: (x - centre.x) * scale + size.width / 2, y: (y - centre.y) * scale + size.height / 2)
  }

  func world(_ point: CGPoint) -> CityPlanner.Point {
    CityPlanner.Point(x: centre.x + (point.x - size.width / 2) / scale, y: centre.y + (point.y - size.height / 2) / scale)
  }

  static func trackUnit(_ scale: Double) -> Double {
    min(1.4, max(0.62, sqrt(scale)))
  }

  static func marketTaper(_ x: Double, _ y: Double, mode: String) -> Double {
    let lateral = abs(y - (495 - 0.74 * (x - 861)))
    let start = mode == "bart" ? (x - 852) / 13 : (x - 735) / 15
    return max(0, min(1, start, (1055 - x) / 12, (15 - lateral) / 8))
  }

  // Separate the three alignments that share Market at overview scale.
  // Taper at the junctions, then return to true geography at street scale.
  // The same projection keeps taps, platform dots and vehicles on the rails.
  func trackPosition(_ x: Double, _ y: Double, mode: String) -> CGPoint {
    guard scale < 7, mode == "bart" || mode == "f" else { return CGPoint(x: x, y: y) }
    let taper = Self.marketTaper(x, y, mode: mode)
    let separation = (mode == "bart" ? 6.5 : -5.5) * Self.trackUnit(scale)
    let distance = separation * taper * min(1, (7 - scale) / 4) / scale
    return CGPoint(x: x + distance * 0.595, y: y + distance * 0.804)
  }

  func trackPoint(_ x: Double, _ y: Double, mode: String) -> CGPoint {
    let p = trackPosition(x, y, mode: mode)
    return screen(p.x, p.y)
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
    scale = min(Self.maximum, max(least, factor * scale))
    if let touch {
      centre.x += (touch.x - size.width / 2) * (1 / old - 1 / scale)
      centre.y += (touch.y - size.height / 2) * (1 / old - 1 / scale)
    }
    constrain()
  }

  private mutating func constrain() {
    scale = min(Self.maximum, max(least, scale))
    let extent = Self.visible
    let dx = min(extent.width / 2, size.width / (2 * scale))
    // The sixteen-unit margin below Bayshore never grows beyond sixteen
    // screen points, even at street scale.
    let bottom = Self.south + (extent.height - Self.south) / max(1, scale)
    let dy = min(bottom / 2, size.height / (2 * scale))
    if let cover {
      // The art's left and top edges on the screen.
      let left = min(0, max(size.width - Self.extent.width * scale, size.width / 2 - centre.x * scale))
      let whole = cover.area.minY + Self.extent.height * least
      // Little by little as it zooms out, so that the map doesn't jump where it ends.
      var end = whole - max(0, whole - cover.area.maxY) * (cover.slides ? 1 : min(1, (scale / least - 1) / 0.4))
      // Down to a lowered sheet, likewise, once the art is tall enough for that.
      if let low = cover.lowered, low > end, cover.fills {
        // Art that is shorter, as the rider has zoomed out again, starts at the top.
        end = max(end, min(low, cover.area.minY + Self.extent.height * scale))
      } else if let low = cover.lowered, low > end {
        let room = low - cover.area.minY
        end += (low - end) * min(1, max(0, (Self.extent.height * scale / room - 1) / 0.25))
      }
      let top = min(cover.area.minY, max(end - Self.extent.height * scale, size.height / 2 - centre.y * scale))
      centre = CGPoint(x: (size.width / 2 - left) / scale, y: (size.height / 2 - top) / scale)
      return
    }
    if let area = focusArea {
      let x = (size.width / 2 - area.midX) / scale, y = (size.height / 2 - area.midY) / scale
      centre.x = x + min(extent.width, max(0, centre.x - x))
      centre.y = y + min(bottom, max(0, centre.y - y))
      return
    }
    centre.x = min(extent.width - dx, max(dx, centre.x))
    centre.y = min(bottom - dy, max(dy, centre.y))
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
