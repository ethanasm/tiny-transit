import SwiftUI

/// The map fills the screen. One sheet over it holds the search, what leaves nearby, trips and
/// vehicles, and one button over it holds the map menu. On a wide window the sheet is a panel
/// beside the map.
struct ContentView: View {
  @Bindable var model: AppModel
  @AppStorage("mapLighting") private var lighting = Lighting.auto
  @AppStorage(AppConfig.oldHomeKey) private var oldHome = false
  @State private var allSF: Bool
  @State private var city = CityMapState()
  @State private var journey = CityJourney()
  @State private var desk: PhoneDesk
  @State private var showMenu = false
  @State private var showAccount = false
  @State private var showCredits = false
  @State private var showWidget = false
  /// The height Market Street's sheet has settled at; 0 beside the map.
  @State private var sheetHeight = 0.0
  @State private var noteHeight = 0.0
  /// Here rather than in the sheet, so a rotation keeps it. The first sheet keeps the height the
  /// rider gave it; every other one starts at its own.
  @State private var homeSnap = Snap.half
  @State private var openSnap = Snap.half
  @Environment(\.scenePhase) private var phase

  init(model: AppModel) {
    self.model = model
    _allSF = State(initialValue: model.opensAllSF)
    _desk = State(initialValue: PhoneDesk(access: model.access))
  }

  var body: some View {
    // Use one sunrise/sunset decision for the art, controls and planner.
    TimelineView(.everyMinute) { tick in
      let night = lighting.isNight(at: tick.date)
      content(night: night)
        .preferredColorScheme(night ? .dark : .light)
    }
  }

  private func content(night: Bool) -> some View {
    GeometryReader { geo in
      let safe = geo.safeAreaInsets
      let screen = CGSize(width: geo.size.width + safe.leading + safe.trailing, height: geo.size.height + safe.top + safe.bottom)
      let home = PhoneLayout(screen: screen, safeTop: safe.top)
      // The free map has no page beside it but its own.
      let phoneHome = model.guest || (allSF && model.fixture == nil && AppConfig.phoneHome(old: oldHome))
      let book = (model.guest ? nil : BookLayout.read(geo)) ?? (phoneHome && home.form == .side ? BookLayout(page: home.page) : nil)
      let layout = ChromeLayout(screen: screen, safe: .init(leading: safe.leading, trailing: safe.trailing), book: book)
      ZStack(alignment: .topLeading) {
        if model.showsPaywall {
          PaywallView(access: model.access, screen: screen, safe: safe, night: night)
        } else if allSF || model.guest {
          AllSFView(state: city, journey: journey, screen: screen, safe: safe, store: model.store, fixture: model.fixture, night: night,
                    hiddenAgencies: model.hiddenAgencies, activities: model.activities, share: model.share, book: book, layout: layout,
                    recents: model.recents, desk: desk, clearRecents: model.clearRecents, billing: model.access.billing, go: goCity, menu: { showMenu = true },
                    account: { showAccount = true }, credits: { showCredits = true }, showServices: showServices,
                    guest: model.guest, closed: { model.freeMapOpen = false }, widgets: model.access.widgets, choosingWidget: $showWidget)
        } else {
          marketStreet(SheetFrame(screen: screen, safe: safe, layout: layout, notes: noteHeight), night: night)
        }
      }
      .ignoresSafeArea()
      .modifier(Modals(model: model, journey: journey, allSF: $allSF, lighting: $lighting, showMenu: $showMenu,
                       showAccount: $showAccount, showCredits: $showCredits,
                       showWidget: $showWidget, searchView: searchView, searchClosed: searchClosed))
    }
    .ignoresSafeArea(.keyboard)
    .alert("Live Activity unavailable", isPresented: Binding(
      get: { model.activities.problem != nil },
      set: { if !$0 { model.activities.problem = nil } }
    )) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(model.activities.problem ?? "")
    }
    // Work out the options as soon as a snapshot lands, not at the next refresh tick.
    .onChange(of: model.store.revision) { _, _ in model.refresh() }
    // From the widget. A trip under way stays, as its stop is what matters now.
    .onOpenURL { url in
      let stop = model.access.widgets.stop(for: url)
      guard stop != nil || (url == WidgetStop.setup && !model.guest), journey.phase != .active, model.followed == nil else { return }
      (showMenu, showAccount, showCredits, showWidget, journey.picker) = (false, false, false, false, nil)
      city.widgetTaps += 1
      allSF = true
      guard let stop else {
        // Any other sheet has to be gone first, or this one is dropped.
        Task {
          try? await Task.sleep(for: .seconds(0.8))
          showWidget = true
        }
        return
      }
      city.requestedWidget = stop
      city.requested = .init(name: stop.name, detail: "", x: stop.x, y: stop.y)
    }
    // The free map is All SF's, and what is open on it stays once they subscribe.
    .onChange(of: model.guest, initial: true) { _, guest in
      if guest { allSF = true }
    }
    // Another All SF trip, or none, ends the last one's Live Activity.
    .onChange(of: journey.id) { old, _ in
      if model.activities.trackedTripId == old { model.activities.end() }
    }
    .onChange(of: SheetKind(model)) { _, _ in openSnap = .half }
    // Someone signed out, and the next person here may be someone else.
    .onChange(of: model.forgotten) { _, _ in
      city.clearSelection()
      city.modeFilter = nil
      city.requested = nil
      city.requestedWidget = nil
      showWidget = false
      if city.camera.size != .zero { city.camera.fit() }
      city.homeOpened = nil
      journey.wanted = nil
      journey.picker = nil
      journey.plan(nil)
      journey.planning.close()
      journey.forgetNearby()
      journey.commutes.clear()
    }
  }

  // MARK: - Where to?

  /// Opens the search from Market Street. All SF opens it itself, already knowing where the phone is.
  private func search(_ step: PickerStep) {
    journey.location.setActive(true)
    journey.picker = step
  }

  private func searchClosed() {
    journey.wanted = nil
    journey.planning.choosing = false
    if !allSF { journey.location.setActive(false) }
  }

  private func searchView(_ step: PickerStep) -> SearchView {
    SearchView(model: model, journey: journey, step: step, onMarket: !allSF, plan: planCity, board: { station in
      city.requested = station
      allSF = true
    })
  }

  private func planCity(_ pair: CityJourney.Pair) {
    guard !model.guest else { return }
    // The phone's planning has the search only for its ends.
    if allSF, journey.planning.choosing { return journey.planning.set(from: pair.from, to: pair.to) }
    city.clearSelection()
    city.modeFilter = nil
    journey.ask(pair)
    allSF = true
  }

  /// To a recent place from the one in view, on All SF when it isn't on Market Street.
  private func go(to recent: SearchPlace) {
    guard let here = model.here else { return search(.from) }
    if let place = recent.corridor.flatMap({ model.place($0) }) { return model.go(to: place) }
    Task {
      let start = SearchPlace(here)
      guard let from = await journey.cityPlace(start, among: model.places), let to = await journey.cityPlace(recent, among: model.places),
            from.point != to.point else { return search(.to) }
      model.remember([recent, start])
      planCity(.init(from: from, to: to))
    }
  }

  /// To a recent place on All SF from where the rider is, once that is known.
  private func goCity(to recent: SearchPlace) {
    guard let here = journey.location.place else {
      journey.wanted = recent
      journey.location.request(center: false)
      journey.picker = .from
      return
    }
    Task {
      guard let to = await journey.cityPlace(recent, among: model.places), to.point != here.point else {
        journey.picker = .to
        return
      }
      model.remember([recent])
      planCity(.init(from: here, to: to))
    }
  }

  /// Turns on every service at a stop, for a rider who finds none of them there.
  private func showServices(at stop: CityRail.Stop, on rail: CityRail) {
    for service in rail.services(at: stop, hidden: []) {
      if let flag = HiddenAgencies.flag(mode: service.mode) { model.hiddenAgencies.remove(flag) }
    }
    if rail.isBusStop(stop) { model.hiddenAgencies.remove(.buses) }
  }

  // MARK: - Market Street

  @ViewBuilder private func map(night: Bool, cover: MapCover) -> some View {
    if let scene = model.scene {
      MapView(scene: scene, cover: cover)
        .id(ObjectIdentifier(scene))
        .task(id: night) { await scene.setNight(night) }
        .task(id: phase) {
          if phase == .active { await model.pollMarketBuses(on: scene) }
        }
    } else {
      Theme.navy
      Group {
        if let error = model.setupError {
          Text(error).foregroundStyle(.white)
        } else {
          ProgressView().tint(.white)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }

  private func marketStreet(_ frame: SheetFrame, night: Bool) -> some View {
    ZStack(alignment: .topLeading) {
      map(night: night, cover: cover(frame))
      if frame.layout.corner == 0 { Theme.surface.frame(width: frame.layout.mapLeft, height: frame.screen.height) }
      if model.scene != nil {
        overMap(frame)
        marketSheet(frame)
      }
    }
  }

  private func marketSheet(_ frame: SheetFrame) -> some View {
    let kind = SheetKind(model)
    return MapSheet(kind: kind, frame: frame, contentID: "\(kind)\(model.card?.vehicleId ?? model.here?.id ?? "")",
                    snap: kind == .home ? $homeSnap : $openSnap, settled: { sheetHeight = $0 }, credits: { showCredits = true }) {
      planner(.header)
    } content: {
      planner(.body)
    } footer: {
      planner(.footer)
    }
    .accessibilityAction(.escape) {
      switch kind {
      case .vehicle: model.closeCard()
      case .follow: model.endRide()
      case .results: model.backToDepartures()
      default: break
      }
    }
  }

  private func planner(_ part: SheetPart) -> some View {
    PlannerContent(model: model, planner: journey.planner, choose: search, go: go, account: { showAccount = true }, part: part)
  }

  @ViewBuilder private func overMap(_ frame: SheetFrame) -> some View {
    let layout = frame.layout
    let top = max(frame.safe.top, 14)
    let kind = SheetKind(model)
    let controls = kind.showsControls ? MapControls.size + 14 : 0
    let bottom = frame.top(of: sheetHeight) - (layout.docked ? max(frame.safe.bottom, 14) + StripChrome.credit : 14)
    let strip = StripChrome(kind: kind, open: bottom - top)
    if kind.showsControls {
      MapControls(hidden: model.hiddenAgencies, menu: { showMenu = true })
        .offset(x: layout.mapRight - MapControls.margin - MapControls.size, y: top)
    }
    VStack(spacing: 0) {
      if let note = StatusPill.text(model) { StatusPill(text: note) }
    }
    .onGeometryChange(for: Double.self) { $0.size.height } action: { noteHeight = $0 }
    .padding(.horizontal, MapControls.size + MapControls.margin + 6)
    .frame(width: max(1, layout.mapRight - layout.mapLeft))
    .offset(x: layout.mapLeft, y: top)
    if strip.edgeControl {
      edgeControl
        .frame(width: 220, height: max(1, bottom - top - controls))
        .offset(x: layout.mapRight - 220 - MapControls.margin - 4, y: top + controls)
    }
    if strip.credit {
      let room = frame.top(of: sheetHeight) - top
      let fit = ControlsFit(room: room, locate: false, zoom: false)
      CreditPlace(frame: frame, sheet: sheetHeight, short: kind.showsControls && !layout.docked && fit.shortCredit(room: room)) { showCredits = true }
    }
  }

  @ViewBuilder private var edgeControl: some View {
    if let rail = model.rail, let follow = model.follow {
      CorridorRail(rail: rail, follow: follow)
    } else if let corridor = model.corridor, let scene = model.scene {
      MarketSlider(corridor: corridor, scene: scene)
    }
  }

  /// The sheet or the panel covers the map: it may slide under them, and "the middle" means the
  /// middle of what they leave open. At its tallest the sheet leaves the map where it was.
  private func cover(_ frame: SheetFrame) -> MapCover {
    let (safe, layout) = (frame.safe, frame.layout)
    let bottom = layout.docked ? 0 : min(sheetHeight, frame.screen.height * 0.6)
    return MapCover(insets: .init(top: max(safe.top, 14), bottom: bottom, left: layout.docked ? layout.mapLeft : 0, right: safe.trailing),
                    docked: layout.docked)
  }
}

/// The search, the map menu, the account and the credits.
private struct Modals: ViewModifier {
  let model: AppModel
  @Bindable var journey: CityJourney
  @Binding var allSF: Bool
  @Binding var lighting: Lighting
  @Binding var showMenu: Bool
  @Binding var showAccount: Bool
  @Binding var showCredits: Bool
  @Binding var showWidget: Bool
  let searchView: (PickerStep) -> SearchView
  let searchClosed: () -> Void
  @State private var thanks: Thanks?
  /// Opens once the map menu is gone, as two sheets can't show at once.
  @State private var creditsNext = false
  @State private var widgetNext = false

  func body(content: Content) -> some View {
    content
      .sheet(item: $journey.picker, onDismiss: searchClosed) { searchView($0) }
      .sheet(isPresented: $showMenu, onDismiss: {
        if creditsNext { (creditsNext, showCredits) = (false, true) }
        // Its sheet is All SF's, which knows the stops.
        if widgetNext { (widgetNext, allSF, showWidget) = (false, true, true) }
      }) {
        MapMenu(model: model, allSF: $allSF, lighting: $lighting, credits: { creditsNext = true },
                widget: { widgetNext = true })
      }
      .sheet(isPresented: $showAccount) { NavigationStack { AccountView(access: model.access, model: model, closes: true) } }
      .sheet(isPresented: $showCredits) { CreditsSheet() }
      .sheet(item: $thanks, onDismiss: { model.access.thanks = nil }) { ThanksView(access: model.access, offersSignIn: !model.access.signedIn, thanks: $0) }
      .task(id: model.access.thanks) {
        // The paywall's own sheet has to be gone first, or this one is dropped.
        if model.access.thanks != nil { try? await Task.sleep(for: .seconds(0.8)) }
        if !Task.isCancelled { thanks = model.access.thanks }
      }
  }
}
