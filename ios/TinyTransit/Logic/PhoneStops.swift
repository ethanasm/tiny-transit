// What the phone's home, a stop and one way from it say about departures. Live times, estimates and the timetable stay apart.
import Foundation

enum TransitFeed: Hashable, Sendable {
  case muni, bart, caltrain
  /// Another agency's buses, by the letters before the colon in "GG:130".
  case regional(String)

  init(line: String) {
    if let colon = line.firstIndex(of: ":") { self = .regional(String(line[..<colon])) } else {
      self = line == "Caltrain" ? .caltrain : BadgeShape.bartLabels[line] != nil ? .bart : .muni
    }
  }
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

  /// What it says about a ride under way.
  func status(_ ride: CityPlanner.Leg) -> Status {
    let last = reported[TransitFeed(line: ride.line)]
    guard isFresh(ride.line), let last else { return .old(last: last) }
    if !ride.tracked { return .quiet(checked: max(0, now - (answered ?? now))) }
    return ride.live ? .live(age: max(0, now - last)) : .estimated(age: max(0, now - last))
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

  /// When to set off for the first one that the rider can still walk to.
  struct Leave: Equatable, Sendable {
    let minutes: Int
    let arrival: CityPlanner.Arrival
    let stop: CityPlanner.Point

    /// Nil without one, and for one that is over an hour off.
    init?(_ line: CityPlanner.NearbyLine, at stop: CityPlanner.NearbyStop) {
      guard let first = line.times.first, (0...60).contains(line.leave) else { return nil }
      (minutes, arrival, self.stop) = (line.leave, first, .init(x: stop.x, y: stop.y))
    }

    /// The soonest of `arrivals`, one line's one way, that a rider who is `ready` there in so many minutes still makes.
    init?(_ arrivals: [CityPlanner.Arrival], ready: Double, at stop: CityPlanner.NearbyStop, now: Double) {
      let left = { (a: CityPlanner.Arrival) in Int(((a.at - now) / 60 - ready).rounded(.down)) }
      guard let first = arrivals.sorted(by: { $0.at < $1.at }).first(where: { left($0) >= 0 }), left(first) <= 60 else { return nil }
      (minutes, arrival, self.stop) = (left(first), first, .init(x: stop.x, y: stop.y))
    }

    /// The timetable's have no id.
    func isFor(_ time: CityPlanner.Arrival) -> Bool { arrival.id == time.id && arrival.at == time.at }
    func isFor(_ key: Key) -> Bool { arrival.line == key.line && arrival.direction == key.direction && signOf(arrival) == key.sign }
    var text: String { minutes == 0 ? "leave now" : "leave in \(arrival.tone == .estimated ? "~" : "")\(minutes) min" }
    var spoken: String { minutes == 0 ? "leave now" : "leave in \(arrival.tone == .estimated ? "about " : "")\(minutes) \(minutes == 1 ? "minute" : "minutes")" }
  }

  /// The home's, with when to leave. That comes first while it is for the large time.
  func note(_ leave: Leave?) -> String {
    guard let leave, let first = times.first else { return note }
    let big = { (s: String) in s.prefix(1).uppercased() + s.dropFirst() }
    if leave.isFor(first), first.tone != .scheduled {
      let next = times.dropFirst().first.map { $0.tone == .scheduled ? clockTime($0.at) + " scheduled" : "then " + Time($0).text.lowercased() }
      return [big(leave.text), next].compactMap { $0 }.joined(separator: " · ")
    }
    // One further on than those shown is named, so that it's clear which it is for.
    if first.tone == .scheduled { return [note, leave.isFor(first) ? nil : Time(leave.arrival).text, leave.text].compactMap { $0 }.joined(separator: " · ") }
    let named = times.prefix(2).contains(where: leave.isFor) ? "" : ", \(Time(leave.arrival).text)"
    return note.isEmpty ? big(leave.text) : "\(note)\(named) · \(leave.text)"
  }

  func spokenTimes(_ leave: Leave?) -> String {
    guard let leave else { return spokenTimes }
    return "\(spokenTimes), \(leave.spoken)\(times.count > 1 || times.first.map(leave.isFor) != true ? (leave.arrival.tone == .scheduled ? " for the one " : leave.arrival.minutes == 0 ? " for the one here " : " for the one in ") + Self.spoken(leave.arrival) : "")"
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

  /// The vehicle behind the large time.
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
  func key(_ a: CityPlanner.Arrival) -> Key { Key(line: a.line, sign: signOf(a), direction: a.direction) }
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

/// The timetable writes "Fisherman`s Wharf".
private func signOf(_ a: CityPlanner.Arrival) -> String { shortSign(a.destination).replacingOccurrences(of: "`", with: "'") }

func wayID(_ a: CityPlanner.Arrival) -> String { "\(a.line):\(a.direction)" }

/// When to set off for what comes to a stop around another place, from where the rider is. `ready` goes with `arrivals`.
/// Minutes that are no longer recent are left out.
func phoneLeaves(_ arrivals: [CityPlanner.Arrival], ready: [Double?], at stop: CityPlanner.NearbyStop, fresh: PhoneFresh) -> [PhoneRow.Leave] {
  Dictionary(grouping: zip(arrivals, ready).filter { $0.0.scheduled == true || fresh.isFresh($0.0.line) }, by: { PhoneRow.Key(line: $0.0.line, sign: signOf($0.0), direction: $0.0.direction) }).values.compactMap { group in
    group.first?.1.flatMap { PhoneRow.Leave(group.map(\.0), ready: $0, at: stop, now: fresh.now) }
  }
}

/// A stop in the home's list.
struct PhoneStop: Sendable, Identifiable, Equatable {
  let stop: CityPlanner.NearbyStop
  let rows: [PhoneRow]
  /// The rider's minutes on foot, also to a stop around another place. Nil while nobody knows where they are.
  let walk: Int?
  /// When to set off for its lines, from where the rider is.
  var leaves: [PhoneRow.Leave] = []
  var id: String { stop.id }
  var spokenWalk: String { walk.map { ", \(walkTime($0, spoken: true)) walk" } ?? "" }
  func leave(_ row: PhoneRow) -> PhoneRow.Leave? { leaves.first { $0.isFor(row.key) } }
}

/// "12 min", or "1 hr 5 min".
func walkTime(_ minutes: Int, spoken: Bool = false) -> String {
  let (hours, rest) = minutes.quotientAndRemainder(dividingBy: 60)
  let parts = [(hours, spoken ? "hour" : "hr"), (rest, spoken ? "minute" : "min")]
  return parts.filter { $0.0 > 0 || hours == 0 && $0.1.hasPrefix("min") }.map { "\($0.0) \($0.1)" }.joined(separator: " ")
}

/// The ways that the timetable has at each stop and that are in no stop's live times, as their nearest stop is one that
/// isn't listed. Each is with the first stop that has it.
func unlisted(_ stops: [CityPlanner.NearbyStop], planned: [[CityPlanner.Arrival]]) -> [Set<String>] {
  var shown = Set(stops.flatMap { $0.lines.flatMap(\.times) }.map(wayID))
  return planned.map { here in
    let ways = Set(here.map(wayID)).subtracting(shown)
    shown.formUnion(ways)
    return ways
  }
}

/// `planned` has a list for each stop, in the same order, and `live` what is coming there on its `unlisted` ways.
/// `walks` has the rider's to each, for a list around another place. While something leaves within the hour, what is only
/// in the timetable for later is left out: late at night it would push the next buses out of view.
func phoneStops(_ stops: [CityPlanner.NearbyStop], planned: [[CityPlanner.Arrival]], live: [[CityPlanner.Arrival]] = [], leaves: [PhoneRow.Leave] = [], walks: [Int?]? = nil, fresh: PhoneFresh) -> [PhoneStop] {
  var shown = Set(stops.flatMap { $0.lines.flatMap(\.times) }.map(wayID))
  let all = stops.enumerated().map { i, stop in
    let here = planned.indices.contains(i) ? planned[i] : []
    let more = live.indices.contains(i) ? live[i] : []
    let rows = phoneRows(stop.lines.flatMap(\.times) + more, planned: here, fresh: fresh, elsewhere: shown, limit: 2)
    shown.formUnion(here.map(wayID))
    // Only for times that are still shown, and for the walk to this stop.
    return PhoneStop(stop: stop, rows: rows, walk: walks.map { $0.indices.contains(i) ? $0[i] : nil } ?? stop.walk, leaves: leaves.filter { ($0.arrival.scheduled == true || fresh.isFresh($0.arrival.line)) && hypot($0.stop.x - stop.x, $0.stop.y - stop.y) < 10 })
  }
  func isSoon(_ row: PhoneRow) -> Bool { row.times.first.map { $0.at - fresh.now <= 3600 } ?? false }
  guard all.contains(where: { $0.rows.contains(where: isSoon) }) else { return all }
  return all.map { PhoneStop(stop: $0.stop, rows: $0.rows.filter { isSoon($0) || $0.times.first?.tone != .scheduled }, walk: $0.walk, leaves: $0.leaves) }
}

/// Reports too old to list a line take it out of the list, and its stop with it. The timetable still has Muni's buses, so
/// while its reports are old its lines from before stay, each stop where its walk puts it. Their times are too old to show.
func keeping(_ last: [CityPlanner.NearbyStop], with next: [CityPlanner.NearbyStop], hidden: HiddenAgencies = []) -> [CityPlanner.NearbyStop] {
  typealias Stop = CityPlanner.NearbyStop
  var out = next
  for stop in last {
    // A shared station is where the first of its lines has it, which moves a little without Muni's.
    let same = out.firstIndex { $0.name == stop.name && hypot($0.x - stop.x, $0.y - stop.y) < 10 }
    let listed = Set((same.map { out[$0].lines } ?? []).flatMap(\.times).map(wayID))
    let kept = stop.lines.filter { line in
      !line.times.isEmpty && line.times.allSatisfy { TransitFeed(line: $0.line) == .muni && !hidden.hidesMode($0.mode) && !listed.contains(wayID($0)) }
    }
    guard !kept.isEmpty else { continue }
    if let same {
      let now = out[same]
      out[same] = Stop(name: now.name, x: now.x, y: now.y, walk: now.walk, lines: now.lines + kept)
    } else {
      out.append(Stop(name: stop.name, x: stop.x, y: stop.y, walk: stop.walk, lines: kept))
    }
  }
  return out.stableSorted { $0.walk < $1.walk }
}

/// Where a list with lines kept from before was made. A rider further from there than this has other stops nearby, however
/// small the steps that took them there.
func stillNear(_ made: CityPlanner.Place, _ here: CityPlanner.Place) -> Bool { hypot(made.x - here.x, made.y - here.y) < 10 }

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
    guard calls.count > 1, let i = calls.indices.min(by: { stop.distance(to: calls[$0]) < stop.distance(to: calls[$1]) }),
          stop.distance(to: calls[i]) <= phoneHere else { return nil }
    let (a, b) = i + 1 < calls.count ? (calls[i], calls[i + 1]) : (calls[i - 1], calls[i])
    return (atan2(b.x - a.x, a.y - b.y) * 180 / .pi + 360).truncatingRemainder(dividingBy: 360)
  }
}

/// Map units. A line whose nearest call is further than this doesn't stop here.
let phoneHere = 30.0

extension CityRail {
  /// Degrees clockwise from up that a train goes on from a stop, over the next couple of blocks. At the end of its line,
  /// how it came. `direction` is an arrival's.
  func heading(_ line: String, mode: String, direction: Int, at stop: Stop) -> Double? {
    let way = routeDirection(line: line, mode: mode, arrival: direction)
    guard let path = mainPath(line, way: way) else { return nil }
    var marks: [(at: CGPoint, along: Double)] = [(path[0], 0)], gap = phoneHere, along: Double?
    for (a, b) in zip(path, path.dropFirst()) {
      let (dx, dy) = (b.x - a.x, b.y - a.y), step = hypot(dx, dy), so = marks[marks.count - 1].along
      guard step > 0 else { continue }
      let t = min(1, max(0, ((stop.x - a.x) * dx + (stop.y - a.y) * dy) / (step * step)))
      let far = hypot(stop.x - a.x - dx * t, stop.y - a.y - dy * t)
      if far < gap { (gap, along) = (far, so + step * t) }
      marks.append((b, so + step))
    }
    guard let along, marks.count > 1, let length = marks.last?.along else { return nil }
    func point(_ at: Double) -> CGPoint {
      let i = max(1, marks.firstIndex { $0.along >= at } ?? marks.count - 1), (a, b) = (marks[i - 1], marks[i])
      let t = (at - a.along) / (b.along - a.along)
      return CGPoint(x: a.at.x + (b.at.x - a.at.x) * t, y: a.at.y + (b.at.y - a.at.y) * t)
    }
    let ahead = 25.0, to = min(length, along + ahead), a = point(max(0, to - ahead)), b = point(to)
    return (atan2(b.x - a.x, a.y - b.y) * 180 / .pi + 360).truncatingRemainder(dividingBy: 360)
  }

  /// The first shape each way is the main service. The others are branches and ways to the yard.
  func mainPath(_ line: String, way: Int) -> [CGPoint]? {
    for route in routes where route.line == line {
      guard let i = route.paths.indices.first(where: { route.paths[$0].count > 1 && route.directions?.indices.contains($0) == true && route.directions?[$0] == way })
      else { continue }
      return route.paths[i].compactMap { $0.count == 2 ? CGPoint(x: $0[0], y: $0[1]) : nil }
    }
    return nil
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

  /// The map that home comes back to, or nil at home.
  var homeCamera: CityCamera? { steps.first?.camera }
  /// Whether home's map is still as it opened, or there is none yet. At home that map is `now`.
  func homeIs(_ opened: CityCamera?, now: CityCamera?) -> Bool {
    guard let opened, let map = homeCamera ?? now else { return true }
    return map == opened
  }

  /// Home comes back as it is when the app opens: after so long away that the rider is somewhere else, or once they are found.
  mutating func forget(home camera: CityCamera) {
    guard let first = steps.first else { return }
    steps[0] = Step(screen: .home, stop: nil, camera: camera, origin: first.origin)
  }

  /// What was opened or closed while other sheets were up, as they are when a phone is on its side. `camera` is the map
  /// that closing what was opened goes back to. Gives the one to restore when what was open has closed.
  mutating func follow(_ selected: CityRail.Stop?, camera: CityCamera) -> CityCamera? {
    guard let selected else { return close() }
    if isHome || selected != stop { openBoth(selected, from: "map", camera: camera) }
    return nil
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

  /// The map's menu and the way to where the rider is.
  var controls: CGRect {
    guard form == .phone else { return CGRect(x: mapWidth - edge - control, y: top, width: control, height: control * 2) }
    return CGRect(x: screen.width - 14 - control, y: top + (low ? 57 : 69), width: control, height: control * 2)
  }
  /// Whether a third zoom button, for the whole city, is clear of the home's sheet under the other controls.
  var hasRoomForWhole: Bool { form == .phone && controls.minY + controls.height * 2.5 + 8 <= uncovered(over: home).maxY + 2 }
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
  /// The rider's saved commutes on an iPad, in a sheet a little taller than the home's or on the page.
  var commutes: Double { form == .tall ? max(home, screen.height * 0.462) : screen.height }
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
      return CityCover(area: CGRect(x: 0, y: edge, width: mapWidth, height: height - edge), span: mapWidth / scale, middle: 724,
                       window: screen)
    }
    // The top edge of the city's art is the map's, under the search. San Francisco is a little left of its middle.
    let edge = min(top + 24, screen.height * 0.46 - 302)
    return CityCover(area: CGRect(x: 0, y: edge, width: screen.width, height: max(1, screen.height - home - edge)), span: CityCamera.extent.width, middle: 750,
                     window: screen)
  }
  /// The sheet of a trip under way. It leaves the map the room that the design gives it, but for what its last button needs.
  func trip(content: Double) -> Double {
    guard form == .phone else { return form == .tall ? min(max(home, screen.height * 0.47), max(home, content)) : home }
    let most = screen.height - max(195, min(screen.height * 0.4, screen.height - 560))
    return min(most, max(340, content))
  }
  /// The map over that sheet: as far out as it goes without an edge of the art in view, and free to come up from under the sheet.
  func tripMap(over height: Double) -> CityCover {
    guard form == .phone, height > 0 else { return map }
    let edge = map.area.minY, art = CityCamera.extent
    // To under the sheet's corners.
    let open = max(1, screen.height - height + 30 - edge)
    let scale = max(screen.width / art.width, open / art.height)
    return CityCover(area: CGRect(x: 0, y: edge, width: screen.width, height: open), span: screen.width / scale, middle: 750,
                     window: screen, slides: true)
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
