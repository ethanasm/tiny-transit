/// Persist what the rider hides so new agencies start visible. The corridor
/// snapshot has an agency field. All SF uses route names across all feeds.
struct HiddenAgencies: OptionSet, Sendable {
  let rawValue: Int

  static let metro = Self(rawValue: 1)
  static let bart = Self(rawValue: 2)
  static let caltrain = Self(rawValue: 4)
  static let goldenGate = Self(rawValue: 8)
  static let samTrans = Self(rawValue: 16)
  static let buses = Self(rawValue: 32)
  static let cableCars = Self(rawValue: 64)
  static let streetcars = Self(rawValue: 128)
  static let muni: Self = [.metro, .buses, .cableCars, .streetcars]
  static let all: Self = [.muni, .bart, .caltrain, .goldenGate, .samTrans]

  var onlyRegionalBuses: Bool {
    contains([.muni, .bart, .caltrain]) && !contains(.all)
  }

  /// With the trains hidden, streetcars and cable cars are all that's left for the wide view of All SF.
  var hidesTrains: Bool { contains([.metro, .bart, .caltrain]) }

  var visibleMuniCount: Int { Self.muni.subtracting(self).rawValue.nonzeroBitCount }

  mutating func toggleMuni() {
    // As with a mixed checkbox, the first tap restores the whole group.
    if isDisjoint(with: .muni) { formUnion(.muni) }
    else { subtract(.muni) }
  }

  /// Which of the feeds the rider can see are behind, on both maps.
  func behindNote(_ stale: Snapshot.Stale?) -> String? {
    guard let stale else { return nil }
    let muni = stale.muni && !contains(.muni)
    let bart = stale.bart && !contains(.bart)
    if muni && bart { return "Muni and BART are running behind" }
    if muni { return "Muni is running behind" }
    if bart { return "BART is running behind" }
    return nil
  }

  func hides(_ agency: Agency, line: String, mode: Mode? = nil) -> Bool {
    if agency == .bart { return contains(.bart) }
    // Use the corridor's actual mode when available. All SF provides only
    // a bus override. KLM and the owl/replacement services are buses.
    switch mode {
    case .metro: return contains(.metro)
    case .bus: return contains(.buses)
    case .cablecar: return contains(.cableCars)
    case .streetcar: return contains(.streetcars)
    case .bart: return contains(.bart)
    case nil:
      switch line {
      case "J", "K", "L", "M", "N", "T": return contains(.metro)
      case "PH", "PM", "CA": return contains(.cableCars)
      case "F": return contains(.streetcars)
      default: return contains(.buses)
      }
    }
  }

  /// These keys match the rail artwork and the JavaScriptCore planner.
  static let railModes = ["metro", "bart", "train", "cable", "f"]

  /// What hides a mode of the rail artwork.
  static func flag(mode: String) -> Self? {
    ["metro": .metro, "bart": .bart, "train": .caltrain, "cable": .cableCars, "f": .streetcars][mode]
  }

  func hidesRailMode(_ mode: String) -> Bool {
    switch mode {
    case "metro": contains(.metro)
    case "bart": contains(.bart)
    case "train": contains(.caltrain)
    case "cable": contains(.cableCars)
    case "f": contains(.streetcars)
    default: false
    }
  }

  /// For planning trips, which don't use buses.
  var excludedModes: [String] { Self.railModes.filter(hidesRailMode) }
  /// For lists of departures, which have Muni's buses too.
  var hiddenModes: [String] { excludedModes + (contains(.buses) ? ["bus"] : []) }
  func hidesMode(_ mode: String) -> Bool { mode == "bus" ? contains(.buses) : hidesRailMode(mode) }
  var filtersMarket: Bool { !isDisjoint(with: [.muni, .bart]) }

  func hides(_ vehicle: CitySnapshot.Vehicle) -> Bool {
    if vehicle.isBus {
      if let bus = RegionalBus(line: vehicle.line) { return contains(bus.flag) }
      return contains(.buses)
    }
    if vehicle.line == "Caltrain" { return contains(.caltrain) }
    if BadgeShape.bartLabels[vehicle.line] != nil { return contains(.bart) }
    return hides(.muni, line: vehicle.line)
  }

  func visible(_ vehicles: [CitySnapshot.Vehicle]) -> [CitySnapshot.Vehicle] {
    isEmpty ? vehicles : vehicles.filter { !hides($0) }
  }
}

/// Route numbers overlap between agencies. Keep the namespace in cache
/// keys, motion and selection, and strip it only for the rider-facing badge.
enum RegionalBus: String, Sendable {
  case goldenGate = "GG"
  case samTrans = "SM"

  init?(line: String) {
    guard line.count > 3, line.dropFirst(2).first == ":" else { return nil }
    self.init(rawValue: String(line.prefix(2)))
  }

  var name: String { self == .goldenGate ? "Golden Gate Transit" : "SamTrans" }
  var sprite: String { self == .goldenGate ? "gg" : "sm" }
  var icon: String { sprite + "_icon" }
  var color: String { self == .goldenGate ? "#165c43" : "#114d91" }
  var flag: HiddenAgencies { self == .goldenGate ? .goldenGate : .samTrans }
}
