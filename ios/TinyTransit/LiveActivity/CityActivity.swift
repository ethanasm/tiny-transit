import Foundation

/// An All SF trip on the Lock Screen: the stage the rider is at and the one after it, each with
/// what its countdown runs to. The phone counts by itself, so it needs no signal; the train's time
/// is the one from when the app was last open. The Worker sends the same card (worker/src/trip-card.ts)
/// to riders who want updates, and shared/fixtures/golden/trip-cards.json holds the two together.
struct CityActivity {
  typealias Stage = TripActivityAttributes.CityStage
  /// What an agency has called off, in place of the card's own lines.
  struct Warning: Equatable {
    /// Nil leaves the first line as it is.
    let first: String?
    let second: String
    /// The rider's next ride won't come, so the card doesn't take them aboard.
    var waits = false
  }
  let attributes: TripActivityAttributes
  let state: TripActivityAttributes.ContentState

  /// How long a trip stays after its arrival when its times are old: its train can be late, and the
  /// rider still on it with no signal. The same as a Market Street ride.
  static let lateGrace = 600.0
  /// The same once it is known to have arrived.
  static let grace = 60.0

  /// nil once the trip is over, `lateGrace` after its arrival. `now` is server time, unix seconds.
  init?(id: String, trip: CityPlanner.Trip, progress: TripProgress, now: Double, clock: ServerClock, styles: [String: LineInfo],
        phone: Bool = false, unconfirmed: Bool = false, warning: Warning? = nil) {
    guard trip.legs.indices.contains(progress.step), let arrive = trip.arriveAt, arrive + Self.lateGrace > now else { return nil }

    func date(_ t: Double) -> Date { clock.date(forServerTime: t).roundedToSecond }

    func stage(_ step: Int, aboard: Bool, from start: Double) -> Stage? {
      guard trip.legs.indices.contains(step) else { return nil }
      let leg = trip.legs[step]
      let ride = leg.walking ? (trip.legs.indices.contains(step + 1) ? trip.legs[step + 1] : nil) : leg
      let badge = CityBadge(line: ride?.line ?? "", styles: styles)
      var (sign, first, second): (String?, String?, String?)
      if let ride, ride.timed, let board = ride.startAt, let end = ride.endAt {
        let verb = trip.legs.prefix(step).contains { !$0.walking } ? "Transfer at" : "Board at"
        sign = ride.destination
        first = aboard ? "On board · \(ride.destination)" : "\(verb) \(ride.from) · \(clockTime(board))"
        second = aboard ? "Off at \(ride.to) · \(clockTime(end))" : "Get off at \(ride.to) · \(clockTime(end))"
        // What the rider can look up in the app. The Worker's card leaves their connection as it is.
        if phone, unconfirmed { second = "Check your transfer · Off at \(clockTime(end))" }
      }
      let warned = step == progress.step && aboard == progress.aboard ? warning : nil
      if let warned { (first, second) = (warned.first ?? first, warned.second) }
      let gone = warned?.waits == true
      func make(_ walk: Bool, _ kicker: String, _ title: String, _ detail: String, _ until: Double, _ unit: String) -> Stage {
        // Nothing comes after a ride that won't, so its line stays on the card also on the way to it.
        let walk = walk && !gone
        return Stage(badge: walk ? "" : badge.text, background: walk ? .neutral : RGB(hex: badge.color) ?? .neutral,
              foreground: walk ? .white : RGB(hex: badge.textColor) ?? .white,
              kicker: kicker, title: title, detail: detail, until: date(until), unit: unit, leg: step, sign: sign, first: first, second: second, off: gone ? true : nil)
      }
      guard let ride else {
        return make(true, "Last part", "Walk to \(leg.to)", "\(leg.minutes) min · \(TripStage.miles(leg.metres))", leg.endAt ?? arrive, "to arrive")
      }
      if aboard {
        let end = ride.endAt ?? arrive
        let stops = ride.calls?.filter { $0.passed > start }.count ?? ride.stops
        // Past its time and still short of the stop, by its last report.
        let late = end <= start && ride.calls?.last.map { $0.passed > start } == true
        return make(false, "On the \(badge.text)", "Get off at \(ride.to)", "\(late ? "Was due at" : "At") \(clockTime(end)) · \(plural(max(1, stops), "stop"))", end, "to get off")
      }
      guard ride.timed, let board = ride.startAt else {
        // Nothing to count down to yet, so say when the trip should end instead.
        return make(leg.walking, "No \(badge.text) in sight yet", leg.walking ? "Walk to \(ride.from)" : "\(badge.text) toward \(ride.destination)",
                    leg.walking ? "\(leg.minutes) min walk" : "At \(ride.from)", arrive, "to arrive")
      }
      if leg.walking {
        let there = ride.beThereAt ?? board
        let leave = there - Double(leg.minutes * 60)
        let kicker = progress.step > 0 || progress.underway ? "\(badge.text) toward \(ride.destination)"
          : leave < now + 60 ? "Leave now" : "Leave by \(clockTime(leave))"
        return make(true, kicker, "Be at \(ride.from) by \(clockTime(there))", "\(leg.minutes) min walk · leaves at \(clockTime(board))", there, "to be there")
      }
      return make(false, "Leaves at \(clockTime(board))", "\(badge.text) toward \(ride.destination)", "At \(ride.from)", board, "until it leaves")
    }

    guard let current = stage(progress.step, aboard: progress.aboard, from: now) else { return nil }
    let leg = trip.legs[progress.step]
    var next: Stage?
    if warning?.waits == true {
      // Nothing comes after a ride that won't.
    } else if progress.aboard {
      next = stage(progress.step + 1, aboard: false, from: leg.endAt ?? now)
    } else {
      let ride = leg.walking ? progress.step + 1 : progress.step
      if trip.legs.indices.contains(ride), trip.legs[ride].timed {
        next = stage(ride, aboard: true, from: trip.legs[ride].startAt ?? now)
      }
    }
    let ride = leg.walking ? (trip.legs.indices.contains(progress.step + 1) ? trip.legs[progress.step + 1] : nil) : leg
    // The Worker's card waits for a train that can't be there yet, which this one doesn't know of.
    // The time to be there is before the train leaves, and only then is the next stage due.
    let turn = progress.aboard || ride?.timed != true ? current.until : ride?.startAt.map(date) ?? current.until
    let later = progress.aboard ? nil : ride?.later?.first
    let destination = trip.legs.last.map { $0.to == "My location" ? "" : $0.to } ?? ""
    let city = TripActivityAttributes.CityTrip(
      now: current, next: next, turn: turn, legs: trip.legs.map { max(1, $0.minutes) },
      later: later.map { "Next \(CityBadge(line: $0.line ?? ride?.line ?? "", styles: styles).text) \(clockTime($0.startAt))" } ?? "",
      destination: destination)
    attributes = TripActivityAttributes(
      tripId: id, badge: "", lineName: "All SF", badgeColor: .neutral, badgeTextColor: .white,
      headsign: "", originId: "", originName: "", destinationId: "", destinationName: destination, vehicleKind: "", phone: phone ? true : nil)
    state = .init(boardAt: current.until, arriveAt: date(arrive), vehicleLabel: "", status: "estimated", whereText: "", city: city)
  }
}
