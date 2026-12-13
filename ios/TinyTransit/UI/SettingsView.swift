import SwiftUI

struct SettingsView: View {
  let onSave: () -> Void
  @Environment(\.dismiss) private var dismiss
  @AppStorage(AppConfig.baseURLKey) private var baseURL = AppConfig.defaultBaseURL.absoluteString
  @AppStorage(AppConfig.fixtureKey) private var fixture = ""

  var body: some View {
    NavigationStack {
      Form {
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
          TextField("Server", text: $baseURL)
            .keyboardType(.URL)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
        } header: {
          Text("Server")
        } footer: {
          Text("The Worker serving /api/static and /api/snapshot. npm run dev:worker listens on localhost:8787; on a phone use the Mac's address.")
        }
      }
      .navigationTitle("Settings")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") {
            dismiss()
            onSave()
          }
        }
      }
    }
  }
}
