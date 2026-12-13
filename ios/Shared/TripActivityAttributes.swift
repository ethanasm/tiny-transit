import ActivityKit
import Foundation

/// The Live Activity for one chosen trip option. Compiled into both the app and the widget extension.
struct TripActivityAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable, Sendable {
    var boardAt: Date
  }

  var badge: String
  var headsign: String
}
