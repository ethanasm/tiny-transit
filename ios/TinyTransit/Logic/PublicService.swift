// What the agencies say about service: notices, trips that won't run, elevators. See PublicService in
// worker/src/public-data.ts. What it means for a stop is worked out as the page does: web/src/home/service.ts.
import Foundation

struct PublicService: Decodable, Sendable, Equatable {
  struct Scope: Decodable, Sendable, Equatable {
    var line: String? = nil
    var direction: Int? = nil
    var stop: String? = nil
    var stopId: String? = nil
  }
  struct Notice: Decodable, Sendable, Equatable, Identifiable {
    let id, header: String
    var description: String? = nil
    var url: String? = nil
    var about: [Scope] = []
  }
  struct Notices: Decodable, Sendable, Equatable {
    var time: Double? = nil
    /// Without it, an empty list doesn't mean that all is well.
    var known: Bool
    let items: [Notice]
  }
  struct Agencies: Decodable, Sendable, Equatable {
    var muni, bart: Notices
  }
  struct Elevators: Decodable, Sendable, Equatable {
    var time: Double? = nil
    var known: Bool
    let text: String
    let stations: [String]
  }
  /// Muni's. With `known` false there may be others, and even with it true Muni leaves some trips out without a word.
  struct Trips: Decodable, Sendable, Equatable {
    struct Cancelled: Decodable, Sendable, Equatable {
      let tripId, line, serviceDay: String
      var direction: Int? = nil
      /// When a train was due at each stop, by the stop's name. A bus has `due`, packed: see shared/src/city-bus-times.ts.
      var stops: [String: Double]? = nil
      var due: [Double?]? = nil
      /// Those off a bus line's usual way, which aren't packed with the rest.
      var branch: [Call]? = nil
      struct Call: Decodable, Sendable, Equatable {
        let index: Int
        let at: Double
      }
    }
    struct Skipping: Decodable, Sendable, Equatable {
      struct Stop: Decodable, Sendable, Equatable {
        var stop: String? = nil
        var index: Int? = nil
        var at: Double? = nil
      }
      let tripId, line, serviceDay: String
      var direction: Int? = nil
      /// The one that skips them, if it is on its way.
      var vehicle: String? = nil
      let stops: [Stop]
    }
    var time: Double? = nil
    var known: Bool? = nil
    var cancelled: [Cancelled]? = nil
    var skipping: [Skipping]? = nil
  }
  /// BART's.
  struct Trains: Decodable, Sendable, Equatable {
    struct Cancelled: Decodable, Sendable, Equatable {
      let station, sign, line: String
      var direction: Int? = nil
      let time: Double
    }
    var time: Double? = nil
    let known: Bool
    let cancelled: [Cancelled]
  }

  let generatedAt: Double
  var notices: Agencies
  var elevators: Elevators
  var trips: Trips? = nil
  var trains: Trains? = nil

  /// Seconds after which an answer no longer says that all is well. What it says is wrong still holds.
  static let lasts = 300.0

  /// The server's last answer as it counts now: once it is old, whatever it doesn't say is unknown.
  func current(at now: Double) -> PublicService {
    guard now - generatedAt >= Self.lasts else { return self }
    var old = self
    old.notices.muni.known = false
    old.notices.bart.known = false
    old.elevators.known = false
    return old
  }

  /// Whether an agency has told all that it knows for these lines: its notices, and which trips it has called off. A Muni
  /// trip that is called off without a time may be about to leave, or one from tonight.
  func toldAll(_ feed: TransitFeed, lines: Set<String>) -> Bool {
    switch feed {
    case .muni:
      notices.muni.known && trips?.known != false && !(trips?.cancelled ?? []).contains { lines.contains($0.line) && $0.stops == nil && $0.due == nil && $0.branch == nil }
    case .bart: notices.bart.known && trains?.known != false
    // Nothing tells us of the others'.
    case .caltrain, .regional: false
    }
  }

  func notices(of feed: TransitFeed) -> Notices? {
    switch feed {
    case .muni: notices.muni
    case .bart: notices.bart
    case .caltrain, .regional: nil
    }
  }
}

extension PublicService.Notice {
  enum Fit { case no, maybe, yes }

  /// Without a line it is about a kind of service or a place, so it may be about these too.
  func concerns(_ lines: Set<String>) -> Bool {
    about.isEmpty || about.contains { $0.line.map(lines.contains) ?? true }
  }

  /// Whether it is about this line this way here, and not only about another stop of it. The two sides of a street have one
  /// name, so one about a stop that doesn't say which way is only "maybe" about this one.
  func fits(line: String, direction: Int, stop: String) -> Fit {
    let own = about.filter { $0.line == line && ($0.direction == nil || $0.direction == direction) && ($0.stopId == nil || $0.stop == stop) }
    if own.contains(where: { $0.stopId == nil || $0.direction != nil }) { return .yes }
    return own.isEmpty ? .no : .maybe
  }

  /// The stops that it is about, if it is for some alone.
  var onlyAt: String? {
    var names: [String] = []
    for scope in about {
      guard let stop = scope.stop, !stop.isEmpty else { return nil }
      if !names.contains(stop) { names.append(stop) }
    }
    switch names.count {
    case 0: return nil
    case 1: return names[0]
    case 2: return "\(names[0]) and \(names[1])"
    default: return "\(names[0]) and \(names.count - 1) more stops"
    }
  }
}

// MARK: - Elevators

/// A station's. "Clear" is only ever BART's word, never a guess.
enum StationLift: Equatable, Sendable {
  case out(where: String)
  case clear
  /// `last` is when BART last said that it was out. `silent` is when its report didn't come at all.
  case unknown(last: Double?, silent: Bool)
}

extension PublicService.Elevators {
  /// BART sends one text for all of them, such as "There is 1 elevator out of service at this time: MCAR: Station -
  /// Richmond/Bay Point". A station that it doesn't name is clear only if all that it counts were read.
  func lift(at code: String) -> StationLift {
    let named = text.matches(of: #/\b([A-Z0-9]{4}):\s*([^;\n]+)/#)
    if stations.contains(code) {
      let own = named.filter { $0.1 == code }.map { $0.2.trimmingCharacters(in: .whitespaces) }
      return known ? .out(where: own.joined(separator: ", ")) : .unknown(last: time, silent: true)
    }
    let count = text.firstMatch(of: #/\b(\d+) elevators?\b/#.ignoresCase()).flatMap { Int($0.1) }
    let sure = named.isEmpty ? text.contains(#/(^|[.:] *)all elevators are (in service|working|operational)/#.ignoresCase()) : count == named.count
    return known && sure ? .clear : .unknown(last: nil, silent: !known)
  }
}

// MARK: - Trips that won't come

/// A departure from a stop that an agency has called off.
struct ServiceChange: Equatable, Sendable, Identifiable {
  let id: String
  let feed: TransitFeed
  let line: String
  /// The route's: see routeDirection.
  let direction: Int?
  /// When it was due here, in Unix seconds.
  let at: Double
  /// It runs, but not to this stop.
  let skips: Bool
  /// Where it goes, if that is known.
  var toward: String?
  /// When the agency said so.
  let time: Double?
  let stop: String
}

/// The map's stops and routes as the agencies' answers need them. Worked out once, as a route's key takes all its names.
struct ServicePlaces: Sendable {
  /// Map units: as far as a stop's two sides are from each other, and as far as a board takes platforms with its name.
  private static let here = phoneHere, platforms = 20.0

  private let rail: CityRail
  let stops: [CityRail.Stop]
  let modes: [String: String]
  let buses: [String: CityBus.Route]
  let keys: [String: Int]
  /// Where Muni's buses call, by the stop's name.
  private let calls: [String: [(line: String, call: CityBus.Stop)]]

  init(rail: CityRail, bus: CityBus) {
    self.rail = rail
    stops = rail.stops
    modes = Dictionary(rail.routes.map { ($0.line, $0.mode) }) { a, _ in a }
    buses = Dictionary(bus.routes.map { ($0.line, $0) }) { a, _ in a }
    keys = buses.compactMapValues { $0.stops.map(Self.key) }
    // Nothing tells us of other agencies' buses.
    let own = bus.routes.filter { !$0.line.contains(":") }
    calls = Dictionary(grouping: own.flatMap { route in (route.stops ?? []).filter { $0.variant != true }.map { (route.line, $0) } }) { $0.1.name }
  }

  /// Tells one version of a route's stops from another: see stopsKey in shared/src/city-bus-times.ts.
  static func key(_ stops: [CityBus.Stop]) -> Int {
    var key = 5381
    for stop in stops {
      for c in "\(stop.name)|\(stop.direction)\(stop.variant == true ? "v" : "")".unicodeScalars { key = (key * 33 + Int(c.value)) % 1_000_003 }
    }
    return key
  }

  /// Whether an agency has told all that it knows for these lines, and the app could read it. The server may have a newer
  /// list of a route's stops than this version of the app, and then can't say here which of them a trip misses.
  func toldAll(_ service: PublicService, _ feed: TransitFeed, lines: Set<String>) -> Bool {
    guard service.toldAll(feed, lines: lines) else { return false }
    guard feed == .muni, let trips = service.trips else { return true }
    return !(trips.cancelled ?? []).contains { trip in lines.contains(trip.line) && trip.stops == nil && dueAt(trip) == nil }
      && !(trips.skipping ?? []).contains { trip in lines.contains(trip.line) && trip.stops.contains { !isNamed($0, on: trip.line) } }
  }

  /// A skipped stop that is where the app has it on the route.
  private func isNamed(_ stop: PublicService.Trips.Skipping.Stop, on line: String) -> Bool {
    guard let index = stop.index else { return true }
    guard let all = buses[line]?.stops, all.indices.contains(index) else { return false }
    return all[index].name == stop.stop
  }

  /// Nil when they were packed for another list of stops. See unpackTimes there.
  func unpack(_ due: [Double?], line: String) -> [(index: Int, at: Double)]? {
    guard due.count >= 3, let key = due[0], let first = due[1], let start = due[2], keys[line].map(Double.init) == key else { return nil }
    var at = start, out = [(index: Int(first), at: at)]
    for (i, step) in due.dropFirst(3).enumerated() {
      guard let step else { continue }
      at += step * 10
      out.append((Int(first) + i + 1, at))
    }
    return out
  }

  /// When a cancelled bus was due at each of its stops, by their places in the line's list. Nil when nothing says.
  private func dueAt(_ trip: PublicService.Trips.Cancelled) -> [(index: Int, at: Double)]? {
    guard let stops = buses[trip.line]?.stops else { return nil }
    // Those off the usual way go by the same list, and only the packed ones tell whether it is ours.
    guard let due = trip.due, let main = unpack(due, line: trip.line) else { return nil }
    let branch = (trip.branch ?? []).filter { stops.indices.contains($0.index) && stops[$0.index].variant == true }.map { ($0.index, $0.at) }
    return (main + branch).stableSorted { $0.at < $1.at }
  }

  /// BART's code for a stop on the map.
  func station(_ stop: CityRail.Stop) -> String? {
    stops.first { $0.bart != nil && $0.name == stop.name && hypot($0.x - stop.x, $0.y - stop.y) <= Self.here }?.bart
  }
  func stationName(_ code: String) -> String? { stops.first { $0.bart == code }?.name }

  /// The lines that call at a stop by the map, also when none is coming.
  func lines(at stop: CityRail.Stop) -> Set<String> {
    let rail = stops.filter { $0.name == stop.name && hypot($0.x - stop.x, $0.y - stop.y) <= Self.platforms }.flatMap(\.lines)
    return Set(rail + (calls[stop.name] ?? []).filter { calls($0.call, at: stop) }.map(\.line))
  }

  private func calls(_ call: CityBus.Stop, at stop: CityRail.Stop) -> Bool {
    call.name == stop.name && hypot(call.x - stop.x, call.y - stop.y) <= Self.here
  }
  private func calls(_ line: String, _ index: Int, at stop: CityRail.Stop) -> Bool {
    guard let all = buses[line]?.stops, all.indices.contains(index) else { return false }
    return calls(all[index], at: stop)
  }

  /// What is called off at a stop in the next hour, soonest first.
  func changes(_ service: PublicService?, at stop: CityRail.Stop, now: Double) -> [ServiceChange] {
    guard let service else { return [] }
    var out: [ServiceChange] = []
    func add(_ id: String, _ feed: TransitFeed, _ line: String, _ direction: Int?, _ at: Double, skips: Bool, toward: String?, time: Double?) {
      // At the end of the line there is nothing that it goes on to.
      let toward = toward == stop.name || toward?.isEmpty == true ? nil : toward
      out.append(.init(id: id, feed: feed, line: line, direction: direction, at: at, skips: skips, toward: toward, time: time, stop: stop.name))
    }
    for trip in service.trips?.cancelled ?? [] {
      if let placed = dueAt(trip), let calls = buses[trip.line]?.stops {
        guard let at = placed.first(where: { self.calls(trip.line, $0.index, at: stop) })?.at else { continue }
        let last = placed.last.flatMap { calls.indices.contains($0.index) ? calls[$0.index].name : nil }
        add("\(trip.tripId):\(trip.serviceDay)", .muni, trip.line, trip.direction, at, skips: false, toward: last, time: service.trips?.time)
      } else if let at = trip.stops?[stop.name] {
        add("\(trip.tripId):\(trip.serviceDay)", .muni, trip.line, trip.direction, at, skips: false, toward: trip.stops?.max { $0.value < $1.value }?.key, time: service.trips?.time)
      }
    }
    for trip in service.trips?.skipping ?? [] {
      // By its name where the app has another list of the route's stops.
      let here = trip.stops.first { call in
        guard call.at != nil else { return false }
        if let index = call.index, isNamed(call, on: trip.line) { return calls(trip.line, index, at: stop) }
        return call.stop == stop.name
      }
      guard let at = here?.at else { continue }
      let last = trip.direction.flatMap { way in buses[trip.line]?.stops?.last { $0.direction == way && $0.variant != true }?.name }
      add("\(trip.tripId):\(trip.serviceDay):skips", .muni, trip.line, trip.direction, at, skips: true, toward: last, time: service.trips?.time)
    }
    if let code = station(stop) {
      for train in service.trains?.cancelled ?? [] where train.station == code {
        add("bart:\(train.line):\(train.sign):\(train.time)", .bart, train.line, train.direction, train.time, skips: false, toward: train.sign, time: service.trains?.time)
      }
    }
    return out.filter { $0.at > now - 120 && $0.at < now + 3600 }.stableSorted { $0.at < $1.at }
  }

  /// What is known at these stops for these lines. It is only clear when every agency that they belong to has said so.
  func summary(_ service: PublicService?, stops: [CityRail.Stop], lines: Set<String>, now: Double) -> ServiceSummary {
    guard let service else { return .unknown }
    // Without a line there are still those about no line, or about all.
    guard !lines.isEmpty else { return ServiceSummary(notices: (service.notices.muni.items + service.notices.bart.items).filter { $0.concerns([]) }, known: false) }
    var seen = Set<String>()
    // The nearest stop's comes first, and stays.
    let changes = stops.flatMap { self.changes(service, at: $0, now: now) }.filter { lines.contains($0.line) && seen.insert($0.id).inserted }
      .stableSorted { $0.at < $1.at }
    let feeds = Set(lines.map(TransitFeed.init))
    var notices: [PublicService.Notice] = [], lifts: [ServiceSummary.Lift] = []
    if feeds.contains(.muni) { notices += service.notices.muni.items.filter { $0.concerns(lines) } }
    if feeds.contains(.bart) {
      notices += service.notices.bart.items
      for code in stops.compactMap(station) where !lifts.contains(where: { $0.code == code }) {
        lifts.append(.init(code: code, is: service.elevators.lift(at: code)))
      }
    }
    let known = feeds.allSatisfy { toldAll(service, $0, lines: lines) } && lifts.allSatisfy { !$0.isUnknown }
    return ServiceSummary(notices: notices, lifts: lifts, changes: changes, known: known)
  }
}

/// What an agency says of one ride: that it won't run, or not to one of the rider's stops, or by a recent and whole answer
/// nothing of the kind.
enum RideSaid: Equatable, Sendable {
  case off, skips([String]), runs

  /// No use to the rider.
  var isOff: Bool { self != .runs }
}

extension ServicePlaces {
  /// Seconds between a train's time in BART's two feeds, one of which has whole minutes.
  private static let sameTrain = 90.0
  /// Seconds between two times of one trip that are both from Muni's timetable.
  private static let sameTrip = 60.0
  /// Seconds that a live bus can be off its timetable and still be the one that skips a stop. Its next trip there is later than that.
  private static let sameLap = 1200.0

  /// The page's `saidOf` in web/src/home/service.ts. Muni says which trips it has called off but not which vehicle each was
  /// for, so that is told only of a ride from the timetable, by its time. Which bus skips a stop it does say.
  func said(_ service: PublicService?, _ ride: CityPlanner.Leg, now: Double) -> RideSaid? {
    guard let service, !ride.walking, let start = ride.startAt, let from = ride.path.first, let to = ride.path.last else { return nil }
    let tracked = !ride.vehicleId.isEmpty
    var off = false, all = false
    switch TransitFeed(line: ride.line) {
    case .bart where tracked:
      let way = way(of: ride), stop = CityRail.Stop(name: ride.from, x: from.x, y: from.y, lines: [])
      off = changes(service, at: stop, now: now).contains { c in
        c.line == ride.line && abs(c.at - start) <= Self.sameTrain && (c.direction == nil ? c.toward == ride.destination : c.direction == way)
      }
      all = service.trains?.known == true
    case .muni where tracked || ride.scheduled == true:
      let stops = buses[ride.line]?.stops, way = stops == nil ? way(of: ride) : nil
      let ends: [(name: String, at: Double?, p: CityPlanner.Point)] = [(ride.from, start, from), (ride.to, ride.endAt, to)]
      var skips: [String] = [], unsure = false
      for run in service.trips?.skipping ?? [] where run.line == ride.line && !(tracked && run.vehicle != nil && run.vehicle != ride.vehicleId) {
        // It may skip the rider's, so this is no word that it doesn't.
        if stops == nil, way == nil {
          unsure = true
          continue
        }
        // A train's two platforms have one name, so there only its way tells them apart.
        if stops == nil, let direction = run.direction, direction != way { continue }
        for stop in run.stops {
          let call = stop.index.flatMap { i in stops.flatMap { $0.indices.contains(i) && $0[i].name == stop.stop ? $0[i] : nil } }
          for end in ends {
            if let call { guard Self.isNearest(call, end.name, end.p, stops) else { continue } } else if stop.stop != end.name { continue }
            let apart = stop.at.flatMap { at in end.at.map { abs(at - $0) } }, most = tracked ? Self.sameLap : Self.sameTrip
            // It may still be theirs when it lacks something, or when a live one is this far from its timetable.
            if stops != nil ? call != nil : run.direction != nil, let apart {
              if apart <= most, !tracked || run.vehicle != nil {
                if !skips.contains(end.name) { skips.append(end.name) }
                continue
              }
              if !(tracked && run.vehicle != nil), apart > most { continue }
            }
            unsure = true
          }
        }
      }
      if !skips.isEmpty { return .skips(skips) }
      let own = tracked ? [] : (service.trips?.cancelled ?? []).filter { $0.line == ride.line }
      off = own.contains { trip in
        // Where it was to call and when tell it from the other way's, whose stops can have the same names across the street.
        if let stops, trip.due != nil || trip.branch != nil {
          let calls = (dueAt(trip) ?? []).filter { stops.indices.contains($0.index) }
          return calls.contains { a in
            abs(a.at - start) <= Self.sameTrip && Self.isNearest(stops[a.index], ride.from, from, stops)
              && calls.contains { b in b.at > a.at && Self.isNearest(stops[b.index], ride.to, to, stops) }
          }
        }
        guard let a = trip.stops?[ride.from], let b = trip.stops?[ride.to] else { return false }
        return abs(a - start) <= Self.sameTrip && b > a
      }
      all = service.trips?.known == true && !unsure && !own.contains { $0.due != nil || $0.branch != nil ? dueAt($0) == nil : $0.stops == nil }
    default: break
    }
    if off { return .off }
    return all && now - service.generatedAt < PublicService.lasts ? .runs : nil
  }

  /// When a ride's vehicle will be where the rider gets on, by its own times. Muni has none for stops off a bus line's usual
  /// way, so there it is what the trip had last.
  func due(_ ride: CityPlanner.Leg, on vehicle: CitySnapshot.Vehicle) -> Double? {
    guard ride.mode == "bus" else { return vehicle.stops?[ride.from] }
    guard let stops = buses[ride.line]?.stops, let at = ride.path.first, let start = ride.startAt else { return nil }
    if stops.first(where: { Self.isNearest($0, ride.from, at, stops) })?.variant == true { return start }
    // It may still be on the trip before the rider's.
    return [vehicle.due, vehicle.later?.due].compactMap { due in
      due.flatMap { unpack($0, line: ride.line) }?.first { stops.indices.contains($0.index) && Self.isNearest(stops[$0.index], ride.from, at, stops) }?.at
    }.min { abs($0 - start) < abs($1 - start) }
  }

  /// Whether it is the stop of that name nearest to the rider's, as the two sides of a street can have one name.
  private static func isNearest(_ call: CityBus.Stop, _ name: String, _ p: CityPlanner.Point, _ stops: [CityBus.Stop]?) -> Bool {
    func far(_ s: CityBus.Stop) -> Double { hypot(s.x - p.x, s.y - p.y) }
    return call.name == name && stops?.contains { $0.name == name && far($0) < far(call) } != true
  }

  /// Which way a ride on a train goes on its line, as the feeds number them.
  func way(of ride: CityPlanner.Leg) -> Int? {
    guard let a = ride.path.first, let b = ride.path.last else { return nil }
    return [0, 1].first { way in
      guard let marks = rail.mainPath(ride.line, way: way) else { return false }
      func nearest(_ p: CityPlanner.Point) -> Int { marks.indices.min { hypot(marks[$0].x - p.x, marks[$0].y - p.y) < hypot(marks[$1].x - p.x, marks[$1].y - p.y) } ?? 0 }
      return nearest(a) < nearest(b)
    }
  }
}

struct ServiceSummary: Equatable, Sendable {
  struct Lift: Equatable, Sendable {
    let code: String
    let `is`: StationLift
    var isUnknown: Bool {
      if case .unknown = self.is { return true }
      return false
    }
    var isOut: Bool {
      if case .out = self.is { return true }
      return false
    }
  }
  var notices: [PublicService.Notice] = []
  var lifts: [Lift] = []
  var changes: [ServiceChange] = []
  /// Without it, nothing here doesn't mean that all is well.
  let known: Bool

  static let unknown = ServiceSummary(known: false)

  var count: Int { notices.count + changes.count + lifts.filter(\.isOut).count }
  var clear: Bool { known && count == 0 }
  var text: String {
    if count > 0 { return count == 1 ? "1 active notice" : "\(count) active notices" }
    return known ? "No active notices" : "Notices unavailable"
  }
}
