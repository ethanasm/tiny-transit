import SwiftUI

struct AllSFView: View {
  let state: CityMapState
  let journey: CityJourney
  let screen: CGSize
  let safe: EdgeInsets
  let store: TransitStore
  let fixture: FixtureKind?
  let night: Bool
  let hiddenAgencies: HiddenAgencies
  let activities: TripActivityController
  let book: BookLayout?
  let layout: ChromeLayout
  let recents: [SearchPlace]
  let billing: Bool
  /// To a recent place from where the rider is.
  let go: (SearchPlace) -> Void
  let menu: () -> Void
  let account: () -> Void
  let credits: () -> Void
  /// Turns the services at a stop back on.
  let showServices: (CityRail.Stop, CityRail) -> Void
  @State private var stations: [CityRail.Station] = []
  /// The first sheet keeps the height the rider gave it; every other one starts at its own.
  @State private var homeSnap = Snap.half
  @State private var openSnap = Snap.half
  /// The height the sheet has settled at; 0 beside the map.
  @State private var sheetHeight = 0.0

  @Environment(\.scenePhase) private var phase
  @State private var rail: CityRail?
  @State private var bus = CityBus(routes: [])
  @State private var corners: [CityRail.Stop] = []
  @State private var styles: [String: LineInfo] = [:]
  @State private var missingMap = false
  @State private var vehicles: [CitySnapshot.Vehicle] = []
  /// Trains with times to list that aren't on the map yet.
  @State private var upcoming: [CitySnapshot.Upcoming] = []
  private var listed: [CitySnapshot.Vehicle] { vehicles + upcoming.map(\.vehicle) }
  @State private var reconnecting = false
  /// The store that `vehicles` came from.
  @State private var feedStore: ObjectIdentifier?
  @State private var revision = 0
  /// What the planner says about the vehicle whose card is open.
  @State private var line: CardLine?
  private struct LineRequest: Equatable {
    let id: String
    let revision: Int
  }
  private struct CardLine {
    let key: LineRequest
    let details: CityPlanner.Followers?
    let next: [CityPlanner.NextStop]
  }
  private var lineRequest: LineRequest? {
    guard rail != nil, let id = state.vehicleID else { return nil }
    return LineRequest(id: id, revision: revision)
  }

  /// The card keeps its last answer while the planner works through a new poll.
  private var cardLine: CardLine? { line?.key.id == state.vehicleID ? line : nil }

  /// For the map, which waits for the latest order along the line before it draws followers from
  /// a new set of positions.
  private var lineDetails: CityPlanner.Followers? {
    guard let line = cardLine, let details = line.details else { return nil }
    if line.key != lineRequest { return .init(direction: details.direction, stops: details.stops, ids: [], ahead: []) }
    return details
  }

  private func loadLine() async {
    guard let key = lineRequest, let rail, let lead = vehicles.first(where: { $0.key == key.id }) else {
      line = nil
      return
    }
    let now = store.serverNow
    let next = try? await journey.planner.nextStops(of: lead, bus: bus, now: now)
    let details = try? await journey.planner.followers(of: lead, rail: rail, bus: bus,
                                                       vehicles: hiddenAgencies.visible(vehicles), now: now)
    guard !Task.isCancelled, lineRequest == key else { return }
    line = CardLine(key: key, details: details, next: next ?? [])
  }

  /// The map has gone to the rider, once for each time the app is opened.
  @State private var nearbyFramed = false
  /// The open board came from the list, or a trip is open, so closing it takes the map back to what the list is about,
  /// at this scale.
  @State private var returnScale: Double?
  /// The map as the zoom or fit button left it, which says nothing about where the rider looks.
  @State private var held: CityCamera?
  /// The camera as it was last put on the station or the trip.
  @State private var framed: CityCamera?
  @AppStorage("zoomButtons") private var showsZoom = false
  @State private var notesHeight = 0.0
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @Environment(\.accessibilitySwitchControlEnabled) private var switchControl
  @State private var leftAt: Date?
  /// Seconds away after which coming back is opening the app again.
  private static let reopened = 600.0

  /// What the first sheet says under "Where to?".
  private var nearby: CityNearby.Content {
    if missingMap { return .note("The map is missing from this copy of the app.") }
    if fixture != nil { return .note("This is recorded data. Tap a train or a station.") }
    let location = journey.location
    if rail == nil { return .wait("Loading departures…") }
    if journey.look.place != nil || location.place != nil {
      guard let stops = journey.nearby else { return .wait("Loading departures…") }
      return .list(stops, at: journey.nearbyPlace?.name,
                   empty: journey.feed == .lost ? "Live departures are unavailable right now." : "Nothing leaves near here right now.")
    }
    if location.unfound { return .wait("Can’t find your location yet. Still trying…") }
    if location.denied { return .note("Location is off. Move the map to see what’s leaving there.") }
    if location.message != nil { return .note("You’re outside San Francisco. Move the map to look around.") }
    return location.undecided == true ? .ask : .wait("Finding your location…")
  }
  /// The list is about the place in the middle of the map, which is marked.
  private var looking: Bool {
    if case .list(_, .some, _) = nearby { return true }
    return false
  }
  private var nearbyListed: Bool {
    if case .list = nearby { return true }
    return false
  }
  private struct NearbyRequest: Equatable {
    let place, current, looking: CityPlanner.Place?
    let revision: Int
    let hidden: HiddenAgencies
    let on: Bool
  }

  private var focused: Bool { journey.pair != nil || state.selected != nil }
  private var kind: SheetKind {
    if journey.pair != nil { return journey.phase == .active ? .trip : .options }
    if state.selected != nil { return .station }
    return cardVehicle != nil ? .vehicle : .home
  }
  private var snap: Binding<Snap> { kind == .home ? $homeSnap : $openSnap }
  private var sheetFrame: SheetFrame { SheetFrame(screen: screen, safe: safe, layout: layout, notes: notesHeight) }

  /// The map fills the window, but for the page beside it in an open book.
  private var mapStart: Double { book.map { Double($0.mapStart) } ?? 0 }
  private var mapSize: CGSize { CGSize(width: screen.width - mapStart, height: screen.height) }
  private var mapSafe: EdgeInsets {
    EdgeInsets(top: safe.top, leading: book == nil ? safe.leading : 0, bottom: safe.bottom, trailing: safe.trailing)
  }
  private var top: Double { max(safe.top, 14) }
  /// The vehicle whose card is open.
  private var cardVehicle: CitySnapshot.Vehicle? {
    guard !focused, let id = state.vehicleID else { return nil }
    return vehicles.first { $0.key == id && !hiddenAgencies.hides($0) && $0.opacity(at: store.serverNow) > 0 }
  }

  /// The map, in its own coordinates, that a sheet of this height leaves open.
  private func open(over height: Double, gap: Double = StripChrome.credit) -> CGRect {
    let left = layout.mapLeft - mapStart
    let foot = layout.docked ? max(safe.bottom, 14) : height + gap
    return CGRect(x: left, y: top, width: max(1, layout.mapRight - mapStart - left), height: max(1, screen.height - top - foot))
  }
  /// The buttons over the map, in its coordinates.
  private var controls: CGRect? {
    guard kind.showsControls else { return nil }
    return CGRect(x: layout.mapRight - mapStart - MapControls.margin - MapControls.size, y: top,
                  width: MapControls.size, height: controlsFit.height)
  }
  private var room: Double { sheetFrame.top(of: sheetHeight) - top }
  private var controlsFit: ControlsFit {
    ControlsFit(room: room, locate: true, zoom: showsZoom || voiceOver || switchControl)
  }
  /// What the map is framed in. At its tallest the sheet covers the map, which stays where it was.
  private var openMap: CGRect {
    if kind == .home { return listMap }
    return open(over: min(sheetHeight, screen.height * kind.middle))
  }
  /// The map beside the list of departures. Its middle is the place that the list is about, at every height of the sheet.
  private var listMap: CGRect { open(over: screen.height * SheetKind.home.middle) }
  private var listMiddle: CGPoint { CGPoint(x: listMap.midX, y: listMap.midY) }
  /// What the map has in the middle beside the list.
  private var aimed: CityPlanner.Point { state.camera.world(listMiddle) }
  /// Nothing is open but the map and its list.
  private var browsing: Bool { phase == .active && fixture == nil && rail != nil && !focused && state.vehicleID == nil }
  /// The list has no place to be about: neither the rider's nor one they moved the map to.
  private var placeless: Bool { journey.look.place == nil && journey.location.place == nil }
  private struct Request: Equatable {
    var stop: CityRail.Stop?
    var trip: String
    var revision: Int
    var riding: String?
    var hidden: HiddenAgencies
    var refresh: Bool
  }
  private var request: Request {
    Request(stop: state.selected, trip: journey.id, revision: revision, riding: journey.riding, hidden: journey.hiddenAgencies,
            refresh: phase == .active)
  }

  var body: some View {
    screenContent
      .onChange(of: nearbyListed) { _, listed in
        guard listed, !nearbyFramed else { return }
        nearbyFramed = true
        guard journey.look.place == nil, let here = journey.location.place else { return }
        state.camera.focus([here.point], in: listMap, maxScale: max(3, state.camera.scale))
        journey.mapMoved(to: aimed)
      }
      .onChange(of: focused || state.vehicleID != nil) { _, open in
        guard !open else { return }
        if let scale = returnScale, !placeless, let place = journey.look.settled {
          state.camera.focus([place], in: listMap, maxScale: scale)
          journey.mapMoved(to: aimed)
        } else if placeless {
          // A board or a card that moved the map doesn't open the list by itself.
          journey.mapMoved(to: aimed)
        }
        returnScale = nil
      }
      .onChange(of: journey.pair != nil) { _, planned in
        if planned { returnScale = returnScale ?? state.camera.scale }
      }
      // Once the map rests somewhere else, the list is about that place.
      .task(id: browsing ? state.camera : nil) {
        guard browsing, state.camera.size != .zero, state.camera != held, (try? await Task.sleep(for: .milliseconds(200))) != nil else { return }
        await journey.mapRested(at: aimed, scale: state.camera.scale)
        // The map is where the rider put it, also once their location is in.
        if journey.look.place != nil { nearbyFramed = true }
      }
  }

  // Apart from what follows the map: the compiler gives up on one expression for all of it.
  private var screenContent: some View {
    ZStack(alignment: .topLeading) {
      map
      // With the whole city in view, its place can be elsewhere.
      if looking, kind == .home, state.camera != held || journey.look.isSettled(at: aimed) {
        AimMark().position(x: mapStart + listMiddle.x, y: listMiddle.y)
      }
      if book != nil { Theme.surface.frame(width: mapStart, height: screen.height) }
      overMap
      // Often enough for the age of a vehicle's last report.
      TimelineView(.periodic(from: .now, by: 5)) { _ in sheet }
    }
    .frame(width: screen.width, height: screen.height)
    .onChange(of: mapSize, initial: true) { _, size in
      state.camera.resize(size)
      state.camera.open(in: listMap)
      // The place that the list is about stays in the middle.
      if browsing, nearbyListed, let place = journey.look.settled {
        state.camera.focus([place], in: listMap, maxScale: state.camera.scale)
        held = state.camera
      } else if browsing {
        journey.mapMoved(to: nil)
      }
      frameSelection()
    }
    .task(id: rail != nil ? hiddenAgencies : nil) {
      if let rail { stations = rail.stations(hidden: hiddenAgencies) }
    }
    .onChange(of: SheetContent(kind: kind, id: contentID)) { _, _ in openSnap = .half }
    .onChange(of: openMap, initial: true) { _, open in
      // A rider who moved the map keeps their view of it when the sheet changes height.
      if focused, let framed, state.camera != framed { state.camera.keepOpen(open) } else { frameSelection() }
    }
    .task(id: NearbyRequest(place: journey.location.place, current: journey.location.current, looking: journey.look.place, revision: revision, hidden: journey.hiddenAgencies,
                            on: phase == .active && fixture == nil && !focused)) {
      guard phase == .active, fixture == nil, !focused else { return }
      while !Task.isCancelled {
        await journey.refreshNearby(vehicles: listed, now: store.serverNow)
        try? await Task.sleep(for: .seconds(15))
      }
    }
    // A stage passed or a train running late: the activity is redrawn while the app is open.
    .onChange(of: journey.progress) { _, _ in updateActivity() }
    .onChange(of: journey.estimatedAt) { _, _ in updateActivity() }
    .onChange(of: journey.phase) { _, phase in
      if phase != .active { endTracking() }
    }
    .task(id: rail == nil ? nil : state.requested) {
      guard let rail, let place = state.requested else { return }
      state.requested = nil
      close()
      state.modeFilter = nil
      state.selected = rail.stop(for: place, corners: corners)
    }
    .onChange(of: hiddenAgencies, initial: true) { _, hidden in
      journey.applyFilters(hidden)
      if let mode = state.modeFilter, hidden.hidesRailMode(mode) { state.modeFilter = nil }
      if let id = state.vehicleID, let vehicle = vehicles.first(where: { $0.key == id }), hidden.hides(vehicle) {
        state.closeCard()
      }
    }
    .onChange(of: state.selected) { _, stop in
      journey.resetBoard(returningTo: stop.flatMap { state.returningDirection(at: $0) })
      frameSelection()
    }
    .onChange(of: framing) { _, _ in frameSelection() }
    .onChange(of: phase, initial: true) { _, phase in
      journey.location.setActive(phase == .active)
      if phase == .background { leftAt = leftAt ?? .now }
      if phase == .active, let left = leftAt {
        leftAt = nil
        if Date.now.timeIntervalSince(left) > Self.reopened {
          nearbyFramed = false
          journey.forgetNearby()
        }
      }
      if phase != .active { awaitFeed() }
    }
    .onChange(of: journey.location.message) { _, message in
      if message != nil && journey.location.recenter {
        journey.location.recenter = false
        journey.picker = .from
      }
    }
    .onDisappear {
      journey.location.setActive(false)
      awaitFeed()
    }
    .task(id: lineRequest) {
      repeat {
        await loadLine()
        try? await Task.sleep(for: .seconds(15))
      } while !Task.isCancelled && line != nil
    }
    .onChange(of: state.vehicleID) { _, id in
      if id == nil { frameSelection() }
    }
    .task(id: journey.location.fix) { await locate() }
    .task(id: request) {
      guard request.refresh, focused else { return }
      while !Task.isCancelled {
        await journey.refresh(stop: state.selected, vehicles: listed, now: store.serverNow)
        updateActivity()  // An arrived trip changes no more, but still has to go.
        try? await Task.sleep(for: .seconds(15))
      }
    }
    .task {
      do {
        let lines = store.staticData?.lines ?? (try? BundleData.staticData().lines) ?? []
        styles = Dictionary(lines.map { ($0.line, $0) }, uniquingKeysWith: { first, _ in first })
        bus = try BundleData.decode(CityBus.self, "sf/bus.json")
        let rail = try BundleData.decode(CityRail.self, "sf/rail.json")
        corners = bus.corners(beside: rail)
        // Without them the lists have trains only.
        try? await journey.planner.setBuses(bus)
        self.rail = rail
      } catch { missingMap = true }
    }
    .task(id: phase == .active ? ObjectIdentifier(store) : nil) {
      guard phase == .active else { return }
      // Pulling down Notification Center comes through here too, so keep the map and the open card.
      // Old reports fade by their own age.
      if feedStore != ObjectIdentifier(store) {
        feedStore = ObjectIdentifier(store)
        vehicles = []
        upcoming = []
        revision += 1
        state.closeCard()
      }
      reconnecting = false
      guard fixture == nil, let source = store.source as? LiveSource else { return journey.feedLost(.off) }
      journey.feedLost(.waiting)
      while !Task.isCancelled {
        do {
          let snapshot = try await source.loadCityVehicles()
          guard !Task.isCancelled else { return }
          vehicles = snapshot.vehicles
          upcoming = snapshot.upcoming
          journey.feedArrived(stale: snapshot.stale, at: store.serverNow)
          revision += 1
          if let id = state.vehicleID, !vehicles.contains(where: { $0.key == id }) { state.closeCard() }
          reconnecting = false
        } catch {
          guard !Task.isCancelled else { return }
          reconnecting = true
          journey.feedLost()
        }
        try? await Task.sleep(for: .seconds(15))
      }
    }
  }

  /// Before the app or this map comes back, so that nothing is replanned from the old reports first.
  private func awaitFeed() {
    if fixture == nil { journey.feedLost(.waiting) }
  }

  // MARK: - The map

  @ViewBuilder private var map: some View {
    if let rail {
      TimelineView(.periodic(from: .now, by: 15)) { _ in
        CityMapView(state: state, rail: rail, bus: bus, styles: styles, night: night, safe: mapSafe,
                    vehicles: hiddenAgencies.visible(journey.visibleVehicles(vehicles)),
                    hiddenAgencies: hiddenAgencies, followers: lineDetails,
                    now: store.serverNow, tileHost: CityTiles.host(fixture: fixture),
                    location: journey.location.place?.point, trip: journey.displayedTrip,
                    openMap: openMap, uncovered: open(over: sheetHeight, gap: 0), controls: controls, stationBrowsing: journey.pair == nil)
          .id(fixture)
          .frame(width: mapSize.width, height: mapSize.height)
          .clipped()
          .frame(width: screen.width, alignment: .trailing)
          .allowsHitTesting(journey.pair == nil || journey.selected != nil)
      }
    } else {
      Theme.navy
      if !missingMap { ProgressView().tint(.white).position(x: mapStart + listMiddle.x, y: listMiddle.y) }
    }
  }

  // MARK: - Over the map

  private var note: String? {
    if fixture != nil { return "Recorded data" }
    return reconnecting ? "Reconnecting…" : hiddenAgencies.behindNote(journey.stale)
  }

  @ViewBuilder private var overMap: some View {
    let right = screen.width - safe.trailing - MapControls.margin
    if kind.showsControls {
      MapControls(hidden: hiddenAgencies, menu: menu, locate: backToRider,
                  located: journey.location.place != nil && journey.look.place == nil && kind == .home, zoom: zoomButtons, fit: controlsFit)
        .frame(width: MapControls.size)
        .offset(x: right - MapControls.size, y: top)
    }
    VStack(spacing: 8) {
      if let note { StatusPill(text: note) }
      if activities.lastState?.city != nil, !focused {
        Button { activities.end() } label: {
          Text("Stop Lock Screen tracking").font(.system(.subheadline, weight: .semibold)).foregroundStyle(Theme.ink)
            .padding(.horizontal, 16).frame(minHeight: 44).floating(RoundedRectangle(cornerRadius: 22))
        }
        .buttonStyle(PressScale())
      }
    }
    .onGeometryChange(for: Double.self) { $0.size.height } action: { notesHeight = $0 }
    // Clear of the button on the right, and as far from the left, so it stays in the middle.
    .padding(.horizontal, MapControls.size + MapControls.margin + 6)
    .frame(width: max(1, layout.mapRight - layout.mapLeft))
    .offset(x: layout.mapLeft, y: top)
    CreditPlace(frame: sheetFrame, sheet: sheetHeight, short: kind.showsControls && !layout.docked && controlsFit.shortCredit(room: room), all: credits)
  }

  private var zoomButtons: MapControls.Zoom {
    MapControls.Zoom(
      canZoomIn: state.camera.scale < CityCamera.maximum, canZoomOut: state.camera.scale > state.camera.fitScale,
      zoomIn: { zoom(1.65) }, zoomOut: { zoom(1 / 1.65) }, fit: fitCity)
  }

  private func fitCity() {
    if nearbyListed {
      state.camera.fit()
      state.camera.keepOpen(listMap)
      held = state.camera
    } else {
      moveMap { state.camera.fit() }
    }
    state.selected = nil  // Dismiss stop details but keep the selected vehicle's card.
    state.following = false
  }

  private func backToRider() {
    if let here = journey.location.place { center(here) }
    else {
      journey.location.request(center: true)
      if journey.location.message != nil { journey.picker = .from }
    }
  }

  private func search() {
    journey.location.request(center: false)
    journey.picker = journey.location.message == nil ? .to : .from
  }

  // MARK: - The sheet

  private struct SheetContent: Equatable {
    let kind: SheetKind
    let id: String
  }
  /// What the sheet is about, so that another one starts at its top.
  private var contentID: String {
    switch kind {
    case .home: journey.nearbyPlace?.name ?? ""
    case .station: state.selected.map { "\($0.name)\($0.x),\($0.y)" } ?? ""
    case .vehicle: state.vehicleID ?? ""
    case .trip: "\(journey.id)\(journey.step)"
    default: journey.id
    }
  }

  private var lines: CityLines { CityLines(styles: styles, vehicles: vehicles) }

  private var sheet: some View {
    MapSheet(kind: kind, frame: sheetFrame, contentID: "\(kind)\(contentID)", snap: snap, settled: { sheetHeight = $0 }, credits: credits) {
      part(.header)
    } content: {
      part(.body)
    } footer: {
      part(.footer)
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("city-sheet")
    .accessibilityAction(.escape) { if kind == .vehicle { state.closeCard() } else if kind != .home { close() } }
  }

  @ViewBuilder private func part(_ part: SheetPart) -> some View {
    switch kind {
    case .home: home(part)
    case .station: station(part)
    case .vehicle: if let vehicle = cardVehicle { card(vehicle, part) }
    case .trip:
      CityActiveTrip(journey: journey, lines: lines, now: store.serverNow, tracking: tracking, part: part,
                     toggleTracking: toggleTracking, close: close)
    default:
      if part != .footer { CityOptionsSheet(journey: journey, lines: lines, now: store.serverNow, part: part, close: close) }
    }
  }

  @ViewBuilder private func home(_ part: SheetPart) -> some View {
    if part == .header {
      WhereBar(id: "city-where", recents: recents, billing: billing, search: search, go: go, account: account)
    } else if part == .body {
      CityNearby(content: nearby, styles: styles, service: { lines.service($0.line, id: $0.id) }, stations: stations,
                 locate: { journey.location.request(center: false) }, open: openBoard, openStation: { stop in
        state.clearSelection()
        state.modeFilter = nil
        state.selected = stop
      })
    }
  }

  private func openBoard(_ stop: CityPlanner.NearbyStop, _ direction: Int) {
    guard let platform = rail?.stop(for: stop.place, corners: corners) else { return }
    Task {
      let name = await journey.directionName(direction, at: platform, vehicles: listed, now: store.serverNow)
      // Something else may have been opened meanwhile.
      if !focused, state.vehicleID == nil {
        returnScale = state.camera.scale
        state.openBoard(platform, direction: name)
      }
    }
  }

  @ViewBuilder private func station(_ part: SheetPart) -> some View {
    if part != .footer, let stop = state.selected, let rail {
      let near = journey.look.place == nil ? journey.nearby?.first { rail.stop(for: $0.place, corners: corners)?.name == stop.name } : nil
      CityStationSheet(journey: journey, stop: stop, rail: rail, lines: lines, behind: hiddenAgencies.behindNote(journey.stale), walk: near?.walk,
                       part: part, show: show, showHidden: { showServices(stop, rail) }, close: close)
    }
  }

  private func locate() async {
    let location = journey.location
    guard await journey.locate() else { return }
    if location.recenter {
      if let place = location.place { center(place) } else { journey.picker = .from }
      location.recenter = false
    }
  }

  private func center(_ place: CityPlanner.Place) {
    state.clearSelection()
    // The list comes back with the map.
    state.camera.focus([place.point], in: listMap, maxScale: max(2, state.camera.scale))
    journey.lookAtRider(middle: aimed)
  }

  private var tracking: Bool { activities.trackedTripId == journey.id }

  private var cityActivity: CityActivity? {
    guard let trip = journey.selected else { return nil }
    return CityActivity(id: journey.id, trip: trip, progress: journey.progress, now: store.serverNow, clock: store.clock, styles: styles)
  }

  private func updateActivity() {
    guard tracking else { return }
    if journey.isOver(at: store.serverNow) {
      activities.end()
    } else if let trip = cityActivity {
      activities.update(trip.state)
      sendTrip()
    } else {
      activities.endExpiredJourney()
    }
  }

  private func sendTrip() {
    guard let updates = activities.updates, updates.enabled || updates.owes, let trip = journey.selected else { return }
    updates.follow(!updates.enabled ? nil : UpdatedTrip(trip: trip, progress: journey.progress, clock: store.clock, styles: styles))
  }

  /// What the map is framed on. A trip in progress is framed at each leg, not as its walk shortens.
  private struct Framing: Equatable {
    let id: String
    let step: Int?
    let paths: [[CityPlanner.Point]]
    /// On a trip under way, the train that it takes next. Another one can be anywhere.
    let train: String?
  }
  private var framing: Framing {
    let active = journey.phase == .active
    return Framing(id: journey.id, step: active ? journey.step : nil, paths: active ? [] : journey.selected?.legs.map(\.path) ?? [],
                   train: active ? journey.displayedTrip?.rides.first?.vehicleId : nil)
  }

  private func toggleTracking() {
    if tracking { endTracking(); return }
    guard let trip = cityActivity, trip.state.arriveAt > .now, !journey.isOver(at: store.serverNow) else {
      activities.problem = "The estimated arrival has passed. Choose a new trip to track."
      return
    }
    if activities.start(attributes: trip.attributes, state: trip.state) {
      journey.phase = .active
      sendTrip()
    }
  }

  private func endTracking() {
    if tracking { activities.end() }
  }

  private func plan(_ pair: CityJourney.Pair, riding vehicle: String? = nil) {
    state.clearSelection()
    state.modeFilter = nil
    journey.plan(pair, riding: vehicle)
  }

  /// Swap a station's sheet for the card of a vehicle on its board.
  private func show(_ vehicle: CitySnapshot.Vehicle) {
    let board = state.selected.map { CityMapState.Board(stop: $0, direction: journey.directionName) }
    state.openCard(vehicle.key, from: board)
  }

  private func close() {
    journey.plan(nil)
    state.clearSelection()
  }

  private func frameSelection() {
    if let trip = journey.displayedTrip {
      let points = trip.legs.flatMap(\.path) + trip.approach + journey.visibleVehicles(vehicles).map { CityPlanner.Point(x: $0.x, y: $0.y) }
      state.camera.focus(points, in: openMap, maxScale: 12)
      framed = state.camera
    } else if let stop = state.selected {
      state.camera.focus([.init(x: stop.x, y: stop.y)], in: openMap, maxScale: max(2, state.camera.scale))
      framed = state.camera
    } else if state.vehicleID == nil {
      // The map itself follows a card's vehicle.
      state.camera.keepOpen(listMap)
    }
  }

  /// The buttons don't open the list by themselves, unless the map had only just been moved by hand.
  private func moveMap(_ change: () -> Void) {
    let still = journey.look.isSettled(at: aimed)
    change()
    if still, placeless { journey.mapMoved(to: aimed) }
  }

  private func zoom(_ factor: Double) {
    // The place that the list is about stays at the ring, and comes back there from a view of the whole city.
    if nearbyListed, let place = journey.look.settled, state.camera == held || journey.look.isSettled(at: aimed) {
      // For the rider's own list that is where they are, also after a nudge or a few steps.
      let rider = journey.look.place == nil ? journey.location.place?.point : nil
      state.camera.focus([rider ?? place], in: listMap, maxScale: state.camera.scale * factor)
      if let rider { journey.mapMoved(to: rider) }
      held = state.camera
    } else {
      moveMap { state.camera.zoom(factor, at: CGPoint(x: openMap.midX, y: openMap.midY)) }
    }
  }

  // MARK: - A vehicle

  @ViewBuilder private func card(_ vehicle: CitySnapshot.Vehicle, _ part: SheetPart) -> some View {
    let model = cardModel(vehicle)
    if part == .body {
      let line = cardLine?.details?.line(of: vehicle, in: vehicles, opened: state.openedID, now: store.serverNow)
      let step = { (id: String) in state.openCard(id, from: state.board, stepping: true) }
      VStack(alignment: .leading, spacing: 14) {
        if let back = line?.back { BackToOpened(back: back, select: step) }
        vehicleCard(model, vehicle, part: .body)
        if let line, let details = cardLine?.details {
          LineDetails(line: line, locate: { find(.init(x: details.stops[$0].x, y: details.stops[$0].y)) }, select: step)
        }
      }
    } else {
      vehicleCard(model, vehicle, part: part)
    }
  }

  private func cardModel(_ vehicle: CitySnapshot.Vehicle) -> VehicleCardModel {
    let busName = bus.routes.first { $0.line == vehicle.line }?.name
    return cityCardModel(
      vehicle, badge: CityBadge(line: vehicle.line, styles: styles, service: vehicle.caltrainService),
      lineName: styles[vehicle.line]?.name ?? busName ?? vehicle.line, next: cardLine?.next,
      now: store.serverNow, following: state.following)
  }

  private func vehicleCard(_ model: VehicleCardModel, _ vehicle: CitySnapshot.Vehicle, part: SheetPart) -> VehicleCard {
    VehicleCard(card: model, close: { state.closeCard() }, follow: { state.following.toggle() },
                tapStop: { tapStop($0, of: vehicle) }, yours: { _ in }, part: part)
  }

  /// A train rides there from its next stop. The planner has no buses, so theirs is found on the map.
  private func tapStop(_ id: String, of vehicle: CitySnapshot.Vehicle) {
    guard let next = cardLine?.next, let first = next.first, let stop = next.first(where: { $0.id == id }) else { return }
    if vehicle.isBus { find(.init(x: stop.x, y: stop.y)) }
    else { plan(.init(from: first.place, to: stop.place), riding: vehicle.key) }
  }

  private func find(_ point: CityPlanner.Point) {
    state.following = false
    state.camera.focus([point], in: openMap, maxScale: max(6, state.camera.scale))
  }
}

/// Marks the middle of the map, which the list of departures is about.
private struct AimMark: View {
  var body: some View {
    ZStack {
      Circle().strokeBorder(Color(red: 0.06, green: 0.15, blue: 0.26).opacity(0.6), lineWidth: 6)
      Circle().inset(by: 1.5).strokeBorder(.white, lineWidth: 3)
      Circle().fill(.white).frame(width: 6, height: 6)
        .background(Circle().fill(Color(red: 0.06, green: 0.15, blue: 0.26).opacity(0.6)).frame(width: 9, height: 9))
    }
    .frame(width: 25, height: 25)
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

/// The credit on the map, just above the sheet on the left, or in the corner of a map beside a panel.
struct CreditPlace: View {
  let frame: SheetFrame
  let sheet: Double
  var short = false
  let all: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let docked = frame.layout.docked
    let foot = docked ? max(frame.safe.bottom, 12) : sheet + 10
    if frame.screen.height - foot - frame.safe.top > 40 {
      CreditsLine(short: short, showAll: all)
        .fixedSize()
        .padding(.leading, frame.safe.leading + 12)
        .padding(.trailing, frame.safe.trailing + 14)
        .padding(.bottom, foot)
        .frame(width: frame.screen.width, height: frame.screen.height, alignment: docked ? .bottomTrailing : .bottomLeading)
        .animation(reduceMotion ? nil : .spring(response: 0.38, dampingFraction: 0.88), value: sheet)
    }
  }
}
