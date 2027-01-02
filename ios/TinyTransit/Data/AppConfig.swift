import Foundation

enum FixtureKind: String, Sendable, CaseIterable {
  /// The recorded corridor snapshot with the built static data.
  case recorded
  /// The hand-placed sample.
  case sample
}

/// Only Debug reads development preferences. An upgrade must never send a live request to a
/// previously configured test server or replay an old fixture in place of live departures.
enum AppConfig {
  /// The deployed Worker. For `npm run dev:worker`, pass `-baseURL http://localhost:8787` in the
  /// simulator, or the Mac's LAN address on a phone.
  static let defaultBaseURL = URL(string: "https://tiny-transit.ethanasm.me")!

  static let fixtureKey = "fixture"

  /// RevenueCat's public key, from Info.plist. Empty until the App Store products are ready: nothing
  /// can be bought then, and nothing asks to be while the server has payment switched off.
  static let revenueCatKey = Bundle.main.object(forInfoDictionaryKey: "RevenueCatKey") as? String ?? ""

  #if DEBUG
  static let baseURLKey = "baseURL"
  static var baseURL: URL { baseURL(stored: UserDefaults.standard.string(forKey: baseURLKey)) }

  #if targetEnvironment(simulator)
  private static let onDevice = false
  #else
  private static let onDevice = true
  #endif

  /// A blank server field means the deployed Worker. So does localhost on a phone, where nothing
  /// listens; earlier builds could have saved it as their default.
  static func baseURL(stored: String?, onDevice: Bool = onDevice) -> URL {
    let s = stored?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard !s.isEmpty, let url = URL(string: s) else { return defaultBaseURL }
    if onDevice, ["localhost", "127.0.0.1"].contains(url.host()) { return defaultBaseURL }
    return url
  }
  #else
  static let baseURL = defaultBaseURL
  #endif

  static func fixtureValue(_ key: String, defaults: UserDefaults = .standard) -> String? {
    #if DEBUG
    defaults.string(forKey: key)
    #elseif targetEnvironment(simulator)
    // The Release simulator supports explicit launch arguments for screenshots.
    defaults.volatileDomain(forName: UserDefaults.argumentDomain)[key] as? String
    #else
    nil
    #endif
  }

  /// Saved corridor trips are available on Market Street without changing
  /// the default. Explicit trips, active rides and corridor replays open there.
  static func opensAllSF(launch: [String: String], fixture: FixtureKind?, tracking: Bool, selection: String?) -> Bool {
    if selection == "1" { return true }
    if selection == "0" { return false }
    return launch["from"] == nil && launch["to"] == nil && fixture == nil && !tracking
  }

  /// nil means live data from the Worker.
  static var fixture: FixtureKind? {
    guard let raw = fixtureValue(fixtureKey) else { return nil }
    if raw == "1" || raw == "true" { return .recorded }
    return FixtureKind(rawValue: raw)
  }

  /// Set by the map menu for a rider who wants the home from before.
  static let oldHomeKey = "oldHome"
  /// All SF's first screen, with a stop and one way from it. `-home old` or `-home phone` picks one whatever the map menu says.
  /// `-home free` shows the new one as someone without a subscription has it, to a subscriber too.
  static func phoneHome(old: Bool, launch: String? = fixtureValue("home")) -> Bool {
    switch launch {
    case "old": false
    case "phone", "free": true
    default: !old
    }
  }
  static var freeMap: Bool { fixtureValue("home") == "free" }

  /// Leave by, Arrive at and the choice of routes wait for the release checks of the trip planner, as on the website.
  /// `-tripTimes 1` shows them in debug and simulator builds.
  static var tripTimes: Bool { fixtureValue("tripTimes") == "1" }

  /// `-paywall map` shows the screen for someone without a subscription, with sample prices. `plans`,
  /// `account`, `paid` and `thanks` open what comes after it. `failed` and `failed-web` have a payment to fix.
  static var samplePaywall: String? { fixtureValue("paywall") }

  /// `-shop sample` has plans to look at without the App Store, for pictures of the offer.
  static var sampleShop: Bool { samplePaywall != nil || fixtureValue("shop") == "sample" }

  /// `-desk offer` opens the new home with the offer over it, for pictures: nobody who has the map is offered it.
  static var phoneOffer: Bool { fixtureValue("desk") == "offer" }

  static var fixtureStartAt: Double { fixtureValue("fixtureAt").flatMap(Double.init) ?? 0 }
}
