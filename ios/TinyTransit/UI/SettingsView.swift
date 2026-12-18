import SwiftUI

struct SettingsView: View {
  let model: AppModel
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

  private func agency<Icon: View>(_ name: String, detail: String, _ flag: HiddenAgencies,
                                  @ViewBuilder icon: () -> Icon) -> some View {
    let shown = Binding(
      get: { !model.hiddenAgencies.contains(flag) },
      set: { visible in
        if visible { model.hiddenAgencies.remove(flag) }
        else { model.hiddenAgencies.insert(flag) }
      })
    let badge = icon()
    return Toggle(isOn: shown) {
      HStack(spacing: 12) {
        badge.frame(width: 32).accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 3) {
          Text(name)
          Text(detail).font(.subheadline).foregroundStyle(.secondary)
        }
      }
    }
  }

  private func regional(_ bus: RegionalBus) -> some View {
    agency(bus.name, detail: "All SF only", bus.flag) {
      Image(bus.icon).resizable().frame(width: 28, height: 28)
    }
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          agency("Muni", detail: "Buses, Metro, streetcars and cable cars", .muni) {
            Image(systemName: "bus.fill").font(.title2).foregroundStyle(.red)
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
          Text("Vehicles on map")
        } footer: {
          Text("Applies to both maps. Zoom in for buses, or show only regional buses to see them citywide. Routes, arrivals and trip planning stay available.")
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
        Section("About") {
          NavigationLink("Data and map credits") { CreditsView() }
          Link("Privacy policy", destination: AppConfig.defaultBaseURL.appending(path: "privacy"))
          Link("Support", destination: AppConfig.defaultBaseURL.appending(path: "support"))
          LabeledContent("Version", value: Self.version)
        }
      }
      #if DEBUG
      .onChange(of: fixture) { _, _ in dataChanged = true }
      .onChange(of: baseURL) { _, _ in dataChanged = true }
      #endif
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
