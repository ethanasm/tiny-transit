import Foundation

enum FixtureKind: String, Sendable, CaseIterable {
  /// The recorded corridor snapshot with the built static data.
  case recorded
  /// The hand-placed sample that lines up with the placeholder map.
  case sample
}

/// Settings kept in UserDefaults. Launch arguments override them, e.g. `-fixture recorded` or
/// `-baseURL http://192.168.1.20:8787` (UserDefaults reads `-key value` pairs from the arguments).
enum AppConfig {
  /// `npm run dev:worker` (wrangler dev) listens here. On a phone, use the Mac's LAN address instead.
  static let defaultBaseURL = URL(string: "http://localhost:8787")!

  static let baseURLKey = "baseURL"
  static let fixtureKey = "fixture"

  static var baseURL: URL {
    UserDefaults.standard.string(forKey: baseURLKey).flatMap(URL.init(string:)) ?? defaultBaseURL
  }

  /// nil means live data from the Worker.
  static var fixture: FixtureKind? {
    let raw = UserDefaults.standard.string(forKey: fixtureKey) ?? ""
    if raw == "1" || raw == "true" { return .recorded }
    return FixtureKind(rawValue: raw)
  }

  /// Seconds into the fixture run to start at (`-fixtureAt 120`), like the page's `?at=`.
  static var fixtureStartAt: Double { UserDefaults.standard.double(forKey: "fixtureAt") }
}
