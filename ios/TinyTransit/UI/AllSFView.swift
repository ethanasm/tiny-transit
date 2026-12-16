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

struct AllSFView: View {
  let state: CityMapState
  let screen: CGSize
  let safe: EdgeInsets
  let store: TransitStore
  let fixture: FixtureKind?
  @Binding var allSF: Bool
  @Binding var lighting: Lighting
  @Binding var settings: Bool
  @Binding var credits: Bool

  @Environment(\.scenePhase) private var phase
  @State private var rail: CityRail?
  @State private var missingMap = false
  @State private var vehicles: [CitySnapshot.Vehicle] = []
  @State private var reconnecting = false

  // Keep the southern terminals above the legend. The drawing continues
  // beneath the controls, but the camera centres the routes in the open area.
  private var viewport: CGSize {
    guard screen.height > screen.width else { return screen }
    return CGSize(width: screen.width, height: screen.height - max(safe.bottom, 14) - 64)
  }

  var body: some View {
    ZStack {
      if let rail {
        TimelineView(.periodic(from: .now, by: 15)) { tick in
          CityMapView(state: state, rail: rail, night: lighting.isNight(at: tick.date), safe: safe,
                      vehicles: vehicles, now: store.serverNow, tileHost: CityTiles.host(fixture: fixture))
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
          if let stop = state.selected { stopCard(stop, rail: rail) }
          else {
            TimelineView(.everyMinute) { tick in
              legend(rail, night: lighting.isNight(at: tick.date))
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
      do { rail = try BundleData.decode(CityRail.self, "sf/rail.json") }
      catch { missingMap = true }
    }
    .task(id: phase == .active ? ObjectIdentifier(store) : nil) {
      guard phase == .active else { return }
      vehicles = []
      reconnecting = false
      guard fixture == nil, let source = store.source as? LiveSource else { return }
      while !Task.isCancelled {
        do {
          let snapshot = try await source.loadCityVehicles()
          guard !Task.isCancelled else { return }
          vehicles = snapshot.vehicles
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
        state.selected = nil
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
    let names = ["metro": "Metro", "cable": "Cable car", "f": "F", "bart": "BART", "train": "Caltrain"]
    return HStack(spacing: 10) {
      ForEach(["metro", "cable", "f", "bart", "train"], id: \.self) { mode in
        if let route = rail.routes.first(where: { $0.mode == mode }) {
          HStack(spacing: 4) {
            Circle().fill(Color(hex: route.stroke(night: night))).frame(width: 9, height: 9)
              .overlay(Circle().stroke(.white, lineWidth: 1))
            Text(names[mode] ?? mode)
          }
        }
      }
    }
    .font(.system(size: 12, weight: .bold))
    .foregroundStyle(Theme.ink)
    .lineLimit(1)
    .minimumScaleFactor(0.7)
    .padding(.horizontal, 14)
    .frame(height: 38)
    .chromeGlass(.capsule)
  }

  private func stopCard(_ stop: CityRail.Stop, rail: CityRail) -> some View {
    HStack(spacing: 8) {
      VStack(alignment: .leading, spacing: 7) {
        Text(stop.name).font(.headline).foregroundStyle(Theme.ink)
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 6) {
            ForEach(stop.lines, id: \.self) { line in
              let route = rail.routes.first { $0.line == line }
              BadgeChip(text: line, color: route?.color ?? "#38556b", textColor: "#ffffff", size: 14)
            }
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
}
