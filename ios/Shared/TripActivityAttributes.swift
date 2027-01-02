import ActivityKit
import Foundation

/// The Live Activity for one chosen trip option. Compiled into both the app and the widget extension.
/// The static part names the trip; the content state carries what a refresh (or, later, an APNs
/// push from the Worker) can change.
struct TripActivityAttributes: ActivityAttributes {
  /// One stage of an All SF trip: what to do, and the time left to do it. Never send GPS
  /// coordinates, route geometry or a saved location to the widget.
  struct CityStage: Codable, Hashable, Sendable {
    /// The line's badge, or "" for a walk.
    let badge: String
    let background, foreground: RGB
    /// Over the title. Clock times, never minutes: nothing updates it while the phone is locked.
    let kicker: String
    let title, detail: String
    /// What the countdown runs to, and what that is: "to be there".
    let until: Date
    let unit: String
    /// The leg of the trip it belongs to.
    let leg: Int
    /// For a ride with a train in sight: what the train says on its front, and the two lines under that.
    var sign: String? = nil
    var first: String? = nil
    var second: String? = nil
    /// The ride has been called off, so there is nothing to count down to. Only the new home's card says so.
    var off: Bool? = nil
  }

  /// An All SF trip on the Lock Screen. `next` takes over by itself at `turn`, with no signal and
  /// without the app, though the system can be a minute or two late.
  struct CityTrip: Codable, Hashable, Sendable {
    var now: CityStage
    var next: CityStage?
    /// When that is.
    var turn: Date
    /// The minutes of each leg, for the bar.
    let legs: [Int]
    /// "Next M 9:55", or "".
    let later: String
    var destination: String
  }

  struct ContentState: Codable, Hashable, Sendable {
    /// When the vehicle is predicted at the boarding stop, on the phone's clock.
    var boardAt: Date
    /// When it is predicted at the destination, on the phone's clock.
    var arriveAt: Date
    /// Number painted on the vehicle, "" when unknown.
    var vehicleLabel: String
    /// "live", "estimated" or "assigned", as TripOption.status.
    var status: String
    /// Where the vehicle is now, as the trip list says it.
    var whereText: String
    var city: CityTrip? = nil
    /// The system draws the activity again at this moment, marked stale.
    var staleDate: Date { city?.turn ?? (boarded() ? arriveAt.addingTimeInterval(120) : boardAt) }

    /// Whether a Market Street ride should have left the rider's stop.
    func boarded(at now: Date = .now) -> Bool { boardAt <= now }

    func stage(stale: Bool) -> CityStage? {
      guard let city else { return nil }
      return stale ? city.next ?? city.now : city.now
    }

    /// An update from the Worker leaves out where the trip ends, as only the phone knows.
    func ending(at place: String) -> Self {
      guard var city, city.destination.isEmpty else { return self }
      func named(_ stage: CityStage) -> CityStage {
        stage.title.isEmpty ? stage.titled("Walk to \(place.isEmpty ? "your destination" : place)") : stage
      }
      city.now = named(city.now)
      city.next = city.next.map(named)
      city.destination = place
      var state = self
      state.city = city
      return state
    }

    /// The same but for a few seconds, which are not worth an update.
    func matches(_ other: Self) -> Bool {
      guard var a = city, let b = other.city else { return self == other }
      func close(_ a: Date, _ b: Date) -> Bool { abs(a.timeIntervalSince(b)) < 5 }
      guard close(a.now.until, b.now.until), close(a.turn, b.turn), close(arriveAt, other.arriveAt), a.next == nil && b.next == nil
        || close(a.next?.until ?? .distantPast, b.next?.until ?? .distantFuture) else { return false }
      a.now = a.now.at(b.now.until)
      a.turn = b.turn
      if let until = b.next?.until { a.next = a.next?.at(until) }
      return a == b
    }
  }

  /// Whether this is an All SF trip's.
  var isCity: Bool { originId.isEmpty }

  var tripId: String
  /// "N", "5R", or "Y".
  var badge: String
  var lineName: String

  /// Live Activities created before line badges stored the agency in this field.
  var displayedBadge: String {
    Self.resolve(badge, lineName: lineName)
  }

  static func resolve(_ badge: String, lineName: String) -> String {
    guard badge == "BART" else { return badge }
    let line = lineName.hasSuffix(" Line") ? String(lineName.dropLast(5)) : lineName
    return BadgeShape.bartLabels[line] ?? badge
  }

  var badgeColor: RGB
  var badgeTextColor: RGB
  var headsign: String
  var originId: String
  var originName: String
  var destinationId: String
  var destinationName: String
  /// "train", "bus", "car" or "BART".
  var vehicleKind: String
  /// The new home's card. Nil in an activity from before there was one.
  var phone: Bool? = nil
}

extension TripActivityAttributes.CityStage {
  func at(_ until: Date) -> Self {
    .init(badge: badge, background: background, foreground: foreground, kicker: kicker, title: title, detail: detail,
          until: until, unit: unit, leg: leg, sign: sign, first: first, second: second, off: off)
  }

  func titled(_ title: String) -> Self {
    .init(badge: badge, background: background, foreground: foreground, kicker: kicker, title: title, detail: detail,
          until: until, unit: unit, leg: leg, sign: sign, first: first, second: second, off: off)
  }
}

extension TripActivityAttributes.ContentState {
  var statusLabel: String {
    switch status {
    case "live": "Live"
    case "estimated": "Estimated"
    default: "Assigned"
    }
  }

  var vehicleText: String { vehicleLabel.isEmpty ? "" : "#\(vehicleLabel)" }
}
