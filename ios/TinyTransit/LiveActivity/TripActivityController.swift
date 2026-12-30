import ActivityKit
import Foundation
import Observation

/// Both maps share a single rider-selected activity. No route or location
/// data leaves the device. The system runs the countdown while suspended.
@MainActor @Observable
final class TripActivityController {
  @ObservationIgnored private var activity: Activity<TripActivityAttributes>?
  @ObservationIgnored private var observer: Task<Void, Never>?
  @ObservationIgnored private var pendingUpdate: Task<Void, Never>?
  private let push: ActivityPushRegistrar
  private(set) var lastState: TripActivityAttributes.ContentState?
  @ObservationIgnored private var lastStale: Date?
  private(set) var trackedAttributes: TripActivityAttributes?
  var trackedTripId: String? { trackedAttributes?.tripId }
  var problem: String?

  init(push: ActivityPushRegistrar = NoPushRegistrar()) {
    self.push = push
    if let existing = Activity<TripActivityAttributes>.activities.first(where: {
      $0.activityState == .active || $0.activityState == .stale
    }) {
      adopt(existing, state: existing.content.state)
      // An All SF activity of an app before the station countdown has nothing to show in this one.
      if existing.attributes.isCity, existing.content.state.city == nil { end() }
      endExpiredJourney()
    }
  }

  private func adopt(_ current: Activity<TripActivityAttributes>, state: TripActivityAttributes.ContentState) {
    observer?.cancel()
    pendingUpdate?.cancel()
    activity = current
    trackedAttributes = current.attributes
    lastState = state
    lastStale = current.content.staleDate
    observer = Task { [weak self] in
      for await status in current.activityStateUpdates {
        guard !Task.isCancelled, self?.activity?.id == current.id else { return }
        if status == .dismissed || status == .ended {
          self?.clear()
          return
        }
      }
    }
  }

  @discardableResult
  func start(attributes: TripActivityAttributes, state: TripActivityAttributes.ContentState) -> Bool {
    guard ActivityAuthorizationInfo().areActivitiesEnabled else {
      problem = "Allow Live Activities for Tiny Transit in iPhone Settings, then try again."
      return false
    }
    do {
      // Request while foregrounded. Only retire the previous ride on success.
      let old = activity?.id
      let content = ActivityContent(state: state, staleDate: state.staleDate)
      let current = try Activity.request(attributes: attributes, content: content, pushType: ActivityPush.pushType)
      adopt(current, state: state)
      if let old { Self.dismiss(old) }
      ActivityPush.observe(current, registrar: push)
      problem = nil
      return true
    } catch {
      problem = "Couldn’t start a Live Activity. Check Live Activities in Settings and try again."
      return false
    }
  }

  func update(_ state: TripActivityAttributes.ContentState) {
    // A Market Street ride moves its stale date on once it has left, even with the same times.
    guard let activity, lastState?.matches(state) != true || (state.city == nil && lastStale != state.staleDate) else { return }
    lastState = state
    lastStale = state.staleDate
    let previous = pendingUpdate
    let id = activity.id
    pendingUpdate = Task.detached {
      await previous?.value
      guard !Task.isCancelled else { return }
      await Self.find(id)?.update(ActivityContent(state: state, staleDate: state.staleDate))
    }
  }

  /// Takes an All SF trip off the Lock Screen `grace` seconds after it should have arrived.
  func endExpiredJourney(after grace: Double = CityActivity.lateGrace, now: Date = .now) {
    if let state = lastState, state.city != nil, state.arriveAt.addingTimeInterval(grace) <= now { end() }
  }

  private func clear() {
    observer?.cancel()
    pendingUpdate?.cancel()
    activity = nil
    trackedAttributes = nil
    lastState = nil
    lastStale = nil
  }

  func end(after date: Date? = nil) {
    let id = activity?.id
    clear()
    if let id { Self.dismiss(id, after: date) }
  }

  #if DEBUG
    /// For tests: a ride on the Lock Screen, without asking iOS for an activity.
    func pretendToTrack(_ attributes: TripActivityAttributes, state: TripActivityAttributes.ContentState) {
      trackedAttributes = attributes
      lastState = state
    }
  #endif

  // Activity isn't Sendable. Resolve it by ID on the executor calling ActivityKit.
  private nonisolated static func find(_ id: String) -> Activity<TripActivityAttributes>? {
    Activity<TripActivityAttributes>.activities.first { $0.id == id }
  }

  private nonisolated static func dismiss(_ id: String, after date: Date? = nil) {
    Task.detached { await find(id)?.end(nil, dismissalPolicy: date.map { .after($0) } ?? .immediate) }
  }
}
