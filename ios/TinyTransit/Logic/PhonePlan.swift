// What the sheets of a planned trip say: one way to go among others, and its steps. The website has the same in
// web/src/home/itinerary.ts and timed.ts.
import Foundation

/// The one change of a trip, and whether there is time for it. Times are Unix seconds, and lengths seconds.
struct PlanChange: Equatable, Sendable {
  /// Nobody can confirm a change when either time is only the timetable's, or worked out.
  enum Is: Sendable { case safe, tight, unconfirmed }
  /// Less than this to spare is tight.
  static let tight = 120.0
  /// What the planner keeps free at a change between trains, whose rides don't say what is left.
  static let rail = 120.0
  /// The planner's pace, in metres a minute.
  static let pace = 78.0

  let from, to: CityPlanner.Leg
  let arrive, leave: Double
  /// On foot between the two.
  let walk: Double
  /// For the walk, the way to the platform, and times that are a little off.
  let allow: Double
  /// What is left after that.
  let spare: Double
  let state: Is

  init?(_ trip: CityPlanner.Trip) {
    let rides = trip.legs.indices.filter { !trip.legs[$0].walking }
    guard rides.count > 1, let arrive = trip.legs[rides[0]].endAt, let leave = trip.legs[rides[1]].startAt else { return nil }
    (from, to) = (trip.legs[rides[0]], trip.legs[rides[1]])
    (self.arrive, self.leave) = (arrive, leave)
    let gap = max(0, leave - arrive)
    walk = trip.legs[(rides[0] + 1)..<rides[1]].reduce(0) { $0 + $1.metres / Self.pace * 60 }
    spare = min(gap, to.margin ?? gap - walk - Self.rail)
    allow = gap - spare
    let known = [from, to].allSatisfy { !$0.vehicleId.isEmpty && $0.predicted == true }
    state = !known ? .unconfirmed : spare < Self.tight ? .tight : .safe
  }

  /// Rounded down, so that nobody is told of time that they don't have.
  var spareText: String { spare < 0 ? "No time to spare" : spare < 60 ? "Under 1 min to spare" : "\(Int(spare / 60)) min to spare" }
  var title: String {
    switch state {
    case .unconfirmed: "Connection unconfirmed"
    case .tight: "Tight · \(lowered(spareText))"
    case .safe: spareText
    }
  }
  var reason: String {
    guard state == .unconfirmed else { return "Allow \(max(1, Int((allow / 60).rounded(.up)))) min to walk and \(to.mode == "bus" ? "find the stop" : "reach the platform")." }
    let legs = [from, to]
    if let guess = legs.first(where: { $0.certainty == .guess }) { return "No live time for \(PlanWords.line(guess)) yet." }
    return "About \(spare < 60 ? "under 1" : "\(Int(spare / 60))") min to spare, \(legs.contains { $0.certainty == .scheduled } ? "by the timetable" : "by estimated times")."
  }
}

private func lowered(_ text: String) -> String { text.prefix(1).lowercased() + text.dropFirst() }
private func raised(_ text: String) -> String { text.prefix(1).uppercased() + text.dropFirst() }

extension CityPlanner.Leg {
  /// What a ride's times are. A guess has no vehicle in sight, and its wait is the line's usual one.
  enum Certainty: Sendable { case live, estimated, scheduled, guess }
  var certainty: Certainty { scheduled == true ? .scheduled : vehicleId.isEmpty ? .guess : live ? .live : .estimated }
  fileprivate var about: String { certainty == .estimated || certainty == .guess ? "~" : "" }
}

extension CityPlanner.Trip {
  /// When the rider leaves the door, and when they are there.
  var sets: Double { legs.first?.startAt ?? 0 }
  var ends: Double { legs.last?.endAt ?? 0 }
  /// What says which trip it is, whatever vehicles it takes.
  var route: [[String]] { rides.map { [$0.line, $0.from, $0.to] } }
  fileprivate var onFoot: Int { legs.filter(\.walking).reduce(0) { $0 + $1.minutes } }
}

enum PlanWords {
  enum Tone: Sendable { case safe, tight, unconfirmed }

  /// "the 22", "the N", "the Yellow Line", "Caltrain".
  static func line(_ leg: CityPlanner.Leg) -> String { leg.mode == "train" ? leg.line : "the \(leg.line)\(leg.mode == "bart" ? " Line" : "")" }

  /// "9:45 – 10:17 AM", with both halves only where they differ.
  static func span(_ a: Double, _ b: Double, twelve: Bool = riderHasTwelveHours) -> String {
    let (first, last) = (riderClock(a, twelve: twelve), riderClock(b, twelve: twelve))
    return "\(twelve && first.suffix(2) == last.suffix(2) ? clockTime(a) : first) – \(last)"
  }

  /// One way to go, among others.
  struct Choice: Equatable, Sendable {
    let times, what, last: String
    let tone: Tone
    var spoken: String { [times.replacingOccurrences(of: " – ", with: " to ").replacingOccurrences(of: "~", with: "about "), what, last].joined(separator: ", ") }

    /// A trip that leaves now.
    init(_ trip: CityPlanner.Trip) {
      let rides = trip.rides, change = PlanChange(trip), feet = trip.onFoot, kind = rides.first?.certainty
      let walk = feet > 0 ? "Includes \(feet == 11 || feet == 18 || String(feet).hasPrefix("8") ? "an" : "a") \(feet) min walk" : "No walking"
      times = (rides.contains { !$0.about.isEmpty } ? "~" : "") + PlanWords.span(trip.sets, trip.ends)
      if let change {
        (what, last) = ("1 transfer · \(change.from.to)", change.title)
        tone = switch change.state { case .safe: .safe; case .tight: .tight; case .unconfirmed: .unconfirmed }
      } else if let ride = rides.first {
        what = (ride.mode == "bart" ? "\(ride.line) Line" : ride.line) + " · No transfers"
        last = kind == .scheduled ? "Scheduled · \(lowered(walk))" : walk
        tone = kind == .live || kind == .estimated ? .safe : .unconfirmed
      } else {
        (what, last, tone) = ("On foot all the way", plural(feet, "minute"), .unconfirmed)
      }
    }

    /// One at a time that the rider chose. The days are said as soon as one of them isn't that one.
    init(_ trip: CityPlanner.Trip, for time: TripTime) {
      let (a, b) = (trip.sets, trip.ends), rides = trip.rides, same = CityTime.sameDay(a, b)
      let span = same ? PlanWords.span(a, b) : "\(riderClock(a)) – \(CityTime.short(b)) · \(riderClock(b))"
      times = same && CityTime.sameDay(a, time.at) ? span : "\(CityTime.short(a)) · \(span)"
      what = "\(rides.count > 1 ? "1 transfer" : rides.first.map { $0.mode == "bus" ? "Direct bus" : "Direct train" } ?? "On foot all the way") · \(max(1, Int(((b - a) / 60).rounded()))) min"
      // In whole minutes that are never more than there are.
      let early = Int(((time.at - (time.mode == .leave ? a : b)) / 60).rounded(.down))
      last = early < 1 ? (time.mode == .leave ? "Leave on time" : "Arrive on time") : time.mode == .leave ? "Leave \(early) min earlier" : "Arrive \(early) min early"
      tone = .safe
    }
  }

  /// A time in the steps from door to door.
  struct Step: Equatable, Sendable, Identifiable {
    let id: Int
    let at: Double
    let title, text: String
    /// What to board.
    var ride: CityPlanner.Leg? = nil
  }

  /// "Walk 4 min", or "Walk and exit · 5 min" where the trip counts the way up to the street.
  static func wayOut(_ walk: CityPlanner.Leg) -> String {
    let up = walk.platform ?? 0
    return "Walk\(up > 0 ? " and exit ·" : "") \(walk.minutes + up) min"
  }

  static func steps(_ trip: CityPlanner.Trip, for time: TripTime, from: String, to: String) -> [Step] {
    guard let first = trip.legs.first, let end = trip.legs.last else { return [] }
    let rides = trip.rides, (a, b) = (trip.sets, trip.ends)
    let days = !CityTime.sameDay(a, b) || !CityTime.sameDay(a, time.at), on = { (at: Double) in days ? "\(CityTime.short(at)) · " : "" }
    var out: [Step] = []
    func add(_ at: Double?, _ title: String, _ text: String, ride: CityPlanner.Leg? = nil) { out.append(Step(id: out.count, at: at ?? 0, title: title, text: text, ride: ride)) }
    let platform = rides.first?.platform ?? 0
    let access = first.walking ? Int((((first.endAt ?? 0) - (first.startAt ?? 0)) / 60 + Double(platform)).rounded()) : 0
    add(a, from, on(a) + (rides.isEmpty ? "Walk \(trip.onFoot) min" : access > 0 ? "Walk\(platform > 0 ? " and access" : "") · \(access) min" : "You start at the stop"))
    for (i, ride) in rides.enumerated() {
      add(ride.startAt, "Toward \(shortSign(ride.destination))", "Board \(line(ride)) at \(ride.from)\(ride.scheduled == true ? "" : " · Live times")", ride: ride)
      if i == 0, let change = PlanChange(trip) {
        add(change.arrive, ride.to, "\(Int((change.allow / 60).rounded(.up))) min to transfer · \(lowered(change.spareText))")
      }
    }
    if let last = rides.last { add(last.endAt, last.to, "Get off\(end.walking ? " · \(wayOut(end))" : "")") }
    add(b, to, on(b) + "Arrive at your destination")
    return out
  }

  /// A ride among the legs of a trip that leaves now.
  static func under(_ ride: CityPlanner.Leg, first: Bool) -> String {
    var words = [first ? ride.from : ride.mode == "bart" ? "BART" : ride.mode == "train" ? "Caltrain" : "Muni"]
    if ride.certainty == .scheduled { words.append("Scheduled") }
    if ride.certainty == .guess { words.append("No live time yet") }
    return words.joined(separator: " · ")
  }
  static func time(_ ride: CityPlanner.Leg, _ at: Double?) -> String { at.map { ride.about + riderClock($0) } ?? "" }

  /// What a ride's row opens.
  static func about(_ ride: CityPlanner.Leg) -> (title: String, text: String) {
    var lines = ["Get on at \(ride.from) · \(time(ride, ride.startAt))", "Get off at \(ride.to) · \(time(ride, ride.endAt))", plural(ride.stops, "stop")]
    switch ride.certainty {
    case .live: break
    case .estimated: lines.append("These times are estimates.")
    case .scheduled: lines.append("These times are from the timetable.")
    case .guess: lines.append("No vehicle is in sight yet, so these times are from how often it usually runs.")
    }
    let later = (ride.later ?? []).map { next in
      let sure = next.predicted == true && ride.mode != "bart", line = next.line ?? ride.line
      return (line == ride.line ? "" : "\(line) ") + (!next.vehicleId.isEmpty && !sure ? "~" : "") + riderClock(next.startAt) + (next.vehicleId.isEmpty ? " scheduled" : "")
    }
    if !later.isEmpty { lines.append("After that: \(later.joined(separator: ", "))") }
    return ("\(raised(line(ride).replacingOccurrences(of: "the ", with: ""))) · \(shortSign(ride.destination))", lines.joined(separator: "\n"))
  }

  /// What a change's box opens.
  static func about(_ change: PlanChange) -> (title: String, text: String) {
    let (from, to) = (change.from, change.to), feet = Int((change.walk / 60).rounded(.up)), rest = max(0, Int((change.allow / 60).rounded(.up)) - feet)
    var lines = ["\(raised(line(from))) gets in at \(time(from, change.arrive)). \(raised(line(to))) leaves \(to.from == from.to ? "" : to.from + " ")at \(time(to, change.leave))."]
    if change.state == .unconfirmed {
      lines.append("\(change.reason) Check the sign at the stop before boarding.")
    } else {
      if feet > 0 { lines.append("\(feet) min walk") }
      if rest > 0 { lines.append("\(rest) min to \(to.mode == "bus" ? "find the stop" : "reach the platform"), and in case times change") }
      lines.append(change.title)
    }
    lines.append("Step-free access hasn’t been checked.")
    return (from.to, lines.joined(separator: "\n"))
  }

  /// Agencies whose timetable doesn't reach the chosen time.
  static func gaps(_ missing: [String]) -> String {
    let names = missing.compactMap { ["bus": "Muni bus", "muni": "Muni rail", "bart": "BART", "caltrain": "Caltrain"][$0] }
    guard let last = names.last, names.count > 1 else { return names.first ?? "" }
    return "\(names.dropLast().joined(separator: ", ")) or \(last)"
  }
}

/// Calls that an agency says won't be made: all of a trip's when it is cancelled, or the stops that it skips. See
/// `CalledOff` in shared/src/city-timed.ts.
struct CalledOff: Equatable, Sendable {
  struct Call: Equatable, Sendable {
    let name: String
    let at: Double
  }
  let line: String
  let direction: Int?
  let whole: Bool
  let calls: [Call]
  /// The one that skips them, if it is on its way.
  var vehicle: String? = nil

  var object: [String: Any] {
    var out: [String: Any] = ["line": line, "direction": direction.map { $0 as Any } ?? NSNull(), "whole": whole, "calls": calls.map { ["name": $0.name, "at": $0.at] as [String: Any] }]
    out["vehicle"] = vehicle
    return out
  }
}

extension PublicService {
  /// Seconds after which what was called off may be back.
  static let holds = 600.0

  /// What a trip search has to leave out. A cancelled bus isn't here, as the search has those with the vehicles.
  func calledOff(stations: [CityRail.Stop], now: Double) -> [CalledOff] {
    func holds(_ time: Double?) -> Bool { time.map { now - $0 < Self.holds } ?? false }
    var out: [CalledOff] = []
    if let trips, holds(trips.time) {
      out += (trips.cancelled ?? []).compactMap { trip in
        trip.stops.map { CalledOff(line: trip.line, direction: trip.direction, whole: true, calls: $0.map { .init(name: $0.key, at: $0.value) }.sorted { $0.at < $1.at }) }
      }
      out += (trips.skipping ?? []).map { trip in
        CalledOff(line: trip.line, direction: trip.direction, whole: false,
                  calls: trip.stops.compactMap { stop in stop.stop.flatMap { name in stop.at.map { .init(name: name, at: $0) } } }, vehicle: trip.vehicle)
      }
    }
    if let trains, holds(trains.time) {
      out += trains.cancelled.compactMap { train in
        stations.first { $0.bart == train.station }.map { CalledOff(line: train.line, direction: train.direction, whole: true, calls: [.init(name: $0.name, at: train.time)]) }
      }
    }
    return out
  }
}

extension CityPlanner.Trip {
  /// As it was last known, when nobody can say that it still goes like that.
  var aged: Self {
    var old = self
    for i in old.legs.indices where !old.legs[i].walking {
      old.legs[i].predicted = false
      old.legs[i].later = old.legs[i].later?.map { var next = $0; next.predicted = false; return next }
    }
    return old
  }
}

extension PhoneFresh {
  /// What it says about the rides of planned trips.
  func status(_ rides: [CityPlanner.Leg]) -> Status {
    let last = { (rides: [CityPlanner.Leg]) in rides.compactMap { reported[TransitFeed(line: $0.line)] } }
    let recent = rides.filter { isFresh($0.line) }
    if !rides.isEmpty, recent.isEmpty { return .old(last: last(rides).max()) }
    // The oldest of those that the times are from, so that none is older than it says.
    func age(_ certainty: CityPlanner.Leg.Certainty) -> Double? { last(recent.filter { $0.certainty == certainty }).min().map { max(0, now - $0) } }
    if let live = age(.live) { return .live(age: live) }
    if let estimated = age(.estimated) { return .estimated(age: estimated) }
    return .quiet(checked: max(0, now - (answered ?? now)))
  }
}
