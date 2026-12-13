// The app's state: where from, where to, the options, the selected vehicle, and the map scene.
import Foundation
import Observation

struct OptionRow: Identifiable, Equatable {
  var option: TripOption
  var line: LineInfo?
  var minutes: Int
  var whereText: String
  var id: String { option.tripId }
}

@MainActor
@Observable
final class AppModel {
  private(set) var store: TransitStore
  private(set) var fixture: FixtureKind?
  private(set) var geometry: MapGeometry?
  private(set) var scene: MapScene?
  private(set) var setupError: String?

  var origin: Place? {
    didSet { if origin != oldValue { originChanged() } }
  }
  var dest: Place? {
    didSet { if dest != oldValue { clearSelection() } }
  }
  private(set) var selectedTripId: String?
  private(set) var selectedVehicleId: String?
  private(set) var options: [TripOption] = []
  private(set) var rows: [OptionRow] = []
  private(set) var trackingTripId: String?
  /// The snapshot revision the options were last worked out from; -1 until then. The store can take
  /// a snapshot while the refresh loop is stopped, and the sheet must not call that "0 ways".
  private(set) var optionsRevision = -1

  @ObservationIgnored let activities = TripActivityController()
  @ObservationIgnored private var lines: [String: LineInfo] = [:]
  @ObservationIgnored private var refreshTask: Task<Void, Never>?
  @ObservationIgnored private var seenRevision = -1

  init() {
    fixture = AppConfig.fixture
    store = Self.makeStore(fixture: AppConfig.fixture)
    trackingTripId = activities.trackedTripId
  }

  private static func makeStore(fixture: FixtureKind?) -> TransitStore {
    let bundledStatic = try? BundleData.staticData(fixture ?? .recorded)
    if let fixture, let staticData = bundledStatic, let raw = try? BundleData.snapshot(fixture) {
      let replay = FixtureReplay(raw: raw, startAt: AppConfig.fixtureStartAt)
      return TransitStore(source: FixtureSource(staticData: staticData, replay: replay))
    }
    return TransitStore(source: LiveSource(baseURL: AppConfig.baseURL), fallbackStatic: bundledStatic)
  }

  /// Rebuilds the data source after the settings change.
  func reconfigure() {
    stop()
    fixture = AppConfig.fixture
    store = Self.makeStore(fixture: fixture)
    geometry = nil
    scene = nil
    options = []
    rows = []
    seenRevision = -1
    clearSelection()
    start()
  }

  var places: [Place] { store.staticData.map { orderPlaces($0.places) } ?? [] }

  // MARK: - Lifecycle

  /// While the app is active: poll, and refresh the sheet and map every second.
  func start() {
    store.start()
    guard refreshTask == nil else { return }
    refreshTask = Task { [weak self] in
      while !Task.isCancelled {
        self?.refresh()
        try? await Task.sleep(for: .milliseconds(500))
      }
    }
  }

  func stop() {
    store.stop()
    refreshTask?.cancel()
    refreshTask = nil
  }

  private func ensureMap() {
    guard geometry == nil, let staticData = store.staticData else { return }
    do {
      let manifest = try BundleData.manifest()
      let geo = MapGeometry(manifest: manifest, staticData: staticData)
      geometry = geo
      lines = Dictionary(staticData.lines.map { ("\($0.agency.rawValue):\($0.line)", $0) }, uniquingKeysWith: { a, _ in a })
      let scene = MapScene(geometry: geo, size: CGSize(width: 390, height: 844))
      scene.onTapVehicle = { [weak self] id in self?.tapVehicle(id) }
      self.scene = scene
      let defaults = UserDefaults.standard
      if origin == nil, let id = defaults.string(forKey: "from") { origin = staticData.places.first { $0.id == id } }
      if dest == nil, let id = defaults.string(forKey: "to") { dest = staticData.places.first { $0.id == id } }
    } catch {
      setupError = "The map is missing from the app bundle."
    }
  }

  func line(_ agency: Agency, _ line: String) -> LineInfo? { lines["\(agency.rawValue):\(line)"] }

  // MARK: - Refresh

  func refresh() {
    ensureMap()
    guard let geo = geometry else { return }
    let now = store.serverNow
    let snap = store.snapshot

    var placed: [MapVehicle] = []
    var drawn: [String: Vehicle] = [:]
    for v in snap.vehicles {
      drawn[v.id] = v
      if let p = geo.placeVehicle(v) {
        placed.append(MapVehicle(vehicle: v, placement: p, fresh: freshness(v, serverNow: now), line: line(v.agency, v.line)))
      }
    }
    if store.revision != seenRevision {
      seenRevision = store.revision
      // A selected vehicle that left the snapshot can no longer be followed.
      if let id = selectedVehicleId, drawn[id] == nil { selectedVehicleId = nil }
    }

    if let origin, let dest, store.hasSnapshot, let staticData = store.staticData {
      options = (try? tripOptions(snapshot: snap, staticData: staticData, origin: origin.id, dest: dest.id, now: now)) ?? []
      let next = options.prefix(4).map { o in
        OptionRow(
          option: o, line: line(o.agency, o.line), minutes: minutesUntil(o.boardAt, now: now),
          whereText: describeWhere(o, vehicle: o.vehicleId.flatMap { drawn[$0] }, geometry: geo))
      }
      if next != rows { rows = next }
      if optionsRevision != store.revision { optionsRevision = store.revision }
    } else {
      options = []
      if !rows.isEmpty { rows = [] }
      if optionsRevision != -1 { optionsRevision = -1 }
    }

    let selectedOption = options.first { $0.tripId == selectedTripId }
    let callout = selectedOption.flatMap { o -> String? in
      guard o.vehicleId == selectedVehicleId else { return nil }
      let min = minutesUntil(o.boardAt, now: now)
      return min == 0 ? "Yours · now" : "Yours · \(min) min"
    }
    scene?.show(placed, selected: selectedVehicleId, callout: callout)
    updateActivity(now: now, drawn: drawn, geo: geo)
  }

  // MARK: - Selection

  func pick(_ tripId: String) {
    guard let o = options.first(where: { $0.tripId == tripId }) else { return }
    selectedTripId = tripId
    // An assigned option has no vehicle on this run to show: select the row, highlight nothing.
    let vid = o.status == .assigned ? nil : o.vehicleId
    selectedVehicleId = vid.flatMap { id in store.snapshot.vehicles.contains { $0.id == id } ? id : nil }
    refresh()
  }

  func tapVehicle(_ id: String) {
    if let o = options.first(where: { $0.vehicleId == id && $0.status != .assigned }) {
      pick(o.tripId)
    } else {
      selectedTripId = nil
      selectedVehicleId = id
      refresh()
    }
  }

  func clearSelection() {
    selectedTripId = nil
    selectedVehicleId = nil
    optionsRevision = -1
  }

  /// True once the sheet's options come from the snapshot being shown.
  var optionsReady: Bool { store.hasSnapshot && optionsRevision == store.revision }

  private func originChanged() {
    clearSelection()
    if let origin { scene?.centre(on: origin) }
  }

  // MARK: - Live Activity

  func track(_ row: OptionRow) {
    guard let origin, let dest else { return }
    let o = row.option
    let attributes = TripActivityAttributes(
      tripId: o.tripId, badge: badgeLabel(agency: o.agency, line: o.line), lineName: row.line?.name ?? o.line,
      badgeColor: row.line.flatMap { RGB(hex: $0.color) } ?? .neutral, badgeTextColor: row.line.flatMap { RGB(hex: $0.textColor) } ?? .white,
      headsign: o.headsign, originId: origin.id, originName: origin.name, destinationId: dest.id, destinationName: dest.name, vehicleKind: vehicleKind(o.agency, row.line?.mode))
    activities.start(attributes: attributes, state: activityState(o, clock: store.clock, whereText: row.whereText))
    trackingTripId = o.tripId
  }

  func stopTracking() {
    activities.end()
    trackingTripId = nil
  }

  private func updateActivity(now: Double, drawn: [String: Vehicle], geo: MapGeometry) {
    guard let tripId = activities.trackedTripId else {
      if trackingTripId != nil { trackingTripId = nil }
      return
    }
    // The tracked trip may not be among this origin and destination's options any more (the user
    // changed places): look it up in the snapshot directly.
    guard let attributes = activities.trackedAttributes, let staticData = store.staticData,
      let o = (try? tripOptions(snapshot: store.snapshot, staticData: staticData, origin: attributes.originId, dest: attributes.destinationId, now: now))?
        .first(where: { $0.tripId == tripId })
    else {
      // Boarded or gone from the predictions: leave it up until its arrival time has passed.
      if let state = activities.lastState, store.hasSnapshot {
        activities.end(after: state.arriveAt.addingTimeInterval(60))
        trackingTripId = nil
      }
      return
    }
    let whereText = describeWhere(o, vehicle: o.vehicleId.flatMap { drawn[$0] }, geometry: geo)
    activities.update(activityState(o, clock: store.clock, whereText: whereText))
  }
}

/// The Live Activity's changing part for an option, with server times turned into phone dates.
func activityState(_ o: TripOption, clock: ServerClock, whereText: String) -> TripActivityAttributes.ContentState {
  TripActivityAttributes.ContentState(
    boardAt: clock.date(forServerTime: o.boardAt).roundedToSecond, arriveAt: clock.date(forServerTime: o.arriveAt).roundedToSecond,
    vehicleLabel: o.vehicleLabel, status: o.status.rawValue, whereText: whereText)
}

func vehicleKind(_ agency: Agency, _ mode: Mode?) -> String {
  if agency == .bart { return "BART" }
  switch mode ?? .bus {
  case .metro: return "train"
  case .streetcar, .cablecar: return "car"
  case .bus, .bart: return "bus"
  }
}

/// Stations first, in the order the data lists them, then the stops between them by name.
func orderPlaces(_ places: [Place]) -> [Place] {
  places.filter(\.station) + places.filter { !$0.station }.sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
}

extension Date {
  /// Whole seconds, so a refresh with the same prediction does not count as a change.
  var roundedToSecond: Date { Date(timeIntervalSince1970: timeIntervalSince1970.rounded()) }
}
