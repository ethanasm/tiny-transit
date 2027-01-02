// The rides of a trip under way that an agency has called off, and what else the rider can take. As in web/src/home/ride.ts.
import Foundation

/// One ride that won't run, or that skips a stop of the rider's, and when it was due.
struct TripOff: Codable, Equatable, Sendable {
  let step: Int
  let vehicleId: String
  let at: Double
  var skips: String? = nil
  /// The rider was on it already when it was heard to skip where they get off. It is too late for another.
  var riding: Bool? = nil

  private func isFor(_ i: Int, _ leg: CityPlanner.Leg) -> Bool {
    step == i && vehicleId == leg.vehicleId && (!vehicleId.isEmpty || abs(at - (leg.startAt ?? .infinity)) <= 60)
  }

  /// How leg `i` is called off, unless the rider says that they are on it, or has been.
  static func at(_ i: Int, _ trip: CityPlanner.Trip, _ progress: TripProgress, _ all: [TripOff]) -> TripOff? {
    guard trip.legs.indices.contains(i), i >= progress.step, !(progress.sure && i == progress.step) else { return nil }
    return all.first { $0.riding != true && $0.isFor(i, trip.legs[i]) }
  }
  static func first(_ trip: CityPlanner.Trip, _ progress: TripProgress, _ all: [TripOff]) -> Int? {
    trip.legs.indices.first { at($0, trip, progress, all) != nil }
  }

  /// Where the rider means to get off, when the one that they are on skips it.
  static func exit(_ trip: CityPlanner.Trip, _ progress: TripProgress, _ all: [TripOff]) -> String? {
    guard progress.aboard, trip.legs.indices.contains(progress.step) else { return nil }
    return all.first { $0.riding == true && $0.step == progress.step && $0.vehicleId == trip.legs[progress.step].vehicleId }?.skips
  }

  /// Notes which of the rides ahead are called off. One is back only when its agency's answer is recent and whole, and it is
  /// seen to run. `due` is when its vehicle is there by its own recent times.
  static func marked(_ trip: CityPlanner.Trip, _ progress: TripProgress, _ before: [TripOff], now: Double, said: (CityPlanner.Leg) -> RideSaid?,
                     due: (CityPlanner.Leg) -> Double?) -> [TripOff] {
    guard let own = trip.legs.indices.first(where: { $0 >= progress.step && !trip.legs[$0].walking }) else { return [] }
    // Their own one has left, with them as far as the clock knows, also when the trip hasn't moved on from the walk to it yet.
    let left = progress.sure || (at(own, trip, progress, before) == nil && now > (trip.legs[own].startAt ?? .infinity) + TripProgress.grace)
    return trip.legs.indices.compactMap { i in
      let leg = trip.legs[i]
      guard i >= progress.step, !leg.walking else { return nil }
      if left, i == own {
        let word = said(leg)
        let skips: [String] = if case .skips(let stops) = word { stops } else { [] }
        // The clock can't have taken them along from a stop that it skips.
        if progress.sure || (word != .off && !skips.contains(leg.from)) {
          if skips.contains(leg.to) { return TripOff(step: i, vehicleId: leg.vehicleId, at: leg.startAt ?? now, skips: leg.to, riding: true) }
          let was = before.first { $0.riding == true && $0.step == i && $0.vehicleId == leg.vehicleId }
          return word == .runs ? nil : was
        }
      }
      // By the time it has now, as a train that is called off can go on being late.
      let there = leg.vehicleId.isEmpty ? nil : due(leg)
      var then = leg
      then.startAt = there ?? leg.startAt
      let word = said(then), was = at(i, trip, progress, before)
      if let word, word.isOff {
        let skips: String? = if case .skips(let stops) = word { stops.first } else { nil }
        return TripOff(step: i, vehicleId: leg.vehicleId, at: leg.startAt ?? now, skips: skips)
      }
      // Once its time has passed the agency says no more of it, so then it has to be seen on its way to the stop.
      let seen = (leg.vehicleId.isEmpty ? leg.startAt ?? 0 : there ?? 0) > now
      return word == .runs && seen ? nil : was
    }
  }
}

extension TripChange {
  /// Seconds to change between two rides, at least.
  private static let changes = 180.0

  /// Another ride in place of the one at `off`, which has been called off. `own` is the trip up to there, on the rider's own
  /// vehicles. The planner looks for a connection on the same line alone, and others may stop at both ends of it too.
  @MainActor static func instead(of off: Int, before: CityPlanner.Trip, latest: CityPlanner.Trip, own: [CityPlanner.Leg], step: Int, now: Double, said: (CityPlanner.Leg) -> RideSaid?,
                      alone: (CityPlanner.Leg) async -> CityPlanner.Leg?, go: (CityPlanner.Trip) async -> CityPlanner.Trip?) async -> TripChange {
    let gone = before.legs[off], waits = before.legs[step..<off].allSatisfy(\.walking), prior = off > 0 ? own[off - 1] : nil
    // One that nobody knows has only a guess for a time, and one from the timetable may be the same again.
    func leaves(_ leg: CityPlanner.Leg) -> Double {
      guard let at = leg.startAt else { return .infinity }
      if !leg.vehicleId.isEmpty { return at }
      let same = leg.line == gone.line && abs(at - (gone.startAt ?? .infinity)) <= 60
      return leg.scheduled == true && said(leg)?.isOff != true && !same ? at : .infinity
    }
    // The planner asks for more time where the rider has stairs to take.
    let needs = prior.flatMap { _ in gone.margin.flatMap { spare in gone.startAt.flatMap { at in before.legs[off - 1].endAt.map { at - $0 - spare } } } }
    let ready = waits ? now + Double(((step < off ? prior?.minutes ?? 0 : 0) + (gone.platform ?? 0)) * 60) : (prior?.endAt ?? now) + max(changes, needs ?? 0)
    var ask = gone.unseen
    (ask.vehicleId, ask.startAt) = ("none", ready - 1)
    let soonest = leaves(latest.legs[off])
    let first = (await alone(ask)?.later ?? []).lazy.compactMap { next -> CityPlanner.Leg? in
      var leg = gone.unseen
      leg.later = [next]
      return leg.onNext
    }.first { ($0.startAt ?? 0) >= ready && leaves($0) < soonest }
    var trip = latest
    if let first {
      var other = latest
      other.legs[off] = first
      if let found = await go(other), found.legs.count == latest.legs.count, leaves(found.legs[off]) < soonest { trip = found }
    }
    return TripChange(step: off, arrive: prior?.endAt ?? now, missed: true, off: true, trip: leaves(trip.legs[off]) < .infinity ? trip : nil)
  }
}
