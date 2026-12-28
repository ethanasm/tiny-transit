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

/// The card normally sits one stack gap above the 26-point credits. At Fit,
/// a southern vehicle can be behind it on a landscape or near-square screen.
struct CityCardPlacement {
  let bottom, raised: CGRect

  init(screen: CGSize, safe: EdgeInsets, card: CGSize) {
    let left = (screen.width + safe.leading - safe.trailing - card.width) / 2
    let top = max(safe.top + 2, 8)
    bottom = CGRect(x: left, y: screen.height - max(safe.bottom, 14) - 38 - card.height,
                    width: card.width, height: card.height)
    // Leave the three zoom buttons accessible even on narrow phones.
    let besideZoom = left >= safe.leading + 12 + 44 + 12
    raised = CGRect(x: left, y: top + 44 + 12 + (besideZoom ? 0 : 132 + 12),
                    width: card.width, height: card.height)
  }

  func avoidsPin(at point: CGPoint) -> Bool {
    // Reserve the expanding selection halo as well as its centre.
    bottom.insetBy(dx: -36, dy: -36).contains(point)
      && !raised.insetBy(dx: -36, dy: -36).contains(point)
  }
}

struct AllSFView: View {
  let state: CityMapState
  let screen: CGSize
  let safe: EdgeInsets
  let store: TransitStore
  let fixture: FixtureKind?
  let night: Bool
  let hiddenAgencies: HiddenAgencies
  let activities: TripActivityController
  let book: BookLayout?
  @State private var stations: [BookStations.Station] = []
  @State private var journeyID = UUID().uuidString
  @Binding var allSF: Bool
  @Binding var lighting: Lighting
  @Binding var settings: Bool
  @Binding var credits: Bool

  @Environment(\.scenePhase) private var phase
  @State private var rail: CityRail?
  @State private var bus = CityBus(routes: [])
  @State private var styles: [String: LineInfo] = [:]
  @State private var missingMap = false
  @State private var vehicles: [CitySnapshot.Vehicle] = []
  @State private var reconnecting = false
  @State private var vehicleCardSize = CGSize.zero
  @State private var journey = CityJourney()
  @State private var revision = 0
  @State private var expandedRoute = false
  @State private var selection: (key: LineRequest, details: CityPlanner.Followers)?
  private struct LineRequest: Equatable {
    let id: String
    let revision: Int
  }
  private var lineRequest: LineRequest? {
    guard rail != nil, let id = state.vehicleID else { return nil }
    return LineRequest(id: id, revision: revision)
  }

  private var lineDetails: CityPlanner.Followers? {
    guard let selection, let request = lineRequest, selection.key.id == request.id else { return nil }
    // Keep the stop list mounted across polls. Wait for the latest along-line
    // ordering before displaying followers from a new set of positions.
    if selection.key != request {
      return .init(direction: selection.details.direction, stops: selection.details.stops, ids: [])
    }
    return selection.details
  }

  private func loadLine() async {
    guard let key = lineRequest, let rail,
          let lead = vehicles.first(where: { $0.key == key.id }) else {
      selection = nil
      return
    }
    let details = try? await journey.planner.followers(of: lead, rail: rail, bus: bus,
                                                       vehicles: hiddenAgencies.visible(vehicles), now: store.serverNow)
    guard !Task.isCancelled, lineRequest == key else { return }
    selection = details.map { (key, $0) }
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
    if journey.phase == .preview { return min(458, room * 0.69) }
    return min(404, room * 0.63)
  }
  private var openMap: CGRect {
    if book != nil {
      return CGRect(x: 0, y: top + (focused ? 0 : 124), width: mapSize.width - safe.trailing,
                    height: mapSize.height - top - bottom - (focused ? 0 : 220))
    }
    let left = safe.leading + (wide && focused ? panelWidth + 20 : 0)
    let start = wide && focused ? top : top + (focused ? journey.pair == nil ? 68 : 98 : 124)
    let end = screen.height - bottom - (wide && focused ? 0 : focused ? sheetHeight + 8 + creditHeight : 96)
    return CGRect(x: left, y: start, width: screen.width - left - safe.trailing, height: max(1, end - start))
  }
  private struct Request: Equatable {
    var stop: CityRail.Stop?
    var pair: CityJourney.Pair?
    var revision: Int
    var hidden: HiddenAgencies
    var refresh: Bool
  }
  private var request: Request {
    Request(stop: state.selected, pair: journey.pair, revision: revision, hidden: journey.hiddenAgencies,
            refresh: phase == .active && journey.phase != .active)
  }

  // Keep the southern terminals above the legend. The drawing continues
  // beneath the controls, but the camera centres the routes in the open area.
  private var viewport: CGSize {
    guard mapSize.height > mapSize.width else { return mapSize }
    return CGSize(width: mapSize.width, height: mapSize.height - max(safe.bottom, 14) - 64)
  }

  var body: some View {
    let placement = CityCardPlacement(screen: mapSize, safe: mapSafe, card: vehicleCardSize)
    @Bindable var journey = self.journey
    ZStack {
      if let rail {
        TimelineView(.periodic(from: .now, by: 15)) { _ in
          CityMapView(state: state, rail: rail, bus: bus, styles: styles, night: night, safe: mapSafe,
                      vehicles: hiddenAgencies.visible(journey.visibleVehicles(vehicles)),
                      hiddenAgencies: hiddenAgencies, followers: lineDetails,
                      now: store.serverNow, tileHost: CityTiles.host(fixture: fixture),
                      placement: placement, location: journey.location.place?.point, trip: journey.displayedTrip,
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
      if book != nil {
        Theme.surface.frame(width: screen.width - mapSize.width)
          .frame(width: screen.width, alignment: .leading)
      }
      if focused, let rail {
        VStack(spacing: 8) {
          tripBar
          Spacer(minLength: 0)
          TimelineView(.periodic(from: .now, by: 15)) { _ in
            CityTripSheet(journey: journey, stop: state.selected, rail: rail, styles: styles, vehicles: vehicles,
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
        if book != nil {
          BookStations(stops: stations, styles: styles) { stop in
            state.clearSelection()
            state.modeFilter = nil
            state.selected = stop
          }
          .frame(width: panelWidth)
          .padding(.top, top).padding(.bottom, bottom).padding(.leading, safe.leading + 10)
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        controls(placement)
          .frame(width: mapSize.width)
          .frame(width: screen.width, alignment: .trailing)
      }
    }
    .frame(width: screen.width, height: screen.height)
    .sheet(item: $journey.picker) { side in
      CityTripPicker(journey: journey, side: side, submit: plan)
        .presentationDetents([.fraction(0.72), .large])
        .presentationDragIndicator(.visible)
        .preferredColorScheme(night ? .dark : .light)
    }
    .onChange(of: viewport, initial: true) { _, size in
      state.camera.resize(size)
      frameSelection()
    }
    .task(id: book != nil && rail != nil ? hiddenAgencies : nil) {
      if book != nil, let rail { stations = rail.bookStations(hidden: hiddenAgencies) }
    }
    .onChange(of: openMap, initial: true) { _, _ in frameSelection() }
    .onChange(of: journey.step) { _, _ in
      if tracking, let trip = cityActivity { activities.update(trip.state) }
    }
    .onChange(of: journey.phase) { _, phase in
      if phase != .active { endTracking() }
    }
    .onChange(of: hiddenAgencies, initial: true) { _, hidden in
      journey.applyFilters(hidden)
      if let mode = state.modeFilter, hidden.hidesRailMode(mode) { state.modeFilter = nil }
      if let id = state.vehicleID, let vehicle = vehicles.first(where: { $0.key == id }), hidden.hides(vehicle) {
        state.vehicleID = nil
      }
    }
    .onChange(of: state.selected) { _, _ in
      journey.resetBoard()
      frameSelection()
    }
    .onChange(of: journey.displayedTrip?.legs.map(\.path)) { _, _ in frameSelection() }
    .onChange(of: phase, initial: true) { _, phase in journey.location.setActive(phase == .active) }
    .onChange(of: journey.location.message) { _, message in
      if message != nil && journey.location.recenter {
        journey.location.recenter = false
        journey.picker = .from
      }
    }
    .onDisappear { journey.location.setActive(false) }
    .task(id: lineRequest) { await loadLine() }
    .onChange(of: state.vehicleID) { old, _ in
      if old != nil { expandedRoute = false }
    }
    .task(id: journey.location.fix) { await locate() }
    .task(id: request) {
      guard request.refresh, focused else { return }
      while !Task.isCancelled {
        await journey.refresh(stop: state.selected, vehicles: vehicles, now: store.serverNow)
        try? await Task.sleep(for: .seconds(15))
      }
    }
    .task {
      do {
        let lines = store.staticData?.lines ?? (try? BundleData.staticData().lines) ?? []
        styles = Dictionary(lines.map { ($0.line, $0) }, uniquingKeysWith: { first, _ in first })
        bus = try BundleData.decode(CityBus.self, "sf/bus.json")
        rail = try BundleData.decode(CityRail.self, "sf/rail.json")
      } catch { missingMap = true }
    }
    .task(id: phase == .active ? ObjectIdentifier(store) : nil) {
      guard phase == .active else { return }
      vehicles = []
      revision += 1
      state.vehicleID = nil
      reconnecting = false
      guard fixture == nil, let source = store.source as? LiveSource else { return }
      while !Task.isCancelled {
        do {
          let snapshot = try await source.loadCityVehicles()
          guard !Task.isCancelled else { return }
          vehicles = snapshot.vehicles
          revision += 1
          if let id = state.vehicleID, !vehicles.contains(where: { $0.key == id }) { state.vehicleID = nil }
          reconnecting = false
        } catch {
          guard !Task.isCancelled else { return }
          reconnecting = true
        }
        try? await Task.sleep(for: .seconds(15))
      }
    }
  }

  private var tripBar: some View {
    CityTripBar(journey: journey, hiddenAgencies: hiddenAgencies, search: {
      journey.location.request(center: false)
      journey.picker = journey.location.message == nil ? .to : .from
    }, settings: { settings = true }, swap: plan) {
      if journey.phase == .preview { journey.phase = .choices }
      else { close() }
    }
  }

  private func controls(_ placement: CityCardPlacement) -> some View {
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
          if let here = journey.location.place { center(here) }
          else {
            journey.location.request(center: true)
            if journey.location.message != nil { journey.picker = .from }
          }
        }
      }
      HStack(alignment: .top) {
        zoomControls
        Spacer()
        if reconnecting { StatusPill(text: "Reconnecting…") }
      }
      .frame(height: state.vehicleID != nil && mapSize.height < 540 ? 44 : nil, alignment: .top)
      Spacer(minLength: 0)
      if activities.lastState?.cityStep != nil {
        Button("Stop Lock Screen tracking") { activities.end() }
          .buttonStyle(.glass).controlSize(.large)
      }
      if let rail {
        TimelineView(.periodic(from: .now, by: 15)) { _ in
          if let id = state.vehicleID,
             let vehicle = vehicles.first(where: { $0.key == id && !hiddenAgencies.hides($0) && $0.opacity(at: store.serverNow) > 0 }) {
            vehicleCard(vehicle)
              .onGeometryChange(for: CGSize.self) { $0.size } action: { vehicleCardSize = $0 }
              .offset(y: state.cardRaised ? placement.raised.minY - placement.bottom.minY : 0)
          } else if rail.routes.contains(where: { !hiddenAgencies.hidesRailMode($0.mode) }) {
            legend(rail, night: night)
          }
        }
      }
      CreditsLine { credits = true }
    }
    .padding(.leading, mapSafe.leading + 12).padding(.trailing, safe.trailing + 12)
    .padding(.top, top).padding(.bottom, bottom)
  }

  private func locate() async {
    let location = journey.location
    guard let fix = location.fix else { return }
    let place = try? await journey.planner.locate(fix)
    guard !Task.isCancelled, location.fix == fix else { return }
    location.place = place
    location.message = place == nil ? "You’re outside San Francisco. Choose a starting point in the city." : nil
    if location.recenter {
      if let place { center(place) } else { journey.picker = .from }
      location.recenter = false
    }
  }

  private func center(_ place: CityPlanner.Place) {
    state.clearSelection()
    state.camera.focus([place.point], in: openMap, maxScale: max(2, state.camera.scale))
  }

  private var tracking: Bool { activities.trackedTripId == journeyID }

  private var cityActivity: CityActivity? {
    guard let trip = journey.selected else { return nil }
    return CityActivity(id: journeyID, trip: trip, step: journey.step, estimatedAt: journey.estimatedAt,
                        clock: store.clock, styles: styles)
  }

  private func toggleTracking() {
    if tracking { endTracking(); return }
    guard let trip = cityActivity, trip.state.arriveAt > .now else {
      activities.problem = "The estimated arrival has passed. Choose a new trip to track."
      return
    }
    if activities.start(attributes: trip.attributes, state: trip.state) { journey.phase = .active }
  }

  private func endTracking() {
    if tracking { activities.end() }
  }

  private func plan(_ pair: CityJourney.Pair) {
    endTracking()
    journeyID = UUID().uuidString
    state.clearSelection()
    state.modeFilter = nil
    journey.plan(pair)
    revision += 1
  }

  /// Swap a station's sheet for the card of a vehicle on its board.
  private func show(_ vehicle: CitySnapshot.Vehicle) {
    state.selected = nil
    state.vehicleID = vehicle.key
    state.camera.focus([.init(x: vehicle.x, y: vehicle.y)], in: openMap, maxScale: state.camera.scale)
  }

  private func close() {
    endTracking()
    journey.plan(nil)
    state.clearSelection()
    state.camera.clearFocus()
  }

  private func frameSelection() {
    if let trip = journey.displayedTrip {
      let points = trip.legs.flatMap(\.path) + journey.visibleVehicles(vehicles).map { CityPlanner.Point(x: $0.x, y: $0.y) }
      state.camera.focus(points, in: openMap, maxScale: 12)
    } else if let stop = state.selected {
      state.camera.focus([.init(x: stop.x, y: stop.y)], in: openMap, maxScale: max(2, state.camera.scale))
    } else {
      state.camera.clearFocus()
    }
  }

  private var zoomControls: some View {
    VStack(spacing: 0) {
      control("plus", "Zoom in") { state.camera.zoom(1.65) }
        .disabled(state.camera.scale >= CityCamera.maximum)
      control("minus", "Zoom out") { state.camera.zoom(1 / 1.65) }
        .disabled(state.camera.scale <= state.camera.fitScale)
      control("arrow.up.left.and.arrow.down.right", "Fit San Francisco") {
        state.camera.fit()
        state.selected = nil  // Dismiss stop details but keep following the selected vehicle.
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

  private func vehicleCard(_ vehicle: CitySnapshot.Vehicle) -> some View {
    let details = lineDetails
    let stops = details?.stops ?? []
    let followers = details?.following(in: vehicles, now: store.serverNow) ?? []
    let width = mapSize.width - mapSafe.leading - mapSafe.trailing
    return VStack(spacing: 0) {
      vehicleHeading(vehicle)
      if let details {
        let available = !stops.isEmpty || !followers.isEmpty
        let count = stops.count == 1 ? "1 stop" : "\(stops.count) stops"
        Divider()
        Button {
          expandedRoute = true
        } label: {
          HStack {
            Text(stops.isEmpty ? "Stop list unavailable" : count)
            Text("·")
            Text(details.direction < 0 ? "Direction unknown" : "\(followers.count) following")
            Spacer()
            if available { Image(systemName: "chevron.up") }
          }
          .font(.subheadline.bold())
          .foregroundStyle(available ? Theme.blue : Theme.subtle)
          .frame(minHeight: 44).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!available)
        .accessibilityHint(available ? "Show line details" : "")
        .accessibilityIdentifier("city-line-details")
        .padding(.horizontal, 18)
      }
    }
    .frame(maxWidth: min(420, max(240, width - (mapSize.height < 540 ? 128 : 24))))
    .chromeGlass(.rect(cornerRadius: 26))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("vehicle-card")
    .sheet(isPresented: $expandedRoute) {
      if let details {
        CityLineSheet(vehicle: vehicle, styles: styles, stops: stops, followers: followers,
                      directed: details.direction >= 0) { point, id in
          expandedRoute = false
          if let id { state.vehicleID = id }
          state.camera.focus([point], in: openMap, maxScale: max(4, state.camera.scale))
        }
        .presentationDetents([.fraction(0.4), .large])
        .presentationBackgroundInteraction(.enabled(upThrough: .fraction(0.4)))
        .presentationDragIndicator(.visible)
        .preferredColorScheme(night ? .dark : .light)
      } else {
        ContentUnavailableView("Line details unavailable", systemImage: "tram")
      }
    }
  }

  private func vehicleHeading(_ vehicle: CitySnapshot.Vehicle) -> some View {
    let bart = BadgeShape.bartLabels[vehicle.line] != nil
    let age = max(0, Int(store.serverNow - vehicle.time))
    let busName = bus.routes.first { $0.line == vehicle.line }?.name
    let name = styles[vehicle.line]?.name ?? busName ?? vehicle.line
    let direction = vehicle.destination.map { $0.lowercased().hasSuffix("bound") ? $0 : "To " + $0 } ?? vehicle.heading
    let style = CityBadge(line: vehicle.line, styles: styles, service: vehicle.caltrainService)
    let label = style.regional?.name ?? vehicle.caltrainService?.name ?? (bart ? "BART · " + name : name)
    return HStack(spacing: 12) {
      if let regional = style.regional {
        HStack(spacing: 4) {
          Image(regional.icon).resizable().frame(width: 22, height: 22)
          Text(style.text).font(.system(size: 16, weight: .heavy, design: .rounded))
        }
        .fixedSize()
        .foregroundStyle(.white)
        .padding(.leading, 5).padding(.trailing, 8).padding(.vertical, 5)
        .background(Color(hex: style.color), in: RoundedRectangle(cornerRadius: 9))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Route \(style.text)")
      } else {
        BadgeChip(text: style.text, color: style.color, textColor: style.textColor, size: 18)
          .accessibilityLabel(styles[vehicle.line]?.name ?? vehicle.line)
      }
      VStack(alignment: .leading, spacing: 4) {
        Text(label).font(.headline).lineLimit(2).foregroundStyle(Theme.ink)
        Text(direction).font(.subheadline).lineLimit(2).foregroundStyle(Theme.ink)
        HStack(spacing: 6) {
          ToneDot(tone: age >= Int(liveSeconds) ? .faded : bart ? .estimated : .live)
          Text(bart ? "Estimated" : "Reported")
          Text(age < 60 ? "just now" : "\(age / 60) min ago")
        }
        .font(.caption)
        .foregroundStyle(Theme.subtle)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      Button { state.clearSelection() } label: {
        Image(systemName: "xmark.circle.fill").font(.title2).foregroundStyle(Theme.subtle)
          .frame(width: 44, height: 44)
      }
      .accessibilityLabel("Close vehicle")
    }
    .padding(.leading, 18)
    .padding(.trailing, 8)
    .padding(.vertical, 12)
  }
}
