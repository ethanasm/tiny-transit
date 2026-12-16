import SwiftUI

struct SettingsView: View {
  let onSave: () -> Void
  @Environment(\.dismiss) private var dismiss
  #if DEBUG
  @AppStorage(AppConfig.baseURLKey) private var baseURL = ""
  @AppStorage(AppConfig.fixtureKey) private var fixture = ""
  #endif

  private static var version: String {
    let info = Bundle.main.infoDictionary
    let v = info?["CFBundleShortVersionString"] as? String ?? "?"
    let b = info?["CFBundleVersion"] as? String ?? "?"
    return "\(v) (\(b))"
  }

  var body: some View {
    NavigationStack {
      Form {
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
      .navigationTitle("Settings")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") {
            dismiss()
            #if DEBUG
            onSave()
            #endif
          }
        }
      }
    }
  }
}
