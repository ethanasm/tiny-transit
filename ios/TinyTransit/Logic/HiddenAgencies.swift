/// Persist what the rider hides so new agencies start visible. The corridor
/// snapshot has an agency field. All SF uses route names across all feeds.
struct HiddenAgencies: OptionSet, Sendable {
  let rawValue: Int

  static let muni = Self(rawValue: 1)
  static let bart = Self(rawValue: 2)
  static let caltrain = Self(rawValue: 4)
  static let goldenGate = Self(rawValue: 8)
  static let samTrans = Self(rawValue: 16)
  static let all: Self = [.muni, .bart, .caltrain, .goldenGate, .samTrans]

  var onlyRegionalBuses: Bool {
    contains([.muni, .bart, .caltrain]) && !contains(.all)
  }

  func hides(_ agency: Agency) -> Bool {
    contains(agency == .bart ? .bart : .muni)
  }

  func hides(_ vehicle: CitySnapshot.Vehicle) -> Bool {
    if vehicle.isBus, let bus = RegionalBus(line: vehicle.line) { return contains(bus.flag) }
    if vehicle.line == "Caltrain" { return contains(.caltrain) }
    return contains(BadgeShape.bartLabels[vehicle.line] == nil ? .muni : .bart)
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
