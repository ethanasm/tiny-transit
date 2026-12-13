// Starts, refreshes and ends the trip Live Activity. First version: the app counts down locally and
// updates the activity whenever it refreshes. Updates while the app is closed need APNs pushes from
// the Worker; ActivityPush is where that plugs in.
import ActivityKit
import Foundation
import os

@MainActor
final class TripActivityController {
  private(set) var activity: Activity<TripActivityAttributes>?
  private let push: ActivityPushRegistrar
  private(set) var lastState: TripActivityAttributes.ContentState?
  private let log = Logger(subsystem: "me.ethanasm.tinytransit", category: "live-activity")

  init(push: ActivityPushRegistrar = NoPushRegistrar()) {
    self.push = push
    // Pick up an activity left running by an earlier launch.
    activity = Activity<TripActivityAttributes>.activities.first
    trackedAttributes = activity?.attributes
    trackedTripId = trackedAttributes?.tripId
  }

  /// Set as soon as start() is called, before the activity exists, so a refresh in between does not
  /// read "nothing tracked".
  private(set) var trackedTripId: String?
  private(set) var trackedAttributes: TripActivityAttributes?
  var isAvailable: Bool { ActivityAuthorizationInfo().areActivitiesEnabled }

  func start(attributes: TripActivityAttributes, state: TripActivityAttributes.ContentState) {
    trackedAttributes = attributes
    trackedTripId = attributes.tripId
    lastState = state
    Task {
      for old in Activity<TripActivityAttributes>.activities { await old.end(nil, dismissalPolicy: .immediate) }
      do {
        let content = ActivityContent(state: state, staleDate: state.arriveAt.addingTimeInterval(120))
        let a = try Activity.request(attributes: attributes, content: content, pushType: ActivityPush.pushType)
        activity = a
        ActivityPush.observe(a, registrar: push)
      } catch {
        trackedAttributes = nil
        trackedTripId = nil
        log.error("could not start the Live Activity: \(error.localizedDescription, privacy: .public)")
      }
    }
  }

  /// Sends a new prediction to the running activity, if it changed.
  func update(_ state: TripActivityAttributes.ContentState) {
    guard let activity, lastState != state else { return }
    lastState = state
    let id = activity.id
    let content = ActivityContent(state: state, staleDate: state.arriveAt.addingTimeInterval(120))
    Task.detached { await Self.find(id)?.update(content) }
  }

  /// Ends the activity, leaving the last state on the Lock Screen briefly when the trip has run.
  func end(after date: Date? = nil) {
    trackedTripId = nil
    trackedAttributes = nil
    lastState = nil
    guard let activity else { return }
    self.activity = nil
    let id = activity.id
    Task.detached { await Self.find(id)?.end(nil, dismissalPolicy: date.map { .after($0) } ?? .immediate) }
  }

  /// Activities are not Sendable, so tasks look them up by id rather than capture them.
  nonisolated private static func find(_ id: String) -> Activity<TripActivityAttributes>? {
    Activity<TripActivityAttributes>.activities.first { $0.id == id }
  }
}
