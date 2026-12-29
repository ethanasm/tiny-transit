// The card of a vehicle on All SF: the same model and words as Market Street's.
import Foundation

/// `next` is nil until the planner has answered. Its minutes are from `asOf`, and are worked out
/// from where the vehicle is, so they are written as BART's are on Market Street.
func cityCardModel(
  _ vehicle: CitySnapshot.Vehicle, badge: CityBadge, lineName: String, next: [CityPlanner.NextStop]?, asOf: Double, now: Double,
  following: Bool
) -> VehicleCardModel {
  let bart = BadgeShape.bartLabels[vehicle.line] != nil
  let age = ageText(now - vehicle.time)
  let status: CardStatus
  let statusText: String
  var statusNote = ""
  if bart {
    status = .estimated
    statusText = "Estimated · updated \(age)"
    statusNote = "BART provides arrival predictions, not GPS positions."
  } else if now - vehicle.time >= liveSeconds {
    status = .faded
    statusText = "Last seen \(age)"
    statusNote = "It may have moved on since."
  } else {
    status = .live
    statusText = "Live · position \(age)"
  }

  let stops = (next ?? []).prefix(maxNextStops).enumerated().map { i, stop in
    CardStop(
      placeId: stop.id, name: stop.name, minutes: stop.minutes == 0 ? "now" : "~\(stop.minutes) min",
      clock: "~" + clockTime(asOf + Double(stop.minutes * 60)), rideable: !vehicle.isBus && i > 0)
  }
  let more = (next?.count ?? 0) - stops.count

  return VehicleCardModel(
    vehicleId: vehicle.key, badge: badge.text, color: RGB(hex: badge.color) ?? .neutral, textColor: RGB(hex: badge.textColor) ?? .white,
    title: badge.regional?.name ?? vehicle.caltrainService?.name ?? (bart ? "BART " + lineName : lineName),
    subtitle: vehicle.destination.map { $0.lowercased().hasSuffix("bound") ? $0 : "To " + $0 } ?? vehicle.heading,
    status: status, statusText: statusText, statusNote: statusNote, whereText: "", stops: stops,
    footer: more > 0 ? "\(plural(more, "more stop")), to \(next?.last?.name ?? "")" : "",
    noStops: next?.isEmpty == true ? "No stop times for this one right now." : "",
    yours: nil, following: following, regionalIcon: badge.regional?.icon, findsStops: vehicle.isBus)
}
