import SwiftUI

struct LightingMenu: View {
  @Binding var mode: Lighting

  var body: some View {
    TimelineView(.everyMinute) { tick in
      let night = mode.isNight(at: tick.date)
      Menu {
        Section("Lighting") {
          Picker("Map lighting", selection: $mode) {
            Label("Auto", systemImage: "circle.lefthalf.filled").tag(Lighting.auto)
            Label("Day", systemImage: "sun.max").tag(Lighting.day)
            Label("Night", systemImage: "moon.stars").tag(Lighting.night)
          }
          .pickerStyle(.inline)
          Text("Auto follows sunrise and sunset in San Francisco.")
        }
      } label: {
        Image(systemName: night ? "moon.stars.fill" : "sun.max.fill")
          .font(.system(size: 17, weight: .semibold))
          .foregroundStyle(Theme.ink)
          .frame(width: 44, height: 44)
          .contentShape(.circle)
          .chromeGlass(.circle, interactive: true)
      }
      .accessibilityLabel("Map lighting")
      .accessibilityValue(mode == .auto ? (night ? "Auto, night" : "Auto, day") : mode.rawValue.capitalized)
    }
  }
}
