// What leaves near the rider, and when to set off for it. See shared/src/city-nearby.ts.
import Foundation

extension CityPlanner {
  /// One line to one destination, at the stop nearest the rider.
  struct NearbyLine: Decodable, Sendable, Equatable {
    /// Whole minutes until the rider has to set off for the first of `times`.
    let leave: Int
    /// The next departures that the rider can still walk to, soonest first.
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
  init?(_ line: CityPlanner.NearbyLine) {
    guard let soonest = line.times.first else { return nil }
    arrival = soonest
    title = shortSign(soonest.destination)
    // As on a station's board: Muni's own predictions are live, a waiting Caltrain's times are
    // its timetable's, and everything else is an estimate.
    let departs = soonest.scheduled == true ? "departs " + clockTime(soonest.at) : nil
    let sure = soonest.live || departs != nil
    tone = soonest.live ? .live : departs == nil ? .estimated : .scheduled
    let about = sure ? "" : "~"
    let times = line.times.map { "\(soonest.live && !$0.live ? "~" : "")\($0.minutes)" }.joined(separator: ", ")
    first = line.leave == 0 ? "Leave now" : "Leave in \(about)\(line.leave) min"
    next = departs ?? "arrives \(about)\(times) min"
    spoken = (line.leave == 0 ? "leave now" : "leave in \(sure ? "" : "about ")\(line.leave) \(line.leave == 1 ? "minute" : "minutes")")
      + ", " + (departs ?? "arrives in \(soonest.live ? "" : "about ")\(times.replacingOccurrences(of: "~", with: "about ")) \(times == "1" ? "minute" : "minutes")")
  }
}
