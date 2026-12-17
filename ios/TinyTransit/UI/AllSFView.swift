import SwiftUI

struct MapSwitch: View {
  @Binding var allSF: Bool

  var body: some View {
    HStack(spacing: 0) {
      segment("Market Street", city: false)
      segment("All SF", city: true)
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

  // Keep the southern terminals above the legend. The drawing continues
  // beneath the controls, but the camera centres the routes in the open area.
  private var viewport: CGSize {
    guard screen.height > screen.width else { return screen }
    return CGSize(width: screen.width, height: screen.height - max(safe.bottom, 14) - 64)
  }

  var body: some View {
    let placement = CityCardPlacement(screen: screen, safe: safe, card: vehicleCardSize)
    ZStack {
      if let rail {
        TimelineView(.periodic(from: .now, by: 15)) { _ in
          CityMapView(state: state, rail: rail, bus: bus, styles: styles, night: night, safe: safe,
                      vehicles: vehicles, now: store.serverNow, tileHost: CityTiles.host(fixture: fixture),
                      placement: placement)
            .id(fixture)
        }
      } else if missingMap {
        Text("The All SF map is missing from the app bundle.")
      } else {
        ProgressView()
      }
      VStack(spacing: 12) {
        HStack(spacing: 8) {
          LightingMenu(mode: $lighting)
          Spacer(minLength: 0)
          MapSwitch(allSF: $allSF)
          Spacer(minLength: 0)
          GlassIconButton(systemImage: "gearshape.fill", size: 44, label: "Settings") { settings = true }
        }
        HStack(alignment: .top) {
          zoomControls
          Spacer()
          if reconnecting { StatusPill(text: "Reconnecting…") }
        }
        Spacer(minLength: 0)
        if let rail {
          TimelineView(.periodic(from: .now, by: 15)) { _ in
            if let stop = state.selected {
              stopCard(stop, rail: rail)
            } else if let id = state.vehicleID,
                      let vehicle = vehicles.first(where: { $0.key == id && $0.opacity(at: store.serverNow) > 0 }) {
              vehicleCard(vehicle)
                .onGeometryChange(for: CGSize.self) { $0.size } action: { vehicleCardSize = $0 }
                .offset(y: state.cardRaised ? placement.raised.minY - placement.bottom.minY : 0)
            } else {
              legend(rail, night: night)
            }
          }
        }
        CreditsLine { credits = true }
      }
      .padding(.leading, safe.leading + 12)
      .padding(.trailing, safe.trailing + 12)
      .padding(.top, max(safe.top + 2, 8))
      .padding(.bottom, max(safe.bottom, 14))
    }
    .frame(width: screen.width, height: screen.height)
    .onChange(of: viewport, initial: true) { _, size in state.camera.resize(size) }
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
      state.vehicleID = nil
      reconnecting = false
      guard fixture == nil, let source = store.source as? LiveSource else { return }
      while !Task.isCancelled {
        do {
          let snapshot = try await source.loadCityVehicles()
          guard !Task.isCancelled else { return }
          vehicles = snapshot.vehicles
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
    let names = ["metro": "Metro", "bart": "BART", "train": "Caltrain", "cable": "Cable car", "f": "F streetcar"]
    return HStack(spacing: 1) {
      ForEach(["metro", "bart", "train", "cable", "f"], id: \.self) { mode in
        if rail.routes.contains(where: { $0.mode == mode }) {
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

  private func stopCard(_ stop: CityRail.Stop, rail: CityRail) -> some View {
    HStack(spacing: 8) {
      VStack(alignment: .leading, spacing: 7) {
        Text(stop.name).font(.headline).foregroundStyle(Theme.ink)
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 6) {
            ForEach(rail.lines(at: stop), id: \.self) { line in badge(line, size: 14) }
          }
        }
        .scrollBounceBehavior(.basedOnSize)
      }
      Button { state.selected = nil } label: {
        Image(systemName: "xmark.circle.fill").font(.title2).foregroundStyle(Theme.subtle)
          .frame(width: 44, height: 44)
      }
      .accessibilityLabel("Close stop")
    }
    .padding(.leading, 20)
    .padding(.trailing, 8)
    .padding(.vertical, 14)
    .frame(maxWidth: 420)
    .chromeGlass(.rect(cornerRadius: 26))
  }

  private func badge(_ line: String, size: CGFloat) -> some View {
    let style = CityBadge(line: line, styles: styles)
    return BadgeChip(text: style.text, color: style.color, textColor: style.textColor, size: size)
      .accessibilityLabel(styles[line]?.name ?? line)
  }

  private func vehicleCard(_ vehicle: CitySnapshot.Vehicle) -> some View {
    let bart = BadgeShape.bartLabels[vehicle.line] != nil
    let age = max(0, Int(store.serverNow - vehicle.time))
    let busName = bus.routes.first { $0.line == vehicle.line }?.name
    let name = styles[vehicle.line]?.name ?? busName ?? vehicle.line
    let direction = vehicle.destination.map { $0.lowercased().hasSuffix("bound") ? $0 : "To " + $0 } ?? vehicle.heading
    let label = bart ? "BART · " + name : name
    return HStack(spacing: 12) {
      badge(vehicle.line, size: 18)
      VStack(alignment: .leading, spacing: 4) {
        Text(label).font(.headline).lineLimit(1).foregroundStyle(Theme.ink)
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
    .padding(.vertical, 14)
    .frame(maxWidth: 420)
    .chromeGlass(.rect(cornerRadius: 26))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("vehicle-card")
  }
}
