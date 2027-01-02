import Foundation

/// A trip on the All SF map, as shared/src/city-planner.ts gives it.
extension CityPlanner {
  /// Another vehicle between the same two stops, with what its ride has of its own if it may be of
  /// another line. Server times, unix seconds.
  struct Boarding: Codable, Sendable, Equatable {
    let vehicleId: String
    let startAt, endAt: Double
    var line: String? = nil
    var destination: String? = nil
    var path: [Point]? = nil
    var minutes: Int? = nil
    var stops: Int? = nil
    var metres: Double? = nil
    var predicted: Bool? = nil
    var calls: [Call]? = nil
    var train: Sighting? = nil
    /// From the timetable.
    var scheduled: Bool? = nil
  }

  /// Where a train is, by its last report. See `Sighting` in shared/src/city-planner.ts.
  struct Sighting: Codable, Sendable, Equatable {
    /// "At Castro" or "Between Castro and Church".
    let `where`: String
    /// Its stops from there to where the rider boards, that one included.
    var away: Int? = nil
    /// Unix seconds of the report.
    let time: Double
    /// Worked out from predictions, as BART gives no positions.
    var estimated: Bool? = nil
    /// It has yet to begin the trip that the rider takes, or to come onto the map.
    var waiting: Bool? = nil
    /// While `waiting`: `where` is on the trip that it finishes first.
    var finishing: Bool? = nil
    /// Its line from there to where the rider boards.
    var path: [Point]
  }

  struct Call: Codable, Sendable, Equatable {
    let name: String
    let at: Double
    /// Where the train was last seen, it can't have got there before this. Only sent when later than `at`.
    var by: Double? = nil

    /// When to count the stop as passed.
    var passed: Double { max(at, by ?? at) }
  }

  struct Leg: Codable, Sendable, Equatable {
    let kind, from: String
    var to, line: String
    var mode: String
    var destination: String
    var vehicleId: String
    var path: [Point]
    var minutes, stops: Int
    let wait: Int
    var metres: Double
    /// Server times, unix seconds: a walk's first and last step, or boarding and getting off. The
    /// first walk starts when the rider has to leave, or now if that has passed.
    var startAt: Double? = nil
    var endAt: Double? = nil
    /// Minutes from the street to the platform. On a timed trip's last walk, those up to the street, which its times count.
    var platform: Int? = nil
    /// Seconds to spare at the change to this ride, past what the change needs.
    var margin: Double? = nil
    /// Both times come from the agency's predictions.
    var predicted: Bool? = nil
    /// The stops ahead on a ride, the last being where to get off.
    var calls: [Call]? = nil
    /// Who comes after, of any line that goes there, soonest first.
    var later: [Boarding]? = nil
    /// Where its train was last seen.
    var train: Sighting? = nil
    /// Its times are the timetable's, as no vehicle has been seen for it yet.
    var scheduled: Bool? = nil
    /// When the one that it takes the place of was to leave, which can't be made or isn't coming.
    var missed: Double? = nil
    /// The rider's own bus no longer stops at `to`. This is its last stop before there.
    var short: String? = nil
    /// Where its train was last seen, it can't be boarded before this.
    var boardBy: Double? = nil

    var walking: Bool { kind == "walk" }
    /// Its times are the agency's own predictions. BART's are worked out from its schedule and train
    /// positions, so those are estimates.
    var live: Bool { predicted == true && mode != "bart" }
    /// A vehicle is on its way for this ride, so its times are worth counting down to.
    var tracked: Bool { !walking && !vehicleId.isEmpty && startAt != nil && endAt != nil }
    /// It has times to go by, the vehicle's or the timetable's.
    var timed: Bool { tracked || (!walking && scheduled == true && startAt != nil && endAt != nil) }
    /// When to be at the station for this ride: in time to go down to the platform.
    var beThereAt: Double? { startAt.map { $0 - Double((platform ?? 0) * 60) } }

    /// The minutes between its two times as a clock shows them.
    var shownMinutes: Int {
      guard let from = startAt, let to = endAt else { return minutes }
      return max(1, Int((to / 60).rounded(.down)) - Int((from / 60).rounded(.down)))
    }

    /// Where its train is and how far that is, by a report that may be old. `badge` is the line's name.
    func trainNow(aboard: Bool, now: Double, badge: String) -> (title: String, detail: String)? {
      guard tracked, let train else { return nil }
      let minutes = Int(((now - train.time) / 60).rounded(.down))
      let age = (train.estimated == true ? "estimated " : "seen ") + (minutes < 1 ? "just now" : "\(minutes) min ago")
      let place = if aboard { "You’re on the \(badge)" }
        else if train.finishing == true { "\(badge) is on another trip first" }
        else if train.waiting != true, let away = train.away { away == 0 ? "\(badge) is at your stop" : "\(badge) is \(plural(away, "stop")) away" }
        else { "Where the \(badge) is" }
      return (train.where, train.waiting == true && train.finishing != true ? place : "\(place) · \(age)")
    }

    /// For the map of a walk to this ride: only the station, with the way that its train comes there.
    var coming: Leg {
      var leg = self
      leg.to = from
      leg.path = Array(path.prefix(1))
      return leg
    }

    /// When this part is over: a ride whose train runs late is not, even past its time.
    var over: Double? { endAt.map { max($0, calls?.last?.passed ?? $0) } }

    /// Seconds that this walk takes. A timed trip's last one has them exactly, with the way up to the street.
    var onFoot: Double {
      guard platform != nil, let from = startAt, let to = endAt else { return Double(minutes * 60) }
      return to - from
    }
    /// Seconds of this walk still to go. It runs on the clock from when it began.
    func left(_ now: Double) -> Double {
      guard let from = startAt, let to = endAt, from <= now else { return onFoot }
      return max(0, to - now)
    }

    /// Whether a place is within 120 m of this ride's line.
    func passes(_ p: Point?) -> Bool {
      guard let p else { return false }
      return zip(path, path.dropFirst()).contains { a, b in
        let (dx, dy) = (b.x - a.x, b.y - a.y)
        let d = dx * dx + dy * dy
        let t = d == 0 ? 0 : min(1, max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / d))
        return hypot(a.x + dx * t - p.x, a.y + dy * t - p.y) < 10
      }
    }

    /// The same ride with no vehicle in sight for it.
    var unseen: Leg {
      var leg = self
      leg.vehicleId = ""
      (leg.startAt, leg.endAt, leg.calls, leg.later, leg.predicted) = (nil, nil, nil, nil, nil)
      leg.train = nil
      (leg.scheduled, leg.margin, leg.missed, leg.boardBy) = (nil, nil, nil, nil)
      return leg
    }

    /// The same ride on the next vehicle, or nil when none is in sight.
    var onNext: Leg? { onNext(from: 0) }

    /// On the next vehicle that the rider can be there for. When they can make none, the next one.
    func onNext(from ready: Double) -> Leg? {
      let coming = later ?? []
      guard let i = coming.firstIndex(where: { $0.startAt >= ready }) ?? coming.indices.first else { return nil }
      let next = coming[i]
      var leg = self
      leg.line = next.line ?? line
      leg.destination = next.destination ?? destination
      leg.path = next.path ?? path
      leg.minutes = next.minutes ?? minutes
      leg.stops = next.stops ?? stops
      leg.metres = next.metres ?? metres
      leg.predicted = next.predicted ?? predicted
      leg.vehicleId = next.vehicleId
      // The planner leaves out which are from the timetable: those without a vehicle.
      leg.scheduled = next.scheduled ?? (next.vehicleId.isEmpty ? true : nil)
      leg.train = next.train
      (leg.margin, leg.missed, leg.boardBy) = (nil, nil, nil)
      leg.startAt = next.startAt
      leg.endAt = next.endAt
      leg.later = Array(coming.dropFirst(i + 1))
      let shift = next.startAt - (startAt ?? next.startAt)
      leg.calls = next.calls ?? calls?.map { Call(name: $0.name, at: $0.at + shift) }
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
    /// When to set off for a first ride on the timetable, whose vehicle hasn't been seen yet.
    var planned: Double? {
      guard let first = legs.first, let ride = rides.first, !ride.tracked, ride.timed, let there = ride.beThereAt else { return nil }
      return first.walking ? first.startAt ?? there - Double(first.minutes * 60) : ride.startAt
    }
    var boardAfter: Int? {
      guard let ride = rides.first else { return nil }
      return legs.prefix(while: \.walking).reduce(ride.wait) { $0 + $1.minutes }
    }
    /// Server time, unix seconds.
    var arriveAt: Double? { legs.last?.endAt }

    /// The way that the next train comes to the rider, by its last report.
    var approach: [Point] { rides.first?.train?.path ?? [] }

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
  /// The rider said that they are on the vehicle, so it is no guess.
  private(set) var sure = false
  /// The vehicle of a part that the rider went back to. The app's guess was wrong there, so it
  /// makes no other until they press a button or their vehicle changes.
  private var held: String?
  /// The notice says that there is no other train.
  private var noneInSight = false

  static func == (a: Self, b: Self) -> Bool {
    a.step == b.step && a.aboard == b.aboard && a.notice == b.notice && a.sure == b.sure && a.held == b.held && a.walk?.minutes == b.walk?.minutes && a.walk?.at == b.walk?.at
  }

  /// Seconds after a vehicle is due before it counts as gone.
  static let grace = 20.0
  /// Closer than this to a stop, on foot, is there.
  static let arrived = 60.0

  /// The phone has known where it is on this walk.
  var located: Bool { walk != nil }
  /// The rider has set off: there is less to walk than there was.
  var underway: Bool { firstWalk.map { first in walk.map { $0.minutes < first } ?? false } ?? false }

  /// On board by the timetable only, and nobody has said so: the bus may be late, with the rider still at the stop.
  func mayWait(in trip: CityPlanner.Trip) -> Bool {
    aboard && !sure && trip.legs.indices.contains(step) && !trip.legs[step].walking && trip.legs[step].scheduled == true
  }
  mutating func stillWaits() { aboard = false }

  /// The vehicle that the part under way is about.
  private func vehicle(in trip: CityPlanner.Trip) -> String {
    trip.legs.dropFirst(step).first { !$0.walking }?.vehicleId ?? ""
  }

  /// Moves on along `trip`, whose times are as of `now`. `here` is where the phone is, if its walk
  /// was measured from there. While `locating`, that will soon be known, so a walk waits for it
  /// rather than go by the clock. Returns the trip, on its next train if the rider missed one. With `asks` it
  /// only says so when a rider has missed one, and they say themselves when they are off a train. The clock takes nobody
  /// along on a ride in `off`, which won't come.
  mutating func advance(_ trip: CityPlanner.Trip, now: Double, here: CityPlanner.Point?, locating: Bool = false, asks: Bool = false, off: Set<Int> = []) -> CityPlanner.Trip {
    var trip = trip
    if let held {
      if held == vehicle(in: trip) { return trip }
      self.held = nil
    }
    if locating, trip.legs.indices.contains(step), trip.legs[step].walking { return trip }
    if noneInSight, trip.legs.dropFirst(step).first(where: { !$0.walking })?.timed == true {
      noneInSight = false
      notice = nil
    }
    // The last reading before this one, which may be from just as the train left.
    let before = walk
    // Only the walk under way was measured, not one that this moves on to.
    let measured = step
    while trip.legs.indices.contains(step) {
      let leg = trip.legs[step]
      let last = step + 1 == trip.legs.count
      if leg.walking {
        if here != nil, step == measured {
          if firstWalk == nil { firstWalk = leg.minutes }
          walk = (leg.minutes, now)
          if leg.metres < Self.arrived, !last {
            next()
            continue
          }
        }
        guard !last else { break }
        let ride = trip.legs[step + 1]
        guard !off.contains(step + 1), ride.timed, let at = ride.startAt, now > at + Self.grace else { break }
        // Well short of the station as it left, or still so now and not along the line from it:
        // it went without them.
        func short(_ w: (minutes: Int, at: Double)?) -> Bool { (w?.minutes ?? 0) >= 2 }
        // Not from where they could still have run for it since.
        let then = step == measured && short(before) && before.map {
          abs($0.at - at) < 60 && Double($0.minutes) * 60 > 2 * (at - $0.at) + 60
        } == true
        if short(walk), then || (walk?.at == now && !ride.passes(here)) {
          if asks { break }
          // What is left to walk only counts from where they are now.
          let ready = now + Double(((walk?.at == now ? walk?.minutes ?? 0 : 0) + (ride.platform ?? 0)) * 60)
          if let caught = ride.onNext(from: ready) {
            trip.legs[step + 1] = caught
            notice = caught.line == ride.line ? "You missed that one. This is the next \(ride.line)."
              : "You missed that one. The \(caught.line) goes there too."
          } else {
            trip.legs[step + 1] = ride.unseen
            noneInSight = true
            notice = "You missed that one, and no other is in sight yet."
          }
          break
        }
        next()
        aboard = true
        continue
      }
      if !aboard {
        guard !off.contains(step), leg.timed, let at = leg.startAt, now > at + Self.grace else { break }
        aboard = true
        continue
      }
      guard !asks, let end = leg.over, now > end + Self.grace, !last else { break }
      next()
    }
    return trip
  }

  /// On to the next leg.
  private mutating func next() {
    step += 1
    aboard = false
    sure = false
    held = nil
    walk = nil
    firstWalk = nil
    notice = nil
  }

  /// The rider says that this part is done. Returns the trip, a train that nobody could see then
  /// running from now.
  mutating func done(in trip: CityPlanner.Trip, now: Double) -> CityPlanner.Trip {
    var trip = trip
    guard trip.legs.indices.contains(step) else { return trip }
    let leg = trip.legs[step]
    if !leg.walking, !aboard {
      aboard = true
      sure = true
      if !leg.timed {
        trip.legs[step].startAt = now
        trip.legs[step].endAt = now + Double(leg.minutes * 60)
      }
    } else if step + 1 < trip.legs.count {
      next()
      // A walk starts now, whenever the train was due.
      if trip.legs[step].walking {
        let onFoot = trip.legs[step].onFoot
        trip.legs[step].startAt = now
        trip.legs[step].endAt = now + onFoot
      }
    }
    held = nil
    notice = nil
    return trip
  }

  /// The rider says that they are on the vehicle that they wait for or walk to.
  mutating func board(in trip: CityPlanner.Trip, now: Double) -> CityPlanner.Trip {
    if trip.legs.indices.contains(step), trip.legs[step].walking, step + 1 < trip.legs.count { next() }
    aboard = false
    return done(in: trip, now: now)
  }

  /// The trip's ride on leg `changed` is on another vehicle now. One that the rider is on stays theirs.
  mutating func changed(_ changed: Int) {
    notice = nil
    held = nil
    if changed == step { (aboard, sure) = (false, false) }
  }

  /// As it was when the app was last open.
  init(step: Int, aboard: Bool, sure: Bool) { (self.step, self.aboard, self.sure) = (step, aboard, sure) }
  init() {}

  /// Back to the part before.
  mutating func back(in trip: CityPlanner.Trip) {
    guard aboard || step > 0 else { return }
    notice = nil
    sure = false
    walk = nil
    firstWalk = nil
    if aboard { aboard = false } else {
      step -= 1
      aboard = !trip.legs[step].walking
    }
    held = vehicle(in: trip)
  }

  /// Whether to offer the next train, to a rider whose train may have left without them.
  func canMiss(in trip: CityPlanner.Trip, now: Double) -> Bool {
    guard !sure, let ride = trip.legs.dropFirst(step).first(where: { !$0.walking }), ride.onNext != nil else { return false }
    return aboard || (ride.startAt ?? now) < now
  }

  /// The trip on the next train that they can be there for, and the leg of that ride.
  func afterMissing(_ trip: CityPlanner.Trip, now: Double) -> (trip: CityPlanner.Trip, step: Int)? {
    var (next, progress) = (trip, self)
    let ride = trip.legs.indices.contains(step) && trip.legs[step].walking ? step + 1 : step
    return progress.missed(in: &next, now: now) ? (next, ride) : nil
  }

  /// The rider says that their train left without them. False when no other is in sight.
  mutating func missed(in trip: inout CityPlanner.Trip, now: Double) -> Bool {
    let ride = trip.legs.indices.contains(step) && trip.legs[step].walking ? step + 1 : step
    // On foot there is still the rest of the walk to do first.
    let left = ride > step ? (walk?.minutes ?? 0) + (trip.legs.indices.contains(ride) ? trip.legs[ride].platform ?? 0 : 0) : 0
    guard trip.legs.indices.contains(ride), let caught = trip.legs[ride].onNext(from: now + Double(left * 60)) else { return false }
    trip.legs[ride] = caught
    aboard = false
    sure = false
    held = nil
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

  private static func aboard(_ ride: CityPlanner.Leg, _ badge: String) -> String {
    ride.mode == "train" ? "I’m on Caltrain" : "I’m on the \(badge)"
  }

  static func certainty(_ ride: CityPlanner.Leg, fresh: Bool) -> String {
    ride.scheduled == true ? "Scheduled" : !fresh ? "Updating…" : ride.live ? "Live" : "Estimated"
  }

  /// "~7 min" as VoiceOver should say it.
  static func spoken(_ text: String) -> String { text.replacingOccurrences(of: "~", with: "about ") }

  /// For a whole trip in the list, which is only as sure as its least sure ride.
  static func certainty(_ trip: CityPlanner.Trip, fresh: Bool) -> String {
    trip.planned != nil ? "Scheduled" : !trip.live ? "Estimated" : !fresh ? "Updating…" : trip.rides.allSatisfy(\.live) ? "Live" : "Estimated"
  }

  /// `badge` names a line as its badge does. `fresh` is false while the reports are old.
  static func of(_ trip: CityPlanner.Trip, _ progress: TripProgress, now: Double, fresh: Bool = true,
                 badge: (CityPlanner.Leg) -> String) -> TripStage? {
    guard trip.legs.indices.contains(progress.step) else { return nil }
    let leg = trip.legs[progress.step]
    let last = progress.step + 1 == trip.legs.count
    let ride = leg.walking ? (last ? nil : trip.legs[progress.step + 1]) : leg
    let live = ride?.live == true
    /// Minutes until a time of the ride's, with a "~" where that is an estimate.
    func until(_ at: Double) -> String {
      let text = left(at, now)
      return live || text == "Now" ? text : "~" + text
    }
    var fallback: String?
    if let ride, !progress.aboard, let next = ride.onNext, let at = next.startAt {
      fallback = "Miss it? The \(next.line == ride.line ? "next " : "")\(badge(next)) is at \(clockTime(at))."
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
      // A trip to a station ends with the ride.
      if last, now > (ride.over ?? end) + TripProgress.grace {
        return TripStage(kind: .arrived, kicker: "", tone: .plain, number: "You’re there", title: ride.to, detail: "", done: "Finish")
      }
      let done = last ? "Finish" : ["cable", "f", "bus"].contains(ride.mode) ? "I’m off the \(badge(ride))" : "I’m off the train"
      guard ride.calls != nil else {
        return TripStage(kind: .ride, kicker: "On the \(badge(ride))", tone: .plain, number: "~\(left(end, now))", title: "Get off at \(ride.to)",
                         detail: "\(plural(ride.stops, "stop")) · a guess, as we can’t see this \(badge(ride))", done: done)
      }
      let ahead = (ride.calls ?? []).filter { $0.passed > now }
      let off = "Get off at \(ride.to)"
      // Past its time and still short of the stop, by its last report.
      let late = end <= now && !ahead.isEmpty
      let time = "\(late ? "Was due at" : "At") \(clockTime(end)) · \(certainty(ride, fresh: fresh))"
      if ahead.count > 1 {
        return TripStage(kind: .ride, kicker: "Next stop: \(ahead[0].name)", tone: .plain, number: "\(ahead.count) stops",
                         title: off, detail: time, done: done)
      }
      return TripStage(kind: .ride, kicker: "Get off next", tone: .hurry, number: late ? "1 stop" : until(end), title: off, detail: time, done: done)
    }

    guard ride.timed, let board = ride.startAt else {
      let what = "No \(badge(ride)) in sight yet, so this is a guess"
      if leg.walking {
        return TripStage(kind: .go, kicker: "Leave now", tone: .plain, number: "\(leg.minutes) min", title: "Walk to \(ride.from)",
                         detail: what, done: "I’m at \(ride.from)")
      }
      return TripStage(kind: .wait, kicker: "Waiting", tone: .plain, number: "~\(ride.wait) min", title: toward(ride, badge(ride)),
                       detail: what, done: aboard(ride, badge(ride)))
    }

    if !leg.walking {
      return TripStage(kind: .wait, kicker: certainty(ride, fresh: fresh), tone: fresh && live ? .good : .plain, number: until(board),
                       title: toward(ride, badge(ride)), detail: "Leaves \(ride.from) at \(clockTime(board))", fallback: fallback, done: aboard(ride, badge(ride)))
    }

    // Seconds in hand once they have walked there and gone down to the platform.
    let there = ride.beThereAt ?? board
    let spare = there - now - leg.left(now)
    // Time to have set off, with no word of where they are.
    let assumed = !progress.located && (leg.startAt.map { now >= $0 + 60 } ?? false)
    // Green is for live times.
    let good = fresh ? Tone.good : .plain
    let kicker: String
    let tone: Tone
    if spare < -120 {
      (kicker, tone) = ("You’ll probably miss it", .hurry)
    } else if spare < 0 {
      (kicker, tone) = ("Hurry", .hurry)
    } else if progress.underway || progress.step > 0 {
      (kicker, tone) = spare < 60 ? ("On time, just", good) : ("On time, \(Int(spare / 60)) min to spare", good)
    } else if assumed {
      (kicker, tone) = ("You should be on your way", good)
    } else {
      kicker = spare < 60 ? "Leave now" : "Leave in \(live ? "" : "~")\(Int(spare / 60)) min"
      tone = live ? good : .plain
    }
    let sure = live && fresh ? "" : " · " + certainty(ride, fresh: fresh)
    return TripStage(kind: .go, kicker: kicker, tone: tone, number: until(there), title: "Be at \(ride.from) by \(clockTime(there))",
                     detail: "\(leg.minutes) min walk · \(badge(ride)) leaves at \(clockTime(board))\(sure)", fallback: fallback, done: "I’m at \(ride.from)")
  }

  static func miles(_ metres: Double) -> String { String(format: "%.2f mi", metres / 1609.344) }
}
