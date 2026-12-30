import SwiftUI

struct MapSwitch: View {
  @Binding var allSF: Bool

  var body: some View {
    HStack(spacing: 0) {
      segment("All SF", city: true)
      segment("Market Street", city: false)
    }
    .padding(.horizontal, 4)
    .chromeGlass(.capsule)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Map area")
  }

  private func segment(_ name: String, city: Bool) -> some View {
    let active = allSF == city
    return Button {
      allSF = city
    } label: {
      Text(name)
        .font(.system(size: 14, weight: .bold))
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .foregroundStyle(active ? Theme.onBlue : Theme.ink)
        .padding(.horizontal, 13)
        .frame(height: 36)
        .background(active ? Theme.blue : Color.clear, in: Capsule())
        .frame(height: 44)
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(active ? .isSelected : [])
    .accessibilityIdentifier(city ? "all-sf" : "market-street")
  }
}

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
  @State private var stations: [BookStations.Station] = []
  @Binding var allSF: Bool
  @Binding var lighting: Lighting
  @Binding var settings: Bool
  @Binding var credits: Bool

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
  @State private var cardHeight = 0.0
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

  /// The rider turned down the offer to list what leaves around them. The location button brings it back.
  @AppStorage("nearbyOff") private var nearbyOff = false
  @State private var nearbyClosed = false
  /// The rider asked for the list, so a location that can't be had is worth a word.
  @State private var nearbyAsked = false
  /// The map has gone to the rider, once for each time the app is opened.
  @State private var nearbyFramed = false
  /// The open board came from the list, or a trip is open, so closing it takes the map back to what the list is about,
  /// at this scale.
  @State private var returnScale: Double?
  /// The map as the zoom or fit button left it, which says nothing about where the rider looks.
  @State private var held: CityCamera?
  @State private var leftAt: Date?
  /// Seconds away after which coming back is opening the app again.
  private static let reopened = 600.0

  /// The list of departures around the rider, while nothing else is open.
  private var nearby: CityNearby.Content? {
    guard fixture == nil, rail != nil, !focused, state.vehicleID == nil, !nearbyClosed else { return nil }
    let location = journey.location
    if journey.look.place != nil || location.place != nil {
      guard let stops = journey.nearby else { return .wait("Loading departures…") }
      let place = journey.nearbyPlace?.name
      return .list(stops, at: place, empty: journey.feed == .lost ? "Live departures are unavailable right now."
        : place == nil ? "Nothing to catch nearby right now." : "Nothing leaves near here right now.")
    }
    if location.unfound { return .wait("Can’t find your location yet. Still trying…") }
    if let message = location.message { return nearbyAsked ? .note(message) : nil }
    guard let undecided = location.undecided else { return nil }
    if undecided { return nearbyOff ? nil : .ask }
    return .wait("Finding your location…")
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
  /// At most this tall, so that the map around the rider stays in view.
  private var nearbyHeight: Double {
    wide ? screen.height - top - 52 - bottom - creditHeight : min(340, screen.height * 0.38)
  }

  private struct NearbyRequest: Equatable {
    let place, current, looking: CityPlanner.Place?
    let revision: Int
    let hidden: HiddenAgencies
    let on: Bool
  }

  private var focused: Bool { journey.pair != nil || state.selected != nil }
  private var wide: Bool { book != nil || (screen.width > screen.height && screen.width >= 640) }
  private var mapSize: CGSize { CGSize(width: screen.width - (book?.mapStart ?? 0), height: screen.height) }
  private var mapSafe: EdgeInsets {
    EdgeInsets(top: safe.top, leading: book == nil ? safe.leading : 0, bottom: safe.bottom, trailing: safe.trailing)
  }
  private var top: Double { max(safe.top + 2, 8) }
  private var bottom: Double { max(safe.bottom, 14) }
  private var panelWidth: Double {
    if let book { return book.panelEnd - safe.leading - 20 }
    return min(420, (wide ? screen.width * 0.48 : screen.width) - 20)
  }
  // The 26-point credit stays visible below the sheet with the stack's spacing.
  private var creditHeight: Double { 26 + 8 }
  private var sheetHeight: Double {
    let room = screen.height - top - bottom - creditHeight - (journey.pair == nil ? 72 : 100)
    if wide { return room }
    if journey.phase == .preview || journey.phase == .active { return min(458, room * 0.69) }
    return min(404, room * 0.63)
  }
  /// The vehicle whose card is open.
  private var cardVehicle: CitySnapshot.Vehicle? {
    guard !focused, let id = state.vehicleID else { return nil }
    return vehicles.first { $0.key == id && !hiddenAgencies.hides($0) && $0.opacity(at: store.serverNow) > 0 }
  }
  /// The search row, when it shows, and the map switch.
  private var toolbar: Double { state.showsSearchRow(in: screen) ? 124 : 56 }
  /// What a card floating beside the map takes off its trailing edge.
  private var cardInset: Double { wide && book == nil && (cardVehicle != nil || nearby != nil) ? ChromeLayout.cardWidth + 12 : 0 }
  private var openMap: CGRect {
    if book != nil {
      let foot = focused ? 0 : cardVehicle != nil ? 124 + creditHeight : 220
      return CGRect(x: 0, y: top + (focused ? 0 : 124), width: mapSize.width - safe.trailing,
                    height: mapSize.height - top - bottom - foot)
    }
    if cardVehicle != nil {
      let foot = bottom + creditHeight + (wide ? 0 : cardHeight + 8)
      return CGRect(x: safe.leading, y: top + toolbar, width: screen.width - safe.leading - safe.trailing - cardInset,
                    height: max(1, screen.height - top - toolbar - foot))
    }
    if nearbyListed { return listMap }
    let left = safe.leading + (wide && focused ? panelWidth + 20 : 0)
    let start = wide && focused ? top : top + (focused ? journey.pair == nil ? 68 : 98 : 124)
    let end = screen.height - bottom - (wide && focused ? 0 : focused ? sheetHeight + 8 + creditHeight : 96)
    return CGRect(x: left, y: start, width: screen.width - left - safe.trailing, height: max(1, end - start))
  }
  /// The map beside the list of departures at its tallest. Its middle is the place that the list is about.
  private var listMap: CGRect {
    if book != nil {
      return CGRect(x: 0, y: top + 124, width: mapSize.width - safe.trailing,
                    height: max(1, mapSize.height - top - bottom - 220))
    }
    // The key stays under the list, 52 points high with the stack's spacing.
    let foot = bottom + creditHeight + (wide ? 0 : nearbyHeight + 8 + 60)
    return CGRect(x: safe.leading, y: top + toolbar,
                  width: screen.width - safe.leading - safe.trailing - (wide ? ChromeLayout.cardWidth + 12 : 0),
                  height: max(1, screen.height - top - toolbar - foot))
  }
  private var listMiddle: CGPoint { CGPoint(x: listMap.midX, y: listMap.midY) }
  /// What the map has in the middle beside the list.
  private var aimed: CityPlanner.Point { state.camera.world(listMiddle) }
  /// Nothing is open but the map and its list.
  private var browsing: Bool {
    phase == .active && fixture == nil && rail != nil && !focused && state.vehicleID == nil && !nearbyClosed && !(nearbyOff && placeless)
  }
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

  // Keep the southern terminals above the legend. The drawing continues
  // beneath the controls, but the camera centres the routes in the open area.
  private var viewport: CGSize {
    guard mapSize.height > mapSize.width else { return mapSize }
    return CGSize(width: mapSize.width, height: mapSize.height - max(safe.bottom, 14) - 64)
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
        if let scale = returnScale, !nearbyClosed, !placeless, let place = journey.look.settled {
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
    ZStack {
      if let rail {
        TimelineView(.periodic(from: .now, by: 15)) { _ in
          CityMapView(state: state, rail: rail, bus: bus, styles: styles, night: night, safe: mapSafe,
                      vehicles: hiddenAgencies.visible(journey.visibleVehicles(vehicles)),
                      hiddenAgencies: hiddenAgencies, followers: lineDetails,
                      now: store.serverNow, tileHost: CityTiles.host(fixture: fixture),
                      location: journey.location.place?.point, trip: journey.displayedTrip,
                      openMap: openMap, stationBrowsing: journey.pair == nil)
            .id(fixture)
            .frame(width: mapSize.width, height: mapSize.height)
            .clipped()
            .frame(width: screen.width, alignment: .trailing)
            .allowsHitTesting(journey.pair == nil || journey.selected != nil)
        }
      } else if missingMap {
        Text("The All SF map is missing from the app bundle.")
      } else {
        ProgressView()
      }
      // With the whole city in view, its place can be elsewhere.
      if looking, state.camera != held || journey.look.isSettled(at: aimed) {
        AimMark().position(x: screen.width - mapSize.width + listMiddle.x, y: listMiddle.y)
      }
      if book != nil {
        Theme.surface.frame(width: screen.width - mapSize.width)
          .frame(width: screen.width, alignment: .leading)
      }
      if focused, let rail {
        VStack(spacing: 8) {
          tripBar
          Spacer(minLength: 0)
          TimelineView(.periodic(from: .now, by: 15)) { _ in
            CityTripSheet(journey: journey, stop: state.selected, rail: rail, styles: styles, vehicles: vehicles, behind: hiddenAgencies.behindNote(journey.stale),
                          tracking: tracking, toggleTracking: toggleTracking, compact: sheetHeight < 300,
                          now: store.serverNow, show: show, close: close)
              .frame(height: sheetHeight)
          }
          CreditsLine { credits = true }
        }
        .frame(width: panelWidth)
        .padding(.top, top).padding(.bottom, bottom)
        .padding(.leading, wide ? safe.leading + 8 : 0)
        .frame(maxWidth: .infinity, alignment: wide ? .leading : .center)
      } else {
        if book != nil, let nearby {
          nearbyList(nearby)
            .frame(width: panelWidth)
            .frame(maxHeight: .infinity, alignment: .top)
            .padding(.top, top).padding(.bottom, bottom).padding(.leading, safe.leading + 10)
            .frame(maxWidth: .infinity, alignment: .leading)
        } else if book != nil, cardVehicle == nil {
          BookStations(stops: stations, styles: styles) { stop in
            state.clearSelection()
            state.modeFilter = nil
            state.selected = stop
          }
          .frame(width: panelWidth)
          .padding(.top, top).padding(.bottom, bottom).padding(.leading, safe.leading + 10)
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        controls
          .frame(width: mapSize.width)
          .frame(width: screen.width, alignment: .trailing)
        sideCard
      }
    }
    .frame(width: screen.width, height: screen.height)
    .onChange(of: viewport, initial: true) { _, size in
      state.camera.resize(size)
      // The place that the list is about stays in the middle.
      if browsing, nearbyListed, let place = journey.look.settled {
        state.camera.focus([place], in: listMap, maxScale: state.camera.scale)
        held = state.camera
      } else if browsing {
        journey.mapMoved(to: nil)
      }
      frameSelection()
    }
    .task(id: book != nil && rail != nil ? hiddenAgencies : nil) {
      if book != nil, let rail { stations = rail.bookStations(hidden: hiddenAgencies) }
    }
    .onChange(of: openMap, initial: true) { _, _ in frameSelection() }
    .task(id: NearbyRequest(place: journey.location.place, current: journey.location.current, looking: journey.look.place, revision: revision, hidden: journey.hiddenAgencies,
                            on: phase == .active && fixture == nil && !focused && !nearbyClosed)) {
      guard phase == .active, fixture == nil, !focused, !nearbyClosed else { return }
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
      state.selected = rail.stop(for: place)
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
          (nearbyClosed, nearbyFramed) = (false, false)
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

  private var tripBar: some View {
    CityTripBar(journey: journey, hiddenAgencies: hiddenAgencies, search: {
      journey.location.request(center: false)
      journey.picker = journey.location.message == nil ? .to : .from
    }, settings: { settings = true }, swap: { plan($0) },
                back: { journey.showOptions() }, end: close)
  }

  private var controls: some View {
    VStack(spacing: 8) {
      if state.showsSearchRow(in: screen) {
        tripBar.frame(maxWidth: 460)
      }
      HStack(spacing: 8) {
        LightingMenu(mode: $lighting)
        MapSwitch(allSF: $allSF)
        Spacer(minLength: 0)
        if !state.showsSearchRow(in: screen) {
          GlassIconButton(systemImage: "magnifyingglass", size: 44, label: "Where to?") {
            journey.location.request(center: false)
            journey.picker = journey.location.message == nil ? .to : .from
          }
          MapSettingsButton(hidden: hiddenAgencies) { settings = true }
        }
        GlassIconButton(systemImage: "location.fill", tint: Theme.blue, size: 44, label: "Center on my location") {
          backToRider()
        }
      }
      HStack(alignment: .top) {
        zoomControls
        Spacer()
        if let note = reconnecting ? "Reconnecting…" : hiddenAgencies.behindNote(journey.stale) { StatusPill(text: note) }
      }
      .padding(.trailing, cardInset)
      Spacer(minLength: 0)
      if activities.lastState?.city != nil {
        Button("Stop Lock Screen tracking") { activities.end() }
          .buttonStyle(.glass).controlSize(.large)
          .padding(.trailing, cardInset)
      }
      if let rail {
        // Often enough for the age of the card's last report.
        TimelineView(.periodic(from: .now, by: 5)) { _ in
          if let vehicle = cardVehicle {
            if !wide {
              card(vehicle, kind: .card, from: top + toolbar, to: screen.height - bottom - creditHeight)
                .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { cardHeight = $0 }
                .frame(maxWidth: 420)
            }
          } else {
            VStack(spacing: 8) {
              if !wide, let nearby { nearbyList(nearby).frame(maxWidth: 420) }
              if rail.routes.contains(where: { !hiddenAgencies.hidesRailMode($0.mode) }) { legend(rail, night: night) }
            }
          }
        }
      }
      CreditsLine { credits = true }
    }
    .padding(.leading, mapSafe.leading + 12).padding(.trailing, safe.trailing + 12)
    .padding(.top, top).padding(.bottom, bottom)
  }

  private func backToRider() {
    (nearbyClosed, nearbyOff) = (false, false)
    if let here = journey.location.place { center(here) }
    else {
      journey.location.request(center: true)
      if journey.location.message != nil { journey.picker = .from }
    }
  }

  private func nearbyList(_ content: CityNearby.Content) -> some View {
    let back: (() -> Void)? = journey.location.place == nil ? nil : { backToRider() }
    return CityNearby(content: content, limit: book == nil ? nearbyHeight : screen.height - top - bottom, styles: styles, service: { arrival in
      guard arrival.line == "Caltrain" else { return nil }
      return vehicles.first { $0.key == arrival.id }?.caltrainService
    }, locate: {
      nearbyAsked = true
      journey.location.request(center: false)
    }, back: back, open: { stop, direction in
      guard let platform = rail?.stop(for: stop.place, corners: corners) else { return }
      Task {
        let name = await journey.directionName(direction, at: platform, vehicles: listed, now: store.serverNow)
        // Something else may have been opened meanwhile.
        if !focused, state.vehicleID == nil {
          returnScale = state.camera.scale
          state.openBoard(platform, direction: name)
        }
      }
    }, close: {
      // Closing the offer is for good. Closing the list lasts until the app is opened again.
      if case .ask = content { nearbyOff = true } else { nearbyClosed = true }
    })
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
    state.camera.focus([place.point], in: fixture == nil ? listMap : openMap, maxScale: max(2, state.camera.scale))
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
    } else {
      activities.endExpiredJourney()
    }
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
    if activities.start(attributes: trip.attributes, state: trip.state) { journey.phase = .active }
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
    state.camera.clearFocus()
  }

  private func frameSelection() {
    if let trip = journey.displayedTrip {
      let points = trip.legs.flatMap(\.path) + trip.approach + journey.visibleVehicles(vehicles).map { CityPlanner.Point(x: $0.x, y: $0.y) }
      state.camera.focus(points, in: openMap, maxScale: 12)
    } else if let stop = state.selected {
      state.camera.focus([.init(x: stop.x, y: stop.y)], in: openMap, maxScale: max(2, state.camera.scale))
    } else if state.vehicleID == nil {
      // The map itself follows a card's vehicle.
      if nearbyListed { state.camera.keepOpen(listMap) } else { state.camera.clearFocus() }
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
      moveMap { state.camera.zoom(factor, at: nearbyListed ? listMiddle : nil) }
    }
  }

  private var zoomControls: some View {
    VStack(spacing: 0) {
      control("plus", "Zoom in") { zoom(1.65) }
        .disabled(state.camera.scale >= CityCamera.maximum)
      control("minus", "Zoom out") { zoom(1 / 1.65) }
        .disabled(state.camera.scale <= state.camera.fitScale)
      control("arrow.up.left.and.arrow.down.right", "Fit San Francisco") {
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
    }
    .chromeGlass(.capsule)
  }

  private func control(_ symbol: String, _ label: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.system(size: 17, weight: .bold))
        .frame(width: 44, height: 44)
        .contentShape(.rect)
    }
    .tint(Theme.ink)
    .accessibilityLabel(label)
  }

  private func legend(_ rail: CityRail, night: Bool) -> some View {
    let names = ["metro": "Metro", "bart": "BART", "train": "Caltrain", "cable": "Cable car", "f": "Streetcar"]
    return HStack(spacing: 1) {
      ForEach(HiddenAgencies.railModes, id: \.self) { mode in
        if !hiddenAgencies.hidesRailMode(mode), rail.routes.contains(where: { $0.mode == mode }) {
          let active = state.modeFilter == mode
          Button {
            state.toggleMode(mode)
          } label: {
            VStack(spacing: 3) {
              Canvas { context, size in
                let path = CGMutablePath()
                path.move(to: CGPoint(x: 5, y: size.height / 2))
                path.addLine(to: CGPoint(x: size.width - 5, y: size.height / 2))
                context.withCGContext { cg in
                  cg.setLineCap(.round)
                  CityCanvas.drawRoute(cg, path: path, mode: mode, scale: 1,
                                       stroke: CityCanvas.ink(mode: mode, night: night),
                                       halo: CityCanvas.edge(night: night))
                }
              }
              .frame(width: 38, height: 15)
              .accessibilityHidden(true)
              Text(names[mode] ?? mode)
                .font(.system(size: 12, weight: .bold))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .foregroundStyle(active ? Theme.onBlue : Theme.ink)
            .background(active ? Theme.blue : Color.clear, in: RoundedRectangle(cornerRadius: 16))
            .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .accessibilityAddTraits(active ? .isSelected : [])
          .accessibilityHint(active ? "Show all modes" : "Show only this mode")
          .accessibilityIdentifier("city-mode-" + mode)
        }
      }
    }
    .padding(4)
    .frame(maxWidth: 420)
    .chromeGlass(.rect(cornerRadius: 21))
  }

  // MARK: - Vehicle card

  /// Beside the map on a wide screen, as on Market Street, and on the leading page of a book.
  @ViewBuilder private var sideCard: some View {
    if wide, book == nil, cardVehicle == nil, let nearby {
      nearbyList(nearby)
        .frame(width: ChromeLayout.cardWidth)
        .padding(.top, top + 52)
        .padding(.trailing, safe.trailing + 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
    } else if wide, cardVehicle != nil {
      let start = book == nil ? top + 52 : top
      TimelineView(.periodic(from: .now, by: 5)) { _ in
        if let vehicle = cardVehicle {
          card(vehicle, kind: .side, from: start, to: screen.height - bottom - (book == nil ? creditHeight : 0))
        }
      }
      .frame(width: book == nil ? ChromeLayout.cardWidth : panelWidth)
      .padding(.top, start)
      .padding(.leading, safe.leading + 10)
      .padding(.trailing, safe.trailing + 12)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: book == nil ? .topTrailing : .topLeading)
    }
  }

  /// Market Street's card in Market Street's sheet, between two heights of the screen.
  private func card(_ vehicle: CitySnapshot.Vehicle, kind: SheetKind, from start: Double, to end: Double) -> some View {
    let model = cardModel(vehicle)
    let line = cardLine?.details?.line(of: vehicle, in: vehicles, opened: state.openedID, now: store.serverNow)
    let step = { (id: String) in state.openCard(id, from: state.board, stepping: true) }
    return GlassSheet(kind: kind, screen: CGSize(width: mapSize.width, height: end + SheetMetrics.inset), topLimit: start,
                      snap: .constant(.full)) {
      vehicleCard(model, vehicle, part: .header)
    } content: {
      VStack(alignment: .leading, spacing: 14) {
        if let back = line?.back { BackToOpened(back: back, select: step) }
        vehicleCard(model, vehicle, part: .body)
        if let line, let details = cardLine?.details {
          LineDetails(line: line, locate: { find(.init(x: details.stops[$0].x, y: details.stops[$0].y)) }, select: step)
        }
      }
      .id(vehicle.key)
    } footer: {
      vehicleCard(model, vehicle, part: .footer)
    }
    .accessibilityAction(.escape) { state.closeCard() }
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
