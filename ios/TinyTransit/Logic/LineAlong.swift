// The card's line on either map: its stops, and the vehicles either side of the card's own.
// Same design as CardLine in web/src/ui/vehicle-card.ts.
import Foundation

struct LineAlong: Sendable, Equatable {
  struct Near: Sendable, Equatable, Identifiable {
    let id: String
    let title: String
    /// The stop it is closest to.
    let stop: String?
    /// "8 min behind", from when each of the two comes to a stop that both still have ahead.
    var gap: String? = nil
    /// The place in `stops` of the one that it is listed after. -1 is before them all.
    var after: Int? = nil
    /// "To Ocean Beach", or the way that it heads when it says no more.
    var toward: String { title.lowercased().hasSuffix("bound") || title.hasPrefix("Heading") ? title : "To " + title }
  }
  /// When the card's vehicle comes to a stop.
  struct Time: Sendable, Equatable {
    let minutes, clock: String
  }
  /// The way back to the vehicle whose card was opened first.
  struct Back: Sendable, Equatable {
    let id: String
    let text: String
    /// "2 ahead", or "" when it is on another run.
    let place: String
  }

  var stops: [String]
  /// False when the direction is unknown, so the stops are in no particular order.
  var ordered: Bool
  /// Only the stops on Market Street's map are listed.
  var onMap = false
  /// Nearest first.
  var ahead: [Near]
  var behind: [Near]
  var back: Back?
  /// The stops still to come, by their place in `stops`.
  var times: [Int: Time] = [:]
  /// "train", "bus" and so on.
  var kind = "train"

  /// The stop that it comes to next. Nil while that isn't known, and without an order.
  var here: Int? { ordered ? times.keys.min() : nil }

  /// How far apart two vehicles are at the first stop that both still come to. Nil without one.
  /// From the minutes that are on screen, so that the two never disagree.
  static func gap(_ next: [CityPlanner.NextStop], _ other: [CityPlanner.NextStop], estimated: Bool) -> (minutes: Int, about: Bool)? {
    // A stop that either still passes twice doesn't say which time is meant.
    let twice = { (stops: [CityPlanner.NextStop], id: String) in stops.count { $0.id == id } > 1 }
    for stop in next where !twice(next, stop.id) && !twice(other, stop.id) {
      guard let theirs = other.first(where: { $0.id == stop.id }) else { continue }
      let sure = { (s: CityPlanner.NextStop) in s.predicted || s.scheduled == true }
      return (theirs.minutes - stop.minutes, estimated || !sure(stop) || !sure(theirs))
    }
    return nil
  }

  /// Where each of `next` is in `stops`, from the far end, as a line can call at two stops of one name,
  /// or twice at the same one.
  static func places(_ next: [CityPlanner.NextStop], in stops: [CityPlanner.Followers.Stop]) -> [Int: CityPlanner.NextStop] {
    var found: [Int: CityPlanner.NextStop] = [:], end = stops.count
    for stop in next.reversed() {
      let left = stops[..<end]
      guard let i = left.lastIndex(where: { $0.name == stop.name && hypot($0.x - stop.x, $0.y - stop.y) < 1 }) ?? left.lastIndex(where: { $0.name == stop.name }) else { continue }
      found[i] = stop
      end = i
    }
    return found
  }

  /// `opened` is nil once that vehicle has gone.
  static func back(to opened: String?, from id: String, kind: String, ahead: [Near], behind: [Near]) -> Back? {
    guard let opened, opened != id else { return nil }
    let place = if let i = ahead.firstIndex(where: { $0.id == opened }) { "\(i + 1) ahead" }
      else if let i = behind.firstIndex(where: { $0.id == opened }) { "\(i + 1) behind" }
      else { "" }
    return Back(id: opened, text: "Back to the \(kind) you opened", place: place)
  }
}
