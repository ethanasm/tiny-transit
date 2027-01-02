// Updates for an All SF trip on the Lock Screen while the phone is locked, sent by the Worker
// (worker/src/trip-push.ts) while TRIP_UPDATES is on there. The new home asks the rider at each trip, and keeps the
// answer under `ActivityPush.key`. Without a yes nothing here runs and nothing leaves the phone.
import ActivityKit
import Foundation
import Observation
import UIKit

enum ActivityPush {
  static let available = true
  /// Whether the rider asked for updates.
  static let key = "tripUpdates"
  /// Whether riders are asked. `-tripUpdatesShown 1` shows the question for pictures, and sends nothing.
  static var offered: Bool { available || AppConfig.fixtureValue("tripUpdatesShown") == "1" }
}

/// An All SF trip as the Worker follows it. It has the stations and the times of the rides, and no more of a
/// walk than its length: where a trip starts and ends, and every path, stay on the phone.
struct UpdatedTrip: Encodable, Equatable, Sendable {
  struct Leg: Encodable, Equatable, Sendable {
    let kind, from, to, line, mode, destination, vehicleId: String
    let minutes, stops, wait: Int
    let metres: Double
    let startAt, endAt: Double?
    let platform: Int?
    let predicted: Bool
    let calls: [CityPlanner.Call]?

    init(_ leg: CityPlanner.Leg) {
      kind = leg.kind
      from = leg.walking ? "" : leg.from
      to = leg.walking ? "" : leg.to
      (line, mode, destination, vehicleId) = (leg.line, leg.mode, leg.destination, leg.vehicleId)
      (minutes, stops, wait, metres) = (leg.minutes, leg.stops, max(0, leg.wait), leg.metres)
      (startAt, endAt, platform) = (leg.startAt, leg.endAt, leg.platform)
      predicted = leg.predicted == true
      calls = leg.walking ? nil : leg.calls
    }
  }

  struct Badge: Encodable, Equatable, Sendable {
    let text: String
    let background, foreground: RGB
  }

  let legs: [Leg]
  let step: Int
  let aboard, on, underway: Bool
  let badges: [String: Badge]
  /// Seconds that the phone's clock is ahead of the server's.
  let skew: Double

  /// nil for a trip that the Worker doesn't follow: one by bus, or with no ride.
  init?(trip: CityPlanner.Trip, progress: TripProgress, clock: ServerClock, styles: [String: LineInfo]) {
    guard Self.covers(trip) else { return nil }
    legs = trip.legs.map(Leg.init)
    (step, aboard, on, underway) = (progress.step, progress.aboard, progress.sure, progress.underway)
    // A change can be to another line that goes there too, so every train's.
    let lines = Set(styles.values.filter { $0.mode != .bus }.map(\.line)).union(trip.rides.map(\.line)).union(["CA", "PH", "PM"])
    badges = Dictionary(uniqueKeysWithValues: lines.map { line in
      let badge = CityBadge(line: line, styles: styles)
      return (line, Badge(text: badge.text, background: RGB(hex: badge.color) ?? .neutral, foreground: RGB(hex: badge.textColor) ?? .white))
    })
    skew = clock.date(forServerTime: 0).timeIntervalSince1970.rounded()
  }

  /// The Worker follows trips by train only, so riders are asked about no other.
  static func covers(_ trip: CityPlanner.Trip) -> Bool { !trip.rides.isEmpty && !trip.rides.contains { $0.mode == "bus" } }

  /// Only the phone knows how the last walk goes.
  private func lastWalkEnds(as other: Self) -> Bool {
    guard step == legs.count - 1, let a = legs.last, let b = other.legs.last, a.kind == "walk" else { return true }
    return abs((a.endAt ?? 0) - (b.endAt ?? 0)) < 60
  }

  /// Whether it says the same as `other` but for times, which the Worker keeps up to date by itself.
  func sameRide(as other: Self) -> Bool {
    step == other.step && aboard == other.aboard && on == other.on && underway == other.underway && abs(skew - other.skew) < 5
      && lastWalkEnds(as: other) && legs.map(\.line) == other.legs.map(\.line) && legs.map(\.vehicleId) == other.legs.map(\.vehicleId)
  }
}

/// Tells the Worker about the trip on the Lock Screen, and when it is over. A trip is right without it, so
/// whatever goes wrong here is left at that.
@MainActor @Observable
final class TripUpdates {
  typealias Send = (_ key: String, _ body: UpdateRequest) async throws -> Void

  private let defaults: UserDefaults
  private let available: Bool
  private let put: Send
  private let drop: (_ key: String) async throws -> Void
  private let wait: @Sendable () async -> Void
  private let now: () -> Double

  @ObservationIgnored private var activity: String?
  @ObservationIgnored private var key = ""
  @ObservationIgnored private var token: String?
  @ObservationIgnored private var trip: UpdatedTrip?
  /// What the Worker has.
  @ObservationIgnored private var sent: (token: String, trip: UpdatedTrip)?
  @ObservationIgnored private var sending: Task<Void, Never>?
  /// The Worker said no to this trip, and would again.
  @ObservationIgnored private var refused = false
  /// The Worker answered last that it doesn't send updates for this trip, so the card is only what the phone counts down.
  private(set) var declined = false
  /// When the Worker first had this trip, or may have had it, in server time. It follows one for three hours (TRIP_SECONDS in
  /// worker/src/trip-push.ts), and would start over if it were sent again after that.
  @ObservationIgnored private var since: Double?
  private static let longest = 10_800.0

  /// The key of the activity that the Worker has, so that it can still be ended after the app was closed.
  private static let keptKey = "tripUpdateKey"
  /// The keys of trips that are over, until the Worker has heard.
  private static let overKey = "tripUpdateKeysOver"

  init(access: Access, defaults: UserDefaults = .standard) {
    self.defaults = defaults
    available = ActivityPush.available
    let api = access.api
    put = { key, body in
      let work = Task { try await access.asSubscriber { credential in try await api.updateTrip(key: key, body: body.by(credential), credential) } }
      // Riders start a trip and lock the phone. Its token comes a moment later.
      let held = UIApplication.shared.beginBackgroundTask { work.cancel() }
      defer { UIApplication.shared.endBackgroundTask(held) }
      try await withTaskCancellationHandler { try await work.value } onCancel: { work.cancel() }
    }
    drop = { try await api.endTripUpdates(key: $0) }
    wait = { try? await Task.sleep(for: .seconds(30)) }
    now = { Date.now.timeIntervalSince1970 }
  }

  /// For tests.
  init(defaults: UserDefaults, put: @escaping Send, drop: @escaping (String) async throws -> Void, wait: @escaping @Sendable () async -> Void,
       now: @escaping () -> Double = { Date.now.timeIntervalSince1970 }) {
    (self.defaults, self.put, self.drop, self.wait, self.now, available) = (defaults, put, drop, wait, now, true)
  }

  var enabled: Bool { available && defaults.bool(forKey: ActivityPush.key) }
  /// What the system is asked for along with the activity.
  var pushType: PushType? { enabled ? .token : nil }

  /// The activity on the Lock Screen, or nil when there is none. Ends the one before.
  func track(_ id: String?) {
    guard available, id != activity || id == nil else { return }
    sending?.cancel()
    let kept = defaults.dictionary(forKey: Self.keptKey) as? [String: String]
    if let id, kept?["id"] == id, let key = kept?["key"] {
      self.key = key
      since = kept?["since"].flatMap(Double.init)
    } else {
      since = nil
      forget()
      key = Self.newKey()
    }
    endOver()
    (activity, token, trip, sent, refused) = (id, nil, nil, nil, false)
    if declined { declined = false }
  }

  /// The system can change an activity's token at any time.
  func received(_ token: Data, for id: String) {
    guard id == activity else { return }
    self.token = token.map { String(format: "%02x", $0) }.joined()
    send()
  }

  /// The Worker has a trip.
  var owes: Bool { available && defaults.dictionary(forKey: Self.keptKey) != nil }

  /// nil when the rider wants no more updates, or for a trip that the Worker doesn't follow.
  func follow(_ trip: UpdatedTrip?) {
    guard activity != nil else { return }
    self.trip = trip
    if trip == nil, owes {
      sending?.cancel()
      forget()
      endOver()
      // For when they want them again.
      (key, sent) = (Self.newKey(), nil)
    }
    send()
  }

  private func send() {
    guard enabled, sending == nil, !refused, let activity, let token, let trip else { return }
    if let sent, sent.token == token, sent.trip.sameRide(as: trip) { return }
    let at = now() - trip.skew
    if let since, at >= since + Self.longest { return }
    let key = key
    keep(activity)
    sending = Task {
      var failed = false
      do {
        try await put(key, UpdateRequest(token: token, trip: trip))
        if activity == self.activity, since == nil { since = at }
        if key == self.key {
          sent = (token, trip)
          keep(activity)
          if declined { declined = false }
        }
      } catch let error as HTTPError where (400..<500).contains(error.status) && error.status != 429 {
        if key == self.key { (refused, declined) = (true, true) }
      } catch is SubscriptionNeeded {
        if key == self.key { (refused, declined) = (true, true) }
      } catch {
        failed = true
        if error is HTTPError, key == self.key { declined = true }
        // The Worker may have the trip, with only its answer lost on the way.
        let unheard = (error as? HTTPError)?.status == 429 || (error as? URLError)?.code == .notConnectedToInternet
        if !unheard, activity == self.activity, since == nil {
          since = at
          if key == self.key { keep(activity) }
        }
      }
      // No signal, or the Worker is busy.
      if failed, key == self.key { await wait() }
      sending = nil
      send()
    }
  }

  private func keep(_ activity: String) {
    var kept = ["id": activity, "key": key]
    kept["since"] = since.map { String($0) }
    defaults.set(kept, forKey: Self.keptKey)
  }

  private var over: [String] {
    get { defaults.stringArray(forKey: Self.overKey) ?? [] }
    set { defaults.set(newValue.isEmpty ? nil : newValue, forKey: Self.overKey) }
  }

  private func forget() {
    if let key = (defaults.dictionary(forKey: Self.keptKey) as? [String: String])?["key"] { over.append(key) }
    defaults.removeObject(forKey: Self.keptKey)
  }

  /// Without a signal, it is tried again with the next trip or launch.
  private func endOver() {
    let (keys, last) = (over, sending)
    guard !keys.isEmpty else { return }
    Task {
      // After a trip that is still on its way there.
      await last?.value
      for key in keys {
        do { try await drop(key) } catch let error as HTTPError where (400..<500).contains(error.status) && error.status != 429 {
          // The Worker has no such thing.
        } catch { continue }
        over.removeAll { $0 == key }
      }
    }
  }

  private static func newKey() -> String {
    Data((0..<32).map { _ in UInt8.random(in: .min ... .max) }).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }
}

/// The body of `PUT /api/trip-updates`.
struct UpdateRequest: Encodable, Sendable {
  let token: String
  let trip: UpdatedTrip
  var transaction: String? = nil

  #if DEBUG
    /// Xcode's builds get their tokens from Apple's test server.
    private let sandbox = true
  #else
    private let sandbox = false
  #endif

  init(token: String, trip: UpdatedTrip) { (self.token, self.trip) = (token, trip) }

  /// Someone who never signed in shows what they bought.
  func by(_ credential: AccountAPI.Credential) -> Self {
    var request = self
    if case .record(let record) = credential { request.transaction = record.transaction }
    return request
  }

  private enum CodingKeys: CodingKey { case token, sandbox, transaction }

  func encode(to encoder: any Encoder) throws {
    try trip.encode(to: encoder)
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(token, forKey: .token)
    try container.encode(sandbox, forKey: .sandbox)
    try container.encodeIfPresent(transaction, forKey: .transaction)
  }
}
