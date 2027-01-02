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
  let share: RideShare
  let book: BookLayout?
  let layout: ChromeLayout
  let recents: [SearchPlace]
  /// The new home's account and offer.
  let desk: PhoneDesk
  let clearRecents: () -> Void
  let billing: Bool
  /// To a recent place from where the rider is.
  let go: (SearchPlace) -> Void
  let menu: () -> Void
  let account: () -> Void
  let credits: () -> Void
  /// Turns the services at a stop back on.
  let showServices: (CityRail.Stop, CityRail) -> Void
  /// Someone without a subscription has the free map: lines and positions, no times. See PhoneFree.swift.
  let guest: Bool
  /// The server has no free map.
  let closed: () -> Void
  let widgets: WidgetDesk
  @Binding var choosingWidget: Bool
  @State private var stations: [CityRail.Station] = []
  /// The first sheet keeps the height the rider gave it; every other one starts at its own.
  @State private var homeSnap = Snap.half
  @State private var openSnap = Snap.half
  /// The height the sheet has settled at; 0 beside the map.
  @State private var sheetHeight = 0.0

  @Environment(\.scenePhase) private var phase
  @Environment(\.openURL) private var openURL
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
    /// The same for the others on the line.
    let beside: [String: [CityPlanner.NextStop]]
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
    // A card that has just opened doesn't wait for the others' times.
    if cardLine == nil { line = CardLine(key: key, details: details, next: next ?? [], beside: [:]) }
    var beside: [String: [CityPlanner.NextStop]] = [:]
    // The free map lists none of their times.
    for id in guest ? [] : (details?.ahead ?? []) + (details?.ids ?? []) {
      guard !Task.isCancelled else { return }
      guard let other = vehicles.first(where: { $0.key == id }) else { continue }
      beside[id] = try? await journey.planner.nextStops(of: other, bus: bus, now: now)
    }
    guard !Task.isCancelled, lineRequest == key else { return }
    line = CardLine(key: key, details: details, next: next ?? [], beside: beside)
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
  /// A commute that was pressed, while its ends are looked up. Not for a subscription that has ended meanwhile.
  @State private var commuteTask: Task<Void, Never>?
  @State private var notesHeight = 0.0
  /// The phone's new home, unless the map menu asks for the one before it. See PhoneHome.swift.
  @AppStorage(AppConfig.oldHomeKey) private var oldHome = false
  private var newHome: Bool { guest || AppConfig.phoneHome(old: oldHome) }
  @State private var flow = PhoneFlow()
  @State private var phoneHeight = 0.0
  @State private var phoneExpanded = false
  /// The home's sheet is pulled down, and stays so until the rider pulls it up. What opens over it has its own, which ends with it.
  @State private var homeLow = false
  @State private var openLow = false
  /// The height of a sheet that is.
  @State private var phoneStrip = 0.0
  @State private var phoneRoutes: [PhoneMap.Route] = []
  /// The map as the rider had it before a card or a trip took it.
  @State private var phoneCamera: CityCamera?
  @State private var news = PhoneNews()
  @State private var places: ServicePlaces?
  /// A screen about service, over the home or the open stop.
  @State private var over: PhoneOverKind?
  @State private var searching = false
  @State private var pairing = false
  /// The sheets of a trip under way.
  @State private var tripPage = PhoneTripPage.ride
  @State private var tripHeight = 0.0
  /// The height of the sheets of a trip that is being planned.
  @State private var planHeight = 0.0
  /// The agencies' notices are in the place of its sheet.
  @State private var planNotices = false
  @State private var tripRoutes: (routes: [PhoneMap.Route], journey: PhoneMap.Journey)?
  /// The rider has been asked about updates for this trip, and said no.
  @State private var refused = false
  @State private var asked: PhoneTripAlert?
  /// A trip from before the app was closed has been looked for, so its ride is known.
  @State private var restored = false
  /// Asks for the reports again at once.
  @State private var retries = 0
  /// What opens once the search has gone.
  private enum AfterSearch { case plan, commutes, go(SearchPlace) }
  @State private var afterSearch: AfterSearch?
  @State private var commutesPage: PhoneCommutesPage?
  /// What the saved commutes asked for, which waits until their sheet has gone.
  @State private var afterCommutes: (() -> Void)?
  @State private var finder = PhoneFinder([])
  /// Every stop on the map by its name, as looking one up in the rail data works all of them out again.
  @State private var platforms: [String: [CityRail.Stop]] = [:]
  @AccessibilityFocusState private var onAccount: Bool
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @Environment(\.accessibilitySwitchControlEnabled) private var switchControl
  @State private var leftAt: Date?
  /// The free map's page, the lines at the stops it lists, and the vehicles coming to the open one.
  @State private var free = FreeFlow()
  @State private var freeCalls: [String: [CityPlanner.Calling]] = [:]
  @State private var freeComing: [String: [String]] = [:]
  @State private var freeQuery = ""
  /// Kept, as they are looked for among every stop in the city. See `findFreeStops`.
  @State private var freeStops: [CityRail.Stop] = []
  @State private var freeReady = false
  /// A starting point chosen on the map.
  @State private var freeHere: CityPlanner.Point?
  @State private var freeFar = false
  /// They asked to be found, and haven't been yet.
  @State private var freeAsked = false
  /// The map before it followed a vehicle.
  @State private var freeCamera: CityCamera?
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
    if location.message != nil {
      return .note("You’re outside San Francisco. " + "Move the map to look around.")
    }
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
    let departures: Bool
  }

  /// An iPad lists the other stops beside the open one.
  private var nearbyOn: Bool {
    phase == .active && fixture == nil && !guest && (!focused || (phone && phoneLayout.form != .phone && kind == .station))
  }

  private var focused: Bool { journey.shownPair != nil || state.selected != nil }
  private var kind: SheetKind {
    // The free map's own sheet has everything.
    if guest { return .home }
    if journey.shownPair != nil { return journey.phase == .active ? .trip : .options }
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
    if onPhone { return phoneControls }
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
    if onPhone { return phoneLayout.open(over: phoneSheetHeight) }
    if kind == .home { return listMap }
    return open(over: min(sheetHeight, screen.height * kind.middle))
  }
  /// The same with the phone's sheet up, also while it is pulled down: what is put there stays in sight when it comes back.
  private var tallMap: CGRect { onPhone ? phoneLayout.open(over: tallSheetHeight) : openMap }
  /// The map beside the list of departures. Its middle is the place that the list is about, at every height of the sheet.
  private var listMap: CGRect { open(over: screen.height * SheetKind.home.middle) }
  private var listMiddle: CGPoint {
    let map = phone ? homeMap : listMap
    return CGPoint(x: map.midX, y: map.midY)
  }
  /// The same beside the phone's home, for its sheet as it opens.
  private var homeMap: CGRect { phoneLayout.uncovered(over: phoneLayout.home) }
  /// What the map has in the middle beside the list.
  private var aimed: CityPlanner.Point { state.camera.raised.world(listMiddle) }
  /// Nothing is open but the map and its list.
  private var browsing: Bool { phase == .active && !guest && fixture == nil && rail != nil && !focused && !planShown && state.vehicleID == nil }
  /// The list has no place to be about: neither the rider's nor one they moved the map to.
  private var placeless: Bool { journey.look.place == nil && journey.location.place == nil }
  private struct MapRoom: Equatable {
    let open: CGRect
    let cover: CityCover?
  }
  private struct Request: Equatable {
    var stop: CityRail.Stop?
    var trip: String
    var revision: Int
    var riding: String?
    var hidden: HiddenAgencies
    var refresh: Bool
    var aside: Bool
  }
  private var request: Request {
    Request(stop: state.selected, trip: journey.id, revision: revision, riding: journey.riding, hidden: journey.hiddenAgencies,
            refresh: phase == .active, aside: journey.aside)
  }

  var body: some View {
    screenContent
      .onChange(of: nearbyListed) { _, listed in
        guard !phone, listed, !nearbyFramed else { return }
        nearbyFramed = true
        guard journey.look.place == nil, let here = journey.location.place else { return }
        state.camera.focus([here.point], in: listMap, maxScale: max(CityCamera.nearby, state.camera.scale))
        journey.mapMoved(to: aimed)
      }
      .onChange(of: focused || state.vehicleID != nil) { _, open in
        guard !phone, !open else { return }
        if let scale = returnScale, !placeless, let place = journey.look.settled {
          state.camera.focus([place], in: listMap, maxScale: scale)
          journey.mapMoved(to: aimed)
        } else if placeless {
          // A board or a card that moved the map doesn't open the list by itself.
          journey.mapMoved(to: aimed)
        }
        returnScale = nil
      }
      .onChange(of: journey.shownPair != nil) { _, planned in
        if planned { returnScale = returnScale ?? state.camera.scale }
      }
      // Once the map rests somewhere else, the list is about that place.
      .task(id: browsing && (!phone || flow.isHome) ? state.camera : nil) {
        guard browsing, state.camera.size != .zero, (try? await Task.sleep(for: .milliseconds(200))) != nil else { return }
        // The whole city has nobody in its middle, so the list is the rider's again. Without a location it is about the
        // middle all the same, as an iPad on its side can open with all of the city in view.
        if phone, state.camera == state.homeOpened || (state.camera.raised.isWhole && journey.location.place != nil) { return journey.lookAtRider(middle: aimed) }
        guard phone || state.camera != held else { return }
        await journey.mapRested(at: aimed, scale: state.camera.raised.scale)
        // The map is where the rider put it, also once their location is in.
        if journey.look.place != nil { nearbyFramed = true }
      }
      .modifier(phoneChanges)
      .modifier(freeChanges)
      // Once for each time the app is opened, unless the rider has moved the map meanwhile.
      .onChange(of: journey.location.current != nil, initial: true) { _, found in
        guard phone, found, !nearbyFramed else { return }
        nearbyFramed = true
        if homeUntouched { openHome() }
      }
      // Someone signed out.
      .onChange(of: state.homeOpened == nil) { _, cleared in
        if phone, cleared { openHome() }
      }
      .onChange(of: newHome) { _, _ in changeHome() }
      .onChange(of: routesKey) { _, key in
        guard let rail else { return }
        let rows = zip(key.keys, key.modes).map { PhoneRow(key: $0, mode: $1, times: []) }
        phoneRoutes = TinyTransit.phoneRoutes(rows, rail: rail, bus: bus) { CityBadge(line: $0, styles: styles).color }
      }
      .task(id: phone && phase == .active) {
        if phone, phase == .active, let source = store.source as? LiveSource { await news.followService(source) }
      }
      .task(id: phone && phase == .active ? need : .none) {
        if phone, phase == .active, let source = store.source as? LiveSource { await news.follow(need, source) { store.serverNow } }
      }
      .onChange(of: flow.screen) { _, _ in over = nil }
      .onChange(of: flow.stop) { _, _ in over = nil }
      .onChange(of: free.page.id) { _, _ in over = nil }
      // Also for the widget's stops, which either home's menu chooses.
      .task(id: rail != nil) {
        guard let rail else { return }
        // Each can be found by what its badge, its timetable and its page call it.
        var names: [String: [String]] = styles.mapValues { [$0.name] }
        for route in bus.routes { names[route.line, default: []].append(route.name) }
        for (line, name) in FreeMap.names { names[line, default: []].append(name) }
        let all = ServicePlaces(rail: rail, bus: bus)
        places = all
        journey.said = { [news] ride, now in all.said(news.service, ride, now: now) }
        journey.due = { all.due($0, on: $1) }
        let stops = rail.aligningStops().stops + corners
        platforms = Dictionary(grouping: stops, by: \.name)
        finder = await Task.detached(priority: .utility) { PhoneFinder(stops, lineNames: names) }.value
        findFreeStops()
      }
      .modifier(widgetChanges)
      .sheet(isPresented: $searching, onDismiss: searchDone) { phoneSearch }
      .sheet(item: commutesSheet, onDismiss: commutesDone) { phoneCommutes($0) }
      .sheet(isPresented: $pairing) { pairDisplay }
      .modifier(PhoneTripChanges(
        on: phone && !guest, ready: rail != nil, trip: routedTrip, height: tripShown ? tripHeight : plannedTrip != nil ? planHeight : 0, page: $tripPage, alert: $asked, journey: journey,
        restore: {
          journey.restore(now: store.serverNow)
          restored = true
        }, draw: drawTrip, fit: { if tripShown || plannedTrip != nil { fitMap(to: mapRoom) } }, answer: answer, ended: { refused = false }))
      // The home from before takes up no trip after the app was closed, and a link of one is still to end.
      .onChange(of: !newHome && rail != nil, initial: true) { _, old in
        guard old else { return }
        journey.forgetKept()
        restored = true
      }
      .modifier(PhoneShareChanges(share: share, awake: restored && phase == .active, asks: phone && !guest, known: restored, ride: sharedID, page: $tripPage) { store.serverNow })
      .modifier(PhonePlanChanges(
        shown: planShown, planned: plannedTrip != nil, request: planRequest, here: journey.location.place, problem: locationProblem,
        located: { journey.planning.located($0, problem: $1, now: store.serverNow) }, refresh: refreshPlan, open: openPlanMap, fit: frameSelection, left: planLeft))
  }

  private var sheets: some View {
    ZStack(alignment: .topLeading) {
      if phone, guest {
        freeSheets.modifier(Shown(shown: !pagesOver))
      } else if phone {
        phoneSheets.modifier(Shown(shown: phoneShown && !pagesOver))
      }
      if tripShown {
        tripSheet.modifier(Shown(shown: !pagesOver))
      } else if planShown {
        planSheet.modifier(Shown(shown: !pagesOver && !planNotices))
        if planNotices, let planFacts { PlanNotices(over: planFacts, covered: pagesOver, layout: phoneLayout, safe: safe, credits: credits).modifier(Shown(shown: !pagesOver)) }
      } else if !phoneShown {
        sheet.modifier(Shown(shown: !commutesOver))
      }
    }
    .environment(\.phoneLow, low)
  }

  // Apart from what follows the map: the compiler gives up on one expression for all of it.
  private var screenContent: some View {
    ZStack(alignment: .topLeading) {
      map
      // With the whole city in view, its place can be elsewhere.
      if looking, !guest, kind == .home, phone ? phoneShown && flow.isHome && journey.look.isSettled(at: aimed) : state.camera != held || journey.look.isSettled(at: aimed) {
        // At the list's middle, but on a map that came closer as the sheet went down.
        let at = state.camera.screen(aimed.x, aimed.y)
        AimMark().position(x: mapStart + at.x, y: at.y)
      }
      if guest, free.page == .manual { AimMark().position(x: mapStart + tallMap.midX, y: tallMap.midY) }
      if book != nil { Theme.surface.frame(width: mapStart, height: screen.height) }
      overMap
      // Often enough for the age of a vehicle's last report.
      TimelineView(.periodic(from: .now, by: 5)) { _ in sheets }
        .onChange(of: opened) { _, _ in openLow = false }
      if commutesOver, let commutesPage { phoneCommutes(commutesPage).id(commutesPage.id).modifier(commutesLeave) }
      if phone { phoneAccount }
    }
    .frame(width: screen.width, height: screen.height)
    .onChange(of: mapSize, initial: true) { _, size in
      if phone {
        coverPhone { state.camera.resize(size) }
        // Back from the other map, this one is where the rider left it.
        if phoneCamera == nil, kind == .home, phoneShown, flow.isHome { phoneCamera = state.camera }
        frameSelection()
        return
      }
      state.camera.resize(size)
      let turned = state.camera.cover != nil
      if turned { state.camera.cover(nil) }
      state.camera.open(in: listMap)
      if turned, browsing { frameRider() }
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
    .onChange(of: mapRoom, initial: true) { old, room in fitMap(to: room, from: old) }
    .task(id: NearbyRequest(place: journey.location.place, current: journey.location.current, looking: journey.look.place, revision: revision, hidden: journey.hiddenAgencies,
                            on: nearbyOn, departures: phone)) {
      guard nearbyOn else { return }
      while !Task.isCancelled {
        await journey.refreshNearby(vehicles: listed, now: store.serverNow, departures: phone)
        await refreshCommutes()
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
      (searching, over, afterSearch) = (false, nil, nil)
      if phone, !guest { journey.restore(now: store.serverNow) }
      let stop = rail.stop(for: place, corners: corners)
      if phone, journey.phase == .active {
        // The widget leaves a trip where it is, also one that was still to come back. The search opens the stop beside it.
        if state.requestedWidget != nil { state.requestedWidget = nil } else if let stop { open(found: stop) }
        return
      }
      close()
      state.modeFilter = nil
      state.selected = stop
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
          if phone { openHome() }
        }
      }
      if phase != .active { awaitFeed() }
    }
    .onChange(of: journey.location.message) { _, message in
      if message != nil && journey.location.recenter {
        journey.location.recenter = false
        // The phone's home says so itself.
        if !phoneShown, !tripShown, !planShown { journey.picker = .from }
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
      guard request.refresh, focused || journey.aside else { return }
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
        try? await journey.planner.setBuses(bus, drawn: true)
        if newHome { await journey.useTimetable() }
        self.rail = rail
      } catch { missingMap = true }
    }
    .task(id: phase == .active ? FeedID(store: ObjectIdentifier(store), guest: guest, retries: retries) : nil) {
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
          let snapshot = guest ? try await source.loadPublicVehicles() : try await source.loadCityVehicles()
          guard !Task.isCancelled else { return }
          if guest, let at = snapshot.generatedAt { store.heard(at) }
          vehicles = snapshot.vehicles
          upcoming = snapshot.upcoming
          journey.feedArrived(stale: snapshot.stale, at: store.serverNow)
          if newHome { try? await journey.planner.setCancelled(snapshot.cancelled) }
          revision += 1
          if !guest, let id = state.vehicleID, !vehicles.contains(where: { $0.key == id }) { state.closeCard() }
          reconnecting = false
        } catch {
          guard !Task.isCancelled else { return }
          if guest, error is SubscriptionNeeded || [402, 404].contains((error as? HTTPError)?.status) { return closed() }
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
                    vehicles: mapVehicles,
                    hiddenAgencies: hiddenAgencies, followers: lineDetails,
                    now: store.serverNow, tileHost: CityTiles.host(fixture: fixture),
                    location: rider, trip: guest || tripShown ? nil : journey.displayedTrip,
                    openMap: openMap, uncovered: uncovered, controls: controls, stationBrowsing: journey.shownPair == nil,
                    phone: phoneMap)
          .id(fixture)
          .frame(width: mapSize.width, height: mapSize.height)
          .clipped()
          .frame(width: screen.width, alignment: .trailing)
          .allowsHitTesting(journey.shownPair == nil || journey.selected != nil)
      }
    } else {
      Theme.navy
      if !missingMap { ProgressView().tint(.white).position(x: mapStart + listMiddle.x, y: listMiddle.y) }
    }
  }

  // MARK: - Over the map

  private var note: String? {
    if fixture != nil { return "Recorded data" }
    // The phone's sheets say how old their times are. At home, a feed that is behind is said too, as others can be fine.
    if onPhone { return phoneShown && flow.isHome && !reconnecting ? hiddenAgencies.behindNote(journey.stale) : nil }
    return reconnecting ? "Reconnecting…" : hiddenAgencies.behindNote(journey.stale)
  }

  @ViewBuilder private var overMap: some View {
    let right = screen.width - safe.trailing - MapControls.margin
    if onPhone {
      PhoneSearchBar(edge: phoneLayout.edge, billing: billing, search: { if guest { openFree(.search, from: "map") } else { searching = true } },
                     account: desk.openAccount, onAccount: $onAccount)
        .frame(width: phoneLayout.searchWidth).offset(x: mapStart, y: phoneLayout.top)
      PhoneControls(size: phoneLayout.control, hidden: hiddenAgencies, menu: menu, locate: locatePhone, zoom: phoneZooms ? zoomButtons : nil, whole: phoneLayout.hasRoomForWhole)
        .offset(x: mapStart + phoneControls.minX, y: phoneControls.minY)
      if let corner = phoneLayout.zoom { PhoneZoom(size: corner.width, zoom: zoomButtons).offset(x: mapStart + corner.minX, y: corner.minY) }
    } else if kind.showsControls {
      MapControls(hidden: hiddenAgencies, menu: menu, locate: backToRider,
                  located: journey.location.place != nil && journey.look.place == nil && kind == .home, zoom: zoomButtons, fit: controlsFit)
        .frame(width: MapControls.size)
        .offset(x: right - MapControls.size, y: top)
    }
    VStack(spacing: 8) {
      if let note { StatusPill(text: note) }
      if activities.lastState?.city != nil, !focused, !journey.aside {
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
    .offset(x: layout.mapLeft, y: onPhone ? phoneLayout.top + PhoneLayout.search + 10 : top)
    if phoneLow {
      CreditPlace(frame: sheetFrame, sheet: phoneSheetHeight, low: true, all: credits)
    } else if !onPhone {
      CreditPlace(frame: sheetFrame, sheet: sheetHeight, short: kind.showsControls && !layout.docked && controlsFit.shortCredit(room: room), all: credits)
    }
  }

  private var zoomButtons: MapControls.Zoom {
    MapControls.Zoom(
      canZoomIn: state.camera.scale < CityCamera.maximum, canZoomOut: state.camera.scale > state.camera.least,
      zoomIn: { zoom(1.65) }, zoomOut: { zoom(1 / 1.65) }, fit: fitCity)
  }

  private func fitCity() {
    if phone {
      state.camera.fit()
      state.following = false
      return
    }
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
    if phone {
      makeWayForPlan()
      return journey.planning.begin(here: journey.location.place)
    }
    journey.picker = journey.location.message == nil ? .to : .from
  }

  private func makeWayForPlan() {
    // A trip under way goes on behind it.
    if journey.phase == .active { journey.aside = true }
    tripPage = .ride
    state.clearSelection()
    // What is open over a trip being planned goes, or it would hide the next one.
    (over, planNotices) = (nil, false)
    desk.close(forMap: true)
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
      if part != .footer { CityOptionsSheet(journey: journey, lines: lines, now: store.serverNow, part: part, close: close, start: { start() }, save: commuteSaver) }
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
      if let place = location.place { center(place) } else if !tripShown, !planShown { journey.picker = .from }
      location.recenter = false
    }
  }

  private func center(_ place: CityPlanner.Place) {
    if phone { return tripShown ? frameSelection() : focusRider() }
    state.clearSelection()
    // The list comes back with the map.
    state.camera.focus([place.point], in: listMap, maxScale: max(2, state.camera.scale))
    journey.lookAtRider(middle: aimed)
  }

  private var tracking: Bool { activities.trackedTripId == journey.id }

  private var cityActivity: CityActivity? {
    guard let trip = journey.selected else { return nil }
    return CityActivity(id: journey.id, trip: trip, progress: journey.progress, now: store.serverNow, clock: store.clock, styles: styles,
                        phone: phone, unconfirmed: phone && journey.change(.connection, now: store.serverNow) != nil, warning: phone ? journey.warning : nil)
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
    // The Worker isn't told what is called off, and would count down to it again.
    updates.follow(!updates.enabled || (phone && journey.warning != nil) ? nil : UpdatedTrip(trip: trip, progress: journey.progress, clock: store.clock, styles: styles))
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
    // The phone's map has the whole trip on it from the start.
    if phone, active { return Framing(id: journey.aside ? "" : journey.id, step: nil, paths: [], train: nil) }
    return Framing(id: journey.id, step: active ? journey.step : nil, paths: active ? [] : journey.selected?.legs.map(\.path) ?? [],
                   train: active ? journey.displayedTrip?.rides.first?.vehicleId : nil)
  }

  private func toggleTracking() {
    if tracking { endTracking() } else { track() }
  }

  /// A card that is there already makes way for the new one.
  @discardableResult
  private func track() -> Bool {
    guard let trip = cityActivity, trip.state.arriveAt > .now, !journey.isOver(at: store.serverNow) else {
      activities.problem = "The estimated arrival has passed. Choose a new trip to track."
      return false
    }
    guard activities.start(attributes: trip.attributes, state: trip.state) else { return false }
    journey.phase = .active
    sendTrip()
    return true
  }

  private func endTracking() {
    if tracking { activities.end() }
  }

  private func plan(_ pair: CityJourney.Pair, riding vehicle: String? = nil) {
    state.clearSelection()
    state.modeFilter = nil
    journey.ask(pair, riding: vehicle)
  }

  /// Swap a station's sheet for the card of a vehicle on its board.
  private func show(_ vehicle: CitySnapshot.Vehicle) {
    let board = state.selected.map { CityMapState.Board(stop: $0, direction: journey.directionName) }
    state.openCard(vehicle.key, from: board)
  }

  /// A trip that goes on behind the map isn't what is closed.
  private func close() {
    journey.close()
    state.clearSelection()
  }

  private var mapRoom: MapRoom { MapRoom(open: openMap, cover: phone ? phoneCover : nil) }

  private func fitMap(to room: MapRoom, from old: MapRoom? = nil) {
    let moved = framed.map { state.camera != $0 } ?? false
    if room.cover != nil { coverPhone() }
    // A rider who moved the map keeps their view of it when the sheet changes height.
    if guest { return keepFreeOpen() }
    if phoneShown, !flow.isHome { return keepStopOpen() }
    // Pulled down or up, a trip's sheet leaves its map alone.
    if tripShown || plannedTrip != nil, let was = old?.cover, let now = room.cover, was != now, was.isSame(as: now) {
      if !moved { framed = state.camera }
      return
    }
    if focused || plannedTrip != nil, moved { state.camera.keepOpen(room.open) } else { frameSelection() }
  }

  private func frameSelection() {
    if let trip = tripShown ? journey.selected : plannedTrip {
      state.camera.focus(trip.legs.flatMap(\.path), in: tallMap, maxScale: 12)
      framed = state.camera
    } else if let trip = journey.displayedTrip {
      let points = trip.legs.flatMap(\.path) + trip.approach + journey.visibleVehicles(vehicles).map { CityPlanner.Point(x: $0.x, y: $0.y) }
      state.camera.focus(points, in: openMap, maxScale: 12)
      framed = state.camera
    } else if phone {
      // The phone's map stays where the rider has it, unless the stop would be out of sight.
      if state.selected != nil { keepStopOpen() }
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
    let up = state.camera.raised
    if phone, atPhoneHome, up.scale != state.camera.scale || up.centre != state.camera.centre {
      // The place that the list is about comes to its middle again.
      return state.camera.focus([aimed], in: homeMap, maxScale: state.camera.scale * factor)
    }
    if phone { return state.camera.zoom(factor, at: (guest ? free.isHome : phoneShown && flow.isHome) ? listMiddle : CGPoint(x: tallMap.midX, y: tallMap.midY)) }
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

  // MARK: - The phone's new home

  private var phone: Bool {
    newHome && fixture == nil && (guest || PhoneLayout.fits(screen)) && (book == nil || book == BookLayout(page: phoneLayout.page))
  }
  /// A vehicle's card and a trip have the sheets that they have everywhere.
  private var phoneShown: Bool { phone && !tripShown && !planShown && (kind == .home || kind == .station) }
  /// A trip under way, or the word that it is over.
  private var tripShown: Bool { phone && !guest && (kind == .trip || (kind == .home && tripPage == .finished)) }
  /// A trip that is being planned. What the rider opens from the search or the map meanwhile comes before it.
  private var planShown: Bool { phone && !guest && !tripShown && kind == .home && flow.isHome && journey.planning.page != nil }
  private var plannedTrip: CityPlanner.Trip? { planShown ? journey.planning.shown : nil }
  private var onPhone: Bool { phoneShown || tripShown || planShown }
  private var phoneSheetHeight: Double { phoneLow ? max(phoneStrip, 80) : tallSheetHeight }
  private var tallSheetHeight: Double { tripShown ? tripHeight : planShown ? planHeight : phoneHeight }
  private var atPhoneHome: Bool { !tripShown && !planShown && (guest ? free.isHome : flow.isHome) }
  private var phoneLow: Bool { onPhone && over == nil && phoneLayout.form != .side && (atPhoneHome ? homeLow : openLow) }
  private var low: PhoneLow {
    PhoneLow(on: Binding { phoneLow } set: { if atPhoneHome { homeLow = $0 } else { openLow = $0 } }, strip: $phoneStrip, under: safe.bottom)
  }
  /// What starts at its usual height.
  private var opened: [String] { ["\(flow.screen)", "\(flow.stop?.name ?? "")", free.page.id, "\(kind)", "\(tripShown) \(tripPage)", "\(journey.planning.page.map { "\($0)" } ?? "")"] }
  private var phoneLayout: PhoneLayout { PhoneLayout(screen: screen, safeTop: safe.top) }
  /// A trip's map has its own, as its sheet has another height than the home's.
  private var phoneCover: CityCover {
    let map = tripShown || planShown ? phoneLayout.tripMap(over: tallSheetHeight) : phoneLayout.map
    return phoneLow ? phoneLayout.lowered(map, over: phoneSheetHeight, fills: !tripShown && !planShown && !(guest && free.page == .manual)) : map
  }
  private var homeCover: CityCover { homeLow && phoneLayout.form != .side ? phoneLayout.lowered(phoneLayout.map, over: max(phoneStrip, 80), fills: true) : phoneLayout.map }
  /// Under the other buttons. Beside a page it has a corner of its own.
  private var phoneZooms: Bool { phoneLayout.zoom == nil && (showsZoom || voiceOver || switchControl) }
  private var phoneControls: CGRect {
    let box = phoneLayout.controls
    return phoneZooms ? CGRect(x: box.minX, y: box.minY, width: box.width, height: box.height * (phoneLayout.hasRoomForWhole ? 2.5 : 2) + 8) : box
  }
  private var uncovered: CGRect {
    onPhone ? phoneLayout.uncovered(over: phoneSheetHeight) : open(over: sheetHeight, gap: 0)
  }

  private var fresh: PhoneFresh { PhoneFresh(listed, now: store.serverNow, answered: journey.reportedAt, stale: journey.stale) }
  private var homeStops: [PhoneStop] {
    phoneStops(journey.nearby ?? [], planned: journey.nearbyPlanned, live: journey.nearbyMore, leaves: journey.nearbyLeaves, walks: journey.nearbyWalks, fresh: fresh).filter { !$0.rows.isEmpty }
  }
  private var detailKey: PhoneRow.Key? {
    if case .detail(let key) = flow.screen { return key }
    return nil
  }
  /// The open stop's lines. Until its board is in, what home had for it.
  private var stopRows: [PhoneRow] {
    guard let stop = flow.stop else { return [] }
    if let board = journey.board { return TinyTransit.phoneRows(board.arrivals, planned: journey.boardPlanned, fresh: fresh) }
    return homeStops.first { platform($0) == stop }?.rows ?? []
  }

  // MARK: - A trip under way

  private struct FeedID: Equatable {
    let store: ObjectIdentifier
    let guest: Bool
    let retries: Int
  }

  private func begin(_ trip: CityPlanner.Trip, _ pair: CityJourney.Pair, for commute: Commute? = nil, asked: Bool = false) {
    journey.begin(trip, pair, for: commute, now: store.serverNow)
    start(after: asked)
  }

  /// `after` another question, which has to be gone before the next one shows.
  private func start(after question: Bool = false) {
    tripPage = .ride
    journey.phase = .active
    // A yes is for one trip, also where nobody is asked.
    refused = false
    UserDefaults.standard.removeObject(forKey: ActivityPush.key)
    guard phone else { return }
    // Guidance has begun, and goes on whatever they say.
    guard updatable else { return }
    guard question else { return asked = .updates }
    let id = journey.id
    Task {
      try? await Task.sleep(for: .milliseconds(600))
      if journey.id == id, journey.phase == .active, asked == nil { asked = .updates }
    }
  }

  /// Whether this trip can have updates while the phone is locked.
  private var updatable: Bool { ActivityPush.offered && journey.selected.map(UpdatedTrip.covers) == true }

  private var updates: PhoneTripSheet.Updates {
    if !updatable || (tracking && activities.updates?.declined == true) { return .local(shown: tracking) }
    // A trip by bus that now goes by train has a card, and no yes yet.
    return tracking && !refused && UserDefaults.standard.bool(forKey: ActivityPush.key) ? .on : .refused
  }

  private func answer(_ alert: PhoneTripAlert, _ yes: Bool) {
    switch alert {
    case .updates:
      UserDefaults.standard.set(yes, forKey: ActivityPush.key)
      // Also in place of a card that was put there without updates, as that one can't get any.
      refused = !yes || !track()
      if refused {
        UserDefaults.standard.set(false, forKey: ActivityPush.key)
        endTracking()
      }
    case .noUpdates:
      guard yes else { return }
      refused = true
      UserDefaults.standard.set(false, forKey: ActivityPush.key)
      endTracking()
    case .stop:
      if yes { close() }
    case .replace:
      if yes, let next = journey.replacing {
        state.clearSelection()
        state.modeFilter = nil
        if let trip = next.trip {
          endTracking()
          begin(trip, next.pair, for: next.commute, asked: true)
        } else { journey.plan(next.pair, riding: next.riding) }
      }
      journey.replacing = nil
    }
  }

  private var tripSheet: some View {
    let now = store.serverNow
    return PhoneTripSheet(
      page: tripPage, covered: pagesOver, journey: journey, lines: lines, fresh: fresh, lost: journey.isLost(fresh), now: now, updates: updates, layout: phoneLayout, safe: safe,
      settled: { tripHeight = $0 }, go: { tripPage = $0 },
      back: {
        switch tripPage {
        case .ride: journey.aside = true
        case .change(let of, true): tripPage = .change(of, next: false)
        case .change, .share: tripPage = .ride
        case .finished:
          tripPage = .ride
          returnHome(after: .trip)
        }
      },
      press: { does in
        guard journey.press(does, now: store.serverNow) else {
          tripPage = .finished
          return close()
        }
        if journey.off { endTracking() } else { updateActivity() }
      },
      accept: { of in
        journey.accept(of, now: store.serverNow)
        tripPage = .ride
        updateActivity()
      },
      changeUpdates: {
        switch updates {
        case .on: asked = .noUpdates
        case .refused: asked = .updates
        case .local: toggleTracking()
        }
      },
      stop: { asked = .stop }, reconnect: { retries += 1 }, credits: credits,
      share: share, shared: SharedRide(ownRide, stops: bus.routes.first { $0.line == ownRide?.line }?.stops ?? []) { id in listed.first { $0.key == id }?.direction })
  }

  /// The ride that the rider is on, waits for or walks to.
  private var ownRide: CityPlanner.Leg? {
    guard journey.phase == .active, !journey.off, let trip = journey.selected else { return nil }
    return PhoneTrip.ride(trip, journey.progress)
  }
  private var sharedID: String? { SharedRide.id(trip: journey.id, ownRide) }

  /// What the trip's map is drawn from, so that it isn't worked out again as it moves.
  private var routedTrip: PhoneTripRoute? {
    if let trip = plannedTrip {
      return PhoneTripRoute(id: "planned \(trip.sets)", vehicles: trip.legs.map(\.vehicleId), lines: trip.legs.flatMap { [$0.line, $0.from, $0.to] }, step: 0)
    }
    guard tripShown, let trip = journey.selected else { return nil }
    return PhoneTripRoute(id: journey.id, vehicles: trip.legs.map(\.vehicleId), lines: trip.legs.map(\.line), step: journey.step)
  }

  private func drawTrip() {
    if let trip = plannedTrip, let rail {
      var drawn = phoneJourney(trip, now: trip.rides.first, rail: rail) { lines.style($0) }
      // The rider's own dot is there otherwise.
      if let from = journey.planning.ask.from, !from.isLocation, let start = trip.legs.first?.path.first {
        drawn.journey.places.insert(.init(name: from.name, at: CGPoint(x: start.x, y: start.y), way: false), at: 0)
      }
      return tripRoutes = drawn
    }
    guard tripShown, let rail, let trip = journey.selected else { return tripRoutes = nil }
    tripRoutes = phoneJourney(trip, now: PhoneTrip.ride(trip, journey.progress), rail: rail) { lines.style($0) }
  }

  private var tripRow: PhoneHomeContent.Trip? {
    guard journey.aside, let pair = journey.pair else { return nil }
    return .init(title: "Return to your trip", sub: "\(pair.to.name) · \(journey.offWords ?? (journey.isLost(fresh) ? "Offline" : "In progress"))") {
      state.clearSelection()
      tripPage = .ride
      journey.aside = false
    }
  }

  private func platform(_ stop: PhoneStop) -> CityRail.Stop? {
    platforms[stop.stop.name]?.min { hypot($0.x - stop.stop.x, $0.y - stop.stop.y) < hypot($1.x - stop.stop.x, $1.y - stop.stop.y) }
  }

  private func way(_ key: PhoneRow.Key) -> PhoneWay? { flow.stop.flatMap { way(key, at: $0) } }

  private func way(_ key: PhoneRow.Key, at stop: CityRail.Stop) -> PhoneWay? {
    if let angle = bus.heading(key.line, direction: key.direction, at: stop) { return PhoneWay(angle: angle) }
    // A board has one angle each way, which is only right for one of its lines.
    guard let mode = rail?.routes.first(where: { $0.line == key.line })?.mode else { return nil }
    return rail?.heading(key.line, mode: mode, direction: key.direction, at: stop).map(PhoneWay.init(angle:))
  }

  private func phoneBadge(_ row: PhoneRow) -> CityBadge {
    CityBadge(line: row.key.line, styles: styles, service: row.times.first.flatMap { lines.service($0.line, id: $0.id) })
  }

  private var phoneHomeContent: PhoneHomeContent {
    let stops = homeStops, fresh = fresh
    let list: PhoneHomeContent.List = switch nearby {
    case .ask: .ask("See what’s leaving near you")
    case .wait(let text): .wait(text)
    case .note(let text): .note(text)
    case .list(_, _, let empty): stops.isEmpty ? .note(empty) : .stops(stops)
    }
    let rows = stops.flatMap(\.rows)
    return PhoneHomeContent(list: list, status: nearbyListed ? fresh.status(rows) : nil, service: summary(rows), trip: tripRow,
                            commute: journey.aside ? nil : commuteLine, place: looking ? journey.nearbyPlace?.name : nil,
                            stations: nearbyListed || journey.location.place != nil ? [] : stations, openStation: { open(found: $0.platform) })
  }

  private var service: PublicService? { news.service?.current(at: store.serverNow) }
  /// Where the agencies' answers are about: the open stop, or those in the home's list.
  private var servicePlaces: [CityRail.Stop] { flow.isHome ? homeStops.compactMap(platform) : flow.stop.map { [$0] } ?? [] }
  /// At a stop, a line that has nothing coming can have a notice too.
  private func serviceLines(_ rows: [PhoneRow]) -> Set<String> {
    let shown = Set(rows.map(\.key.line))
    guard let places else { return shown }
    if flow.isHome { return shown.union(servicePlaces.flatMap { places.changes(service, at: $0, now: store.serverNow) }.map(\.line)) }
    return detailKey == nil ? shown.union(servicePlaces.flatMap(places.lines)) : shown
  }
  private var shownRows: [PhoneRow] {
    if flow.isHome { return homeStops.flatMap(\.rows) }
    guard let key = detailKey else { return stopRows }
    return [stopRows.first { $0.key == key } ?? PhoneRow(gone: key, mode: places?.modes[key.line])]
  }
  private func summary(_ rows: [PhoneRow]) -> ServiceSummary {
    places?.summary(service, stops: servicePlaces, lines: serviceLines(rows), now: store.serverNow) ?? .unknown
  }

  private var need: PhoneNews.Need {
    // Not under a vehicle's card or a trip.
    guard phoneShown else { return .none }
    if case .spacing = over { return .spacing }
    guard let stop = flow.stop, places?.station(stop) != nil, detailKey.map({ TransitFeed(line: $0.line) == .bart }) ?? true else { return .none }
    return .trains
  }

  private func train(_ row: PhoneRow, at stop: CityRail.Stop, _ fresh: PhoneFresh) -> PhoneTrain? {
    guard let places, TransitFeed(line: row.key.line) == .bart else { return nil }
    return PhoneTrain(row, at: stop, answer: news.trains, got: news.trainsAt, failed: news.trainsFailed && journey.feed != .waiting,
                      fresh: fresh.isFresh(row.key.line) || journey.feed == .waiting, places: places,
                      now: store.serverNow)
  }
  private func trainPlatform(_ row: PhoneRow, at stop: CityRail.Stop) -> String? {
    guard TransitFeed(line: row.key.line) == .bart, store.serverNow - news.trainsAt < BartTrains.lasts else { return nil }
    return news.trains?.train(row.vehicle, at: places?.station(stop)).platform
  }

  private var phoneOver: PhoneOver? {
    guard let over, let places else { return nil }
    if guest {
      let stop = free.stop?.name
      let facts = serviceFacts(service, freeService, lines: freeLines, rows: freeShown, stop: stop, places: places, now: store.serverNow)
      return PhoneOver(facts: facts, backLabel: stop.map { "Back to \($0)" } ?? "Back") { self.over = nil }
    }
    let now = store.serverNow, stop = flow.stop
    let facts = switch over {
    case .service:
      serviceFacts(service, summary(shownRows), lines: serviceLines(shownRows), rows: shownRows, stop: stop?.name, places: places, now: now)
    case .spacing(let line):
      spacingFacts(news.spacing, failed: news.spacingFailed, line: line, word: vehicleWord(places.modes[line]), now: now) { id in
        vehicles.first { $0.key == id }?.destination
      }
    }
    return PhoneOver(facts: facts, backLabel: stop == nil ? "Back to nearby stops" : "Back to \(stop?.name ?? "")") { self.over = nil }
  }

  private var phoneStopContent: PhoneStopContent? {
    guard !flow.isHome, let stop = flow.stop, let rail else { return nil }
    let rows = stopRows, fresh = fresh, service = service, now = store.serverNow, modes = places?.modes ?? [:]
    let changes = places?.changes(service, at: stop, now: now) ?? [], shown = hiddenAgencies.visible(vehicles)
    return PhoneStopContent(
      name: stop.name, rows: rows, state: journey.failed ? .failed : journey.board == nil ? .loading : .ready, status: fresh.status(rows),
      service: summary(shownRows), way: way, mode: { modes[$0] },
      facts: { rowFacts($0, changes: changes, service: service, modes: modes, stop: stop.name, now: now) }, train: { train($0, at: stop, fresh) }, platform: { trainPlatform($0, at: stop) },
      unpredicted: { unpredictedFact($0, fresh: fresh, modes: modes) }, showHidden: hiddenAgencies.isEmpty ? nil : { showServices(stop, rail) },
      vehicle: { id in shown.first { $0.key == id }.map { vehicle in { show(vehicle) } } })
  }

  private var pairDisplay: some View { NavigationStack { PairDisplayView(access: desk.access, closes: true) } }

  private var phoneAccount: some View {
    PhoneAccount(desk: desk, layout: phoneLayout, safe: safe, clearRecents: clearRecents, menu: menu, notices: openNotices, credits: credits, sharing: { share.hasOpenLinks(at: store.serverNow) }, pairing: $pairing, left: { onAccount = true })
      // A stop or a vehicle that the rider pressed on the map, or found.
      .onChange(of: flow.screen) { _, _ in desk.close(forMap: true) }
      .onChange(of: flow.stop) { _, _ in desk.close(forMap: true) }
      .onChange(of: free.page.id) { _, _ in desk.close(forMap: true) }
      .onChange(of: phoneShown) { _, shown in if !shown { desk.close(forMap: true) } }
      .task { if AppConfig.phoneOffer { desk.openOffer() } }
  }

  /// From the account, whose pages make way for them.
  private func openNotices() {
    desk.close(forMap: true)
    if planShown { return planNotices = true }
    if tripShown { (journey.aside, tripPage) = (journey.pair != nil, .ride) }
    over = .service
  }

  private var phoneSheets: some View {
    PhoneSheets(
      flow: flow, covered: pagesOver, layout: phoneLayout, safe: safe, home: phoneHomeContent, stop: phoneStopContent, over: phoneOver,
      others: phoneLayout.form == .phone ? [] : Array(homeStops.filter { platform($0) != flow.stop }.prefix(4)), badge: phoneBadge,
      expanded: $phoneExpanded, settled: { phoneHeight = $0 }, locate: { journey.location.request(center: false) }, openCommute: openCommute, startCommute: startCommute,
      openStop: { openPhone($0, from: $1) }, openHomeRow: { openPhone($0, row: $1, from: PhoneOrigin.row($0, $1)) },
      openRow: { flow.openDetail($0.key, from: PhoneOrigin.way($0.key), camera: state.camera) },
      back: phoneBack, notices: { over = .service }, spacing: { over = .spacing($0.line) }, credits: credits)
  }

  private func openPhone(_ stop: PhoneStop, row: PhoneRow? = nil, from origin: String) {
    guard let platform = platform(stop) else { return }
    if let row {
      flow.openDetail(row.key, at: platform, from: origin, camera: state.camera)
    } else {
      flow.openBoth(platform, from: origin, camera: state.camera)
    }
    select(platform)
  }

  private func select(_ stop: CityRail.Stop) {
    state.clearSelection()
    state.modeFilter = nil
    state.selected = stop
  }

  /// A stop from the search takes the place of whatever is open. A trip under way goes on behind it.
  private func open(found stop: CityRail.Stop) {
    // Also for the stop that is open already.
    over = nil
    desk.close(forMap: true)
    if commutesPage != nil { closeCommutes() }
    // The way back from a stop is to the home's map, not the trip's.
    var before = state.camera
    if tripShown || planShown {
      if flow.isHome, phoneCamera == nil || phoneCamera == state.homeOpened { openHome() }
      before = phoneCamera ?? homeOpening
    }
    if tripShown {
      (tripPage, journey.aside) = (.ride, journey.pair != nil)
    }
    if stop != flow.stop { flow.openBoth(stop, from: "map", camera: before) }
    select(stop)
  }

  private func phoneBack() {
    guard flow.before != .home, let camera = flow.back() else {
      let home = flow.close()
      close()
      if let home { restore(home) }
      return
    }
    if let stop = flow.stop, stop != state.selected { select(stop) }
    restore(camera)
  }

  /// A view from before, in the window as it is now.
  private func restore(_ camera: CityCamera) {
    var camera = camera
    camera.resize(mapSize)
    camera.keepCover(atPhoneHome ? homeCover : phoneLayout.map)
    state.camera = camera
    phoneCamera = camera
  }

  /// This home and the map's own selection, which the sheets of a phone on its side and a visit to the other map change.
  private func followSelection() {
    guard phoneShown else { return }
    let untouched = homeUntouched
    if untouched, flow.isHome, state.selected != nil { openHome() }
    if let camera = flow.follow(state.selected, camera: (untouched ? state.homeOpened : phoneCamera) ?? homeOpening) { restore(camera) }
  }

  /// The home's map as it opens: around the rider, or downtown until they are found.
  private var homeOpening: CityCamera {
    var camera = state.camera
    camera.resize(mapSize)
    camera.open(homeCover, at: rider, in: homeMap)
    return camera
  }
  /// Nobody has moved it since.
  private var homeUntouched: Bool {
    if guest { return phone && (state.homeOpened == nil || (free.homeCamera ?? state.camera) == state.homeOpened) }
    return phone && flow.homeIs(state.homeOpened, now: phoneShown && state.camera.cover != nil ? state.camera : phoneCamera)
  }

  /// The window or the sheet may have another size. In a new window the home's map opens again if the rider hasn't moved
  /// it, and a phone that was on its side has the view from before. A sheet on its own leaves the map where it is.
  private func coverPhone(_ resize: () -> Void = {}) {
    let untouched = homeUntouched, before = state.camera, turned = before.cover == nil
    resize()
    state.camera.keepCover(phoneCover)
    // Pulling the home's sheet down or up is no reason to go back to where its map opens.
    if untouched, state.homeOpened != nil, atPhoneHome, onPhone, let old = before.cover, let now = state.camera.cover, before.size == state.camera.size,
       old != now, old.isSame(as: now) {
      state.homeOpened = state.camera
      if !guest { phoneCamera = state.camera }
      return
    }
    if untouched, !state.camera.hasRoom(of: before) || state.homeOpened == nil { openHome() } else if turned, !guest, kind == .home, phoneShown, flow.isHome, let phoneCamera { restore(phoneCamera) }
  }

  private func openHome() {
    guard mapSize.width > 0, mapSize.height > 0 else { return }
    let camera = homeOpening
    state.homeOpened = camera
    if guest {
      free.forget(home: camera)
      if free.isHome { state.camera = camera }
      return
    }
    // An open stop's own map is still what a card over it goes back to.
    if flow.isHome { phoneCamera = camera }
    flow.forget(home: camera)
    if kind == .home, phoneShown, flow.isHome {
      state.camera = camera
      journey.lookAtRider(middle: aimed)
    }
  }

  private func locatePhone() {
    if guest {
      // From a place chosen by hand it leads to the real one.
      return locateFree()
    }
    let drawn = (tripShown && journey.selected != nil) || plannedTrip != nil
    if journey.location.place == nil { journey.location.request(center: !tripShown && !drawn) }
    if drawn { frameSelection() } else { focusRider() }
  }

  /// Without a place for the rider, the map goes back to where it opens.
  private func focusRider() {
    guard let here = rider else { return state.camera = homeOpening }
    let home = guest ? free.isHome : phoneShown && flow.isHome
    if guest { state.following = false }
    state.camera.focus([here], in: home ? homeMap : openMap, maxScale: max(CityCamera.nearby, state.camera.scale))
    if home, !guest { journey.lookAtRider(middle: aimed) }
  }

  private func keepStopOpen() {
    guard let stop = state.selected else { return }
    let open = phoneLayout.open(over: phoneSheetHeight)
    guard phoneHeight > 0 else { return }
    state.camera.keepInView(.init(x: stop.x, y: stop.y), in: open)
  }

  /// With a stop open, those that its rows have times of.
  private var mapVehicles: [CitySnapshot.Vehicle] {
    let shown = hiddenAgencies.visible(journey.visibleVehicles(vehicles))
    if guest { return freeVehicles(shown) }
    if let trip = plannedTrip {
      let ids = trip.vehicleIDs
      return shown.filter { ids.contains($0.key) }
    }
    guard phoneShown, !flow.isHome else { return shown }
    let rows = detailKey.map { key in stopRows.filter { $0.key == key } } ?? stopRows
    let ids = Set(rows.flatMap { $0.times.map(\.id) })
    return shown.filter { ids.contains($0.key) }
  }

  private var phoneMap: PhoneMap? {
    guard phone else { return nil }
    if guest { return freeMap }
    let here = journey.location.place?.point
    let large = phoneLayout.form != .phone, covered = onPhone ? phoneLayout.covered : []
    // Once the trip is over the map is the city's again, with the vehicles that its scale has.
    if (tripShown && journey.selected != nil) || plannedTrip != nil {
      return PhoneMap(routes: tripRoutes?.routes ?? [], here: here, large: large, trip: tripRoutes?.journey ?? .init(), covered: covered)
    }
    guard phoneShown, !flow.isHome, let stop = flow.stop else {
      return PhoneMap(here: here, nearest: looking ? nil : journey.nearby?.first?.name, large: large, covered: covered)
    }
    let symbol = detailKey.map { way($0)?.symbol ?? "arrow.up" } ?? "arrow.left.arrow.right"
    let label = stop.name + (detailKey == nil ? "" : ", show both directions")
    return PhoneMap(routes: phoneRoutes, pin: .init(at: .init(x: stop.x, y: stop.y), symbol: symbol, label: label), oneWay: detailKey != nil, here: here,
                    large: large, covered: covered)
  }

  /// What the routes on the map are drawn from, so that they aren't worked out again as it moves.
  private struct RoutesKey: Equatable {
    let keys: [PhoneRow.Key]
    let modes: [String]
  }
  private var routesKey: RoutesKey {
    if guest { return RoutesKey(keys: freeRoutes.map(\.key), modes: freeRoutes.map(\.mode)) }
    guard phone, !flow.isHome else { return RoutesKey(keys: [], modes: []) }
    let rows = stopRows.filter { detailKey == nil || $0.key == detailKey }
    return RoutesKey(keys: rows.map(\.key), modes: rows.map(\.mode))
  }

  private func pressed(_ tap: PhoneTap) {
    guard !tripShown, !planShown else { return }
    switch tap {
    case .here:
      // Their own stops, and not those of the place that the map is on.
      if looking { return focusRider() }
      guard let stop = homeStops.first, let platform = platform(stop) else { return }
      flow.openBoth(platform, from: "map", camera: state.camera)
      select(platform)
    case .pin where over != nil: over = nil
    case .pin:
      guard detailKey != nil, let stop = flow.stop else { return }
      if flow.before == .both { phoneBack() } else { flow.openBoth(stop, from: "map", camera: state.camera) }
    case .vehicle(let id):
      guard let vehicle = vehicles.first(where: { $0.key == id }) else { return }
      // Its line and its stops, wherever it is pressed. The card goes back to the stop that is open.
      if flow.isHome { state.openCard(id) } else { show(vehicle) }
    }
  }

  private var phoneSearch: some View {
    PhoneSearch(finder: finder, nearby: homeStops.compactMap(platform), here: journey.location.place?.point,
                badge: { CityBadge(line: $0, styles: styles) }, choose: { stop in
      searching = false
      open(found: stop)
    }, recents: recents, go: { place in
      afterSearch = .go(place)
      searching = false
    }, stations: homeStops.isEmpty ? stations : [], plan: {
      afterSearch = .plan
      searching = false
    }, saved: {
      afterSearch = .commutes
      searching = false
    })
  }

  /// The trip's own search can't open while the other is still there.
  private func searchDone() {
    let next = afterSearch
    afterSearch = nil
    switch next {
    case .plan:
      if commutesOver { closeCommutes() }
      search()
    case .go(let place):
      if commutesOver { closeCommutes() }
      go(place)
    case .commutes:
      desk.close(forMap: true)
      commutesPage = PhoneCommutesPage()
    case nil: break
    }
  }

  /// The map of the home from before, about the rider where that is known.
  private func frameRider() {
    if let here = journey.location.place {
      state.camera.focus([here.point], in: listMap, maxScale: CityCamera.nearby)
      journey.lookAtRider(middle: aimed)
    } else {
      state.camera.fit()
      journey.mapMoved(to: aimed)
    }
  }

  /// The map menu swapped the new home and the one before it. A stop, a card or a trip stays open.
  private func changeHome() {
    (over, tripPage) = (nil, tripPage == .finished ? .ride : tripPage)
    closeCommutes()
    desk.close(forMap: true)
    if newHome { Task { await journey.useTimetable() } }
    guard fixture == nil, PhoneLayout.fits(screen) else { return }
    if phone {
      journey.lookAtRider(middle: aimed)
      state.camera.cover(phoneCover)
      // After a trip it is as the app opens.
      (phoneCamera, state.homeOpened) = (nil, nil)
      if !tripShown { openHome() }
    } else {
      journey.planning.close()
      state.camera.cover(nil)
      frameRider()
    }
    if let card = cardVehicle { state.camera.focus([.init(x: card.x, y: card.y)], in: openMap, maxScale: max(2, state.camera.scale)) }
    frameSelection()
  }

  // MARK: - Saved commutes

  private func refreshCommutes() async {
    guard phone, !guest, flow.isHome, journey.feed != .waiting else { return }
    await journey.commutes.refresh(.init(here: journey.location.place, fix: journey.location.fix, vehicles: listed, now: store.serverNow,
                                         hidden: hiddenAgencies, stale: journey.stale, down: commutesDown))
  }

  private var commuteLine: PhoneCommutes.Line? {
    let location = journey.location
    let whereabouts: PhoneCommutes.Whereabouts = location.place != nil ? .known : location.denied ? .off
      : location.unfound || location.undecided == true ? .ask : location.message != nil ? .outside : .finding
    return journey.commutes.line(at: store.serverNow, checking: journey.feed == .waiting, down: commutesDown, whereabouts: whereabouts)
  }
  /// One answer that didn't come says little.
  private var commutesDown: Bool { journey.feed == .lost && !(journey.reportedAt.map { store.serverNow - $0 < PhoneFresh.patience } ?? false) }

  private func openCommute(_ line: PhoneCommutes.Line) {
    guard let commute = journey.commutes.shown else { return }
    switch line.press {
    case .use: use(commute)
    case .retry: Task { await refreshCommutes() }
    case .locate: journey.location.request(center: false)
    case .none: break
    }
  }

  /// Starts the trip that its row is about, without a look at the others.
  private func startCommute(_ line: PhoneCommutes.Line) {
    guard let commute = journey.commutes.shown, let trip = line.going else { return }
    commuteTask?.cancel()
    commuteTask = Task {
      guard let pair = await journey.commutes.pair(for: commute, here: journey.location.place), !Task.isCancelled, journey.phase != .active else { return }
      state.clearSelection()
      state.modeFilter = nil
      journey.take(trip, on: pair, for: commute)
      start()
    }
  }

  /// Shows its trips, or asks where from when it starts at the rider and that isn't known.
  private func use(_ commute: Commute) {
    commuteTask?.cancel()
    commuteTask = Task {
      let pair = await journey.commutes.pair(for: commute, here: journey.location.place)
      let after = try? await journey.planner.leaveAfter(commute, now: store.serverNow)
      guard let to = await journey.commutes.end(of: commute), !Task.isCancelled, phone, !guest else { return }
      // Trips that were only being looked at go.
      if journey.phase != .active, journey.pair != nil { close() }
      makeWayForPlan()
      journey.planning.begin(commute, to: to, pair: pair, after: after ?? nil)
      guard pair == nil else { return }
      journey.planning.choosing = true
      journey.picker = .from
    }
  }

  // Typed by themselves, as the compiler gives up on them inside a view.
  private var commuteSaver: (() -> Void)? {
    // A commute ends at a place, and not wherever the rider is.
    guard phone, journey.pair?.to.isLocation == false else { return nil }
    return { saveCommute() }
  }
  private var commutesSheet: Binding<PhoneCommutesPage?> {
    Binding(get: { commutesOver ? nil : commutesPage }, set: { commutesPage = $0 })
  }

  private func saveCommute() {
    guard let pair = journey.pair else { return }
    Task {
      guard let draft = await journey.commutes.draft(from: pair.from, to: pair.to, like: journey.commute, direct: journey.selected?.rides.count == 1) else { return }
      commutesPage = PhoneCommutesPage(first: draft)
    }
  }

  /// The ends as the rider chose them, so that one from where they are stays that.
  private func savePlanned(direct: Bool) async -> Bool {
    let ask = journey.planning.ask
    guard let from = ask.from, let to = ask.to, let draft = await journey.commutes.draft(from: from, to: to, like: ask.commute, direct: direct) else { return false }
    // The rider may have gone on meanwhile.
    if planShown, journey.planning.ask == ask { commutesPage = PhoneCommutesPage(first: draft) }
    return true
  }

  // MARK: - A trip being planned

  /// Why the phone can't say where it is.
  private var locationProblem: String? {
    let location = journey.location
    return location.denied ? "Location is off. Choose a starting point." : location.message
  }

  private var planRequest: PlanRequest? {
    guard planShown, phase == .active, let page = journey.planning.page, page == .trips || page == .trip else { return nil }
    return PlanRequest(ask: journey.planning.ask, page: page, revision: revision, here: journey.location.place, hidden: hiddenAgencies)
  }

  private func refreshPlan() async {
    // Nothing is looked for in reports from before the app was away, until the feed has answered.
    guard journey.feed != .waiting || journey.planning.found == nil else { return }
    let now = store.serverNow
    await journey.planning.refresh(journey.planner, .init(
      vehicles: listed, now: now, stale: journey.feed == .live ? journey.stale : nil, hidden: hiddenAgencies,
      off: service?.calledOff(stations: rail?.stops ?? [], now: now) ?? [], here: journey.location.place))
  }

  /// Without a trip to show, around the rider as on the home.
  private func openPlanMap() {
    state.camera.open(phoneCover, at: journey.location.place?.point, in: phoneLayout.uncovered(over: max(planHeight, phoneLayout.home)))
  }

  private var planSheet: some View {
    let now = store.serverNow, planning = journey.planning
    return PhonePlanSheet(
      planning: planning, timed: AppConfig.tripTimes, lines: lines, fresh: fresh, now: now, here: journey.location.place, problem: locationProblem, checking: journey.feed == .waiting, covered: pagesOver || planNotices,
      service: planSummary, layout: phoneLayout, safe: safe, settled: { planHeight = $0 }, choose: {
        planning.choosing = true
        journey.picker = $0
      },
      find: {
        if planning.ask.from?.isLocation == true || planning.ask.to?.isLocation == true, journey.location.place == nil { journey.location.request(center: false) }
        planning.find(here: journey.location.place, problem: locationProblem, now: store.serverNow)
      },
      again: {
        planning.retry()
        Task { await refreshPlan() }
      },
      start: { trip, pair in
        let commute = planning.ask.commute
        if journey.phase == .active { journey.replace(by: trip, pair, for: commute) } else { begin(trip, pair, for: commute) }
      },
      notices: { planNotices = true }, commutes: { commutesPage = PhoneCommutesPage() }, save: { await savePlanned(direct: $0) }, credits: credits)
  }

  /// The trips that the agencies' notices are about: the open one, or those to choose from.
  private var noticed: [CityPlanner.Leg] { (plannedTrip.map { [$0] } ?? journey.planning.found?.trips ?? []).flatMap(\.rides) }
  private func planSummary(_ lines: Set<String>) -> ServiceSummary {
    let names = Set(noticed.flatMap { [$0.from, $0.to] })
    return places?.summary(service, stops: (rail?.stops ?? []).filter { names.contains($0.name) }, lines: lines, now: store.serverNow) ?? .unknown
  }
  private var planFacts: PhoneOver? {
    guard let places else { return nil }
    let lines = Set(noticed.map(\.line))
    return PhoneOver(facts: serviceFacts(service, planSummary(lines), lines: lines, rows: [], stop: nil, places: places, now: store.serverNow),
                     backLabel: plannedTrip == nil ? "Back to your trips" : "Back to your trip") { planNotices = false }
  }

  private func planLeft() {
    planNotices = false
    if !guest, phoneShown, flow.isHome { returnHome(after: .home) }
  }

  private func phoneCommutes(_ page: PhoneCommutesPage) -> some View {
    PhoneCommutesView(commutes: journey.commutes, page: page, layout: phoneLayout, safe: safe, use: { commute in closeCommutes { use(commute) } },
                      plan: { closeCommutes { search() } }, credits: credits, close: { closeCommutes() })
  }

  /// Pages of something else are in the place of the home's sheet, or a trip's.
  private var pagesOver: Bool { desk.page != nil || commutesOver }
  /// On an iPad they are in the place of the home's sheet, and not in one of their own.
  private var commutesOver: Bool { commutesPage != nil && phoneLayout.form != .phone }

  private func closeCommutes(then next: (() -> Void)? = nil) {
    let over = commutesOver
    afterCommutes = next
    commutesPage = nil
    if over { commutesDone() }
  }

  /// A trip, a stop or a vehicle that the rider pressed on the map, or found, takes their place.
  private var commutesLeave: CommutesLeave {
    CommutesLeave(screen: flow.screen, stop: flow.stop, vehicle: state.vehicleID, account: desk.page != nil, trip: journey.id) { closeCommutes() }
  }

  private func commutesDone() {
    let next = afterCommutes
    afterCommutes = nil
    next?()
    Task { await refreshCommutes() }
  }

  private var widgetChanges: WidgetChanges {
    WidgetChanges(
      choosing: $choosingWidget, ready: rail != nil, taps: state.widgetTaps, selected: state.selected, boarded: boardedWidget,
      // Where the stops of its widgets are now.
      settle: { if let rail, !widgets.stops.isEmpty { widgets.settle(rail.aligningStops().stops + corners) } },
      makeWay: {
        (searching, pairing, over, afterSearch) = (false, false, nil, nil)
        closeCommutes()
        // A trip that is over is out of the way too, and the account's pages.
        tripPage = .ride
        desk.close(forMap: true)
      },
      // Another stop is open, or none.
      moved: { stop in
        if state.requested == nil, let widget = state.requestedWidget, stop.map(widget.isAt) != true { state.requestedWidget = nil }
      },
      open: openWidgetRow, credits: credits, setup: { WidgetSetup(desk: widgets, stops: widgetStops, credits: $0) })
  }

  private var widgetStops: WidgetStops {
    // Near the rider, and not near where they have moved the map.
    let around = looking ? [] : homeStops
    let near = around.flatMap { stop -> [WidgetChoice] in
      guard let at = platform(stop) else { return [] }
      return stop.rows.map { WidgetChoice(stop: at, key: $0.key) }
    }
    return WidgetStops(
      near: near, badge: { CityBadge(line: $0, styles: styles) }, detail: widgetDetail,
      choices: widgetWays, stop: widgetStop, finder: finder, nearby: around.compactMap(platform), here: journey.location.place?.point)
  }

  /// "Yellow Line · Antioch". A bus goes by its number.
  private func widgetDetail(_ key: PhoneRow.Key) -> String {
    var line = key.line
    if let style = styles[line], style.mode != .bus { line = style.name }
    if let agency = RegionalBus(line: line) { line = "\(agency.name) \(line.dropFirst(3))" }
    return "\(line) · \(key.sign)"
  }

  /// Nil when that isn't known, as before the first reports.
  private func widgetWays(_ stop: CityRail.Stop) async -> [WidgetChoice]? {
    let (listed, now) = (listed, store.serverNow)
    guard journey.reportedAt != nil, let board = try? await journey.planner.board(stop, vehicles: listed, now: now) else { return nil }
    let planned = (try? await journey.planner.timetabled([(stop.name, stop.x, stop.y)], vehicles: listed, now: now))?.first ?? []
    let choices = widgetChoices(at: stop, board: board, planned: planned, fresh: fresh)
    // With old reports, an empty list says nothing about the stop.
    return choices.isEmpty && journey.feed != .live ? nil : choices
  }

  private func widgetStop(_ choice: WidgetChoice) async -> WidgetStop? {
    let (stop, key) = (choice.stop, choice.key), badge = CityBadge(line: key.line, styles: styles)
    guard let ways = try? await journey.planner.board(stop, vehicles: [], now: store.serverNow).directions else { return nil }
    return WidgetStop(
      id: UUID().uuidString, title: stop.name, name: stop.name, x: stop.x, y: stop.y, lines: [key.line],
      toward: ways.indices.contains(key.direction) ? ways[key.direction].name : nil, way: key.direction, detail: widgetDetail(key),
      badges: [key.line: StopBadge(text: badge.text, color: badge.color, textColor: badge.textColor)])
  }

  /// The one that was pressed, once its stop's own departures are in.
  private var boardedWidget: WidgetStop? {
    guard phone, state.requested == nil, journey.board != nil, let stop = flow.stop, stop == state.selected,
          let widget = state.requestedWidget, widget.isAt(stop) else { return nil }
    return widget
  }

  /// Its line one way goes on top, as the widget had it.
  private func openWidgetRow(_ widget: WidgetStop) {
    state.requestedWidget = nil
    guard let row = widget.row(of: stopRows) else { return }
    flow.openDetail(row.key, from: PhoneOrigin.way(row.key), camera: state.camera)
  }

  private var phoneChanges: PhoneChanges {
    PhoneChanges(
      on: phone && !guest, tap: state.phoneTap, kind: kind, shown: phoneShown, selected: state.selected, camera: phoneShown ? state.camera : nil,
      pressed: { tap in
        state.phoneTap = nil
        pressed(tap)
      },
      looked: { phoneCamera = $0 },
      appeared: followSelection,
      opened: { stop in
        // From the map or the search. A row or a card's way back has the flow there already.
        guard flow.isHome || stop != flow.stop else { return }
        flow.openBoth(stop, from: "map", camera: state.camera)
      },
      returned: returnHome)
  }

  // MARK: - The free map

  /// Where the rider is, or the point that they chose.
  private var rider: CityPlanner.Point? { (guest ? freeHere : nil) ?? journey.location.place?.point }

  private var freeWhere: FreeChanges.Whereabouts {
    let location = journey.location
    if location.place != nil { return .found }
    if location.denied { return .nowhere(.off) }
    if location.unfound { return .nowhere(.unknown) }
    // Without a position the words are from before, such as when location was off.
    if location.message != nil, location.fix != nil { return .nowhere(.outside) }
    return location.undecided == true ? .ask : .finding
  }

  /// Near the rider. A station under the whole map and a corner, for someone who has yet to say where they are.
  private func findFreeStops() {
    guard guest, rail != nil else { return }
    freeReady = finder.named("Embarcadero") != nil
    guard let rider else { return freeStops = ["Embarcadero", "Haight St & Pierce St"].compactMap(finder.named) }
    let running = Set(vehicles.map(\.line))
    freeStops = finder.around(rider, running: running.isEmpty ? nil : running)
  }
  private var freeFound: [CityRail.Stop] {
    guard !freeQuery.trimmingCharacters(in: .whitespaces).isEmpty else {
      return rider != nil ? freeStops : ["Haight St & Pierce St", "Duboce Park", "Embarcadero", "16th Street / Mission"].compactMap(finder.named)
    }
    return finder.find(freeQuery, near: rider, limit: 20).map(\.stop)
  }
  /// The stops on the page whose lines it lists.
  private var freeListed: [CityRail.Stop] {
    guard guest, rail != nil else { return [] }
    return switch free.page {
    case .explore: freeStops
    case .search: freeFound
    default: free.stop.map { [$0] } ?? []
    }
  }
  private func freeRows(_ stop: CityRail.Stop) -> [PhoneRow]? { freeCalls[stop.key].map { FreeMap.rows($0, vehicles: vehicles) } }

  /// The rows that the map shows too. A station's are most of the network, so none stands out.
  private var freeShown: [PhoneRow] {
    guard let stop = free.stop, let rows = freeRows(stop) else { return [] }
    return switch free.page {
    case .group(_, let mode): rows.filter { $0.mode == mode }
    case .way(_, let way): rows.filter { $0.key.way == way }
    default: FreeMap.isStation(FreeMap.groups(rows)) ? [] : rows
    }
  }
  /// As it last reported, however long ago.
  private var freeVehicle: CitySnapshot.Vehicle? { free.vehicle.flatMap { id in vehicles.first { $0.key == id } } }
  private var freeRoutes: [PhoneRow] {
    guard case .vehicle(let line, _) = free.page else { return freeShown }
    // The trains' lines are on the map already.
    guard let way = freeVehicle?.direction, rail?.routes.contains(where: { $0.line == line }) != true else { return [] }
    return [PhoneRow(key: .init(line: line, sign: "", direction: 1 - way), mode: "bus", times: [])]
  }

  /// At a stop, those that have yet to reach it: the next of each row with the whole city in view.
  private func freeVehicles(_ shown: [CitySnapshot.Vehicle]) -> [CitySnapshot.Vehicle] {
    if case .vehicle(_, let id) = free.page {
      // With those before and behind it on its line, as on today's map.
      let near = Set((lineDetails?.ids ?? []) + (lineDetails?.ahead ?? []))
      return shown.filter { $0.key == id || near.contains($0.key) }
    }
    guard free.stop != nil else { return shown }
    let ids = Set(freeShown.flatMap { freeComing[$0.key.way] ?? [] })
    return shown.filter { ids.contains($0.key) }
  }

  private var freeMap: PhoneMap {
    let large = phoneLayout.form != .phone, covered = phoneLayout.covered
    guard let stop = free.stop else {
      var map = PhoneMap(here: rider, nearest: rider == nil ? nil : freeStops.first?.name, large: large, covered: covered)
      if case .vehicle = free.page { (map.routes, map.oneWay, map.whole) = (phoneRoutes, true, true) }
      return map
    }
    var symbol = "arrow.left.arrow.right", one = false
    if case .way = free.page {
      one = true
      symbol = freeShown.first.flatMap { way($0.key, at: stop)?.symbol } ?? "arrow.up"
    }
    return PhoneMap(routes: phoneRoutes, pin: .init(at: stop.point, symbol: symbol, label: stop.name + (one ? ", show both directions" : "")),
                    oneWay: one, here: rider, large: large, covered: covered)
  }

  /// The lines on the page. Before a stop or a line is open, all on rails, as on the page.
  private var freeLines: Set<String> {
    if case .vehicle(let line, _) = free.page { return [line] }
    guard let stop = free.stop, let rows = freeRows(stop) else { return Set(rail?.routes.map(\.line) ?? []) }
    return Set((freeShown.isEmpty ? rows : freeShown).map(\.key.line))
  }
  private var freeService: ServiceSummary {
    let stops = if case .vehicle = free.page { [CityRail.Stop]() } else { free.stop.map { [$0] } ?? freeStops }
    // Nothing tells us of Caltrain's, so with it among the whole city's lines the home would never be clear. The page that this opens says so.
    let whole = if case .vehicle = free.page { false } else { free.stop == nil }
    return places?.summary(service, stops: stops, lines: whole ? freeLines.subtracting(["Caltrain"]) : freeLines, now: store.serverNow) ?? .unknown
  }

  private var freeContent: FreeContent {
    let now = store.serverNow, location = freeWhere
    let typed = !freeQuery.trimmingCharacters(in: .whitespaces).isEmpty, searching = free.page == .search
    let lines: [FreeContent.Line] = (searching && typed && rail != nil ? finder.lines(freeQuery) : []).map { line in
      let count = vehicles.filter { $0.line == line && FreeMap.isRecent($0, now: now) }.count
      let mode = rail.map { FreeMap.modeName(line, rail: $0) } ?? ""
      return .init(line: line, name: FreeMap.lineName(line, bus: bus), note: "\(mode) · \(count == 0 ? "None reporting" : "\(count) on the map")")
    }
    let positions: Bool? = journey.reportedAt.map { now - $0 < PhoneFresh.patience } ?? (reconnecting ? false : nil)
    return FreeContent(
      stops: free.isHome ? freeStops : [], located: rider != nil, finding: freeAsked && location == .finding,
      positions: positions,
      rows: freeRows, note: { FreeMap.stopNote($0, bus: bus) }, way: { way($1, at: $0) }, badge: { CityBadge(line: $0, styles: styles) },
      isRail: { stop in rail?.routes.contains { stop.lines.contains($0.line) } == true }, vehicle: freeCard(now),
      lines: lines,
      found: searching ? freeFound : [], ready: freeReady, far: freeFar, denied: location == .nowhere(.off), service: freeService)
  }

  private func freeCard(_ now: Double) -> FreeContent.Vehicle? {
    guard case .vehicle(let line, let id) = free.page, let rail else { return nil }
    let fix = freeVehicle, name = FreeMap.lineName(line, bus: bus), recent = FreeMap.isRecent(fix, now: now)
    let next = recent && cardLine?.key.id == id ? cardLine?.next.first : nil
    return .init(
      title: fix?.destination.map(shortSign) ?? name, mode: FreeMap.modeName(line, service: fix?.caltrainService, rail: rail), age: fix.map { now - $0.time },
      badge: CityBadge(line: line, styles: styles, service: fix?.caltrainService), heading: fix.map { FreeMap.way(of: $0, rail: rail, bus: bus).title } ?? name,
      next: next.map { next in
        finder.around(.init(x: next.x, y: next.y), limit: 12, reach: 20).first { $0.name == next.name } ?? .init(name: next.name, x: next.x, y: next.y, lines: [line])
      },
      recent: recent, following: state.following && fix != nil)
  }

  private var freeSheets: some View {
    FreeSheets(flow: free, covered: pagesOver, layout: phoneLayout, safe: safe, content: freeContent, over: phoneOver, query: $freeQuery, expanded: $phoneExpanded,
               settled: { phoneHeight = $0 }, act: act)
  }

  private func act(_ action: FreeAction) {
    switch action {
    case .open(let page, let origin): openFree(page, from: origin)
    case .line(let line, let stop, let origin):
      let from = stop?.point ?? rider ?? state.camera.world(CGPoint(x: openMap.midX, y: openMap.midY))
      openFree(.vehicle(line: line, id: FreeMap.nearest(line, to: from, in: hiddenAgencies.visible(vehicles), now: store.serverNow)?.key), from: origin)
    case .back: freeBack()
    case .follow:
      guard let fix = freeVehicle else { return }
      freeCamera = state.camera
      state.camera.focus([.init(x: fix.x, y: fix.y)], in: openMap, maxScale: max(1.85, state.camera.scale))
      state.following = true
    case .unfollow:
      state.following = false
      if let camera = freeCamera { restore(camera) }
      freeCamera = nil
    case .retry: retries += 1
    case .locate: locateFree()
    case .usePoint:
      let point = state.camera.world(CGPoint(x: tallMap.midX, y: tallMap.midY))
      freeFar = finder.around(point).isEmpty
      guard !freeFar else { return }
      (freeHere, freeAsked) = (point, false)
      freeHome()
      focusRider()
    case .offer: desk.openOffer()
    case .notices: over = .service
    case .credits: credits()
    }
  }

  private func openFree(_ page: FreeFlow.Page, from origin: String) {
    if page == .search, free.page != .search { freeQuery = "" }
    freeFar = false
    // Also for the stop that is open already.
    over = nil
    desk.close(forMap: true)
    free.open(page, from: origin, camera: state.camera)
    freeTurned()
  }

  private func freeBack() {
    guard let camera = free.back() else { return }
    freeTurned()
    restore(camera)
  }

  private func freeHome() {
    guard let camera = free.close() else { return }
    freeTurned()
    restore(camera)
  }

  /// The map's own selection goes by the page.
  private func freeTurned() {
    freeCamera = nil
    if state.vehicleID != free.vehicle || state.selected != nil {
      state.clearSelection()
      if let id = free.vehicle { state.openCard(id) }
    }
    state.modeFilter = nil
    state.following = false
    keepFreeOpen()
  }

  /// Nothing that a page is about is under its sheet.
  private func keepFreeOpen() {
    guard phoneHeight > 0, !state.following, let point = free.stop?.point ?? freeVehicle.map({ CityPlanner.Point(x: $0.x, y: $0.y) }) else { return }
    let open = phoneLayout.open(over: phoneSheetHeight)
    state.camera.keepInView(point, in: open)
  }

  private func locateFree() {
    let location = journey.location
    guard !location.denied else {
      // Only the system's settings can change that.
      if case .nowhere = free.page, let url = URL(string: UIApplication.openSettingsURLString) {
        freeAsked = true
        openURL(url)
      } else { openFree(.nowhere(.off), from: "use") }
      return
    }
    freeAsked = true
    if case .nowhere = freeWhere {
      // Another try. Where the phone was outside the city, its place is looked up again, as it may not have moved.
      location.message = nil
      location.setActive(false)
      location.setActive(true)
      if location.fix != nil {
        Task {
          await locate()
          // The answer can be the same as before.
          freeArrived(freeWhere)
        }
      }
    }
    location.request(center: false)
    freeArrived(freeWhere)
  }

  /// What came of asking where the rider is.
  private func freeArrived(_ now: FreeChanges.Whereabouts) {
    switch now {
    case .found:
      if case .nowhere = free.page { freeHome() }
      guard freeAsked else { return }
      (freeAsked, freeHere) = (false, nil)
      focusRider()
    case .nowhere(let why):
      guard freeAsked else { return }
      freeAsked = false
      if case .nowhere = free.page { free.swap(.nowhere(why)) } else { openFree(.nowhere(why), from: "use") }
    case .ask, .finding: break
    }
  }

  private var freeChanges: FreeChanges {
    FreeChanges(
      on: guest, tap: state.phoneTap, pick: .init(vehicle: state.vehicleID, stop: state.selected), place: freeWhere,
      listed: freeListed, asked: .init(stop: free.stop, rows: freeShown.map(\.key), revision: revision),
      tapped: { tap in
        state.phoneTap = nil
        switch tap {
        case .here: if let stop = freeStops.first { openFree(.stop(stop), from: "map") }
        case .pin:
          free.both(camera: state.camera)
          freeTurned()
        case .vehicle(let id): openFreeVehicle(id)
        }
      },
      picked: { pick in
        if let stop = pick.stop {
          openFree(.stop(stop), from: "map")
        } else if let id = pick.vehicle {
          if id != free.vehicle { openFreeVehicle(id) }
        } else if free.vehicle != nil { freeBack() }
      },
      found: freeArrived,
      near: .init(rider: rider, revision: revision), find: findFreeStops, following: state.following,
      followed: { if freeCamera == nil { freeCamera = state.camera } },
      load: { stops in
        guard let rail else { return }
        for stop in stops where freeCalls[stop.key] == nil {
          guard let calls = try? await journey.planner.calling(at: stop, rail: rail), !Task.isCancelled else { continue }
          freeCalls[stop.key] = calls
        }
      },
      come: {
        adoptVehicle()
        guard let stop = free.stop else { return }
        let rows = freeShown
        let coming = try? await journey.planner.coming(to: stop, rows: rows, vehicles: vehicles, bus: bus, now: store.serverNow)
        if !Task.isCancelled { freeComing = coming ?? [:] }
      },
      turned: { guest in guest ? freeOpens() : freeEnds() })
  }

  private func openFreeVehicle(_ id: String) {
    guard let vehicle = vehicles.first(where: { $0.key == id }) else { return }
    openFree(.vehicle(line: vehicle.line, id: id), from: "map")
  }

  /// A line that had nothing on the map has something now.
  private func adoptVehicle() {
    guard case .vehicle(let line, nil) = free.page else { return }
    let middle = state.camera.world(CGPoint(x: openMap.midX, y: openMap.midY))
    guard let id = FreeMap.nearest(line, to: middle, in: hiddenAgencies.visible(vehicles), now: store.serverNow)?.key else { return }
    free.swap(.vehicle(line: line, id: id))
    freeTurned()
  }

  /// The subscription is over, maybe since before this map was here: the paywall can have been in between, and the trip, the
  /// stop and the camera outlive it. The open stop or vehicle stays, without its times.
  private func freeOpens() {
    let stop = flow.stop ?? state.selected, trip = journey.pair != nil, planned = journey.planning.page != nil
    let vehicle = vehicles.first { $0.key == state.vehicleID }
    commuteTask?.cancel()
    (searching, pairing, choosingWidget, over, asked) = (false, false, false, nil, nil)
    (afterSearch, tripPage, journey.aside) = (nil, .ride, false)
    (journey.picker, journey.wanted) = (nil, nil)
    closeCommutes()
    journey.planning.close()
    // Without one open, a trip kept from before stays for when they subscribe.
    if trip { journey.close() }
    state.clearSelection()
    // A map that has only just appeared has nothing of its own yet.
    let home = flow.close() ?? (phoneHeight > 0 ? phoneCamera : nil) ?? homeOpening
    upcoming = []
    free = FreeFlow(keeping: stop, vehicle: vehicle, home: home)
    freeTurned()
    findFreeStops()
    if free.isHome, trip || planned { openHome() }
  }

  /// They have subscribed. What they were looking at stays, with its times.
  private func freeEnds() {
    let (stop, vehicle) = (free.stop, freeVehicle?.key)
    let home = free.close() ?? state.camera
    free = FreeFlow()
    (freeHere, over) = (nil, nil)
    state.clearSelection()
    phoneCamera = home
    if phone {
      if let stop { flow.openBoth(stop, from: "map", camera: home) }
    } else {
      // On its side a phone goes to the older sheets, whose map has other limits.
      state.camera.cover(nil)
      if stop == nil, vehicle == nil { frameRider() }
    }
    if let stop { select(stop) } else if let vehicle { state.openCard(vehicle) }
  }

  private func returnHome(after old: SheetKind) {
    guard let camera = (kind == .home ? flow.close() : nil) ?? phoneCamera else {
      if !tripShown { openHome() }
      return
    }
    // A trip ends somewhere else than where it began.
    if old == .trip, flow.isHome, camera == state.homeOpened { openHome() } else { restore(camera) }
  }

  // MARK: - A vehicle

  @ViewBuilder private func card(_ vehicle: CitySnapshot.Vehicle, _ part: SheetPart) -> some View {
    let model = cardModel(vehicle)
    if part == .body {
      let line = cardLine?.details?.line(of: vehicle, in: vehicles, opened: state.openedID, next: cardLine?.next ?? [],
                                         beside: cardLine?.beside ?? [:], now: store.serverNow)
      let step = { (id: String) in state.openCard(id, from: state.board, stepping: true) }
      VStack(alignment: .leading, spacing: 14) {
        if let back = line?.back { BackToOpened(back: back, select: step) }
        vehicleCard(model, vehicle, part: .body)
        if let line, let details = cardLine?.details {
          LineDetails(line: line, badge: CityBadge(line: vehicle.line, styles: styles, service: vehicle.caltrainService), locate: { find(.init(x: details.stops[$0].x, y: details.stops[$0].y)) }, select: step)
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

/// What the open trips are an answer to. They are looked for again when any of it changes.
private struct PlanRequest: Equatable {
  let ask: PhonePlanning.Ask
  let page: PhonePlanning.Page
  let revision: Int
  let here: CityPlanner.Place?
  let hidden: HiddenAgencies
}

/// What planning a trip needs of the rest of the screen.
private struct PhonePlanChanges: ViewModifier {
  let shown: Bool
  /// One trip is open, which the map shows.
  let planned: Bool
  let request: PlanRequest?
  let here: CityPlanner.Place?
  let problem: String?
  let located: (CityPlanner.Place?, String?) -> Void
  let refresh: () async -> Void
  let open: () -> Void
  let fit: () -> Void
  let left: () -> Void

  func body(content: Content) -> some View {
    content
      .task(id: request) {
        guard request != nil else { return }
        // The vehicles come every 15 seconds. Without them it is still looked for again.
        while !Task.isCancelled {
          await refresh()
          try? await Task.sleep(for: .seconds(20))
        }
      }
      .onChange(of: here) { _, here in if shown { located(here, problem) } }
      .onChange(of: problem) { _, problem in if shown { located(here, problem) } }
      .onChange(of: planned) { _, planned in if planned { fit() } else if shown { open() } }
      .onChange(of: shown) { _, shown in
        // The phone may have been found while something else was open.
        if shown { located(here, problem) }
        if shown { if !planned { open() } } else { left() }
      }
  }
}

/// The agencies' notices for the trips, in the place of their sheet.
private struct PlanNotices: View {
  let over: PhoneOver
  let covered: Bool
  let layout: PhoneLayout
  let safe: EdgeInsets
  let credits: () -> Void
  @State private var height = 0.0
  @State private var words: PhoneWords?

  var body: some View {
    PhoneFactsSheet(over: over, covered: covered, layout: layout, safe: safe, height: $height, open: { words = $0 }, credits: credits)
      .sheet(item: $words) { PhoneWordsSheet(words: $0) }
  }
}

/// What is open over the home or a stop.
private enum PhoneOverKind: Equatable { case service, spacing(String) }

/// What the phone's home has to know of the rest of the screen. On its own, as the compiler gives up on a longer chain.
private struct PhoneChanges: ViewModifier {
  let on: Bool
  let tap: PhoneTap?
  let kind: SheetKind
  let shown: Bool
  let selected: CityRail.Stop?
  let camera: CityCamera?
  let pressed: (PhoneTap) -> Void
  let looked: (CityCamera) -> Void
  let appeared: () -> Void
  let opened: (CityRail.Stop) -> Void
  let returned: (SheetKind) -> Void

  func body(content: Content) -> some View {
    content
      .onChange(of: tap) { _, tap in
        if on, let tap { pressed(tap) }
      }
      .onChange(of: on, initial: true) { _, on in
        if on { appeared() }
      }
      .onChange(of: selected) { _, stop in
        if on, let stop { opened(stop) }
      }
      // A card, a trip or a stop has closed.
      .onChange(of: kind) { old, kind in
        if on, shown, kind == .home || old != .home { returned(old) }
      }
      // Not the view that a card or a trip leaves behind.
      .onChange(of: camera) { old, camera in
        if on, old != nil, let camera { looked(camera) }
      }
  }
}

/// What the free map has to know of the rest of the screen.
private struct FreeChanges: ViewModifier {
  enum Whereabouts: Equatable { case ask, finding, found, nowhere(FreeFlow.Why) }
  /// What was pressed on a map that is closer in than the whole city.
  struct Pick: Equatable {
    let vehicle: String?
    let stop: CityRail.Stop?
  }
  struct Ask: Equatable {
    let stop: CityRail.Stop?
    let rows: [PhoneRow.Key]
    let revision: Int
  }
  let on: Bool
  let tap: PhoneTap?
  let pick: Pick
  let place: Whereabouts
  let listed: [CityRail.Stop]
  let asked: Ask
  let tapped: (PhoneTap) -> Void
  let picked: (Pick) -> Void
  let found: (Whereabouts) -> Void
  /// What the stops near the rider go by.
  struct Near: Equatable {
    let rider: CityPlanner.Point?
    let revision: Int
  }
  let near: Near
  let find: () -> Void
  let following: Bool
  /// Also by a press on the vehicle that is open.
  let followed: () -> Void
  let load: ([CityRail.Stop]) async -> Void
  let come: () async -> Void
  let turned: (Bool) -> Void

  func body(content: Content) -> some View {
    content
      // A map that starts as the free one may come after the paywall.
      .onChange(of: on, initial: true) { old, on in
        if on || old { turned(on) }
      }
      .onChange(of: near) { _, _ in
        if on { find() }
      }
      .onChange(of: following) { _, following in
        if on, following { followed() }
      }
      .onChange(of: tap) { _, tap in
        if on, let tap { tapped(tap) }
      }
      .onChange(of: pick) { _, pick in
        if on { picked(pick) }
      }
      .onChange(of: place) { _, place in
        if on { found(place) }
      }
      .task(id: listed) { if on { await load(listed) } }
      .task(id: asked) { if on { await come() } }
  }
}

/// What the departures widget needs of this screen.
private struct WidgetChanges: ViewModifier {
  @Binding var choosing: Bool
  let ready: Bool
  let taps: Int
  let selected: CityRail.Stop?
  /// The one that was pressed, once its stop's departures are in.
  let boarded: WidgetStop?
  let settle: () -> Void
  let makeWay: () -> Void
  let moved: (CityRail.Stop?) -> Void
  let open: (WidgetStop) -> Void
  let credits: () -> Void
  /// With what opens the credits once its own sheet has gone.
  let setup: (@escaping () -> Void) -> WidgetSetup
  @State private var creditsNext = false

  func body(content: Content) -> some View {
    content
      .onChange(of: ready, initial: true) { _, ready in
        if ready { settle() }
      }
      .onChange(of: taps) { _, _ in makeWay() }
      .onChange(of: selected) { _, stop in moved(stop) }
      .onChange(of: boarded, initial: true) { _, widget in
        if let widget { open(widget) }
      }
      .sheet(isPresented: $choosing, onDismiss: {
        if creditsNext { creditsNext = false; credits() }
      }) { setup { creditsNext = true } }
  }
}

/// Out of sight, but with its lists where they were.
private struct Shown: ViewModifier {
  let shown: Bool

  func body(content: Content) -> some View {
    content.opacity(shown ? 1 : 0).allowsHitTesting(shown).accessibilityHidden(!shown)
  }
}

private struct CommutesLeave: ViewModifier {
  let screen: PhoneFlow.Screen
  let stop: CityRail.Stop?
  let vehicle: String?
  let account: Bool
  let trip: String
  let leave: () -> Void

  func body(content: Content) -> some View {
    content
      .onChange(of: screen) { _, _ in leave() }
      .onChange(of: stop) { _, _ in leave() }
      .onChange(of: vehicle) { _, _ in leave() }
      .onChange(of: account) { _, _ in leave() }
      .onChange(of: trip) { _, _ in leave() }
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
  /// The sheet is on the bottom edge, also on a wide window.
  var low = false
  let all: () -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let docked = frame.layout.docked && !low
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
