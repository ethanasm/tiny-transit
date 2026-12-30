// What leaves near the rider, and when to set off for it. See shared/src/city-nearby.ts.
import Foundation

/// The place that the list is about. It is where the rider is until they move the map somewhere else.
struct CityLook: Sendable, Equatable {
  /// The map is still on the rider while they are this close to its middle: map units, or points on screen if that is more.
  static let atRider = 10.0, atRiderPoints = 30.0
  /// Map units that the middle of the map has to move to be a new place.
  static let newPlace = 1.0

  /// Where the map was moved to, when the rider isn't there.
  private(set) var place: CityPlanner.Place?
  /// The middle of the map when that was last decided. Without one, wherever the map rests next.
  private(set) var settled: CityPlanner.Point?

  private static func distance(_ a: CityPlanner.Point, _ b: CityPlanner.Point) -> Double { hypot(a.x - b.x, a.y - b.y) }

  func isSettled(at middle: CityPlanner.Point) -> Bool { settled.map { Self.distance($0, middle) < Self.newPlace } ?? true }

  static func onRider(_ middle: CityPlanner.Point, rider: CityPlanner.Point?, scale: Double) -> Bool {
    rider.map { distance($0, middle) <= max(atRider, atRiderPoints / scale) } ?? false
  }

  mutating func look(at place: CityPlanner.Place?, middle: CityPlanner.Point) {
    self.place = place
    settled = middle
  }

  /// The map was moved for the rider, so where it is now says nothing about where they want to look.
  mutating func settle(at middle: CityPlanner.Point?) { settled = middle }
}

extension CityPlanner {
  /// One line to one destination, at the stop nearest the rider.
  struct NearbyLine: Decodable, Sendable, Equatable {
    /// Whole minutes until the rider has to set off for the first of `times`. For a place they only look at, until it goes.
    let leave: Int
    /// The next departures, soonest first: those that the rider can still walk to, or all for a place they only look at.
    let times: [Arrival]
  }

  struct NearbyStop: Decodable, Sendable, Equatable, Identifiable {
    let name: String
    let x, y: Double
    /// Minutes on foot.
    let walk: Int
    let lines: [NearbyLine]
    /// Two corners can share a name.
    var id: String { "\(name)@\(x),\(y)" }
    var place: Place { Place(name: name, detail: "Station", x: x, y: y) }
  }
}

/// A line's row in the list of what leaves nearby.
struct CityNearbyRow: Sendable, Identifiable {
  let arrival: CityPlanner.Arrival
  let title, first, next, spoken: String
  let tone: DepartureTone
  var id: String { "\(arrival.mode):\(arrival.line):\(title):\(arrival.direction)" }

  /// Nil for a line without departures, which the planner doesn't send.
  /// Where the rider is only `looking`, it says when they come and not when to set off.
  init?(_ line: CityPlanner.NearbyLine, looking: Bool = false) {
    guard let soonest = line.times.first else { return nil }
    arrival = soonest
    title = shortSign(soonest.destination)
    // As on a station's board: Muni's own predictions are live, a waiting Caltrain's times are
    // its timetable's, and everything else is an estimate.
    let departs = soonest.scheduled == true ? "departs " + clockTime(soonest.at) : nil
    let sure = soonest.live || departs != nil
    tone = soonest.live ? .live : departs == nil ? .estimated : .scheduled
    let about = sure ? "" : "~"
    let minutes = line.times.map { "\(soonest.live && !$0.live ? "~" : "")\($0.minutes)" }
    let times = minutes.joined(separator: ", ")
    let arriving = departs ?? "arrives in \(soonest.live ? "" : "about ")\(times.replacingOccurrences(of: "~", with: "about ")) \(times == "1" ? "minute" : "minutes")"
    if looking {
      first = soonest.minutes == 0 ? "Now" : "\(about)\(soonest.minutes) min"
      next = departs ?? (minutes.count > 1 ? "then \(minutes.dropFirst().joined(separator: ", ")) min" : "")
      spoken = arriving
      return
    }
    first = line.leave == 0 ? "Leave now" : "Leave in \(about)\(line.leave) min"
    next = departs ?? "arrives \(about)\(times) min"
    spoken = (line.leave == 0 ? "leave now" : "leave in \(sure ? "" : "about ")\(line.leave) \(line.leave == 1 ? "minute" : "minutes")")
      + ", " + arriving
  }
}
