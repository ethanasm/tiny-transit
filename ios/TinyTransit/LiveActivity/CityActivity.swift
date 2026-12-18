import Foundation

/// A trip keeps its original arrival estimate as the rider advances through
/// walking, boarding and transfer instructions. No new GPS permission required.
struct CityActivity {
  let attributes: TripActivityAttributes
  let state: TripActivityAttributes.ContentState

  init?(id: String, trip: CityPlanner.Trip, step: Int, estimatedAt: Double, clock: ServerClock,
        styles: [String: LineInfo]) {
    guard trip.legs.indices.contains(step), trip.minutes > 0 else { return nil }
    let leg = trip.legs[step]
    let badge = CityBadge(line: leg.line, styles: styles)
    let walk = leg.walking
    let instruction = TripActivityAttributes.CityStep(
      number: step + 1, count: trip.legs.count, badge: walk ? "" : badge.text,
      title: walk ? "Walk to \(leg.to)" : "\(badge.text) toward \(leg.destination)",
      detail: walk ? "\(leg.minutes) min walk" : "\(leg.from) → \(leg.to)",
      background: RGB(hex: badge.color) ?? .neutral, foreground: RGB(hex: badge.textColor) ?? .white)
    attributes = TripActivityAttributes(
      tripId: id, badge: "", lineName: "All SF", badgeColor: .neutral, badgeTextColor: .white,
      headsign: "", originId: "", originName: "", destinationId: "", destinationName: "", vehicleKind: "")
    let arrival = clock.date(forServerTime: estimatedAt + Double(trip.minutes * 60)).roundedToSecond
    state = .init(boardAt: clock.date(forServerTime: estimatedAt + Double((trip.boardAfter ?? 0) * 60)).roundedToSecond,
                  arriveAt: arrival, vehicleLabel: "", status: "estimated", whereText: "", cityStep: instruction)
  }
}
