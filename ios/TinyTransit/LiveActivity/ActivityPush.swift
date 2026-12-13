// The seam for APNs Live Activity updates (not built yet).
//
// To turn it on:
// 1. Add the Push Notifications capability to the app target (needs Ethan's team).
// 2. Set `ActivityPush.enabled` to true (Activity.request then asks for a push token).
// 3. Give TripActivityController a registrar that sends each token, with the trip id, to a Worker
//    endpoint (for example POST /api/live-activity). The Worker stores it and, when its existing poll
//    sees that trip's prediction move, sends an APNs `liveactivity` push whose content-state is a
//    TripActivityAttributes.ContentState in JSON (dates as seconds since 2001, Codable's default).
//    It must reuse the Worker's polling, so it fits the 511 request budget.
import ActivityKit
import Foundation

protocol ActivityPushRegistrar: Sendable {
  func register(tripId: String, activityId: String, token: Data) async
}

/// The first version: no pushes; the app updates the activity itself while it runs.
struct NoPushRegistrar: ActivityPushRegistrar {
  func register(tripId: String, activityId: String, token: Data) async {}
}

enum ActivityPush {
  /// false: local updates only. true once the Worker can send pushes.
  static let enabled = false

  /// What Activity.request is asked for: nil until pushes are enabled.
  static var pushType: PushType? { enabled ? .token : nil }

  @MainActor static func observe(_ activity: Activity<TripActivityAttributes>, registrar: ActivityPushRegistrar) {
    guard enabled else { return }
    let tripId = activity.attributes.tripId
    let id = activity.id
    Task {
      for await token in activity.pushTokenUpdates {
        await registrar.register(tripId: tripId, activityId: id, token: token)
      }
    }
  }
}
