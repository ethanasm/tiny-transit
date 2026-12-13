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
  /// The deployed Worker. For `npm run dev:worker`, pass `-baseURL http://localhost:8787` in the
  /// simulator, or the Mac's LAN address on a phone.
  static let defaultBaseURL = URL(string: "https://tiny-transit.ethanasm.me")!

  static let baseURLKey = "baseURL"
  static let fixtureKey = "fixture"

  static var baseURL: URL { baseURL(stored: UserDefaults.standard.string(forKey: baseURLKey)) }

  /// A blank server field means the deployed Worker.
  static func baseURL(stored: String?) -> URL {
    let s = stored?.trimmingCharacters(in: .whitespaces) ?? ""
    return s.isEmpty ? defaultBaseURL : URL(string: s) ?? defaultBaseURL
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
