import SwiftUI

/// Everything about what the map shows: which map, its light, the services with each line's drawing
/// beside it, and zoom buttons.
struct MapMenu: View {
  let model: AppModel
  @Binding var allSF: Bool
  @Binding var lighting: Lighting
  let credits: () -> Void
  let widget: () -> Void
  @AppStorage("zoomButtons") private var zoomButtons = false
  @AppStorage(AppConfig.oldHomeKey) private var oldHome = false
  @Environment(\.verticalSizeClass) private var height
  @Environment(\.dismiss) private var dismiss
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        SheetHeader(title: "Map", closeLabel: "Close map menu", closeID: "map-menu-close", close: { dismiss() }) {}
        // Market Street's map is all about times.
        if !model.guest { maps }
        light
        services
        VStack(spacing: 0) {
          Toggle("Zoom buttons", isOn: $zoomButtons).modifier(SwitchRow())
          Hairline()
          // A phone on its side, Market Street and recorded data have one home only.
          if allSF, !model.guest, model.fixture == nil, height != .compact {
            Toggle("New home screen", isOn: Binding(get: { !oldHome }, set: { oldHome = !$0 })).modifier(SwitchRow())
              .accessibilityIdentifier("new-home")
            Hairline()
          }
          // Both are all about times.
          if !model.guest {
            link("Widget & Live Activities", widget).accessibilityIdentifier("map-menu-widget")
            Hairline()
          }
          link("Map and data credits", credits)
        }
      }
      .padding(SheetMetrics.edge)
      .padding(.top, 4)
    }
    .background(Theme.surface)
    .presentationDetents([.fraction(0.76), .large])
    .presentationDragIndicator(.visible)
    .presentationCornerRadius(30)
  }

  /// To a sheet that opens once this one has gone.
  private func link(_ name: String, _ open: @escaping () -> Void) -> some View {
    Button { open(); dismiss() } label: {
      Text(name).font(.rowTitle).foregroundStyle(Theme.ink).frame(maxWidth: .infinity, minHeight: 52, alignment: .leading).contentShape(.rect)
    }
    .buttonStyle(PressScale())
  }

  // MARK: - Which map

  private var maps: some View {
    HStack(alignment: .top, spacing: 12) {
      map("All of San Francisco", image: .mapCity, city: true)
      map("Market Street", image: .mapMarket, city: false)
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Map area")
  }

  private func map(_ name: String, image: ImageResource, city: Bool) -> some View {
    let on = allSF == city
    return Button { allSF = city } label: {
      VStack(alignment: .leading, spacing: 8) {
        Image(image).resizable().scaledToFill()
          .overlay { if scheme == .dark { Theme.navy.opacity(0.55) } }
          .frame(maxWidth: .infinity).frame(height: 96)
          .clipShape(RoundedRectangle(cornerRadius: 16))
          .padding(4)
          .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(on ? Theme.ink : .clear, lineWidth: 3) }
        Text(name).font(.system(.subheadline, weight: on ? .bold : .medium)).foregroundStyle(on ? Theme.ink : Theme.text)
          .multilineTextAlignment(.leading)
          .padding(.leading, 4)
      }
      .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .accessibilityLabel(name)
    .accessibilityAddTraits(on ? .isSelected : [])
    .accessibilityIdentifier(city ? "all-sf" : "market-street")
  }

  // MARK: - Day or night

  private var light: some View {
    VStack(alignment: .leading, spacing: 8) {
      SideBySide(spacing: 0, stackedSpacing: 0) {
        segment("Auto", .auto)
        segment("Day", .day)
        segment("Night", .night)
      }
      .padding(4)
      .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 26))
      .accessibilityElement(children: .contain)
      .accessibilityLabel("Map lighting")
      if lighting == .auto {
        Text("Follows sunrise and sunset in San Francisco.").font(.footnote).foregroundStyle(Theme.muted)
      }
    }
  }

  private func segment(_ name: String, _ value: Lighting) -> some View {
    let on = lighting == value
    return Button { lighting = value } label: {
      Text(name).font(.system(.callout, weight: on ? .bold : .medium)).foregroundStyle(Theme.ink)
        .frame(maxWidth: .infinity, minHeight: 44)
        .background { if on { RoundedRectangle(cornerRadius: 22).fill(Theme.surface).shadow(color: .black.opacity(0.18), radius: 2, y: 1) } }
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  // MARK: - Services

  private var services: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("Services").font(.system(.subheadline, weight: .bold)).foregroundStyle(Theme.ink).accessibilityAddTraits(.isHeader)
      row("Muni Metro", .metro, icon: "muni_icon", drawn: "metro")
      row("Muni buses", .buses, icon: "muni_bus_icon")
      row("Cable cars", .cableCars, spoken: "Muni cable cars", icon: "muni_cablecar_icon", drawn: "cable")
      row("Streetcars", .streetcars, spoken: "Muni Streetcar", icon: "muni_streetcar_icon", drawn: "f")
      row("BART", .bart, icon: "bart_icon", drawn: "bart")
      row("Caltrain", .caltrain, icon: "caltrain_icon", drawn: "train")
      row(RegionalBus.goldenGate.name, .goldenGate, icon: RegionalBus.goldenGate.icon)
      row(RegionalBus.samTrans.name, .samTrans, icon: RegionalBus.samTrans.icon)
      Text("On both maps, in lists and in trips. On All of San Francisco, zoom in for streetcars, cable cars and buses.")
        .font(.footnote).foregroundStyle(Theme.muted).padding(.top, 10)
        .fixedSize(horizontal: false, vertical: true)
      if !model.hiddenAgencies.isEmpty {
        Button("Show all") { model.hiddenAgencies = [] }.buttonStyle(.quiet).padding(.top, 12)
      }
    }
  }

  /// `drawn` is the mode whose line on the map shows beside the switch.
  private func row(_ name: String, _ flag: HiddenAgencies, spoken: String? = nil, icon: String, drawn: String? = nil) -> some View {
    let on = Binding(get: { !model.hiddenAgencies.contains(flag) }, set: { visible in
      if visible { model.hiddenAgencies.remove(flag) } else { model.hiddenAgencies.insert(flag) }
    })
    return VStack(spacing: 0) {
      Toggle(isOn: on) {
        HStack(spacing: 12) {
          Image(icon).resizable().frame(width: 32, height: 32).accessibilityHidden(true)
          Text(name)
          Spacer(minLength: 0)
          if let drawn { RouteSample(mode: drawn).accessibilityHidden(true) }
        }
      }
      .modifier(SwitchRow())
      .accessibilityLabel(spoken ?? name)
      Hairline()
    }
  }
}

private struct SwitchRow: ViewModifier {
  func body(content: Content) -> some View {
    content.font(.rowTitle).foregroundStyle(Theme.ink).tint(Theme.live).frame(minHeight: 52)
  }
}

/// How the map draws a kind of line.
private struct RouteSample: View {
  let mode: String
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let night = scheme == .dark
    Canvas { context, size in
      let path = CGMutablePath()
      path.move(to: CGPoint(x: 5, y: size.height / 2))
      path.addLine(to: CGPoint(x: size.width - 5, y: size.height / 2))
      context.withCGContext { cg in
        cg.setLineCap(.round)
        CityCanvas.drawRoute(cg, path: path, mode: mode, scale: 1, stroke: CityCanvas.ink(mode: mode, night: night),
                             halo: CityCanvas.edge(night: night))
      }
    }
    .frame(width: 44, height: 16)
  }
}
