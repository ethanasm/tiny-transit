import Foundation

/// A trip on the All SF map, as shared/src/city-planner.ts gives it.
extension CityPlanner {
  /// Another vehicle of the same line and direction. Server times, unix seconds.
  struct Boarding: Codable, Sendable, Equatable {
    let vehicleId: String
    let startAt, endAt: Double
  }

  struct Call: Codable, Sendable, Equatable {
    let name: String
    let at: Double
  }

  struct Leg: Codable, Sendable, Equatable {
    let kind, from, to, line, mode, destination: String
    var vehicleId: String
    let path: [Point]
    let minutes, stops, wait: Int
    let metres: Double
    /// Server times, unix seconds: a walk's first and last step, or boarding and getting off. The
    /// first walk starts when the rider has to leave, or now if that has passed.
    var startAt: Double? = nil
    var endAt: Double? = nil
    /// Minutes from the street to the platform.
    var platform: Int? = nil
    /// Both times come from the agency's predictions.
    var predicted: Bool? = nil
    /// The stops ahead on a ride, the last being where to get off.
    var calls: [Call]? = nil
    /// Who comes after, soonest first.
    var later: [Boarding]? = nil

    var walking: Bool { kind == "walk" }
    /// A vehicle is on its way for this ride, so its times are worth counting down to.
    var tracked: Bool { !walking && !vehicleId.isEmpty && startAt != nil && endAt != nil }

    /// The same ride on the next vehicle, or nil when none is in sight.
    var onNext: Leg? {
      guard let next = later?.first else { return nil }
      var leg = self
      leg.vehicleId = next.vehicleId
      leg.startAt = next.startAt
      leg.endAt = next.endAt
      leg.later = Array((later ?? []).dropFirst())
      let shift = next.startAt - (startAt ?? next.startAt)
      leg.calls = calls?.map { Call(name: $0.name, at: $0.at + shift) }
      return leg
    }
  }

  struct Trip: Codable, Sendable, Equatable {
    var legs: [Leg]
    let minutes, walking: Int
    let live: Bool

    var rides: [Leg] { legs.filter { !$0.walking } }
    var vehicleIDs: Set<String> { Set(rides.map(\.vehicleId).filter { !$0.isEmpty }) }
    var firstBoardIsLive: Bool { rides.first.map { !$0.vehicleId.isEmpty } ?? false }
    var boardAfter: Int? {
      guard let ride = rides.first else { return nil }
      return legs.prefix(while: \.walking).reduce(ride.wait) { $0 + $1.minutes }
    }
    /// Server time, unix seconds.
    var arriveAt: Double? { legs.last?.endAt }

    /// Keep the selected route through the next set of live estimates.
    func follows(_ other: Trip) -> Bool {
      rides.count == other.rides.count && zip(rides, other.rides).allSatisfy {
        $0.line == $1.line && $0.from == $1.from && $0.to == $1.to
      }
    }
  }
}

/// Where the rider is along the trip they started. It moves on by itself while the app is open;
/// the buttons under the trip put it right when it guesses wrong.
struct TripProgress: Equatable {
  var step = 0
  /// On the vehicle of leg `step`, rather than waiting for it.
  var aboard = false
  /// Why the trip changed under the rider.
  var notice: String?
  /// The minutes left of the walk when the phone last knew where it was, and when that was.
  private var walk: (minutes: Int, at: Double)?
  private var firstWalk: Int?

  static func == (a: Self, b: Self) -> Bool {
    a.step == b.step && a.aboard == b.aboard && a.notice == b.notice && a.walk?.minutes == b.walk?.minutes && a.walk?.at == b.walk?.at
  }

  /// Seconds after a vehicle is due before it counts as gone.
  static let grace = 20.0
  /// Closer than this to a stop, on foot, is there.
  static let arrived = 60.0

  /// The rider has set off: there is less to walk than there was.
  var underway: Bool { firstWalk.map { first in walk.map { $0.minutes < first } ?? false } ?? false }

  /// Moves on along `trip`, whose times are as of `now`. `located` is whether its walk was measured
  /// from where the phone is. Returns the trip, on its next train if the rider missed one.
  mutating func advance(_ trip: CityPlanner.Trip, now: Double, located: Bool) -> CityPlanner.Trip {
    var trip = trip
    while trip.legs.indices.contains(step) {
      let leg = trip.legs[step]
      let last = step + 1 == trip.legs.count
      if leg.walking {
        if located {
          if firstWalk == nil { firstWalk = leg.minutes }
          walk = (leg.minutes, now)
          if leg.metres < Self.arrived, !last {
            next()
            continue
          }
        }
        guard !last else { break }
        let ride = trip.legs[step + 1]
        guard ride.tracked, let at = ride.startAt, now > at + Self.grace else { break }
        // Seen well short of the station as the train left: it went without them.
        if let walk, abs(walk.at - at) < 60, walk.minutes >= 2 {
          guard let caught = ride.onNext else { break }
          trip.legs[step + 1] = caught
          notice = "You missed that one. This is the next \(ride.line)."
          break
        }
        next()
        aboard = true
        continue
      }
      if !aboard {
        guard leg.tracked, let at = leg.startAt, now > at + Self.grace else { break }
        aboard = true
        continue
      }
      guard let end = leg.endAt, now > end + Self.grace, !last else { break }
      next()
    }
    return trip
  }

  /// On to the next leg.
  private mutating func next() {
    step += 1
    aboard = false
    walk = nil
    firstWalk = nil
    notice = nil
  }

  /// The rider says that this part is done.
  mutating func done(in trip: CityPlanner.Trip) {
    guard trip.legs.indices.contains(step) else { return }
    if !trip.legs[step].walking, !aboard { aboard = true } else if step + 1 < trip.legs.count { next() }
    notice = nil
  }

  /// Back to the part before.
  mutating func back(in trip: CityPlanner.Trip) {
    notice = nil
    if aboard { aboard = false; return }
    guard step > 0 else { return }
    step -= 1
    aboard = !trip.legs[step].walking
    walk = nil
    firstWalk = nil
  }

  /// The rider says that their train left without them. False when no other is in sight.
  mutating func missed(in trip: inout CityPlanner.Trip) -> Bool {
    let ride = trip.legs.indices.contains(step) && trip.legs[step].walking ? step + 1 : step
    guard trip.legs.indices.contains(ride), let caught = trip.legs[ride].onNext else { return false }
    trip.legs[ride] = caught
    aboard = false
    notice = nil
    return true
  }
}

/// What the rider has to do next, and how long they have: one number at each stage of a trip.
struct TripStage: Equatable {
  enum Kind { case go, wait, ride, walk, arrived }
  enum Tone { case plain, good, hurry }

  var kind: Kind
  /// Over the number: "Leave in 3 min".
  var kicker: String
  var tone: Tone
  /// "8 min" or "3 stops".
  var number: String
  /// "Be at Church by 9:46".
  var title: String
  var detail: String
  /// What to do if they miss it.
  var fallback: String?
  /// The button that says this part is done.
  var done: String

  /// Whole minutes, never more than there are.
  private static func left(_ at: Double, _ now: Double) -> String {
    let minutes = minutesUntil(at, now: now)
    return minutes == 0 ? "Now" : "\(minutes) min"
  }

  private static func toward(_ ride: CityPlanner.Leg, _ badge: String) -> String {
    ride.mode == "train" ? "Caltrain toward \(ride.destination)" : "\(badge) toward \(ride.destination)"
  }

  static func certainty(_ ride: CityPlanner.Leg, fresh: Bool) -> String {
    !fresh ? "Updating…" : ride.predicted == true ? "Live" : "Live estimate"
  }

  /// `badge` names a line as its badge does. `fresh` is false while the reports are old.
  static func of(_ trip: CityPlanner.Trip, _ progress: TripProgress, now: Double, fresh: Bool = true,
                 badge: (CityPlanner.Leg) -> String) -> TripStage? {
    guard trip.legs.indices.contains(progress.step) else { return nil }
    let leg = trip.legs[progress.step]
    let last = progress.step + 1 == trip.legs.count
    let ride = leg.walking ? (last ? nil : trip.legs[progress.step + 1]) : leg
    var fallback: String?
    if let ride, !progress.aboard, let next = ride.later?.first {
      fallback = "Miss it? The next \(badge(ride)) is at \(clockTime(next.startAt))."
    }

    guard let ride else {
      let end = leg.endAt ?? now
      if leg.metres < TripProgress.arrived || now > end + 120 {
        return TripStage(kind: .arrived, kicker: "", tone: .plain, number: "You’re there", title: leg.to, detail: "", done: "Finish")
      }
      return TripStage(kind: .walk, kicker: trip.legs.count == 1 ? "Walk" : "Last part", tone: .plain, number: left(end, now),
                       title: "Walk to \(leg.to)", detail: "\(leg.minutes) min · \(miles(leg.metres))", done: "Finish")
    }

    if progress.aboard {
      let end = ride.endAt ?? now
      let ahead = (ride.calls ?? []).filter { $0.at > now }
      let off = "Get off at \(ride.to)"
      let time = "At \(clockTime(end)) · \(certainty(ride, fresh: fresh))"
      if ahead.count > 1 {
        return TripStage(kind: .ride, kicker: "Next stop: \(ahead[0].name)", tone: .plain, number: "\(ahead.count) stops",
                         title: off, detail: time, done: "I got off")
      }
      return TripStage(kind: .ride, kicker: "Get off next", tone: .hurry, number: left(end, now), title: off, detail: time, done: "I got off")
    }

    guard ride.tracked, let board = ride.startAt else {
      let what = "No \(badge(ride)) in sight yet, so this is a guess"
      if leg.walking {
        return TripStage(kind: .go, kicker: "Leave now", tone: .plain, number: "\(leg.minutes) min", title: "Walk to \(ride.from)",
                         detail: what, done: "I’m at the station")
      }
      return TripStage(kind: .wait, kicker: "Waiting", tone: .plain, number: "~\(ride.wait) min", title: toward(ride, badge(ride)),
                       detail: what, done: "I’m on board")
    }

    if !leg.walking {
      return TripStage(kind: .wait, kicker: certainty(ride, fresh: fresh), tone: fresh ? .good : .plain, number: left(board, now),
                       title: toward(ride, badge(ride)), detail: "Leaves \(ride.from) at \(clockTime(board))", fallback: fallback, done: "I’m on board")
    }

    // Seconds in hand once they have walked there and gone down to the platform.
    let spare = board - now - Double((leg.minutes + (ride.platform ?? 0)) * 60)
    let kicker: String
    let tone: Tone
    if spare < -120 {
      (kicker, tone) = ("You’ll probably miss it", .hurry)
    } else if spare < 0 {
      (kicker, tone) = ("Hurry", .hurry)
    } else if progress.underway || progress.step > 0 {
      (kicker, tone) = spare < 60 ? ("On time, just", .good) : ("On time, \(Int(spare / 60)) min to spare", .good)
    } else {
      (kicker, tone) = spare < 60 ? ("Leave now", .good) : ("Leave in \(Int(spare / 60)) min", .good)
    }
    let platform = (ride.platform ?? 0) > 0 ? " + \(ride.platform ?? 0) min to the platform" : ""
    return TripStage(kind: .go, kicker: kicker, tone: tone, number: left(board, now), title: "Be at \(ride.from) by \(clockTime(board))",
                     detail: "\(leg.minutes) min walk\(platform)", fallback: fallback, done: "I’m at the station")
  }

  static func miles(_ metres: Double) -> String { String(format: "%.2f mi", metres / 1609.344) }
}
