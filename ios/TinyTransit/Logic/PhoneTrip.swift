// A trip under way on the phone's new home: what its sheet says, and what the rider may want to change. The website
// has the same in web/src/home/ride.ts.
import Foundation

/// What the sheet says about the part of the trip that the rider is at.
struct PhoneTrip: Equatable {
  enum Stage: Sendable { case depart, aboard, transfer, last, off }
  /// What the rider's button can say: that they are on the vehicle, off it, or there.
  enum Does: Sendable { case board, exit, finish }

  let stage: Stage
  /// The ride that the line's badge and sign are for.
  let ride: CityPlanner.Leg?
  let small, title: String
  /// "Arrive 10:17 AM", or "" once that has passed.
  let arrive: String
  let press: String
  let does: Does

  /// `off`: the rider has got off the last ride, with nowhere left to walk. `name` is where the trip goes.
  init(_ trip: CityPlanner.Trip, _ progress: TripProgress, off: Bool, to name: String, now: Double) {
    let rides = trip.rides, last = rides.last
    let end = trip.arriveAt
    let arrive = last != nil && last?.startAt == nil ? "Arrival time not known yet" : end.map { "Arrive \(Self.time($0, last))" } ?? ""
    guard !off, let ride = Self.ride(trip, progress) else {
      let walk = !off && trip.legs.indices.contains(progress.step) ? trip.legs[progress.step] : nil
      self.init(stage: .off, ride: last, small: last == nil ? plural(trip.legs.first?.minutes ?? 0, "minute") : walk == nil ? "Check for your belongings" : "Walk to \(name)",
                title: last.map { "Get off at \($0.to)" } ?? "Walk to \(name)", arrive: (end ?? now) <= now ? "" : arrive, press: "Finish trip", does: .finish)
      return
    }
    if progress.aboard {
      let left = ride.calls?.filter { $0.passed > now }.count ?? ride.stops
      if let next = trip.legs.dropFirst(progress.step + 1).first(where: { !$0.walking }) {
        self.init(stage: .aboard, ride: ride, small: "Then transfer to \(shortSign(next.destination))", title: "Get off at \(ride.to)", arrive: arrive, press: "At my stop", does: .exit)
      } else if left > 1 {
        self.init(stage: .aboard, ride: ride, small: "\(left) stops to go", title: "Ride toward \(ride.to)", arrive: arrive, press: "At my stop", does: .exit)
      } else {
        self.init(stage: .last, ride: ride, small: "Get ready to exit", title: "Next · \(ride.to)", arrive: arrive, press: "Getting off", does: .exit)
      }
      return
    }
    let change = trip.legs.prefix(progress.step).contains { !$0.walking }, walk = trip.legs[progress.step]
    let when = ride.startAt.map { "\(change ? "Board at" : "Depart") \(Self.time($0, ride))" } ?? "No departure confirmed yet"
    self.init(stage: change ? .transfer : .depart, ride: ride, small: walk.walking && walk.minutes > 0 ? "\(when) · \(walk.minutes) min walk" : when,
              title: "\(change ? "Transfer" : "Board") at \(ride.from)", arrive: arrive, press: "I’m on board", does: .board)
  }

  private init(stage: Stage, ride: CityPlanner.Leg?, small: String, title: String, arrive: String, press: String, does: Does) {
    (self.stage, self.ride, self.small, self.title, self.arrive, self.press, self.does) = (stage, ride, small, title, arrive, press, does)
  }

  /// The ride that the rider is on, waits for or walks to. Nil on the last walk.
  static func ride(_ trip: CityPlanner.Trip, _ progress: TripProgress) -> CityPlanner.Leg? {
    trip.legs.dropFirst(progress.step).first { !$0.walking }
  }

  /// BART's times and those worked out from where a vehicle is are estimates.
  private static func time(_ at: Double, _ ride: CityPlanner.Leg?) -> String {
    ride?.live == false && ride?.scheduled != true ? "about \(clockAndHalf(at))" : clockAndHalf(at)
  }

  /// "8:52 AM train canceled", or "8:52 AM bus skips Haight St & Pierce St"
  static func off(_ ride: CityPlanner.Leg, skips: String?) -> String {
    "\(ride.startAt.map { "\(clockAndHalf($0)) " } ?? "")\(noun(ride)) \(skips.map { "skips \($0)" } ?? "canceled")"
  }

  /// "train", "bus" or what the city calls it.
  static func noun(_ ride: CityPlanner.Leg) -> String {
    switch ride.mode {
    case "bus": "bus"
    case "cable": "cable car"
    case "f": "streetcar"
    default: "train"
    }
  }
}

/// Another vehicle for one of the rides, and the trip as it would be then. Nothing changes until the rider says so.
struct TripChange: Equatable, Sendable {
  /// Their own ride, which may have gone without them, or the connection after it.
  enum Of: String, Hashable, Sendable { case own, connection }
  /// The leg whose vehicle would be another.
  let step: Int
  /// When the rider can be at a connection's stop.
  var arrive: Double? = nil
  /// The reports show that it is missed. Otherwise it may be.
  let missed: Bool
  /// The agency has called it off.
  var off = false
  var trip: CityPlanner.Trip? = nil

  /// Seconds after a ride was due to leave for which the rider may still be standing there.
  static let leftBehind = 600.0

  /// Until the rider is aboard the ride that it is for, or past it, or the other vehicle has gone as well.
  func isOpen(_ progress: TripProgress, now: Double) -> Bool {
    guard step > progress.step || (step == progress.step && !progress.sure) else { return false }
    guard !off, let trip, trip.legs.indices.contains(step), let at = trip.legs[step].startAt else { return true }
    return at > now
  }

  /// One that is called off stays so when the one after it has left too.
  func current(_ progress: TripProgress, now: Double) -> TripChange? {
    guard isOpen(progress, now: now) else { return nil }
    var change = self
    if off, let trip, trip.legs.indices.contains(step), (trip.legs[step].startAt ?? 0) <= now { change.trip = nil }
    return change
  }

  /// Seconds between the timetable and the live bus that it turns out to be, as the planner has it.
  private static let same = 300.0
  /// Whether a ride is still on the vehicle that the rider agreed to. One that nobody knew has none to keep to.
  static func keeps(_ was: CityPlanner.Leg, _ now: CityPlanner.Leg) -> Bool {
    if !was.vehicleId.isEmpty { return now.vehicleId == was.vehicleId }
    guard was.scheduled == true, let due = was.startAt else { return true }
    guard now.line == was.line, let at = now.startAt else { return false }
    let off = abs(at - due)
    if now.vehicleId.isEmpty { return off <= 1 }
    // On a frequent line the next one is as close as a live bus that runs late, so that has to be nearest to theirs.
    return off <= same && was.later?.contains { ($0.line ?? was.line) == was.line && abs(at - $0.startAt) < off } != true
  }

  /// Whether a bus that was due by the timetable is on the map now, and still on its way to the rider.
  static func turnedUp(_ was: CityPlanner.Leg, _ now: CityPlanner.Leg, now at: Double) -> Bool {
    !now.vehicleId.isEmpty && keeps(was, now) && (now.startAt ?? 0) + TripProgress.grace >= at
  }

  /// The planner takes another vehicle as soon as a connection can't be made. Here the rider keeps the one they agreed
  /// to, with its own latest times from `alone`, and hears of the other.
  @MainActor static func keepingOwn(_ before: CityPlanner.Trip, latest: CityPlanner.Trip, step: Int, now: Double, off: Set<Int> = [], said: (CityPlanner.Leg) -> RideSaid? = { _ in nil },
                         seen: (CityPlanner.Leg) -> Bool, alone: (CityPlanner.Leg) async -> CityPlanner.Leg?,
                         go: (CityPlanner.Trip) async -> CityPlanner.Trip? = { $0 }) async -> (trip: CityPlanner.Trip, change: TripChange?) {
    guard before.legs.count == latest.legs.count,
          let current = before.legs.indices.first(where: { $0 >= step && !before.legs[$0].walking }),
          let at = latest.legs.indices.first(where: { i in
            i >= current && !latest.legs[i].walking && (i == off.min() || !keeps(before.legs[i], latest.legs[i]))
          }) else { return (latest, nil) }
    var legs = Array(latest.legs[..<at])
    let arrive = legs.last?.endAt ?? now
    for (i, leg) in before.legs.enumerated().dropFirst(at) {
      // A live bus near its time is another.
      if off.contains(i) {
        legs.append(leg)
      } else if leg.walking {
        var walk = leg
        let start = legs.last?.endAt ?? now
        (walk.startAt, walk.endAt) = (start, start + (leg.endAt ?? 0) - (leg.startAt ?? 0))
        legs.append(walk)
      } else if !leg.vehicleId.isEmpty || leg.scheduled == true, let own = await alone(leg), keeps(leg, own) {
        var next = leg
        (next.startAt, next.endAt, next.predicted, next.calls, next.later, next.train) = (own.startAt, own.endAt, own.predicted, own.calls, own.later, own.train)
        // A bus from the timetable has turned up.
        (next.vehicleId, next.scheduled, next.destination) = (own.vehicleId, own.scheduled, own.destination)
        legs.append(next)
      } else {
        legs.append(leg)
      }
    }
    let end = legs.last?.endAt ?? now
    let trip = CityPlanner.Trip(legs: legs, minutes: max(0, Int(((end - now) / 60).rounded())), walking: latest.walking, live: latest.live)
    if let called = off.min() {
      return (trip, await instead(of: called, before: before, latest: latest, own: legs, step: step, now: now, said: said, alone: alone, go: go))
    }
    guard let board = legs[at].startAt else { return (trip, nil) }
    let other = latest.legs[at], known = other.timed
    // A sooner one than theirs is no reason to change, and nor is one that is at the rider's stop just now.
    if (at == step && board <= now) || (known && other.startAt ?? 0 <= board) { return (trip, nil) }
    return (trip, TripChange(step: at, arrive: arrive, missed: seen(legs[at]) && board < arrive, trip: known ? latest : nil))
  }
}

/// The trip under way as this phone keeps it, for when the app is opened again. It goes with the trip, and with the account.
struct KeptTrip: Codable, Equatable {
  static let key = "phoneTrip"
  /// Seconds after it was due to end for which a trip is still worth coming back to.
  static let over = 2 * 3600.0

  let id: String
  let from, to: CityPlanner.Place
  let trip: CityPlanner.Trip
  let step: Int
  let aboard, sure, off: Bool
  /// The rides that an agency has called off. An answer that is late or leaves one out doesn't bring it back.
  var calledOff: [TripOff]? = nil

  func save(_ defaults: UserDefaults) {
    if let data = try? JSONEncoder().encode(self) { defaults.set(data, forKey: Self.key) }
  }

  /// One that can't be read, or that ended long ago, is none.
  static func read(_ defaults: UserDefaults, now: Double) -> KeptTrip? {
    guard let data = defaults.data(forKey: key) else { return nil }
    if let kept = try? JSONDecoder().decode(Self.self, from: data), kept.trip.legs.indices.contains(kept.step), let end = kept.trip.arriveAt, now - end < over { return kept }
    forget(defaults)
    return nil
  }

  static func forget(_ defaults: UserDefaults) { defaults.removeObject(forKey: key) }
}

/// Does what the button said when the rider went for it, as the clock can change it under their finger.
struct PhonePress {
  /// Just after the words have changed, a press is for what they said before.
  static let settles = 1.2
  /// A double tap is one press.
  static let twice = 0.5

  private var said: PhoneTrip.Does?
  private var turned = -Double.infinity
  private var pressed = -Double.infinity

  /// The button now says this. `at` is on a clock that only goes on.
  mutating func says(_ does: PhoneTrip.Does, at: Double) {
    if said == .board, does == .exit { turned = at }
    said = does
  }

  /// What to do about a press on a button that says `does`. Nil for the second tap of two.
  mutating func press(_ does: PhoneTrip.Does, at: Double) -> PhoneTrip.Does? {
    guard at - pressed >= Self.twice else { return nil }
    let meant = does == .exit && at - turned < Self.settles ? PhoneTrip.Does.board : does
    (pressed, turned, said) = (at, -.infinity, nil)
    return meant
  }
}
