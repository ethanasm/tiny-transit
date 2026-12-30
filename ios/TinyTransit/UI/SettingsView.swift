import SwiftUI

struct SettingsView: View {
  let model: AppModel
  @State private var muniExpanded = false
  @Environment(\.dismiss) private var dismiss
  #if DEBUG
  @AppStorage(AppConfig.baseURLKey) private var baseURL = ""
  @AppStorage(AppConfig.fixtureKey) private var fixture = ""
  @State private var dataChanged = false
  #endif

  private static var version: String {
    let info = Bundle.main.infoDictionary
    let v = info?["CFBundleShortVersionString"] as? String ?? "?"
    let b = info?["CFBundleVersion"] as? String ?? "?"
    return "\(v) (\(b))"
  }

  private func visible(_ flag: HiddenAgencies) -> Binding<Bool> {
    Binding(
      get: { !model.hiddenAgencies.contains(flag) },
      set: { visible in
        if visible { model.hiddenAgencies.remove(flag) }
        else { model.hiddenAgencies.insert(flag) }
      })
  }

  private func agency<Icon: View>(_ name: String, detail: String, _ flag: HiddenAgencies,
                                  @ViewBuilder icon: () -> Icon) -> some View {
    let badge = icon()
    return Toggle(isOn: visible(flag)) {
      HStack(spacing: 12) {
        badge.frame(width: 32).accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 3) {
          Text(name)
          Text(detail).font(.subheadline).foregroundStyle(.secondary)
        }
      }
    }
  }

  private var muniRow: some View {
    let count = model.hiddenAgencies.visibleMuniCount
    let summary = count == 4 ? "All vehicle types" : count == 0 ? "No vehicle types" : "\(count) of 4 vehicle types"
    let mark = count == 4 ? "checkmark.circle.fill" : count == 0 ? "circle" : "minus.circle.fill"
    return HStack(spacing: 8) {
      Button {
        withAnimation { muniExpanded.toggle() }
      } label: {
        HStack(spacing: 12) {
          Image(systemName: "bus.fill").font(.title2).foregroundStyle(.red).frame(width: 32)
          VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
              Text("Muni")
              Image(systemName: muniExpanded ? "chevron.down" : "chevron.forward")
                .font(.caption.bold()).foregroundStyle(.secondary)
            }
            Text(summary).font(.subheadline).foregroundStyle(.secondary)
          }
          Spacer(minLength: 0)
        }
        .frame(minHeight: 44)
        .contentShape(.rect)
      }
      .accessibilityLabel("Muni vehicle types")
      .accessibilityValue(muniExpanded ? "Expanded" : "Collapsed")
      Button { model.hiddenAgencies.toggleMuni() } label: {
        Image(systemName: mark).font(.title2)
          .foregroundStyle(count == 0 ? Color.secondary : Color.accentColor)
          .frame(width: 50, height: 44)
          .contentShape(.rect)
      }
      .accessibilityLabel("Muni")
      .accessibilityValue(summary)
      .accessibilityHint(count == 4 ? "Hide all Muni vehicles" : "Show all Muni vehicles")
    }
    .buttonStyle(.plain)
  }

  private func regional(_ bus: RegionalBus) -> some View {
    agency(bus.name, detail: "Regional buses", bus.flag) {
      Image(bus.icon).resizable().frame(width: 28, height: 28)
    }
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          muniRow
          if muniExpanded {
            Group {
              Toggle("Metro", isOn: visible(.metro))
                .accessibilityLabel("Muni Metro")
              Toggle("Buses", isOn: visible(.buses))
                .accessibilityLabel("Muni buses")
              Toggle("Cable cars", isOn: visible(.cableCars))
                .accessibilityLabel("Muni cable cars")
              Toggle("Streetcar", isOn: visible(.streetcars))
                .accessibilityLabel("Muni Streetcar")
            }
            .padding(.leading, 44)
          }
          agency("BART", detail: "Trains", .bart) {
            Image(systemName: "tram.fill").font(.title2).foregroundStyle(.blue)
          }
          agency("Caltrain", detail: "All SF only", .caltrain) {
            BadgeChip(text: "CT", color: "#c21e2d", textColor: "#ffffff")
          }
          regional(.goldenGate)
          regional(.samTrans)
          Button("Show all") { model.hiddenAgencies = [] }
            .disabled(model.hiddenAgencies.isEmpty)
        } header: {
          Text("Vehicles and services")
        } footer: {
          Text("Filters apply to both maps, arrivals and trip options. On All SF, zoom in for streetcars, cable cars and buses, or show only regional buses.")
        }
        #if DEBUG
        Section {
          Picker("Data", selection: $fixture) {
            Text("Live, from the server").tag("")
            Text("Recorded snapshot").tag(FixtureKind.recorded.rawValue)
            Text("Hand-placed sample").tag(FixtureKind.sample.rawValue)
          }
        } footer: {
          Text("Recorded and sample data replay a bundled snapshot, like the web page's ?fixture=1.")
        }
        Section {
          TextField("Server", text: $baseURL, prompt: Text(AppConfig.defaultBaseURL.absoluteString))
            .keyboardType(.URL)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
        } header: {
          Text("Server")
        } footer: {
          Text("Leave blank for the live server. For npm run dev:worker, enter http://localhost:8787 in the simulator or the Mac's address on a phone.")
        }
        #endif
        // Only once the server says that payment is switched on.
        if model.access.billing {
          Section {
            NavigationLink("Account and subscription") { AccountView(access: model.access) }
          }
        }
        Section("About") {
          NavigationLink("Data and map credits") { CreditsView() }
          Link("Privacy policy", destination: AppConfig.defaultBaseURL.appending(path: "privacy"))
          Link("Terms", destination: AppConfig.defaultBaseURL.appending(path: "terms"))
          Link("Support", destination: AppConfig.defaultBaseURL.appending(path: "support"))
          LabeledContent("Version", value: Self.version)
        }
      }
      #if DEBUG
      .onChange(of: fixture) { _, _ in dataChanged = true }
      .onChange(of: baseURL) { _, _ in dataChanged = true }
      #endif
      .task { await model.access.loadAccount() }
      .navigationTitle("Settings")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") {
            dismiss()
            #if DEBUG
            if dataChanged { model.reconfigure() }
            #endif
          }
        }
      }
    }
  }
}

struct MapSettingsButton: View {
  let hidden: HiddenAgencies
  var size: CGFloat = 44
  var tint: Color = Theme.ink
  let action: () -> Void

  var body: some View {
    GlassIconButton(systemImage: "gearshape.fill", tint: tint, size: size, label: "Settings", action: action)
      .overlay(alignment: .topTrailing) {
        if !hidden.isEmpty {
          Circle().fill(Theme.blue)
            .overlay(Circle().strokeBorder(Theme.onBlue, lineWidth: 1.5))
            .frame(width: 12, height: 12)
            .padding(2)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
      }
      .accessibilityValue(hidden.isEmpty ? "" : "Vehicle filters active")
  }
}
