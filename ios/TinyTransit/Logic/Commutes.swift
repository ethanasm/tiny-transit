import Foundation

/// A commute that the rider saved, as shared/src/commutes.ts has it.
struct Commute: Codable, Sendable, Equatable, Identifiable {
  /// A place by where it is in the world, so that it outlives a map drawn another way.
  struct Spot: Codable, Sendable, Equatable {
    let name, detail: String
    let lat, lon: Double
  }

  enum End: Codable, Sendable, Equatable {
    /// Wherever the rider is when they look.
    case here
    case place(Spot)

    init(from decoder: Decoder) throws {
      let value = try decoder.singleValueContainer()
      self = if (try? value.decode(String.self)) == "here" { .here } else { .place(try value.decode(Spot.self)) }
    }

    func encode(to encoder: Encoder) throws {
      var value = encoder.singleValueContainer()
      switch self {
      case .here: try value.encode("here")
      case .place(let spot): try value.encode(spot)
      }
    }

    var name: String {
      switch self {
      case .here: "My location"
      case .place(let spot): spot.name
      }
    }
  }

  let id: String
  var name: String
  var from: End
  var to: Spot
  /// The kinds of service to leave out.
  var avoid: [String] = []
  /// Puts ways without a change first. Nil rather than false.
  var direct: Bool? = nil
  /// Minutes after midnight in San Francisco: not to leave before then.
  var after: Int? = nil

  static let longestName = 40
  static let most = 20

  /// The way back. Nil from "here", as where the rider set out from isn't known.
  var reversed: Commute? {
    guard case .place(let start) = from else { return nil }
    var back = self
    (back.from, back.to) = (.place(to), start)
    return back
  }

  enum Problem: String, Codable, Sendable {
    case name, place, same, full, storage
    /// It isn't as the rider opened it any more. Never from the planner.
    case changed
  }
  struct Saved: Decodable, Sendable, Equatable {
    var commutes: [Commute]?
    var problem: Problem?
  }

  /// See `CommuteNow` in shared/src/city-commute.ts.
  struct Now: Codable, Sendable, Equatable {
    enum State: String, Codable, Sendable { case locate, there, none, trip }
    enum Confidence: String, Codable, Sendable { case live, estimated, guess }
    struct Sure: Codable, Sendable, Equatable { let leave, arrive: Confidence }
    struct Way: Codable, Sendable, Equatable {
      let trip: CityPlanner.Trip
      var leaveAt: Double?
      let arriveAt: Double
      var confidence: Sure?
      var updated: Double?
    }

    let state: State
    var commute: Commute?
    /// With `state` `trip`, as is `arriveAt`.
    var trip: CityPlanner.Trip?
    var leaveAt, arriveAt: Double?
    var confidence: Sure?
    /// Unix seconds of the oldest report among its vehicles.
    var updated: Double?
    var next: Way?

    /// "22 → Yellow".
    var lines: String {
      let lines = trip?.rides.map(\.line) ?? []
      return lines.isEmpty ? "Walk" : lines.joined(separator: " → ")
    }

    /// When to board and when it gets there, each no surer than it is. Nil once it has gone. `later` is the time
    /// to leave after, while that is to come. The same as `timesOf` in web/src/home/commutes.ts.
    func times(at now: Double, later: Double?) -> String? {
      guard let trip, let arriveAt else { return nil }
      let ride = trip.rides.first
      let arrive = "Arrive \(confidence?.arrive == .live || ride == nil ? "" : "~")\(clockTime(arriveAt))"
      let then = later.map { "After \(clockAndHalf($0)) · " } ?? ""
      guard let ride else { return then + arrive }
      if confidence?.leave == .guess { return then.isEmpty ? "No vehicle in sight yet · \(arrive)" : then + arrive }
      guard let start = ride.startAt, start >= now else { return nil }
      let board = ride.scheduled == true ? "Board \(clockTime(start)) scheduled" : "Board \(confidence?.leave == .live ? "" : "~")\(clockTime(start))"
      var parts = [board, arrive]
      if later == nil, let updated {
        let age = max(0, now - updated)
        parts.append(age < 60 ? "\(Int(age))s ago" : "\(Int(age / 60)) min ago")
      }
      return then + parts.joined(separator: " · ")
    }
  }
}

/// The rider's saved commutes on this iPhone, as the text that `readCommutes` in shared/src/commutes.ts
/// reads. Nothing is sent to the server. Only the phone's new home uses them.
enum Commutes {
  static let key = "commutes"

  static func load(_ store: KeyValueStore) -> String? { store.string(forKey: key) }
  static func save(_ store: KeyValueStore, _ text: String) { store.set(text, forKey: key) }
  static func save(_ store: KeyValueStore, _ commutes: [Commute]) throws { save(store, String(decoding: try JSONEncoder().encode(commutes), as: UTF8.self)) }
  static func clear(_ store: KeyValueStore) { store.set(nil, forKey: key) }
}
