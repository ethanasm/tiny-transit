import Foundation
import JavaScriptCore

/// The city planner and street index are bundled together. Keep one context on
/// this actor so searching and routing never block the map's animation thread.
actor CityPlanner {
  struct Point: Codable, Sendable, Equatable {
    let x, y: Double
  }

  struct Place: Codable, Sendable, Hashable {
    let name, detail: String
    let x, y: Double
    var isLocation: Bool { name == "My location" }

    /// Services can change between searches. Save station names and
    /// coordinates without caching the agencies that happened to be on.
    var recent: Self {
      let labels = detail.components(separatedBy: " · ")
      guard labels.allSatisfy({ ["Muni", "BART", "Caltrain"].contains($0) }) else { return self }
      return Self(name: name, detail: "Station", x: x, y: y)
    }

    var point: Point { Point(x: x, y: y) }
    fileprivate var object: [String: Any] { ["name": name, "detail": detail, "x": x, "y": y] }
  }

  struct Arrival: Decodable, Sendable, Equatable, Identifiable {
    let id, line, mode, destination: String
    let minutes, direction: Int
    /// Unix seconds.
    let at: Double
    /// Whether the agency predicted it. Otherwise it is worked out from the distance left.
    let predicted: Bool
    /// Whether it is from the timetable, for a Caltrain that has yet to leave.
    var scheduled: Bool? = nil

    /// Muni's own predictions. BART's are marked as estimates, as on Market Street.
    var live: Bool { predicted && mode != "bart" }
  }

  struct Direction: Decodable, Sendable {
    let name: String
    let angle: Double
  }

  struct Board: Decodable, Sendable {
    let directions: [Direction]
    let arrivals: [Arrival]

    func arrivals(toward direction: Int?) -> [Arrival] {
      arrivals.filter { direction == nil || $0.direction == direction }
    }
  }

  private var module: JSValue?
  private enum Failure: Error { case unavailable }

  /// A large file is read in JavaScript, rather than object by object.
  private func parsed(_ text: String) throws -> Any {
    try load()
    guard let value = module?.context.objectForKeyedSubscript("JSON")?.invokeMethod("parse", withArguments: [text]),
          value.context.exception == nil else { throw Failure.unavailable }
    return value
  }

  /// For a function that answers nothing.
  private func run(_ name: String, _ args: [Any]) throws {
    try load()
    guard let result = module?.invokeMethod(name, withArguments: args), result.context.exception == nil else { throw Failure.unavailable }
  }

  private func load() throws {
    if module == nil {
      let script = try String(contentsOf: BundleData.url("Data/city-planner.js"), encoding: .utf8)
      guard let context = JSContext() else { throw Failure.unavailable }
      let network = try String(contentsOf: BundleData.url("Data/city-network.json"), encoding: .utf8)
      context.setObject(network, forKeyedSubscript: "cityNetworkJSON" as NSString)
      context.evaluateScript(script)
      guard context.exception == nil else { throw Failure.unavailable }
      module = context.objectForKeyedSubscript("CityPlanner")
    }
    // It stays set after a call that failed, and every later one would seem to have failed too.
    module?.context.exception = nil
  }

  private func call<T: Decodable>(_ name: String, _ args: [Any]) throws -> T {
    try load()
    guard let result = module?.invokeMethod(name, withArguments: args),
          result.context.exception == nil, !result.isUndefined else { throw Failure.unavailable }
    let value: Any = result.toObject() ?? NSNull()
    return try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: value, options: .fragmentsAllowed))
  }

  private func reports(_ vehicles: [CitySnapshot.Vehicle], includeBuses: Bool = false) -> [[String: Any]] {
    vehicles.filter { includeBuses || !$0.isBus }.map { vehicle in
      var report: [String: Any] = ["id": vehicle.key, "line": vehicle.line, "x": vehicle.x, "y": vehicle.y,
                                   "angle": vehicle.angle, "time": vehicle.time]
      report["destination"] = vehicle.destination
      report["direction"] = vehicle.direction
      report["idle"] = vehicle.idle
      report["stops"] = vehicle.stops
      report["previous"] = vehicle.previous.map { ["x": $0.x, "y": $0.y, "time": $0.time] }
      report["timetable"] = vehicle.timetable
      if let next = vehicle.next {
        var trip: [String: Any] = ["line": next.line, "direction": next.direction, "stops": next.stops]
        trip["destination"] = next.destination
        report["next"] = trip
      }
      report["due"] = vehicle.due.map(packed)
      if let later = vehicle.later {
        var trip: [String: Any] = ["direction": later.direction, "due": packed(later.due)]
        trip["destination"] = later.destination
        report["later"] = trip
      }
      return report
    }
  }

  private func packed(_ due: [Double?]) -> [Any] { due.map { $0.map { $0 as Any } ?? NSNull() } }

  /// The routes go over once, because they are too big to send with every question. With `drawn` a trip by bus has the
  /// streets that it goes along.
  func setBuses(_ bus: CityBus, drawn: Bool = false) throws {
    let routes = bus.routes.map { route -> [String: Any] in
      var object: [String: Any] = ["line": route.line]
      if drawn {
        object["paths"] = route.paths
        object["directions"] = route.directions
      }
      object["pace"] = route.pace
      object["stops"] = stops(route)
      return object
    }
    let _: Int = try call("setBuses", [routes])
  }

  /// Muni's bus timetable, for `timetabled`. After the routes, as it goes by their stops.
  func setTimetable() throws {
    let text = try String(contentsOf: BundleData.url("Data/city-timetable.json"), encoding: .utf8)
    let _: Int = try call("setTimetable", [parsed(text)])
  }

  /// What the trains run by, for `timedJourneys`.
  func setRailTimetable() throws {
    let text = try String(contentsOf: BundleData.url("Data/rail-timetable.json"), encoding: .utf8)
    let _: Int = try call("setRailTimetable", [parsed(text)])
  }

  /// The buses that `timetabled` and the trip searches leave out from now on.
  func setCancelled(_ buses: CitySnapshot.Cancelled?) throws {
    let object: Any = try buses.map { try JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) } ?? NSNull()
    try run("setCancelled", [object])
  }

  /// The timetable's buses after the last live one, for each stop. See shared/src/stop-timetable.ts.
  func timetabled(_ stops: [(name: String, x: Double, y: Double)], vehicles: [CitySnapshot.Vehicle], now: Double) throws -> [[Arrival]] {
    try call("timetabled", [stops.map { ["name": $0.name, "x": $0.x, "y": $0.y] }, reports(vehicles.filter(\.isBus), includeBuses: true), now])
  }

  /// The rider's walk to a stop, and how long until they are where each of its lines stops. Nil where no street leads.
  struct Reach: Decodable, Sendable, Equatable {
    let walk: Int?
    let ready: [Double?]
  }

  /// The walk from `here` to each stop of a list around another place. See shared/src/city-reach.ts.
  func reach(from here: Place, to stops: [(stop: NearbyStop, arrivals: [Arrival])]) throws -> [Reach] {
    try call("reach", [here.object, stops.map { at in
      ["name": at.stop.name, "x": at.stop.x, "y": at.stop.y,
       "rows": at.arrivals.map { ["line": $0.line, "mode": $0.mode, "direction": $0.direction] as [String: Any] }] as [String: Any]
    }])
  }

  struct Followers: Decodable, Sendable, Equatable {
    struct Stop: Decodable, Sendable, Equatable {
      let name: String
      let x, y: Double
    }
    let direction: Int
    let stops: [Stop]
    /// Behind the leader, and in front of it. Both are nearest first.
    let ids: [String]
    let ahead: [String]

    /// The card's line. `opened` is the vehicle whose card was opened first. `next` is where its vehicle still stops, and
    /// `beside` the same for the others.
    func line(of vehicle: CitySnapshot.Vehicle, in vehicles: [CitySnapshot.Vehicle], opened: String?, next: [NextStop] = [],
              beside: [String: [NextStop]] = [:], now: Double) -> LineAlong {
      let names = stops.map(\.name), bart = BadgeShape.bartLabels[vehicle.line] != nil
      let times = (direction < 0 ? [:] : LineAlong.places(next, in: stops)).mapValues { stop -> LineAlong.Time in
        let about = (stop.predicted && !bart) || stop.scheduled == true ? "" : "~"
        return LineAlong.Time(minutes: stop.minutes == 0 ? "now" : "\(about)\(stop.minutes) min", clock: about + clockTime(stop.at))
      }
      let here = times.keys.min()
      func near(_ ids: [String], front: Bool) -> [LineAlong.Near] {
        ids.compactMap { id in
          guard let fix = vehicles.first(where: { $0.key == id && $0.opacity(at: now) == 1 }) else { return nil }
          let i = stops.indices.min { hypot(stops[$0].x - fix.x, stops[$0].y - fix.y) < hypot(stops[$1].x - fix.x, stops[$1].y - fix.y) }
          let gap = beside[id].flatMap { LineAlong.gap(next, $0, estimated: bart) }.flatMap { gap -> String? in
            // One that is overtaking has no side to be on.
            guard front ? gap.minutes <= 0 : gap.minutes >= 0 else { return nil }
            let side = front ? "ahead" : "behind"
            return gap.minutes == 0 ? "Just \(side)" : "\(gap.about ? "~" : "")\(abs(gap.minutes)) min \(side)"
          }
          // By its own times where it has them, as the gap is: it can have passed the stop that its last report is next to.
          let due = beside[id].flatMap { LineAlong.places($0, in: stops).keys.min() }.map { $0 - 1 } ?? i
          let after = due.flatMap { i in here.map { front ? max(i, $0 - 1) : min(i, $0 - 1) } }
          return .init(id: id, title: fix.destination ?? fix.heading, stop: i.map { stops[$0].name }, gap: gap, after: after)
        }
      }
      let front = near(ahead, front: true), back = near(ids, front: false)
      let first = opened.flatMap { id in vehicles.first { $0.key == id && $0.opacity(at: now) > 0 } }
      let kind = vehicle.isBus ? "bus" : vehicle.line == "F" ? "streetcar" : ["CA", "PH", "PM"].contains(vehicle.line) ? "cable car" : "train"
      return LineAlong(stops: names, ordered: direction >= 0, ahead: front, behind: back,
                       back: LineAlong.back(to: first?.key, from: vehicle.key, kind: kind, ahead: front, behind: back), times: times, kind: kind)
    }
  }

  /// See `marketLine` in shared/src/market-line.ts.
  struct MarketLine: Decodable, Sendable, Equatable {
    struct Stop: Decodable, Sendable, Equatable {
      let placeId, name: String
    }
    let direction: Int
    let stops: [Stop]
    let behind, ahead: [String]
  }

  /// A stop still ahead of a vehicle.
  struct NextStop: Decodable, Sendable, Equatable, Identifiable {
    let name: String
    let x, y: Double
    let minutes: Int
    /// Unix seconds.
    let at: Double
    /// Whether the agency predicted it.
    let predicted: Bool
    /// Whether it is from the timetable.
    var scheduled: Bool? = nil
    /// A run can call at two stops of the same name.
    var id: String { "\(name)@\(x),\(y)" }
    var place: Place { Place(name: name, detail: "Station", x: x, y: y) }
  }

  /// See `ride` in shared/src/city-planner.ts.
  struct Ride: Decodable, Sendable {
    var trip: Trip?
    /// Where the train calls next; nil when its report can't be placed on its line.
    var next: String?
    /// Which way along its line it goes.
    var direction: Int?
  }

  /// The trip on one train from its next stop to a later one.
  func ride(_ train: CitySnapshot.Vehicle, to: Place, direction: Int?, now: Double) throws -> Ride {
    guard let report = reports([train]).first else { return Ride() }
    return try call("ride", [report, ["name": to.name, "x": to.x, "y": to.y], now] + (direction.map { [$0] } ?? []))
  }

  /// Soonest first; empty when the vehicle is not on a known run.
  func nextStops(of vehicle: CitySnapshot.Vehicle, bus: CityBus, now: Double) throws -> [NextStop] {
    var route: [String: Any] = ["line": vehicle.line]
    if vehicle.isBus, let line = bus.routes.first(where: { $0.line == vehicle.line }) {
      route["pace"] = line.pace
      route["stops"] = stops(line)
    }
    guard let report = reports([vehicle], includeBuses: true).first else { return [] }
    return try call("nextStops", [route, report, now])
  }

  private func stops(_ route: CityBus.Route) -> [[String: Any]]? {
    route.stops?.map { stop -> [String: Any] in
      ["name": stop.name, "x": stop.x, "y": stop.y, "direction": stop.direction, "variant": stop.variant ?? false]
    }
  }

  /// A line that calls at a stop whatever is running now. `direction` is as an arrival has it. See shared/src/stop-lines.ts.
  struct Calling: Decodable, Sendable, Equatable {
    let line, mode, destination: String
    let direction: Int
  }

  /// Each line each way from a stop, with the streetcar over a station.
  func calling(at stop: CityRail.Stop, rail: CityRail) throws -> [Calling] {
    func ask(_ stop: CityRail.Stop) throws -> [Calling] { try call("calling", [["name": stop.name, "x": stop.x, "y": stop.y]]) }
    var found = try ask(stop)
    guard found.contains(where: { $0.mode == "metro" || $0.mode == "bart" }), !found.contains(where: { $0.line == "F" }) else { return found }
    // Map units, about 120 m.
    for over in rail.stops where over.lines.contains("F") && hypot(over.x - stop.x, over.y - stop.y) <= 10 {
      for more in try ask(over) where more.line == "F" && !found.contains(where: { $0.line == "F" && $0.direction == more.direction }) { found.append(more) }
    }
    return found
  }

  /// The vehicles that have yet to reach the stop on each of its rows, by the row's way, the nearest first.
  func coming(to stop: CityRail.Stop, rows: [PhoneRow], vehicles: [CitySnapshot.Vehicle], bus: CityBus, now: Double) throws -> [String: [String]] {
    var out: [String: [String]] = [:]
    for row in rows {
      var found: [(id: String, at: Double)] = []
      for vehicle in vehicles where FreeMap.goes(vehicle, as: row) && FreeMap.isRecent(vehicle, now: now) {
        // Another stop is open by now.
        try Task.checkCancellation()
        // One that isn't on a known run is left out.
        let next = (try? nextStops(of: vehicle, bus: bus, now: now)) ?? []
        if let call = next.first(where: { $0.name == stop.name && hypot($0.x - stop.x, $0.y - stop.y) < 30 }) { found.append((vehicle.key, call.at)) }
      }
      out[row.key.way] = found.sorted { $0.at < $1.at }.map(\.id)
    }
    return out
  }

  /// The web and iPhone maps use the same directed route projections. Send
  /// only the selected line to JavaScriptCore, off the drawing thread.
  func followers(of leader: CitySnapshot.Vehicle, rail: CityRail, bus: CityBus,
                 vehicles: [CitySnapshot.Vehicle], now: Double) throws -> Followers {
    var route: [String: Any] = ["line": leader.line]
    var platforms: [[String: Any]] = []
    if leader.isBus {
      guard let line = bus.routes.first(where: { $0.line == leader.line }) else { throw Failure.unavailable }
      route["paths"] = line.paths
      route["directions"] = line.directions
      route["stops"] = stops(line)
    } else {
      guard let line = rail.routes.first(where: { $0.line == leader.line }) else { throw Failure.unavailable }
      route["paths"] = line.paths
      route["directions"] = line.directions
      route["mode"] = line.mode
      platforms = rail.stops.filter { $0.lines.contains(leader.line) }.map {
        ["name": $0.name, "x": $0.x, "y": $0.y, "lines": $0.lines, "oneWay": $0.oneWay ?? [String: Int](), "rarely": $0.rarely ?? [String: [Int]]()]
      }
    }
    let sameLine = vehicles.filter { $0.isBus == leader.isBus && $0.line == leader.line }
    return try call("followers", [route, platforms, reports(sameLine, includeBuses: true), leader.key, now])
  }

  /// The same order on Market Street's map. `vehicles` are the ones that can be shown there.
  func marketLine(of vehicle: Vehicle, staticData: StaticData, vehicles: [Vehicle], now: Double) throws -> MarketLine {
    let shapes = staticData.shapes.filter { $0.agency == vehicle.agency && $0.line == vehicle.line }.map { shape -> [String: Any] in
      ["agency": shape.agency.rawValue, "line": shape.line, "direction": shape.direction.rawValue, "seq": shape.seq,
       "points": shape.points.map { [$0.lat, $0.lon] }]
    }
    let places = staticData.places.map { place -> [String: Any] in
      ["id": place.id, "name": place.name, "stops": place.stops.map { stop -> [String: Any] in
        ["agency": stop.agency.rawValue, "lines": stop.lines, "lat": stop.lat, "lon": stop.lon]
      }]
    }
    let reports = vehicles.filter { $0.agency == vehicle.agency && $0.line == vehicle.line }.map { v -> [String: Any] in
      var report: [String: Any] = ["id": v.id, "agency": v.agency.rawValue, "line": v.line, "lat": v.lat, "lon": v.lon, "fixTime": v.fixTime]
      report["direction"] = v.direction?.rawValue
      report["bearing"] = v.bearing
      return report
    }
    return try call("marketLine", [shapes, places, reports, vehicle.id, now])
  }

  func search(_ query: String, hidden: HiddenAgencies = []) throws -> [Place] {
    try call("search", [query, hidden.excludedModes])
  }

  func locate(_ coordinate: LatLon) throws -> Place? { try call("locate", [coordinate.lat, coordinate.lon]) }

  /// A point on the map with the name of the station, landmark or street corner there.
  func place(at point: Point) throws -> Place { try call("placeAt", [["x": point.x, "y": point.y]]) }

  /// Where Market Street's places are on this map, by id.
  func locate(_ places: [TinyTransit.Place]) throws -> [String: Point] {
    try places.reduce(into: [:]) { out, place in
      out[place.id] = try locate(LatLon(lat: place.lat, lon: place.lon))?.point
    }
  }

  func board(_ stop: CityRail.Stop, vehicles: [CitySnapshot.Vehicle], now: Double, hidden: HiddenAgencies = []) throws -> Board {
    let station: [String: Any] = ["name": stop.name, "x": stop.x, "y": stop.y]
    return try call("board", [station, reports(vehicles, includeBuses: true), now, hidden.hiddenModes])
  }

  /// The stops around the rider with what they can still catch, nearest first. For a place that they are
  /// only `looking` at, with everything that leaves.
  func nearby(_ here: Place, vehicles: [CitySnapshot.Vehicle], now: Double, hidden: HiddenAgencies = [], looking: Bool = false) throws -> [NearbyStop] {
    try call("nearby", [here.object, reports(vehicles, includeBuses: true), now, hidden.hiddenModes, looking])
  }

  /// `trip` as it stands now, with the rider on leg `step`. See `follow` in shared/src/city-trip.ts.
  func follow(_ trip: Trip, step: Int, aboard: Bool, vehicles: [CitySnapshot.Vehicle], now: Double, here: Place?) throws -> Trip {
    let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(trip))
    return try call("follow", [object, step, aboard, reports(vehicles, includeBuses: trip.rides.contains { $0.mode == "bus" }), now] + (here.map { [$0.object] } ?? []))
  }

  func trips(from: Place, to: Place, vehicles: [CitySnapshot.Vehicle], now: Double, hidden: HiddenAgencies = [],
             stale: Snapshot.Stale? = nil, keeping kept: Trip? = nil) throws -> [Trip] {
    let known = working(vehicles, now: now, stale: stale)
    let keep = try kept.map { [try JSONSerialization.jsonObject(with: JSONEncoder().encode($0))] } ?? []
    return try call("trips", [from.object, to.object, reports(vehicles), now, hidden.excludedModes, known] + keep)
  }

  /// What a saved commute's row on the home goes by: with Muni's buses, and its own preferences.
  func trips(for commute: Commute, from: Place, to: Place, vehicles: [CitySnapshot.Vehicle], now: Double, hidden: HiddenAgencies = [],
             stale: Snapshot.Stale? = nil, keeping kept: Trip? = nil) throws -> [Trip] {
    let keep: Any = try kept.map { try object($0) } ?? NSNull()
    let all: [Trip] = try call("journeys", [from.object, to.object, reports(vehicles, includeBuses: true), now, left(out: commute.avoid, hidden),
                                            working(vehicles, now: now, stale: stale), keep, leaveAfter(commute, now: now) ?? now])
    return commute.direct == true ? Self.directFirst(all) : all
  }
  /// The best stay first within each.
  static func directFirst(_ trips: [Trip]) -> [Trip] { trips.filter { $0.rides.count < 2 } + trips.filter { $0.rides.count > 1 } }
  private func left(out avoid: [String], _ hidden: HiddenAgencies) -> [String] { avoid + hidden.hiddenModes.filter { !avoid.contains($0) } }

  /// See `working` in shared/src/city-planner.ts. The buses it goes by aren't always passed on, so it is done here.
  private func working(_ vehicles: [CitySnapshot.Vehicle], now: Double, stale: Snapshot.Stale?) -> [String: Bool] {
    let muni = stale?.muni != true && vehicles.contains {
      now - $0.time < 600 && $0.line != "Caltrain" && BadgeShape.bartLabels[$0.line] == nil && !$0.line.contains(":")
    }
    return ["muni": muni, "bart": stale?.bart == false]
  }

  // MARK: - Saved commutes. See shared/src/commutes.ts and city-commute.ts.

  /// As JavaScript reads it. In one order, as the planner compares commutes by their text.
  private func object(_ value: some Encodable) throws -> Any {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    return try parsed(String(decoding: encoder.encode(value), as: UTF8.self))
  }

  /// Those in what this iPhone kept that can still be read.
  func commutes(in text: String?) throws -> [Commute] { try call("readCommutes", [text ?? "[]"]) }

  /// With `commute` added, or in place of the one with its id. Or why it can't be.
  func put(_ commute: Commute, in commutes: [Commute]) throws -> Commute.Saved {
    try call("putCommute", [object(commutes), object(commute)])
  }

  /// Those that start where the rider is come first.
  func nearestFirst(_ commutes: [Commute], here: LatLon?) throws -> [Commute] {
    var args = [try object(commutes)]
    if let here { args.append(["lat": here.lat, "lon": here.lon]) }
    return try call("nearestFirst", args)
  }

  /// An end of a commute from a place on the map, and back.
  func commuteEnd(_ place: Place) throws -> Commute.End {
    // The rider's own place is kept as a word, never as where it was.
    if place.isLocation { return .here }
    return .place(try call("commuteEnd", [place.object]))
  }
  func place(of spot: Commute.Spot) throws -> Place { try call("commutePlace", [object(spot)]) }

  /// Unix seconds of a commute's time to leave after, while that is still to come today.
  func leaveAfter(_ commute: Commute, now: Double) throws -> Double? {
    guard commute.after != nil else { return nil }
    let saved = try object(commute)
    guard let result = module?.invokeMethod("leaveAfter", withArguments: [saved, now]), result.context.exception == nil else { throw Failure.unavailable }
    return result.isNumber ? result.toDouble() : nil
  }

  /// How a commute stands now, with Muni's buses. `down` is when the reports can't be had any more, and then
  /// `before`, its last answer, stands while its vehicle can still be caught.
  func now(_ commute: Commute, here: Place?, vehicles: [CitySnapshot.Vehicle], now: Double, hidden: HiddenAgencies = [],
           stale: Snapshot.Stale? = nil, down: Bool = false, before: Commute.Now? = nil) throws -> Commute.Now {
    var commute = commute
    commute.avoid = left(out: commute.avoid, hidden)
    var options: [String: Any] = ["known": working(vehicles, now: now, stale: stale), "down": down, "buses": true]
    if let before { options["before"] = try object(before) }
    return try call("commuteNow", [object(commute), here.map { $0.object as Any } ?? NSNull(), reports(vehicles, includeBuses: true), now, options])
  }

  /// Trips by bus and train that leave now, or after a time that is still to come. See `journeys` in shared/src/city-journeys.ts.
  func journeys(from: Place, to: Place, vehicles: [CitySnapshot.Vehicle], now: Double, kind: TripKind = .all, hidden: HiddenAgencies = [],
                avoid: [String] = [], stale: Snapshot.Stale? = nil, keeping kept: Trip? = nil, after: Double? = nil) throws -> [Trip] {
    let keep: Any = try kept.map { try JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) } ?? NSNull()
    return try call("journeys", [from.object, to.object, reports(vehicles, includeBuses: true), now, left(out: avoid, hidden), working(vehicles, now: now, stale: stale),
                                 keep, after ?? now, kind.rawValue])
  }

  struct Timed: Decodable, Sendable, Equatable {
    let trips: [Trip]
    /// The agencies near either end that have no timetable for then.
    let missing: [String]
  }

  /// Trips that keep to a time that the rider chose. See `timed` in shared/src/city-timed.ts.
  func timedJourneys(from: Place, to: Place, time: TripTime, vehicles: [CitySnapshot.Vehicle], now: Double, kind: TripKind = .all, hidden: HiddenAgencies = [],
                     avoid: [String] = [], stale: Snapshot.Stale? = nil, off: [CalledOff] = []) throws -> Timed {
    try call("timedJourneys", [from.object, to.object, ["mode": time.mode.rawValue, "at": time.at], reports(vehicles, includeBuses: true), now, kind.rawValue,
                               left(out: avoid, hidden), working(vehicles, now: now, stale: stale), off.map(\.object)])
  }
}
