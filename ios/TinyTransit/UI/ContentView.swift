import SwiftUI

/// The map with its chrome. On a phone-width window the planner is a glass sheet that snaps to a
/// peek, half and nearly full height, with the top bar, slider and pills floating over the map in
/// Liquid Glass. On a wide window (an unfolded iPhone Duo, or landscape) the planner docks in a
/// glass side panel beside the map and a vehicle's card floats over the map, as the page does at
/// 960 px and wider.
struct ContentView: View {
  @Bindable var model: AppModel
  @AppStorage("mapLighting") private var lighting = Lighting.auto
  @State private var allSF: Bool
  @State private var city = CityMapState()
  @State private var journey = CityJourney()
  @State private var showSettings = false
  @State private var showCredits = false
  @State private var topBarBottom = 0.0
  @State private var sheetTop = 0.0
  /// Here rather than in the sheet, so a rotation to the docked layout and back keeps it.
  @State private var sheetSnap = Snap.half
  @Environment(\.scenePhase) private var phase
  @Environment(\.horizontalSizeClass) private var sizeClass

  init(model: AppModel) {
    self.model = model
    _allSF = State(initialValue: model.opensAllSF)
  }

  var body: some View {
    // Use one sunrise/sunset decision for the art, controls and planner,
    // even when a full sheet hides the lighting menu.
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
      let book = BookLayout.read(geo)
      let layout = ChromeLayout(
        screen: screen, safe: .init(leading: safe.leading, trailing: safe.trailing),
        regularWidth: sizeClass == .regular, book: book)
      let cover = mapCover(docked: layout.docked, screen: screen, safeTop: safe.top, left: layout.mapLeft, right: safe.trailing)
      ZStack(alignment: .topLeading) {
        if model.showsPaywall {
          PaywallView(access: model.access, screen: screen, safe: safe, night: night)
        } else if allSF {
          AllSFView(state: city, journey: journey, screen: screen, safe: safe, store: model.store, fixture: model.fixture, night: night,
                    hiddenAgencies: model.hiddenAgencies, activities: model.activities, book: book,
                    allSF: $allSF, lighting: $lighting, settings: $showSettings, credits: $showCredits)
        } else {
          map(night: night, cover: cover)
          if model.scene != nil {
            if layout.docked {
              dockedChrome(screen: screen, safe: safe, layout: layout)
            } else {
              narrowChrome(screen: screen, safe: safe)
            }
          }
        }
      }
      .ignoresSafeArea()
      .modifier(Modals(model: model, journey: journey, showSettings: $showSettings, showCredits: $showCredits,
                       searchView: searchView, searchClosed: searchClosed))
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
    // Another All SF trip, or none, ends the last one's Live Activity.
    .onChange(of: journey.id) { old, _ in
      if model.activities.trackedTripId == old { model.activities.end() }
    }
    // Each kind of content opens at half.
    .onChange(of: SheetKind(model)) { _, _ in sheetSnap = .half }
  }

  // MARK: - Where to?

  /// Opens the search from Market Street. All SF opens it itself, already knowing where the phone is.
  private func search(_ step: PickerStep) {
    journey.location.setActive(true)
    journey.picker = step
  }

  private func searchClosed() {
    if !allSF { journey.location.setActive(false) }
  }

  private func searchView(_ step: PickerStep) -> SearchView {
    SearchView(model: model, journey: journey, step: step, onMarket: !allSF, plan: planCity, board: { station in
      city.requested = station
      allSF = true
    })
  }

  private func planCity(_ pair: CityJourney.Pair) {
    city.clearSelection()
    city.modeFilter = nil
    journey.plan(pair)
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

  // MARK: - Map

  @ViewBuilder private func map(night: Bool, cover: MapCover) -> some View {
    if let scene = model.scene {
      MapView(scene: scene, cover: cover)
        .id(ObjectIdentifier(scene))
        .task(id: night) { await scene.setNight(night) }
        .task(id: phase) {
          if phase == .active { await model.pollMarketBuses(on: scene) }
        }
    } else {
      Color(red: 0x3b / 255, green: 0x3f / 255, blue: 0x47 / 255)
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

  // MARK: - Phone width

  @ViewBuilder private func narrowChrome(screen: CGSize, safe: EdgeInsets) -> some View {
    let side = 12.0
    TopBar(model: model, choose: search, go: go, settings: { showSettings = true })
      .onGeometryChange(for: Double.self) { $0.frame(in: .global).maxY } action: { topBarBottom = $0 }
      .padding(.top, safe.top + 2)
      .padding(.leading, safe.leading + side)
      .padding(.trailing, safe.trailing + side)

    // The slider, or the rail while following, between the top bar and the sheet.
    let strip = StripChrome(kind: SheetKind(model), open: (sheetTop > 0 ? sheetTop : screen.height) - topBarBottom)
    let top = topBarBottom + 44
    let bottom = (sheetTop > 0 ? sheetTop : screen.height) - 14
    if bottom - top > 52 {
      HStack(alignment: .top, spacing: 8) {
        LightingMenu(mode: $lighting)
        MapSwitch(allSF: $allSF)
        Spacer(minLength: 0)
        if let note = StatusPill.text(model) { StatusPill(text: note).multilineTextAlignment(.center) }
      }
      .padding(.leading, safe.leading + side)
      .padding(.trailing, safe.trailing + side)
      .offset(y: topBarBottom + 8)
    }
    if strip.edgeControl {
      edgeControl
        .frame(width: 220, height: bottom - top)
        .position(x: screen.width - safe.trailing - 110 - 4, y: (top + bottom) / 2)
    }

    // Not over the vehicle in the strip a card or the following view leaves open; the credits
    // are also in Settings.
    if strip.credits {
      CreditsLine { showCredits = true }
        .fixedSize()
        .padding(.leading, safe.leading + side)
        .offset(y: sheetTop - Opening.creditsHeight)
    }

    GlassSheet(kind: SheetKind(model), screen: screen, topLimit: topBarBottom, snap: $sheetSnap) {
      PlannerContent(model: model, planner: journey.planner, choose: search, part: .header)
    } content: {
      PlannerContent(model: model, planner: journey.planner, choose: search, part: .body)
    } footer: {
      PlannerContent(model: model, planner: journey.planner, choose: search, part: .footer)
    }
    .onGeometryChange(for: Double.self) { $0.frame(in: .global).minY } action: { sheetTop = $0 }
    .padding(.leading, safe.leading + 8)
    .padding(.trailing, safe.trailing + 8)
    .padding(.bottom, 8)
    .frame(width: screen.width, height: screen.height, alignment: .bottom)
  }

  @ViewBuilder private var edgeControl: some View {
    if let rail = model.rail, let follow = model.follow {
      CorridorRail(rail: rail, follow: follow)
    } else if let corridor = model.corridor, let scene = model.scene {
      MarketSlider(corridor: corridor, scene: scene)
    }
  }

  // MARK: - Wide

  @ViewBuilder private func dockedChrome(screen: CGSize, safe: EdgeInsets, layout: ChromeLayout) -> some View {
    let margin = ChromeLayout.margin
    let top = max(safe.top, margin)
    let bottom = max(safe.bottom, margin)
    let panel = layout.panelWidth
    let mapLeft = layout.mapLeft
    let right = layout.mapRight
    // The card floats over the map where there is room for it beside the slider, else it takes the panel.
    let floatCard = layout.floatCard
    VStack(alignment: .leading, spacing: 12) {
      TopBar(model: model, choose: search, go: go, settings: { showSettings = true })
      ScrollView {
        PlannerContent(model: model, planner: journey.planner, choose: search, showCard: !floatCard)
          .padding(.horizontal, 4)
          .padding(.bottom, 12)
      }
      .scrollIndicators(.hidden)
      CreditsLine { showCredits = true }
    }
    .padding(12)
    .frame(width: panel, height: screen.height - top - bottom, alignment: .top)
    .background(Theme.sheetWash, in: RoundedRectangle(cornerRadius: 34, style: .continuous))
    .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 34, style: .continuous))
    .offset(x: safe.leading + margin, y: top)

    if let note = StatusPill.text(model) {
      let besideSwitch = right - mapLeft >= 475
      StatusPill(text: note)
        .frame(width: right - mapLeft - margin - (besideSwitch ? 0 : 50), alignment: .trailing)
        .offset(x: mapLeft + margin, y: top + (besideSwitch ? 5 : 53))
    }
    HStack(spacing: 8) {
      LightingMenu(mode: $lighting)
      MapSwitch(allSF: $allSF)
    }
    .offset(x: mapLeft + margin, y: top)
    edgeControl
      .frame(width: 220, height: max(0, screen.height - top - bottom - 60))
      .offset(x: right - 220, y: top + 44)

    if floatCard, let card = model.card {
      let w = ChromeLayout.cardWidth
      let start = top + 44
      // The sheet the card has on All SF, which scrolls once its lists are open.
      GlassSheet(kind: .side, screen: CGSize(width: screen.width, height: screen.height - bottom + SheetMetrics.inset), topLimit: start,
                 snap: .constant(.full)) {
        MarketCard(model: model, planner: journey.planner, card: card, part: .header)
      } content: {
        MarketCard(model: model, planner: journey.planner, card: card, part: .body)
      } footer: {
        MarketCard(model: model, planner: journey.planner, card: card, part: .footer)
      }
      .frame(width: w)
      .offset(x: right - 56 - w, y: start)
      .id(card.vehicleId)
      .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .topTrailing)))
    }
  }

  // MARK: - Insets

  /// The top bar and the sheet (or the docked panel) cover the map: it may slide under them, and
  /// "the middle" means the middle of what they leave open.
  private func mapCover(docked: Bool, screen: CGSize, safeTop: Double, left: Double, right: Double) -> MapCover {
    if docked { return MapCover(insets: .init(top: safeTop, bottom: 0, left: left, right: right), docked: true) }
    let bottom = sheetTop > 0 ? max(0, screen.height - sheetTop) : 0
    return MapCover(insets: .init(top: topBarBottom, bottom: bottom, right: right), docked: false)
  }
}

/// The search, settings and credits.
private struct Modals: ViewModifier {
  let model: AppModel
  @Bindable var journey: CityJourney
  @Binding var showSettings: Bool
  @Binding var showCredits: Bool
  let searchView: (PickerStep) -> SearchView
  let searchClosed: () -> Void
  @State private var thanks: Thanks?

  func body(content: Content) -> some View {
    content
      .sheet(item: $journey.picker, onDismiss: searchClosed) { searchView($0) }
      .sheet(isPresented: $showSettings) { SettingsView(model: model) }
      .sheet(isPresented: $showCredits) { CreditsSheet() }
      .sheet(item: $thanks, onDismiss: { model.access.thanks = nil }) { ThanksView(access: model.access, offersSignIn: !model.access.signedIn, thanks: $0) }
      .task(id: model.access.thanks) {
        // The paywall's own sheet has to be gone first, or this one is dropped.
        if model.access.thanks != nil { try? await Task.sleep(for: .seconds(0.8)) }
        if !Task.isCancelled { thanks = model.access.thanks }
      }
  }
}
