import Foundation

/// The website's recording of the All SF feed, played as if it were happening now, over and over.
/// Port of shared/src/demo.ts. It is fetched rather than bundled, so a new recording needs no release.
actor DemoFeed {
  private let recordedAt: Double
  private let seconds: Double
  private let frames: [[String: Any]]
  private let began: Double

  init(data: Data, began: Double) throws {
    guard let file = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let recordedAt = file["recordedAt"] as? Double, let seconds = file["seconds"] as? Double, seconds > 0,
          let frames = file["frames"] as? [[String: Any]], !frames.isEmpty
    else { throw CocoaError(.fileReadCorruptFile) }
    self.recordedAt = recordedAt
    self.seconds = seconds
    self.frames = frames
    self.began = began
  }

  static func load(from base: URL, began: Double) async throws -> DemoFeed {
    let (data, response) = try await URLSession.shared.data(for: URLRequest(url: base.appending(path: "demo/sf.json"), timeoutInterval: 20))
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    guard status == 200 else { throw HTTPError(status: status) }
    return try DemoFeed(data: data, began: began)
  }

  /// The feed at a moment in Unix seconds, and how often the recording has started over.
  func feed(at now: Double) throws -> (round: Int, snapshot: CitySnapshot) {
    let round = max(0, ((now - began) / seconds).rounded(.down))
    let start = began + round * seconds
    var vehicles: [String: [String: Any]] = [:]
    var upcoming: [Any] = []
    for frame in frames {
      let at = frame["at"] as? Double ?? 0
      if at > 0, start + at > now { break }
      for id in frame["gone"] as? [String] ?? [] { vehicles[id] = nil }
      for vehicle in frame["changed"] as? [[String: Any]] ?? [] {
        if let id = vehicle["id"] as? String { vehicles[id] = vehicle }
      }
      upcoming = frame["upcoming"] as? [Any] ?? []
    }
    let by = (start - recordedAt).rounded()
    let now: [String: Any] = [
      "vehicles": vehicles.sorted { $0.key < $1.key }.map { Self.shifted($0.value, by: by) },
      "upcoming": Self.shifted(upcoming, by: by),
    ]
    return (Int(round), try JSONDecoder().decode(CitySnapshot.self, from: JSONSerialization.data(withJSONObject: now)))
  }

  /// Moves every Unix time, wherever it sits, and leaves all else alone.
  private static func shifted(_ value: Any, by: Double) -> Any {
    if let list = value as? [Any] { return list.map { shifted($0, by: by) } }
    if let object = value as? [String: Any] { return object.mapValues { shifted($0, by: by) } }
    if let number = value as? Double, number > 1e9 { return number + by }
    return value
  }
}
