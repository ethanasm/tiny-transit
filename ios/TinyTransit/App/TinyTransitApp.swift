import SwiftUI

@main
struct TinyTransitApp: App {
  @State private var model = AppModel()
  @Environment(\.scenePhase) private var phase

  var body: some Scene {
    WindowGroup {
      ContentView(model: model)
        .onChange(of: phase, initial: true) { _, phase in
          // Poll only while the app is in front, as the page does while visible.
          if phase == .active { model.start() } else { model.stop() }
          // They may have paid on the website since.
          if phase == .active, model.access.locked { Task { await model.access.recheck() } }
        }
        .onChange(of: model.showsPaywall) { _, _ in
          if phase == .active { model.start() }
        }
    }
  }
}
