import ActivityKit
import Foundation

/// The Live Activity for one chosen trip option. Compiled into both the app and the widget extension.
/// The static part names the trip; the content state carries what a refresh (or, later, an APNs
/// push from the Worker) can change.
struct TripActivityAttributes: ActivityAttributes {
  // Optional for existing Market Street activities. Never send GPS coordinates,
  // route geometry or a saved location to the widget.
  struct CityStep: Codable, Hashable, Sendable {
    let number, count: Int
    let badge, title, detail: String
    let background, foreground: RGB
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
    var cityStep: CityStep? = nil
    var countdown: Date { cityStep == nil ? boardAt : arriveAt }
    var staleDate: Date { cityStep == nil ? arriveAt.addingTimeInterval(120) : arriveAt }
  }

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
