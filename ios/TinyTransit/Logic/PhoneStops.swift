// What the phone's home, a stop and one way from it say about departures. Live times, estimates and the timetable stay apart.
import Foundation

enum TransitFeed: Hashable, Sendable {
  case muni, bart, caltrain

  init(line: String) { self = line == "Caltrain" ? .caltrain : BadgeShape.bartLabels[line] != nil ? .bart : .muni }
}

/// Which agencies' times are recent enough to show as minutes.
struct PhoneFresh: Sendable, Equatable {
  /// A feed that stopped answering this many seconds ago says nothing about now.
  static let patience = 60.0

  let now: Double
  /// When each agency last reported anything, in Unix seconds.
  private(set) var reported: [TransitFeed: Double] = [:]
  private(set) var behind: Set<TransitFeed> = []
  /// When the server last answered.
  let answered: Double?

  init(_ vehicles: [CitySnapshot.Vehicle], now: Double, answered: Double?, stale: Snapshot.Stale?) {
    self.now = now
    self.answered = answered
    for vehicle in vehicles {
      let feed = TransitFeed(line: vehicle.line)
      reported[feed] = max(reported[feed] ?? 0, vehicle.time)
    }
    if stale?.muni == true { behind.insert(.muni) }
    if stale?.bart == true { behind.insert(.bart) }
  }

  func isFresh(_ line: String) -> Bool {
    let feed = TransitFeed(line: line)
    guard let answered, now - answered < Self.patience, !behind.contains(feed), let time = reported[feed] else { return false }
    return now - time < liveSeconds(line)
  }

  /// What the line under a title says about the times in `rows`.
  enum Status: Equatable, Sendable {
    case live(age: Double), estimated(age: Double)
    /// Nothing is predicted, as of the last answer.
    case quiet(checked: Double)
    case old(last: Double?)
  }

  func status(_ rows: [PhoneRow]) -> Status {
    let lines = Set(rows.map(\.key.line))
    let fresh = lines.filter(isFresh)
    if !lines.isEmpty, fresh.isEmpty { return .old(last: lines.compactMap { reported[TransitFeed(line: $0)] }.max()) }
    guard let answered, now - answered < Self.patience else { return .old(last: reported.values.max()) }
    // The oldest of the agencies that the times are from, so that none is older than it says.
    func age(_ tone: DepartureTone) -> Double? {
      let feeds = Set(rows.filter { $0.times.contains { $0.tone == tone } }.map { TransitFeed(line: $0.key.line) })
      return feeds.compactMap { reported[$0] }.min().map { max(0, now - $0) }
    }
    if let live = age(.live) { return .live(age: live) }
    if let estimated = age(.estimated) { return .estimated(age: estimated) }
    return .quiet(checked: max(0, now - answered))
  }
}

extension CityPlanner.Arrival {
  /// BART's times and those worked out from where a vehicle is are estimates, never live.
  var tone: DepartureTone { scheduled == true ? .scheduled : live ? .live : .estimated }
}

/// One line one way from a stop, with its next departures.
struct PhoneRow: Sendable, Identifiable, Equatable {
  struct Key: Hashable, Sendable {
    let line, sign: String
    let direction: Int
  }

  let key: Key
  let mode: String
  /// Soonest first. Empty when there is nothing recent to say.
  let times: [CityPlanner.Arrival]
  var id: Key { key }

  /// The large time on a row: minutes, or the clock for a timetable's.
  struct Time: Equatable, Sendable {
    let number, unit: String
    let clock: Bool

    init(_ a: CityPlanner.Arrival) {
      clock = a.tone == .scheduled
      if clock {
        let parts = clockAndHalf(a.at).split(separator: " ")
        (number, unit) = (String(parts[0]), String(parts[1]))
      } else if a.minutes == 0 {
        (number, unit) = ("Now", "")
      } else {
        (number, unit) = ((a.tone == .estimated ? "~" : "") + "\(a.minutes)", "min")
      }
    }

    var text: String { unit.isEmpty ? number : number + " " + unit }
  }

  var first: Time? { times.first.map(Time.init) }

  /// Under the destination: the one after, or what kind of time the first is.
  var note: String {
    guard let first = times.first else { return "No prediction" }
    let next = times.dropFirst().first
    let later = next.map { $0.tone == .scheduled ? clockTime($0.at) + " scheduled" : "then " + Time($0).text.lowercased() }
    switch first.tone {
    case .scheduled: return "Scheduled"
    case .estimated: return ["Estimated", later].compactMap { $0 }.joined(separator: " · ")
    case .live: return later.map { $0.prefix(1).uppercased() + $0.dropFirst() } ?? ""
    }
  }

  var spokenTimes: String {
    guard !times.isEmpty else { return "no prediction" }
    return times.prefix(2).map(Self.spoken).joined(separator: ", then ")
  }

  static func spoken(_ a: CityPlanner.Arrival) -> String {
    if a.tone == .scheduled { return "scheduled at \(clockAndHalf(a.at))" }
    if a.minutes == 0 { return "now" }
    return "\(a.tone == .estimated ? "about " : "")\(a.minutes) \(a.minutes == 1 ? "minute" : "minutes")"
  }

  /// A time in one direction's list. The trip it is for, or its place in the timetable.
  struct Listed: Identifiable, Equatable, Sendable {
    let arrival: CityPlanner.Arrival
    var id: String { arrival.id.isEmpty ? "at \(arrival.at)" : arrival.id + "\(arrival.tone)" }
    var clock: String { clockAndHalf(arrival.at) }
    var right: String { arrival.tone == .scheduled ? "Scheduled" : Time(arrival).text }
  }
  var listed: [Listed] { times.map(Listed.init) }

  /// The vehicle behind the large time, for the map.
  var vehicle: String? { times.first.flatMap { $0.id.isEmpty ? nil : $0.id } }
}

/// "9:48 AM", in San Francisco.
func clockAndHalf(_ t: Double) -> String {
  let day = t + Double(TimeZone(identifier: "America/Los_Angeles")?.secondsFromGMT(for: Date(timeIntervalSince1970: t)) ?? 0)
  let hour = Int((day / 3600).rounded(.down)) % 24
  return clockTime(t) + (hour < 12 ? " AM" : " PM")
}

/**
 Every line each way, in an order that the times don't change. Minutes that are no longer recent are left out, and the
 timetable's buses come after the rest. `elsewhere` has the lines that another stop in the list shows, which get no row here
 for the timetable alone.
 */
func phoneRows(_ arrivals: [CityPlanner.Arrival], planned: [CityPlanner.Arrival], fresh: PhoneFresh,
               elsewhere: Set<String> = [], limit: Int = 4) -> [PhoneRow] {
  typealias Key = PhoneRow.Key
  func key(_ a: CityPlanner.Arrival) -> Key { Key(line: a.line, sign: shortSign(a.destination), direction: a.direction) }
  var modes: [Key: String] = [:]
  var times: [Key: [CityPlanner.Arrival]] = [:]
  for a in arrivals {
    modes[key(a)] = a.mode
    times[key(a), default: []] += a.scheduled == true || fresh.isFresh(a.line) ? [a] : []
  }
  for a in planned where modes[key(a)] != nil || !elsewhere.contains(wayID(a)) {
    modes[key(a)] = a.mode
    times[key(a), default: []].append(a)
  }
  return modes.map { key, mode in
    PhoneRow(key: key, mode: mode, times: Array((times[key] ?? []).stableSorted { $0.at < $1.at }.prefix(limit)))
  }.sorted { a, b in
    let (a, b) = (a.key, b.key)
    if a.line != b.line { return a.line.localizedStandardCompare(b.line) == .orderedAscending }
    if a.direction != b.direction { return a.direction > b.direction }
    return a.sign < b.sign
  }
}

func wayID(_ a: CityPlanner.Arrival) -> String { "\(a.line):\(a.direction)" }

/// A stop in the home's list.
struct PhoneStop: Sendable, Identifiable, Equatable {
  let stop: CityPlanner.NearbyStop
  let rows: [PhoneRow]
  var id: String { stop.id }
}

/// `planned` has a list for each stop, in the same order.
func phoneStops(_ stops: [CityPlanner.NearbyStop], planned: [[CityPlanner.Arrival]], fresh: PhoneFresh) -> [PhoneStop] {
  var shown = Set(stops.flatMap { $0.lines.flatMap(\.times) }.map(wayID))
  return stops.enumerated().map { i, stop in
    let here = planned.indices.contains(i) ? planned[i] : []
    let rows = phoneRows(stop.lines.flatMap(\.times), planned: here, fresh: fresh, elsewhere: shown, limit: 2)
    shown.formUnion(here.map(wayID))
    return PhoneStop(stop: stop, rows: rows)
  }
}

/// The way a line leaves a stop, to the nearest of four.
enum PhoneWay: String, Sendable {
  case north, east, south, west

  init(angle: Double) {
    let turn = (angle.truncatingRemainder(dividingBy: 360) + 360).truncatingRemainder(dividingBy: 360)
    self = [.north, .east, .south, .west][Int((turn / 90).rounded()) % 4]
  }

  var title: String { rawValue.capitalized + "bound" }
  var symbol: String {
    switch self {
    case .north: "arrow.up"
    case .east: "arrow.right"
    case .south: "arrow.down"
    case .west: "arrow.left"
    }
  }
}

extension CityBus {
  /// Degrees clockwise from up that a line goes on from a stop. `direction` is an arrival's, which has inbound first.
  func heading(_ line: String, direction: Int, at stop: CityRail.Stop) -> Double? {
    let calls = routes.first { $0.line == line }?.stops?.filter { $0.direction == 1 - direction && $0.variant != true } ?? []
    guard calls.count > 1, let i = calls.indices.min(by: { stop.distance(to: calls[$0]) < stop.distance(to: calls[$1]) }) else { return nil }
    let (a, b) = i + 1 < calls.count ? (calls[i], calls[i + 1]) : (calls[i - 1], calls[i])
    return (atan2(b.x - a.x, a.y - b.y) * 180 / .pi + 360).truncatingRemainder(dividingBy: 360)
  }
}

private extension CityRail.Stop {
  func distance(to other: CityBus.Stop) -> Double { hypot(x - other.x, y - other.y) + (name == other.name ? 0 : 8) }
}

/// Where the rider is between the home, a stop's departures both ways and one way's, and what going back restores.
struct PhoneFlow: Equatable, Sendable {
  enum Screen: Equatable, Sendable {
    case home, both
    case detail(PhoneRow.Key)
  }
  /// What going back shows.
  enum Before: Equatable, Sendable { case home, both, otherStop }
  private struct Step: Equatable, Sendable {
    let screen: Screen
    let stop: CityRail.Stop?
    let camera: CityCamera
    /// What was pressed there, which gets the focus back.
    let origin: String
  }

  private(set) var screen = Screen.home
  /// What the screen is about, also while a card or a trip is over it.
  private(set) var stop: CityRail.Stop?
  private var steps: [Step] = []
  /// What to focus on the screen that the rider has just come back to.
  private(set) var returned: String?

  var isHome: Bool { screen == .home }
  var before: Before {
    guard let last = steps.last, last.screen != .home else { return .home }
    return last.stop == stop ? .both : .otherStop
  }

  mutating func openBoth(_ stop: CityRail.Stop, from origin: String, camera: CityCamera) {
    returned = nil
    // The pin of the stop that is open, which closes to where the one way would have.
    if !isHome, stop == self.stop {
      if before == .both { steps.removeLast() }
    } else {
      steps.append(Step(screen: screen, stop: self.stop, camera: camera, origin: origin))
    }
    (screen, self.stop) = (.both, stop)
  }

  /// From home it takes its stop along.
  mutating func openDetail(_ key: PhoneRow.Key, at stop: CityRail.Stop? = nil, from origin: String, camera: CityCamera) {
    guard screen != .detail(key) else { return }
    returned = nil
    steps.append(Step(screen: screen, stop: self.stop, camera: camera, origin: origin))
    (screen, self.stop) = (.detail(key), stop ?? self.stop)
  }

  /// The camera to restore, or nil at home.
  mutating func back() -> CityCamera? {
    guard let step = steps.popLast() else { return nil }
    (screen, stop, returned) = (step.screen, step.stop, step.origin)
    return step.camera
  }

  /// Away for so long that the rider is somewhere else: home comes back as it is when the app opens.
  mutating func forget(home camera: CityCamera) {
    guard let first = steps.first else { return }
    steps[0] = Step(screen: .home, stop: nil, camera: camera, origin: first.origin)
  }

  /// All the way home.
  mutating func close() -> CityCamera? {
    guard let first = steps.first else { return nil }
    steps = [first]
    return back()
  }
}

/// Where the parts of the new home are, from the 390 by 844 design and the iPad's two. The map keeps its height on a
/// taller phone, and the sheet grows.
struct PhoneLayout: Equatable, Sendable {
  /// A sheet under the map, a wide one with two columns, or a page beside the map.
  enum Form: Sendable { case phone, tall, side }

  let form: Form
  let screen: CGSize
  /// The top of the search.
  let top: Double

  init(screen: CGSize, safeTop: Double) {
    form = Self.form(screen)
    self.screen = screen
    top = max(safeTop, form == .phone ? 14 : 24)
  }

  /// A phone on its side and a low window have the older screens.
  static func fits(_ screen: CGSize) -> Bool { screen.height > screen.width || form(screen) == .side }
  static func form(_ screen: CGSize) -> Form {
    guard min(screen.width, screen.height) >= 680 else { return .phone }
    return screen.width > screen.height ? .side : .tall
  }

  static let search = 50.0
  var edge: Double { form == .phone ? 16 : 24 }
  var control: Double { form == .phone ? 46 : 50 }
  private var low: Bool { screen.height <= 765 }

  /// The page beside the map.
  var page: Double { form == .side ? min(408, max(338, (screen.width * 0.28).rounded())) : 0 }
  private var mapWidth: Double { screen.width - page }
  var searchWidth: Double { form == .phone ? screen.width : min(410, screen.width * 0.65) + edge * 2 }

  // Over the map, from its own left edge.

  /// The map's menu and the way back to the whole city.
  var controls: CGRect {
    guard form == .phone else { return CGRect(x: mapWidth - edge - control, y: top, width: control, height: control * 2) }
    return CGRect(x: screen.width - 14 - control, y: top + (low ? 57 : 69), width: control, height: control * 2)
  }
  /// Zoom has its own corner beside the page, and is always there.
  var zoom: CGRect? {
    form == .side ? CGRect(x: mapWidth - edge - control, y: screen.height - edge - control * 2, width: control, height: control * 2) : nil
  }
  /// What the map's marks keep clear of, where they can be beside the search.
  var covered: [CGRect] {
    form == .phone ? [] : [CGRect(x: edge, y: top, width: searchWidth - edge * 2, height: Self.search), zoom].compactMap { $0 }
  }

  /// The height that the iPad's sheet leaves to the map.
  private var roof: Double { max(min(screen.width * 0.84, screen.height * 0.569, screen.height - 515), 280) }
  var home: Double {
    switch form {
    case .phone: low ? screen.height * 0.55 : screen.height - top - 306
    case .tall: screen.height - roof
    case .side: screen.height
    }
  }
  /// The tallest any of the sheets gets, with part of the map still over it.
  var tallest: Double { form == .phone ? max(home, screen.height - top - 211) : max(home, screen.height * (form == .tall ? 0.62 : 1)) }
  /// A stop's sheet with little in it.
  var least: Double { form != .phone ? home : low ? screen.height * 0.5 : screen.height - top - 319 }
  /// Only the phone's follows what is in it. The others scroll.
  func stop(content: Double) -> Double { form == .phone ? min(tallest, max(least, content)) : home }

  /// The whole city in the part of the map that the home leaves open.
  var map: CityCover {
    guard form == .phone else {
      // To under the sheet's corners.
      let height = form == .tall ? roof + 30 : screen.height, art = CityCamera.extent.height
      let scale = min(mapWidth / (form == .tall ? 1340 : 1308), max(mapWidth / 1448, height / art))
      let edge = max(0, height - art * scale)
      return CityCover(area: CGRect(x: 0, y: edge, width: mapWidth, height: height - edge), span: mapWidth / scale, middle: 724)
    }
    // The top edge of the city's art is the map's, under the search. San Francisco is a little left of its middle.
    let edge = min(top + 24, screen.height * 0.46 - 302)
    return CityCover(area: CGRect(x: 0, y: edge, width: screen.width, height: max(1, screen.height - home - edge)), span: CityCamera.extent.width, middle: 750)
  }
  /// What a sheet of this height leaves to show a stop in, clear of the search.
  func open(over height: Double) -> CGRect {
    let start = top + Self.search + 24, side = form == .phone ? 22.0 : 84
    return CGRect(x: side, y: start, width: mapWidth - side * 2, height: max(1, screen.height - (form == .side ? 0 : height) - start - 24))
  }
  /// What it leaves for the map's marks.
  func uncovered(over height: Double) -> CGRect {
    let start = form == .phone ? top + Self.search : 4
    return CGRect(x: 0, y: start, width: mapWidth, height: max(1, screen.height - (form == .side ? 4 : height) - start))
  }
}
