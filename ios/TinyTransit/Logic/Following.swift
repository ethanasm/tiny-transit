// Port of web/src/ui/following.ts: the following view as plain strings. Once you pick a ride,
// where to be and by when, a countdown, and where the vehicle is along your stops.
import Foundation

/// One corridor stop of your ride, from where you board to where you get off.
struct RouteStop: Codable, Sendable, Hashable {
  var stopId: String
  var placeId: String
  /// Departure there (arrival at the last one), as last predicted.
  var at: Double
}

/// What you chose to ride, kept even after the run has left your stop and drops out of the options.
struct Followed: Sendable, Hashable {
  var option: TripOption
  var route: [RouteStop]
}

enum FollowRole: String, Codable, Sendable, Hashable {
  case board, mid, alight
}

struct FollowStop: Codable, Sendable, Hashable, Identifiable {
  var id: String
  var name: String
  var short: String
  /// Clock time, for where you board and where you get off.
  var time: String?
  var role: FollowRole
  var passed: Bool
}

enum FollowPhase: String, Codable, Sendable, Hashable {
  case board, ride, arrived
}

enum FollowTone: String, Codable, Sendable, Hashable {
  case live, faded, estimated, scheduled
}

struct FollowModel: Codable, Sendable, Hashable {
  struct Status: Codable, Sendable, Hashable {
    var text: String
    var tone: FollowTone
  }
  /// The vehicle along the stops: `pos` counts stops from where you board (0) to where you get
  /// off; below 0 it is still on its way, with `label` saying how far.
  struct At: Codable, Sendable, Hashable {
    var pos: Double
    var label: String
  }

  var phase: FollowPhase
  var badge: String
  var color: String
  var textColor: String
  /// "M Ocean View · to Balboa Park · 2-car train"
  var kicker: String
  /// "Be on the outbound Metro platform by 9:43"
  var headline: String
  /// The big number and what it counts: "3" "min", "Now" "", "6" "min to go".
  var count: String
  var unit: String
  var status: Status
  var stops: [FollowStop]
  var at: At?
  /// The whole view as one sentence, for VoiceOver.
  var label: String
}

/// Your ride's stops, from the one you board at to the one you get off at. A trip's stops are its
/// future corridor stops only, so take them when you pick it, while your stop is still ahead.
func routeFor(_ o: TripOption, trip: TripPrediction?, staticData: StaticData) -> [RouteStop] {
  let stops = trip?.stops ?? []
  if let a = stops.firstIndex(where: { $0.stopId == o.boardStopId }), let b = stops.firstIndex(where: { $0.stopId == o.alightStopId }), b > a {
    let slice = Array(stops[a...b])
    return slice.enumerated().map { i, s in RouteStop(stopId: s.stopId, placeId: s.placeId, at: i == slice.count - 1 ? s.arrive : s.depart) }
  }
  // No trip to read (BART estimates can lack one): just the two ends.
  func place(_ stopId: String) -> String { staticData.places.first { $0.stops.contains { $0.id == stopId } }?.id ?? "" }
  return [
    RouteStop(stopId: o.boardStopId, placeId: place(o.boardStopId), at: o.boardAt),
    RouteStop(stopId: o.alightStopId, placeId: place(o.alightStopId), at: o.arriveAt),
  ]
}

/// The route with the latest predicted times from the trip, where it still lists the stop.
func updateRoute(_ route: [RouteStop], trip: TripPrediction?) -> [RouteStop] {
  guard let trip else { return route }
  return route.enumerated().map { i, r in
    guard let s = trip.stops.first(where: { $0.stopId == r.stopId }) else { return r }
    var r = r
    r.at = i == route.count - 1 ? s.arrive : s.depart
    return r
  }
}

struct FollowContext {
  var staticData: StaticData
  var line: LineInfo?
  /// The run as the feed has it now, or nil once it has left the feed.
  var trip: TripPrediction?
  var vehicle: Vehicle?
  var fresh: Freshness?
  var now: Double
}

func followModel(_ f: Followed, _ c: FollowContext) -> FollowModel {
  let o = f.option
  let now = c.now
  let route = updateRoute(f.route, trip: c.trip)
  func placeName(_ id: String) -> String { c.staticData.places.first { $0.id == id }?.name ?? "" }
  let boardAt = route[0].at
  let arriveAt = route[route.count - 1].at
  let dest = placeName(route[route.count - 1].placeId)
  let tripStops = Set(c.trip?.stops.map(\.stopId) ?? [])
  let leftBoard = c.trip != nil && !tripStops.contains(o.boardStopId)
  let phase: FollowPhase =
    now >= arriveAt + 30 || (c.trip != nil && !tripStops.contains(o.alightStopId) && leftBoard)
    ? .arrived : (leftBoard || now >= boardAt + 30) ? .ride : .board

  // Where to stand.
  let stop = c.staticData.places.lazy.flatMap(\.stops).first { $0.id == o.boardStopId }
  let dir = c.trip?.direction ?? c.vehicle?.direction
  let by = clockTime(boardAt)
  let headline: String
  switch phase {
  case .arrived: headline = "You're at \(dest)"
  case .ride: headline = "Get off at \(dest) at \(clockTime(arriveAt))"
  case .board:
    if stop?.level == .bart {
      headline = "Be on the BART platform by \(by)"
    } else if stop?.level == .metro {
      headline = "Be on the \(dir.map { "\($0.rawValue) " } ?? "")Metro platform by \(by)"
    } else {
      headline = "Be at \(tidy(stop?.name ?? o.boardStopName)) by \(by)"
    }
  }

  let toBoard = minutesUntil(boardAt, now: now)
  let toArrive = minutesUntil(arriveAt, now: now)
  let count: String
  let unit: String
  switch phase {
  case .arrived: (count, unit) = ("", "")
  case .ride: (count, unit) = toArrive == 0 ? ("Now", "") : (String(toArrive), "min to go")
  case .board: (count, unit) = toBoard == 0 ? ("Now", "") : (String(toBoard), "min")
  }

  // How sure we are of where it is.
  let bart = o.agency == .bart
  let onRun = o.status != .assigned && o.vehicleId != nil
  let age = c.vehicle.map { now - $0.fixTime } ?? 0
  let status: FollowModel.Status
  if !onRun {
    status = .init(text: bart ? "Estimated · not on the map yet" : "Scheduled · not on its way yet", tone: .scheduled)
  } else if let fresh = c.fresh, c.vehicle != nil {
    switch fresh {
    case .estimated: status = .init(text: "Estimated position", tone: .estimated)
    case .faded: status = .init(text: "Last seen \(ageText(age))", tone: .faded)
    case .live: status = .init(text: "Live · \(ageText(age))", tone: .live)
    }
  } else {
    status = .init(text: "Not reporting a position", tone: .faded)
  }

  let name = c.line?.name ?? (bart ? "\(o.line) Line" : o.line)
  var headsign = tidy(o.headsign)
  if headsign.hasSuffix(" Station") { headsign = String(headsign.dropLast(" Station".count)) }
  let cars = c.vehicle.map { $0.cars > 1 ? "\($0.cars)-car train" : "" } ?? ""
  let kicker = [name, headsign.isEmpty ? "" : "to \(headsign)", cars].filter { !$0.isEmpty }.joined(separator: " · ")

  let stops = route.enumerated().map { i, r -> FollowStop in
    let pn = placeName(r.placeId)
    let n = pn.isEmpty ? r.stopId : pn
    let role: FollowRole = i == 0 ? .board : i == route.count - 1 ? .alight : .mid
    let passed = phase == .arrived ? role != .alight : phase == .ride && c.trip != nil && !tripStops.contains(r.stopId)
    return FollowStop(id: r.stopId, name: n, short: shortName(n), time: role == .mid ? nil : clockTime(r.at), role: role, passed: passed)
  }

  var at: FollowModel.At?
  switch phase {
  case .arrived:
    at = .init(pos: Double(route.count - 1), label: "")
  case .ride:
    let next = c.trip?.stops.first { s in route.contains { $0.stopId == s.stopId } }
    let i = next.flatMap { n in route.firstIndex { $0.stopId == n.stopId } } ?? -1
    if i > 0 {
      let prev = route[i - 1]
      let span = max(1, route[i].at - prev.at)
      at = .init(pos: Double(i - 1) + min(1, max(0, (now - prev.at) / span)), label: "")
    } else {
      at = .init(pos: 0, label: "")
    }
  case .board:
    if onRun {
      // The stops it makes before the corridor are not known: one still outside gets its distance.
      let outside = c.vehicle.flatMap { v in stop.flatMap { beyondCorridor(v, c.staticData) ? metresBetween(v, $0) : nil } }
      let away = c.trip.flatMap { stopsBefore($0, boardStopId: o.boardStopId, now: now) }
      let label = outside.map { "\(formatDistance($0)) away" } ?? away.map { $0 == 0 ? (toBoard == 0 ? "Here" : "Your stop is next") : "\(plural($0, "stop")) away" } ?? ""
      at = .init(pos: -0.5, label: label)
    }
  }

  let when: String
  if count.isEmpty {
    when = ""
  } else if count == "Now" {
    when = ", now"
  } else {
    when = ", \(plural(Int(count) ?? 0, "minute"))\(unit == "min" ? "" : " to go")"
  }
  let badge = badgeLabel(agency: o.agency, line: o.line)
  return FollowModel(
    phase: phase, badge: badge, color: c.line?.color ?? "#5b6272", textColor: c.line?.textColor ?? "#ffffff", kicker: kicker,
    headline: headline, count: count, unit: unit, status: status, stops: stops, at: at,
    label: "\(bart ? "BART" : badge) \(kicker). \(headline)\(when). \(status.text).")
}
