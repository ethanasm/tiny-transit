// What the free map says: the lines at a stop and where vehicles are, never when they come. The web page's is web/src/home/explore.ts.
import Foundation

enum FreeMap {
  /// The agencies' names for the lines that have one.
  static let names = [
    "F": "F Market & Wharves", "J": "J Church", "K": "K Ingleside", "L": "L Taraval", "M": "M Ocean View", "N": "N Judah", "T": "T Third Street",
    "CA": "California Cable Car", "PH": "Powell–Hyde Cable Car", "PM": "Powell–Mason Cable Car",
    "Yellow": "Yellow Line", "Blue": "Blue Line", "Green": "Green Line", "Red": "Red Line", "Caltrain": "Caltrain",
  ]
  /// BART's signs that say a train goes south.
  private static let south: Set = ["Daly City", "SFO Airport", "SFO", "Millbrae"]

  static func lineName(_ line: String, bus: CityBus) -> String {
    if let name = names[line] { return name }
    guard let name = bus.routes.first(where: { $0.line == line })?.name, name != line else { return line }
    return "\(line) \(name)"
  }

  /// "Streetcar", "BART · Estimated". BART reports no positions, so its trains are placed from its predictions.
  static func modeName(_ line: String, service: CaltrainService? = nil, rail: CityRail) -> String {
    guard let mode = rail.routes.first(where: { $0.line == line })?.mode else {
      return line.hasPrefix("GG:") ? "Golden Gate Transit" : line.hasPrefix("SM:") ? "SamTrans" : "Muni"
    }
    return [CityRail.serviceName(mode), mode == "bart" ? "Estimated" : mode == "train" ? service?.rawValue : nil].compactMap { $0 }.joined(separator: " · ")
  }

  static func ago(_ age: Double) -> String { age < 60 ? "\(Int(max(0, age)))s ago" : "\(Int(age / 60)) min ago" }

  static func isRecent(_ vehicle: CitySnapshot.Vehicle?, now: Double) -> Bool { vehicle?.opacity(at: now) == 1 }

  // MARK: - A stop's lines

  /// Night buses, and buses in place of trains. They are only worth a row while one is out.
  private static func standsIn(_ line: String) -> Bool { line.hasSuffix("OWL") || line.hasSuffix("BUS") || line == "KLM" }

  /// Every line each way from a stop, in the order that the times are listed in.
  static func rows(_ calls: [CityPlanner.Calling], vehicles: [CitySnapshot.Vehicle]) -> [PhoneRow] {
    calls.filter { call in !standsIn(call.line) || vehicles.contains { $0.line == call.line } }.map { call in
      PhoneRow(key: .init(line: call.line, sign: sign(call, vehicles), direction: call.direction), mode: call.mode, times: [])
    }.sorted { a, b in
      let (a, b) = (a.key, b.key)
      if a.line != b.line { return a.line.localizedStandardCompare(b.line) == .orderedAscending }
      return a.direction > b.direction
    }
  }

  /// The sign that most of a bus line's vehicles have that way. A train's may be for a short trip, and where it goes is known.
  private static func sign(_ call: CityPlanner.Calling, _ vehicles: [CitySnapshot.Vehicle]) -> String {
    guard call.mode == "bus" else { return shortSign(call.destination) }
    let way = routeDirection(line: call.line, mode: call.mode, arrival: call.direction)
    var signs: [String: Int] = [:]
    for vehicle in vehicles where vehicle.line == call.line && vehicle.direction == way {
      if let sign = vehicle.destination, !sign.isEmpty { signs[sign, default: 0] += 1 }
    }
    let most = signs.min { ($1.value, $0.key) < ($0.value, $1.key) }?.key
    return shortSign(most ?? call.destination).replacingOccurrences(of: "`", with: "'")
  }

  /// The lines of a station that a rider looks for together.
  struct Group: Identifiable, Equatable, Sendable {
    let mode, title, sub: String
    let rows: [PhoneRow]
    var id: String { mode }
    /// The one line that it is all about.
    var line: String? {
      guard let line = rows.first?.key.line, mode != "bus", rows.allSatisfy({ $0.key.line == line }) else { return nil }
      return line
    }
  }

  static func groups(_ rows: [PhoneRow]) -> [Group] {
    let kinds = [("f", names["F"]!), ("metro", "Muni Metro"), ("bart", "BART"), ("train", "Caltrain"), ("cable", "Cable cars"), ("bus", "Muni buses")]
    return kinds.compactMap { mode, title in
      let own = rows.filter { $0.mode == mode }, lines = unique(own.map(\.key.line))
      guard !own.isEmpty else { return nil }
      return Group(mode: mode, title: title, sub: (lines.count > 1 ? lines : unique(own.map(\.key.sign))).joined(separator: " · "), rows: own)
    }
  }

  static func isStation(_ groups: [Group]) -> Bool { groups.count > 1 && groups.contains { ["metro", "bart", "train"].contains($0.mode) } }

  private static func agency(_ line: String) -> String {
    switch TransitFeed(line: line) {
    case .muni: "Muni"
    case .bart: "BART"
    case .caltrain: "Caltrain"
    case .regional(let letters): letters == "GG" ? "Golden Gate Transit" : "SamTrans"
    }
  }

  /// "Muni · 7 Haight-Noriega" for a stop with one line, or its agencies.
  static func stopNote(_ rows: [PhoneRow], bus: CityBus) -> String {
    let lines = unique(rows.map(\.key.line)), agencies = unique(lines.map(agency)).joined(separator: " · ")
    guard lines.count == 1, let only = lines.first, only != "Caltrain" else { return agencies }
    return "\(agencies) · \(lineName(only, bus: bus))"
  }

  /// "7 · Ocean Beach / Transit Center", "F · Muni Metro · BART".
  static func linesNote(_ rows: [PhoneRow]) -> String {
    let lines = unique(rows.map(\.key.line)), groups = groups(rows)
    if isStation(groups) { return groups.map { $0.mode == "f" ? "F" : $0.title }.joined(separator: " · ") }
    if let only = lines.first, lines.count == 1 { return "\(only) · \(unique(rows.map(\.key.sign)).joined(separator: " / "))" }
    return lines.prefix(7).joined(separator: " · ") + (lines.count > 7 ? "…" : "")
  }

  private static func unique(_ words: [String]) -> [String] {
    var seen = Set<String>()
    return words.filter { seen.insert($0).inserted }
  }

  // MARK: - Vehicles

  static func nearest(_ line: String, to point: CityPlanner.Point, in vehicles: [CitySnapshot.Vehicle], now: Double) -> CitySnapshot.Vehicle? {
    func far(_ v: CitySnapshot.Vehicle) -> Double { hypot(v.x - point.x, v.y - point.y) }
    return vehicles.filter { $0.line == line && isRecent($0, now: now) }.min { far($0) < far($1) }
  }

  /// Whether a vehicle goes the way of a stop's row. True for one that doesn't say.
  static func goes(_ vehicle: CitySnapshot.Vehicle, as row: PhoneRow) -> Bool {
    guard vehicle.line == row.key.line else { return false }
    let way = routeDirection(line: row.key.line, mode: row.mode, arrival: row.key.direction)
    if row.mode == "bart" { return (south.contains(shortSign(vehicle.destination ?? "")) ? 1 : 0) == way }
    return vehicle.direction.map { $0 == way } ?? true
  }

  /// Which way a vehicle goes over the next few blocks.
  static func way(of vehicle: CitySnapshot.Vehicle, rail: CityRail, bus: CityBus) -> PhoneWay {
    let at = CityRail.Stop(name: "", x: vehicle.x, y: vehicle.y, lines: [vehicle.line])
    var angle: Double?
    if let direction = vehicle.direction {
      if let mode = rail.routes.first(where: { $0.line == vehicle.line })?.mode {
        angle = rail.heading(vehicle.line, mode: mode, direction: routeDirection(line: vehicle.line, mode: mode, arrival: direction), at: at)
      } else {
        angle = bus.heading(vehicle.line, direction: 1 - direction, at: at)
      }
    }
    return PhoneWay(angle: angle ?? vehicle.angle)
  }
}

extension PhoneRow.Key {
  /// Without the sign, which can change with the buses that are out.
  var way: String { "\(line):\(direction)" }
}

extension CityRail.Stop {
  var key: String { "\(name) \(Int(x)) \(Int(y))" }
  var point: CityPlanner.Point { .init(x: x, y: y) }
}

/// Where someone without a subscription is between the map's pages, and what going back restores.
struct FreeFlow: Equatable, Sendable {
  enum Why: Equatable, Sendable { case off, outside, unknown }
  enum Page: Equatable, Sendable {
    case explore
    /// A station's kinds of service, or every line of a smaller stop.
    case stop(CityRail.Stop)
    /// One kind of service at a station, by its mode.
    case group(CityRail.Stop, String)
    case way(CityRail.Stop, String)
    /// Nil until one of the line reports.
    case vehicle(line: String, id: String?)
    case search
    case nowhere(Why)
    /// Choosing a point on the map.
    case manual

    var id: String {
      switch self {
      case .explore: "explore"
      case .stop(let stop): stop.key
      case .group(let stop, let of), .way(let stop, let of): "\(stop.key) \(of)"
      case .vehicle(let line, _): "vehicle \(line)"
      case .search: "search"
      case .nowhere: "nowhere"
      case .manual: "manual"
      }
    }
  }
  private struct Step: Equatable, Sendable {
    let page: Page
    let camera: CityCamera
    let origin: String
  }

  private(set) var page = Page.explore
  private var steps: [Step] = []
  /// What to focus on the page that the rider has just come back to.
  private(set) var returned: String?

  var isHome: Bool { page == .explore }
  /// The first page's map, or nil on it.
  var homeCamera: CityCamera? { steps.first?.camera }
  /// Whether going back shows the first page.
  var closes: Bool { steps.count < 2 }
  var stop: CityRail.Stop? {
    switch page {
    case .stop(let stop), .group(let stop, _), .way(let stop, _): stop
    default: nil
    }
  }
  var vehicle: String? {
    if case .vehicle(_, let id) = page { return id }
    return nil
  }

  mutating func open(_ next: Page, from origin: String, camera: CityCamera) {
    guard next != page else { return }
    returned = nil
    steps.append(Step(page: page, camera: camera, origin: origin))
    page = next
  }

  /// Another page in place of the open one.
  mutating func swap(_ next: Page) {
    guard !isHome, next != page else { return }
    page = next
  }

  /// The camera to restore, or nil on the first page.
  mutating func back() -> CityCamera? {
    guard let step = steps.popLast() else { return nil }
    (page, returned) = (step.page, step.origin)
    return step.camera
  }

  /// From one way to both, which may be what it was opened from.
  mutating func both(camera: CityCamera) {
    guard case .way(let stop, _) = page else { return }
    if let last = steps.last?.page, last == .stop(stop) || { if case .group(stop, _) = last { true } else { false } }() {
      _ = back()
    } else {
      page = .stop(stop)
    }
  }

  /// All the way to the first page.
  mutating func close() -> CityCamera? {
    guard let first = steps.first else { return nil }
    steps = [first]
    return back()
  }

  /// Away for so long that the rider is somewhere else: the first page comes back as it is when the app opens.
  mutating func forget(home camera: CityCamera) {
    guard let first = steps.first else { return }
    steps[0] = Step(page: first.page, camera: camera, origin: first.origin)
  }
}

extension FreeFlow {
  /// What was open when a subscription ended, over the first page with its own map.
  init(keeping stop: CityRail.Stop?, vehicle: CitySnapshot.Vehicle?, home: CityCamera) {
    self.init()
    if let stop { open(.stop(stop), from: "map", camera: home) } else if let vehicle { open(.vehicle(line: vehicle.line, id: vehicle.key), from: "map", camera: home) }
  }
}
