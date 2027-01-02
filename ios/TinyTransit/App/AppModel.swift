// The app's state: the place in view, where from and to, the options, the ride being followed, the
// selected vehicle and the map scene. Mirrors the state in web/src/main.ts.
import Foundation
import Observation

/// What the top bar and the planner show.
enum PlannerMode: Equatable {
  /// No destination: departures from the place in view, and "Where to?".
  case ask
  /// A trip's options.
  case trip
  /// The ride you picked.
  case follow
}

/// The corridor strip above the result rows: the stops, and each option's vehicle as a token.
struct StripModel: Equatable {
  struct Token: Equatable, Identifiable {
    var tripId: String
    var badge: String
    var lineName: String
    var color: String
    var textColor: String
    var x: Double
    var beyond: Bool
    var tone: RowTone
    var id: String { tripId }
  }
  var key: String
  var stops: [StripStop]
  var span: [Double]
  var tokens: [Token]
}

/// The corridor rail down the map's edge while following: your line's stops and your vehicle.
struct RailModel: Equatable {
  var stops: [StripStop]
  var span: [Double]
  var token: StripPosition?
}

@MainActor
@Observable
final class AppModel {
  private(set) var store: TransitStore
  private(set) var fixture: FixtureKind?
  private(set) var geometry: MapGeometry?
  private(set) var scene: MapScene?
  private(set) var setupError: String?
  var hiddenAgencies: HiddenAgencies {
    didSet {
      guard hiddenAgencies != oldValue else { return }
      defaults.set(hiddenAgencies.rawValue, forKey: Self.hiddenAgenciesKey)
      scene?.hiddenAgencies = hiddenAgencies
      if followed == nil, let option = options.first(where: { $0.tripId == selectedTripId }),
         hidesVehicle(option.agency, option.line) {
        selectedTripId = nil
      }
      if let cardInfo, hidesVehicle(cardInfo.agency, cardInfo.line) { closeCard() }
      if let id = selectedVehicleId, let vehicle = store.snapshot.vehicles.first(where: { $0.id == id }),
         hidesVehicle(vehicle.agency, vehicle.line) {
        selectedVehicleId = nil
      }
      refresh()
    }
  }

  private(set) var origin: Place? {
    didSet { if origin != oldValue { resultFilter = "all" } }
  }
  private(set) var dest: Place? {
    didSet {
      guard dest != oldValue else { return }
      resultFilter = "all"
      if dest != nil { boardDirection = nil }
    }
  }
  /// The results' mode chip: "all" or a mode. Kept here so it survives a rotation.
  var resultFilter = "all"
  /// The place departures are from: the one chosen until the map is moved by hand, then the
  /// middle of the open map.
  private(set) var here: Place?
  /// The places last used on either map, newest first.
  private(set) var recents: [SearchPlace] = []
  /// Goes up when someone's session ends, for All SF to let go of their trip too.
  private(set) var forgotten = 0
  private(set) var selectedTripId: String?
  private(set) var selectedVehicleId: String?
  private(set) var options: [TripOption] = []
  private(set) var resultRows: [ResultRow] = []
  private(set) var strip: StripModel?
  /// Every departure from `here`; the board shows `shownDepartures`.
  private(set) var departureRows: [DepartureRow] = []
  /// The directions the board can be narrowed to, with their names here and arrows.
  private(set) var boardDirections: [DepartureDirection] = []
  /// The direction chosen on the board, nil for both. Kept as inbound or outbound, not by name, so
  /// it holds as the map moves from station to station; planning a trip clears it.
  private(set) var boardDirection: Direction?
  /// The ride you picked, and its view.
  private(set) var followed: Followed?
  private(set) var follow: FollowModel?
  private(set) var rail: RailModel?
  var trackingTripId: String? { activities.trackedTripId }
  /// The vehicle whose card is open, and the card's words, rebuilt each refresh.
  private(set) var inspectedVehicleId: String?
  private(set) var card: VehicleCardModel?
  /// The vehicle whose card was opened first, kept while stepping along its line.
  @ObservationIgnored private var openedVehicleId: String?
  /// The card's line, from the planner, and the places of its stops.
  private var marketLine: (id: String, line: LineAlong, places: [String])?
  var cardLine: LineAlong? { marketLine?.id == inspectedVehicleId ? marketLine?.line : nil }
  /// Whether the map is following the selected vehicle (the user can stop it by moving the map).
  private(set) var following = false
  /// The snapshot revision the options were last worked out from; -1 until then.
  private(set) var optionsRevision = -1
  private(set) var placeList = PlaceList.empty
  private(set) var corridor: Corridor?

  @ObservationIgnored let activities = TripActivityController()
  /// Who may see the live map.
  let access: Access
  /// The links to the ride of a trip under way.
  let share: RideShare
  @ObservationIgnored private var lines: [String: LineInfo] = [:]
  @ObservationIgnored private var refreshTask: Task<Void, Never>?
  @ObservationIgnored private var seenRevision = -1
  /// The last snapshot handed to the map's fleet, by the store's revision.
  @ObservationIgnored private var mapRevision = -1
  @ObservationIgnored private var cardInfo: VehicleInfo?
  @ObservationIgnored private var hereLock: Place?
  /// True while the sheet is on the opening's station and the map has not left the opening's hold
  /// (Logic/Opening.swift): a small look around the Ferry Building keeps Embarcadero's board.
  @ObservationIgnored private(set) var openingHold = false
  /// The places the art shows: the only ones moving the map can bring up.
  @ObservationIgnored private var onArt: [Place] = []
  @ObservationIgnored private var stripCache: (key: String, value: Strip?) = ("", nil)
  @ObservationIgnored private var railCache: (tripId: String, value: Strip?) = ("", nil)
  @ObservationIgnored private let defaults: UserDefaults
  /// `-from` and `-to` from the launch arguments, applied once.
  @ObservationIgnored private let launch: [String: String]
  @ObservationIgnored private var launchApplied = false

  private static let hiddenAgenciesKey = "hiddenAgencies"

  /// Where the last trip is kept. Not `from`/`to`: those are the launch arguments, which win
  /// every read of the same keys.
  static let savedFromKey = "tripFrom"
  static let savedToKey = "tripTo"

  /// `store`, `defaults` and `launch` are for tests; the app takes the configured data source,
  /// UserDefaults and the process's launch arguments.
  init(store: TransitStore? = nil, defaults: UserDefaults = .standard, launch: [String: String]? = nil, access: Access? = nil) {
    fixture = AppConfig.fixture
    let access = access ?? Self.makeAccess()
    self.access = access
    share = RideShare(access: access, defaults: defaults)
    self.store = store ?? Self.makeStore(fixture: AppConfig.fixture, access: access)
    self.defaults = defaults
    freeMapOpen = AppConfig.freeMap || defaults.bool(forKey: Self.freeMapKey)
    hiddenAgencies = HiddenAgencies(rawValue: defaults.integer(forKey: Self.hiddenAgenciesKey)).intersection(.all)
    recents = Recents.load(defaults, places: [])
    let args = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)
    self.launch = launch ?? ["from", "to"].reduce(into: [:]) { out, k in
      if let v = args[k] as? String { out[k] = v }
    }
    activities.updates = TripUpdates(access: access, defaults: defaults)
    access.ended = { [weak self] in self?.forgetPlaces() }
  }

  var opensAllSF: Bool {
    AppConfig.opensAllSF(launch: launch, fixture: fixture, tracking: trackingTripId != nil && activities.lastState?.city == nil,
                        selection: AppConfig.fixtureValue("allSF"))
  }

  private static func makeAccess() -> Access {
    Access(api: AccountAPI(baseURL: AppConfig.baseURL), shop: AppConfig.sampleShop ? SampleShop() : RevenueCatShop())
  }

  /// The new home is a free map for someone without a subscription, once the server has said that it has one.
  var guest: Bool {
    AppConfig.samplePaywall == nil && fixture == nil && freeMapOpen && (access.locked || AppConfig.freeMap)
  }
  /// What the server said last. Until it has one, the paywall shows as before.
  var freeMapOpen: Bool {
    didSet { if freeMapOpen != oldValue { defaults.set(freeMapOpen, forKey: Self.freeMapKey) } }
  }
  static let freeMapKey = "freeMapOpen"

  /// Each time the app opens without a subscription. `ask` is for tests.
  func askFreeMap(_ ask: (() async throws -> Void)? = nil) async {
    guard access.locked, fixture == nil, let source = store.source as? LiveSource else { return }
    do {
      if let ask { try await ask() } else { _ = try await source.loadPublicVehicles() }
      freeMapOpen = true
    } catch where error is SubscriptionNeeded || [402, 404].contains((error as? HTTPError)?.status) {
      freeMapOpen = false
    } catch {}  // No answer says nothing.
  }

  /// Someone without a subscription sees the recorded demo and the offer in place of the maps.
  var showsPaywall: Bool { AppConfig.samplePaywall != nil || (access.locked && fixture == nil && !guest) }

  private static func makeStore(fixture: FixtureKind?, access: Access) -> TransitStore {
    let bundledStatic = try? BundleData.staticData(fixture ?? .recorded)
    if let fixture, let staticData = bundledStatic, let raw = try? BundleData.snapshot(fixture) {
      let replay = FixtureReplay(raw: raw, startAt: AppConfig.fixtureStartAt)
      return TransitStore(source: FixtureSource(staticData: staticData, replay: replay))
    }
    return TransitStore(source: LiveSource(baseURL: AppConfig.baseURL, passes: access), fallbackStatic: bundledStatic)
  }

  /// Rebuilds the data source after the settings change.
  func reconfigure() {
    stop()
    fixture = AppConfig.fixture
    store = Self.makeStore(fixture: fixture, access: access)
    resetMap()
    options = []
    resultRows = []
    seenRevision = -1
    clearSelection()
    start()
  }

  /// Drops the map so the next refresh builds it again, for new data. The trip stays.
  func resetMap() {
    geometry = nil
    scene = nil
    mapRevision = -1  // the new map is given the snapshot in hand
  }

  var places: [Place] { store.staticData?.places ?? [] }

  /// The chip in force: the chosen one while the results still have that mode.
  var activeFilter: String {
    resultFilter != "all" && resultRows.contains(where: { $0.mode.rawValue == resultFilter }) ? resultFilter : "all"
  }
  /// The chosen direction, where this board has directions to choose from.
  var shownDirection: DepartureDirection? { boardDirections.first { $0.direction == boardDirection } }
  var shownDepartures: [DepartureRow] {
    guard let shown = shownDirection else { return departureRows }
    return departureRows.filter { $0.direction == shown.direction }
  }
  var mode: PlannerMode { followed != nil ? .follow : origin != nil && dest != nil ? .trip : .ask }

  func place(_ id: String) -> Place? { store.staticData?.places.first { $0.id == id } }

  private func hidesVehicle(_ agency: Agency, _ route: String) -> Bool {
    hiddenAgencies.hides(agency, line: route, mode: line(agency, route)?.mode)
  }

  /// Filter before picking the fastest eight trips, grouping departures
  /// or comparing ride times. Following and Live Activities keep the feed.
  var menuSnapshot: Snapshot {
    var snapshot = store.snapshot
    if hiddenAgencies.filtersMarket {
      snapshot.trips.removeAll { hidesVehicle($0.agency, $0.line) }
    }
    return snapshot
  }

  func line(_ agency: Agency, _ line: String) -> LineInfo? { lines["\(agency.rawValue):\(line)"] }

  // MARK: - Lifecycle

  /// While the app is active: poll, and refresh the sheet and map twice a second.
  func start() {
    // There is nothing to poll for behind the paywall.
    // The free map asks for its own data.
    guard !showsPaywall, !guest else { return stop() }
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
      placeList = TinyTransit.placeList(staticData, manifest)
      corridor = buildCorridor(staticData, manifest)
      recents = Recents.load(defaults, places: staticData.places)
      let extent = BundleData.marketExtent(manifest)
      onArt = placesOnArt(staticData.places, manifest, extent)
      let scene = MapScene(geometry: geo, size: CGSize(width: 390, height: 844), extent: extent)
      scene.onTapVehicle = { [weak self] id in self?.tapOnMap(id) }
      scene.onTapEmpty = { [weak self] in self?.closeCard() }
      scene.onUserMove = { [weak self] in self?.movedByHand() }
      scene.serverNow = { [store] in store.serverNow }
      scene.hiddenAgencies = hiddenAgencies
      self.scene = scene
      applyOpeningTrip(staticData, scene: scene)
    } catch {
      setupError = "The map is missing from the app bundle."
    }
  }

  /// The first time: the launch arguments' trip (`-to` alone starts from the place in view), else
  /// the last trip. After that, a rebuilt map keeps the trip in hand.
  private func applyOpeningTrip(_ staticData: StaticData, scene: MapScene) {
    guard !launchApplied else {
      if let origin { scene.centre(on: origin) } else { holdOpening(scene) }
      return
    }
    launchApplied = true
    let fromArg = launch["from"]
    let toArg = launch["to"]
    let useArgs = fromArg != nil || toArg != nil
    let fromId = useArgs ? fromArg : defaults.string(forKey: Self.savedFromKey)
    let toId = useArgs ? toArg : defaults.string(forKey: Self.savedToKey)
    func find(_ id: String?) -> Place? { id.flatMap { id in staticData.places.first { $0.id == id } } }
    var from = find(fromId)
    let to = find(toId)
    if let from {
      origin = from
      hereLock = from
      scene.centre(on: from)
    } else {
      holdOpening(scene)
    }
    if let to {
      // From the opening: the trip starts at its station, so show the station. A trip to the
      // station itself is no trip, and the app stays on the opening, as the page's goTo does.
      if from == nil, let geo = geometry, let here = findHere(geo), here.id != to.id {
        from = here
        origin = here
        hereLock = here
        openingHold = false
        scene.centre(on: here)
      }
      if let from, from.id != to.id { dest = to }
    }
  }

  /// The sheet starts on the opening's station (Embarcadero) and stays on it while the map is in
  /// the opening's hold.
  private func holdOpening(_ scene: MapScene) {
    hereLock = scene.opening.station
    openingHold = hereLock != nil
  }

  /// Going to a place, picking a trip or selecting a vehicle leaves the opening view. The sheet
  /// stays on the station until the map is moved by hand.
  private func leaveOpening() {
    openingHold = false
    scene?.leaveOpening()
  }

  // MARK: - Places

  /// The trip from the search, or from a recent place.
  func setTrip(from: Place, to: Place?) {
    let moved = from.id != origin?.id
    leaveOpening()
    origin = from
    dest = to
    hereLock = from
    clearSelection()
    if moved { scene?.centre(on: from) }
    if let to { remember([SearchPlace(to), SearchPlace(from)]) }
    saveTrip()
    refresh()
  }

  func remember(_ used: [SearchPlace]) {
    recents = Recents.save(defaults, recents: recents, used: used)
  }

  func clearRecents() {
    Recents.clear(defaults)
    recents = []
  }

  /// Where someone has been, and is going, is not for whoever uses this iPhone next.
  func forgetPlaces() {
    Recents.clear(defaults)
    Commutes.clear(defaults)
    KeptTrip.forget(defaults)
    share.forget()
    recents = []
    stopTracking()
    origin = nil
    dest = nil
    hereLock = nil
    here = nil
    clearSelection()
    saveTrip()
    resetMap()  // It is still on their trip.
    forgotten += 1
    refresh()
  }

  /// A station's Departures in the search: its board, with the map on it.
  func showDepartures(at place: Place) {
    setTrip(from: place, to: nil)
    scene?.centre(on: place)
  }

  /// A recent place from the top bar: a trip from the place in view.
  func go(to place: Place) {
    guard let here, place.id != here.id else { return }
    setTrip(from: here, to: place)
  }

  /// The top bar's back button: departures from where the trip started. Leaving the trip takes its
  /// ride off the Lock Screen: once boarded it is in no list, so nothing else could stop it. A ride
  /// of another trip stays.
  func backToDepartures() {
    if tracksThisTrip { stopTracking() }
    hereLock = origin
    dest = nil
    clearSelection()
    saveTrip()
    refresh()
  }

  /// The board's direction control; nil is both. A shorter list can shrink the sheet, which moves
  /// the middle of the open map, so the board is held on this place until the map is moved by hand.
  func chooseDirection(_ direction: Direction?) {
    boardDirection = direction
    hereLock = here
  }

  private func saveTrip() {
    defaults.set(origin?.id, forKey: Self.savedFromKey)
    defaults.set(dest?.id, forKey: Self.savedToKey)
  }

  private func movedByHand() {
    // The opening's station stays until the map is out of the opening's hold (findHere).
    if hereLock != nil && !openingHold { hereLock = nil }
    if following { following = false }
  }

  private func findHere(_ geo: MapGeometry) -> Place? {
    if openingHold, let scene, scene.handMoved, !scene.inOpeningHoldNow {
      openingHold = false
      hereLock = nil
    }
    if let hereLock { return hereLock }
    guard let cam = scene?.cam else { return here }
    let at = unproject(geo.manifest, cam.toImage(cam.openMiddle))
    return placeInView(onArt, at: at, current: here)
  }

  // MARK: - Refresh

  /// The Market view owns this task, cancelling it on background or
  /// when switching to All SF, which already polls its own vehicle feed.
  func pollMarketBuses(on map: MapScene) async {
    guard fixture == nil, let source = store.source as? LiveSource else { return }
    while !Task.isCancelled {
      if let reports = try? await source.loadMarketBuses() {
        guard !Task.isCancelled, scene === map else { return }
        map.takeMarketBuses(reports)
        refresh()
      }
      // Keep the last fixes on failure. The map expires them individually.
      try? await Task.sleep(for: store.interval)
    }
  }

  func refresh() {
    ensureMap()
    guard let geo = geometry else { return }
    let now = store.serverNow
    let snap = store.snapshot

    var drawn: [String: Vehicle] = [:]
    // How fresh each vehicle's fix is, for the ones that can be placed on the map.
    var fresh: [String: Freshness] = [:]
    for v in snap.vehicles {
      drawn[v.id] = v
      if fresh[v.id] == nil, geo.placeVehicle(v) != nil { fresh[v.id] = freshness(v, serverNow: now) }
    }
    // Where the map draws a vehicle, not where the feed last had it: the card, the results and the
    // strip agree with the map (`moved` in main.ts). One the map does not draw keeps the feed's.
    for (id, v) in scene?.movedVehicles ?? [:] where drawn[id] != nil { drawn[id] = v }
    // The regional feed updates independently of the corridor revision.
    if let id = selectedVehicleId, store.revision != seenRevision || id.hasPrefix("ggt:") || id.hasPrefix("samtrans:"),
      drawn[id] == nil, scene?.marketBus(id) == nil {
      selectedVehicleId = nil
    }
    seenRevision = store.revision

    let nextHere = findHere(geo)
    let moved = nextHere != here
    if moved { here = nextHere }

    if let origin, let dest, store.hasSnapshot {
      options = (try? tripOptions(snapshot: menuSnapshot, staticData: geo.staticData, origin: origin.id, dest: dest.id, now: now)) ?? []
      let rows = options.map { o in resultRow(o, origin: origin, drawn: drawn, fresh: fresh, snap: snap, now: now, geo: geo) }
      if rows != resultRows { resultRows = rows }
      let s = stripModel(rows, origin: origin, dest: dest, drawn: drawn, geo: geo)
      if s != strip { strip = s }
      if optionsRevision != store.revision { optionsRevision = store.revision }
    } else {
      options = []
      if !resultRows.isEmpty { resultRows = [] }
      if strip != nil { strip = nil }
      if optionsRevision != -1 { optionsRevision = -1 }
    }

    if dest == nil, let here, store.hasSnapshot {
      var rows = departures(snapshot: menuSnapshot, staticData: geo.staticData, placeId: here.id, now: now)
      // A live run may still lack a visible vehicle.
      for r in rows.indices {
        guard let id = rows[r].vehicleId else { continue }
        if let vehicle = drawn[id], !hidesVehicle(vehicle.agency, vehicle.line) { continue }
        rows[r].vehicleId = nil
      }
      if moved || rows != departureRows {
        if rows != departureRows { departureRows = rows }
        let directions = departureDirections(at: here, rows: rows, geometry: geo)
        if directions != boardDirections { boardDirections = directions }
      }
    } else if !departureRows.isEmpty {
      departureRows = []
      if !boardDirections.isEmpty { boardDirections = [] }
    }

    updateFollow(now: now, drawn: drawn, fresh: fresh, geo: geo)

    let selected = options.first { $0.tripId == selectedTripId } ?? (followed?.option.tripId == selectedTripId ? followed?.option : nil)
    let callout = selected.flatMap { o -> String? in
      guard o.vehicleId == selectedVehicleId else { return nil }
      if now > o.boardAt + 30 { return "Yours" }
      let min = minutesUntil(o.boardAt, now: now)
      return min == 0 ? "Yours · now" : "Yours · \(min) min"
    }
    if let scene, store.hasSnapshot, store.revision != mapRevision {
      mapRevision = store.revision
      scene.take(snap)
    }
    scene?.show(selected: selectedVehicleId, callout: callout)
    let nowFollowing = scene?.following ?? false
    if nowFollowing != following { following = nowFollowing }
    updateCard(now: now, drawn: drawn, freshById: fresh, geo: geo)
    updateActivity(now: now, drawn: drawn, geo: geo)
  }

  private func resultRow(
    _ o: TripOption, origin: Place, drawn: [String: Vehicle], fresh: [String: Freshness], snap: Snapshot, now: Double, geo: MapGeometry
  ) -> ResultRow {
    let onRun = o.status != .assigned && o.vehicleId != nil
    let v = onRun ? o.vehicleId.flatMap { drawn[$0] } : nil
    let f = v.map { fresh[$0.id] ?? freshness($0, serverNow: now) }
    let trip = snap.trips.first { $0.tripId == o.tripId }
    let whereText = v.map { describeVehicle($0, next: NextStop(placeId: origin.id, placeName: origin.name, stopId: o.boardStopId, at: o.boardAt), geometry: geo) } ?? ""
    return rowModel(
      o,
      RowInput(
        line: line(o.agency, o.line), fresh: f, whereText: whereText, fixAge: v.map { now - $0.fixTime } ?? 0,
        // The stops it makes before the corridor are not known, so one still outside gets its distance.
        stopsAway: v.map { beyondCorridor($0, geo.staticData) } == true
          ? nil : trip.flatMap { stopsBefore($0, boardStopId: o.boardStopId, now: now) }, now: now))
  }

  /// The strip follows the best option's line; it is rebuilt only when the lines or places change.
  private func stripModel(_ rows: [ResultRow], origin: Place, dest: Place, drawn: [String: Vehicle], geo: MapGeometry) -> StripModel? {
    guard !options.isEmpty else { return nil }
    let key = options.map { "\($0.agency.rawValue):\($0.line)" }.joined(separator: ",") + "|\(origin.id)|\(dest.id)"
    if stripCache.key != key {
      var value: Strip?
      for o in options {
        value = buildStrip(geo.staticData, geo.manifest, agency: o.agency, line: o.line, origin: origin.id, dest: dest.id)
        if value != nil { break }
      }
      stripCache = (key, value)
    }
    guard let s = stripCache.value else { return nil }
    var tokens: [StripModel.Token] = []
    for (o, r) in zip(options, rows) {
      guard r.tone != .scheduled, let id = o.vehicleId, let v = drawn[id], let at = stripX(s, v, geo.manifest) else { continue }
      let name = o.agency == .bart ? "BART \(o.line) Line" : (line(o.agency, o.line)?.name ?? o.line)
      tokens.append(.init(tripId: o.tripId, badge: r.badge, lineName: name, color: r.color, textColor: r.textColor, x: at.x, beyond: at.beyond, tone: r.tone))
    }
    return StripModel(key: s.key, stops: s.stops, span: s.span, tokens: tokens)
  }

  // MARK: - Following

  /// A row was tapped: you are taking this one.
  func take(_ tripId: String) {
    pick(tripId)
    enterFollow(tripId)
    refresh()
  }

  private func enterFollow(_ tripId: String) {
    guard let o = options.first(where: { $0.tripId == tripId }), let staticData = store.staticData else { return }
    let trip = store.snapshot.trips.first { $0.tripId == tripId }
    followed = Followed(option: o, route: routeFor(o, trip: trip, staticData: staticData))
    railCache = ("", nil)
  }

  /// "All options": back to the trip's list, with the ride still selected.
  func leaveFollow() {
    guard let ride = followed else { return }
    if hidesVehicle(ride.option.agency, ride.option.line) { selectedTripId = nil }
    followed = nil
    follow = nil
    rail = nil
    refresh()
  }

  /// Done with the ride: its Live Activity ends, and the sheet goes back to departures.
  func endRide() {
    guard followed != nil else { return }
    backToDepartures()
  }

  /// "Show my ride on the map".
  func recentre() {
    guard selectedVehicleId != nil else { return }
    scene?.setFollowing(true)
    refresh()
  }

  /// Not for one still past the map's edge.
  var canRecentre: Bool {
    guard let id = selectedVehicleId, let staticData = store.staticData else { return false }
    return store.snapshot.vehicles.first { $0.id == id }.map { !beyondCorridor($0, staticData) } ?? true
  }

  private func updateFollow(now: Double, drawn: [String: Vehicle], fresh: [String: Freshness], geo: MapGeometry) {
    guard var f = followed else { return }
    // While the run is still one of your options, take its latest times; after it has left your
    // stop it drops out of them, and the view carries on from the trip itself.
    if let o = options.first(where: { $0.tripId == f.option.tripId }) {
      f.option = o
    } else if let origin, let dest, let current = trackedOption(f.option.tripId, from: origin.id, to: dest.id, now: now) {
      f.option = current
    }
    if f != followed { followed = f }
    let o = f.option
    let trip = store.snapshot.trips.first { $0.tripId == o.tripId }
    let onRun = o.status != .assigned && o.vehicleId != nil
    let v = onRun ? o.vehicleId.flatMap { drawn[$0] } : nil
    let m = followModel(
      f,
      FollowContext(
        staticData: geo.staticData, line: line(o.agency, o.line), trip: trip, vehicle: v,
        fresh: v.map { fresh[$0.id] ?? freshness($0, serverNow: now) }, now: now))
    if m != follow { follow = m }
    if railCache.tripId != o.tripId, let first = f.route.first, let last = f.route.last {
      railCache = (o.tripId, buildStrip(geo.staticData, geo.manifest, agency: o.agency, line: o.line, origin: first.placeId, dest: last.placeId))
    }
    let r = railCache.value.map { s in RailModel(stops: s.stops, span: s.span, token: v.flatMap { stripX(s, $0, geo.manifest) }) }
    if r != rail { rail = r }
  }

  // MARK: - Selection

  /// Selects an option's row and its vehicle, as a preview (a tap on the strip).
  func pick(_ tripId: String) {
    guard let o = options.first(where: { $0.tripId == tripId }) else { return }
    leaveOpening()
    selectedTripId = tripId
    // An assigned option has no vehicle on this run to show: select the row, highlight nothing.
    let vid = o.status == .assigned || hidesVehicle(o.agency, o.line) ? nil : o.vehicleId
    selectedVehicleId = vid.flatMap { id in store.snapshot.vehicles.contains { $0.id == id } ? id : nil }
    refresh()
  }

  /// A tap on a vehicle opens its card, and selects its row when it is one of your options.
  /// `stepping` keeps the way back to the vehicle opened first.
  func tapVehicle(_ id: String, stepping: Bool = false) {
    if let vehicle = store.snapshot.vehicles.first(where: { $0.id == id }), hidesVehicle(vehicle.agency, vehicle.line) { return }
    if inspectedVehicleId != id { cardInfo = nil }
    if !stepping || openedVehicleId == nil { openedVehicleId = id }
    inspectedVehicleId = id
    select(id)
  }

  /// With a card open, another vehicle of its line is a step along it.
  private func tapOnMap(_ id: String) {
    func find(_ id: String?) -> Vehicle? { store.snapshot.vehicles.first { $0.id == id } }
    let from = find(inspectedVehicleId), to = find(id)
    tapVehicle(id, stepping: from != nil && from?.agency == to?.agency && from?.line == to?.line)
  }

  /// Works out the open card's line. The card keeps its last answer meanwhile.
  func loadLine(from planner: CityPlanner) async {
    guard let staticData = store.staticData, let id = inspectedVehicleId else { return }
    let shown = store.snapshot.vehicles.filter {
      $0.id == id || (!hidesVehicle($0.agency, $0.line) && !beyondCorridor($0, staticData))
    }
    let first = openedVehicleId.flatMap { id in shown.first { $0.id == id } }
    let kind = first.map { kindName(line($0.agency, $0.line)?.mode, bart: $0.agency == .bart) } ?? "vehicle"
    guard let vehicle = shown.first(where: { $0.id == id }) else {
      // It has gone from the feed. The way back is all that is left of its line.
      marketLine = (id, LineAlong(stops: [], ordered: false, onMap: true, ahead: [], behind: [],
                                  back: LineAlong.back(to: first?.id, from: id, kind: kind, ahead: [], behind: [])), [])
      return
    }
    guard let found = try? await planner.marketLine(of: vehicle, staticData: staticData, vehicles: shown, now: store.serverNow),
          !Task.isCancelled, inspectedVehicleId == id else { return }
    let stops = found.stops.compactMap { stop in staticData.places.first { $0.id == stop.placeId } }
    func near(_ ids: [String]) -> [LineAlong.Near] {
      ids.compactMap { id in
        guard let v = shown.first(where: { $0.id == id }) else { return nil }
        let title = v.headsign.isEmpty ? line(v.agency, v.line)?.name ?? v.line : v.headsign
        return .init(id: id, title: title, stop: stops.min { metresBetween($0, v) < metresBetween($1, v) }?.name)
      }
    }
    let ahead = near(found.ahead), behind = near(found.behind)
    let next = LineAlong(
      stops: found.stops.map(\.name), ordered: found.direction >= 0, onMap: true, ahead: ahead, behind: behind,
      back: LineAlong.back(to: first?.id, from: id, kind: kind, ahead: ahead, behind: behind))
    if marketLine?.id != id || marketLine?.line != next { marketLine = (id, next, found.stops.map(\.placeId)) }
  }

  /// Finds a stop of the card's line on the map. The card stays open.
  func findStop(_ index: Int) {
    guard let places = marketLine?.places, places.indices.contains(index),
          let place = store.staticData?.places.first(where: { $0.id == places[index] }) else { return }
    scene?.setFollowing(false)
    scene?.centre(on: place)
    refresh()
  }

  /// A departure row with a vehicle on the map opens that vehicle's card.
  func showDeparture(_ row: DepartureRow) {
    guard let id = row.vehicleId, store.snapshot.vehicles.contains(where: { $0.id == id }) else { return }
    tapVehicle(id)
  }

  private func select(_ id: String) {
    if let o = options.first(where: { $0.vehicleId == id && $0.status != .assigned }) {
      pick(o.tripId)
    } else {
      leaveOpening()
      selectedTripId = nil
      selectedVehicleId = id
      refresh()
    }
  }

  func clearSelection() {
    followed = nil
    follow = nil
    rail = nil
    selectedTripId = nil
    selectedVehicleId = nil
    optionsRevision = -1
    closeCard()
  }

  // MARK: - Vehicle card

  func closeCard() {
    guard inspectedVehicleId != nil || card != nil else { return }
    inspectedVehicleId = nil
    openedVehicleId = nil
    marketLine = nil
    cardInfo = nil
    card = nil
  }

  func toggleFollow() {
    guard let id = inspectedVehicleId else { return }
    if following && selectedVehicleId == id {
      scene?.setFollowing(false)
    } else if selectedVehicleId == id {
      scene?.setFollowing(true)
    } else {
      select(id)
    }
    refresh()
  }

  /// "Your ride" in the card: back to the following view for that option.
  func showYours(_ tripId: String) {
    closeCard()
    take(tripId)
  }

  /// Where to board this run to ride it to destPlaceId: your origin if the run calls there first,
  /// else its next stop. Nil when there is nowhere earlier on the run to get on.
  func boarding(_ trip: TripPrediction, to destPlaceId: String, now: Double) -> String? {
    let ahead = trip.stops.filter { $0.depart >= now }
    guard let di = ahead.firstIndex(where: { $0.placeId == destPlaceId }), di > 0 else { return nil }
    let before = ahead[..<di]
    if let origin, before.contains(where: { $0.placeId == origin.id }) { return origin.id }
    let first = before.first!.placeId
    return first == destPlaceId ? nil : first
  }

  /// Plans a trip on the card's vehicle to a stop on its run, then follows that ride.
  func rideTo(_ placeId: String) {
    guard let id = inspectedVehicleId, let staticData = store.staticData,
      let v = store.snapshot.vehicles.first(where: { $0.id == id }),
      let trip = tripForVehicle(v, snapshot: store.snapshot),
      let fromId = boarding(trip, to: placeId, now: store.serverNow),
      let from = staticData.places.first(where: { $0.id == fromId }),
      let to = staticData.places.first(where: { $0.id == placeId })
    else { return }
    closeCard()
    leaveOpening()
    origin = from
    dest = to
    hereLock = from
    saveTrip()
    refresh()  // works out the options for the new pair
    take(trip.tripId)
  }

  private func updateCard(now: Double, drawn: [String: Vehicle], freshById: [String: Freshness], geo: MapGeometry) {
    guard let id = inspectedVehicleId else {
      if card != nil { card = nil }
      return
    }
    if let bus = scene?.marketBus(id) {
      let next = bus.card(now: now, following: following && selectedVehicleId == id)
      if next != card { card = next }
      return
    }
    let live = drawn[id]
    if let live { cardInfo = vehicleInfo(live, snapshot: store.snapshot, staticData: geo.staticData, now: now) }
    guard let info = cardInfo else { return closeCard() }
    let trip = live.flatMap { tripForVehicle($0, snapshot: store.snapshot) }
    let whereText = live.map { describeVehicle($0, next: info.nextStops.first, geometry: geo) } ?? ""
    let fresh = freshById[id] ?? live.map { freshness($0, serverNow: now) } ?? .faded
    if live == nil, selectedVehicleId == id { scene?.setFollowing(false) }
    let next = cardModel(
      info: info, line: line(info.agency, info.line), fresh: fresh, reporting: live != nil, whereText: whereText, now: now,
      options: options, rideable: { [weak self] pid in trip.flatMap { self?.boarding($0, to: pid, now: now) } != nil },
      following: following && selectedVehicleId == id, beyond: live.map { beyondCorridor($0, geo.staticData) } ?? false)
    if next != card { card = next }
  }

  /// True once the options come from the snapshot being shown.
  var optionsReady: Bool { store.hasSnapshot && optionsRevision == store.revision }

  // MARK: - Live Activity

  func toggleTracking() {
    guard let o = followed?.option else { return }
    if trackingTripId == o.tripId { stopTracking() } else { track(o) }
  }

  func track(_ o: TripOption) {
    guard let origin, let dest, let geo = geometry else { return }
    let line = line(o.agency, o.line)
    let attributes = TripActivityAttributes(
      tripId: o.tripId, badge: badgeLabel(agency: o.agency, line: o.line), lineName: line?.name ?? o.line,
      badgeColor: line.flatMap { RGB(hex: $0.color) } ?? .neutral, badgeTextColor: line.flatMap { RGB(hex: $0.textColor) } ?? .white,
      headsign: o.headsign, originId: origin.id, originName: origin.name, destinationId: dest.id, destinationName: dest.name,
      vehicleKind: vehicleKind(o.agency, line?.mode))
    let v = o.vehicleId.flatMap { id in store.snapshot.vehicles.first { $0.id == id } }
    activities.start(attributes: attributes, state: activityState(o, clock: store.clock, whereText: describeWhere(o, vehicle: v, geometry: geo)))
  }

  func stopTracking() {
    activities.end()
  }

  /// Whether the ride on the Lock Screen is the one being followed, or one between the same places.
  private var tracksThisTrip: Bool {
    guard let ride = activities.trackedAttributes, activities.lastState?.city == nil else { return false }
    return ride.tripId == followed?.option.tripId || (ride.originId == origin?.id && ride.destinationId == dest?.id)
  }

  /// A filtered choice can be outside the first eight unfiltered results.
  /// Look up this ride alone, irrespective of later filter changes.
  private func trackedOption(_ id: String, from: String, to: String, now: Double) -> TripOption? {
    guard let staticData = store.staticData else { return nil }
    var snapshot = store.snapshot
    snapshot.trips.removeAll { $0.tripId != id }
    return try? tripOptions(snapshot: snapshot, staticData: staticData, origin: from, dest: to, now: now).first
  }

  private func updateActivity(now: Double, drawn: [String: Vehicle], geo: MapGeometry) {
    activities.endExpiredJourney()
    guard let tripId = activities.trackedTripId, activities.lastState?.city == nil else { return }
    // The tracked trip may not be among this origin and destination's options any more (the user
    // changed places): look it up in the snapshot directly.
    guard let attributes = activities.trackedAttributes,
      let o = trackedOption(tripId, from: attributes.originId, to: attributes.destinationId, now: now)
    else {
      // Boarded, or missing from the predictions for now: keep it until its arrival has passed.
      guard let state = activities.lastState, store.hasSnapshot else { return }
      let trip = store.snapshot.trips.first { $0.tripId == tripId }
      let next = aboardState(state, trip: trip, destination: activities.trackedAttributes?.destinationId, clock: store.clock, now: now)
      if rideIsOver(next, clock: store.clock, snapshotAt: store.snapshot.generatedAt, now: now) {
        activities.end()
      } else {
        activities.update(next)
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

/// The same once the trip can no longer be boarded: when it should arrive, as last predicted. A trip
/// the feed leaves out keeps its last times.
func aboardState(
  _ state: TripActivityAttributes.ContentState, trip: TripPrediction?, destination: String?, clock: ServerClock, now: Double
) -> TripActivityAttributes.ContentState {
  guard let stop = trip?.stops.first(where: { $0.placeId == destination && $0.arrive >= now }) else { return state }
  var state = state
  state.arriveAt = clock.date(forServerTime: stop.arrive).roundedToSecond
  // It can leave a little before it was due.
  state.boardAt = min(state.boardAt, clock.date(forServerTime: now).roundedToSecond)
  return state
}

/// Whether a ride's activity can go: a minute after it arrived. Predictions from before the app was
/// away can miss a delay, so on their own they have to be ten minutes past.
func rideIsOver(_ state: TripActivityAttributes.ContentState, clock: ServerClock, snapshotAt: Double, now: Double) -> Bool {
  let since = clock.date(forServerTime: now).timeIntervalSince(state.arriveAt)
  return since >= (now - snapshotAt < 60 ? 60 : 600)
}

func vehicleKind(_ agency: Agency, _ mode: Mode?) -> String {
  if agency == .bart { return "BART" }
  switch mode ?? .bus {
  case .metro: return "train"
  case .streetcar, .cablecar: return "car"
  case .bus, .bart: return "bus"
  }
}

extension Date {
  /// Whole seconds, so a refresh with the same prediction does not count as a change.
  var roundedToSecond: Date { Date(timeIntervalSince1970: timeIntervalSince1970.rounded()) }
}
