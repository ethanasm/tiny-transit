"""Set up example journeys and user selections on the ephemeral macOS runner only.

Run before building the Release simulator configuration. Use the normal release
views and real routing engine, with a fixed map clock to match the status bar.
"""
from pathlib import Path


def replace(path, old, new):
    file = Path('ios/TinyTransit') / path
    text = file.read_text()
    assert text.count(old) == 1, path
    file.write_text(text.replace(old, new))


replace('UI/ContentView.swift', '@State private var showSettings = false',
        '@State private var showSettings = ["settings", "filters"].contains(AppConfig.fixtureValue("cityShot") ?? "")')
replace('UI/SettingsView.swift', '@State private var muniExpanded = false',
        '@State private var muniExpanded = AppConfig.fixtureValue("cityShot") == "filters"')
replace('Data/TransitStore.swift', 'var serverNow: Double { clock.now() }',
        'var serverNow: Double { 1797529260 }')  # 09:41, San Francisco
hook = '      guard fixture == nil, let source = store.source as? LiveSource else { return }'
replace('UI/AllSFView.swift', hook,
        '      if let shot = AppConfig.fixtureValue("cityShot") { await sampleScreen(shot); return }\n' + hook)
locate = '  private func locate() async {'
replace('UI/AllSFView.swift', locate, '''  @MainActor private func sampleScreen(_ shot: String) async {
    try? await Task.sleep(for: .seconds(2))
    let time = store.serverNow
    vehicles = [
      .init(id: "local", destination: "San Francisco", mode: "train", line: "Caltrain", x: 1048.757, y: 554.851, angle: 305, time: time, service: "Local"),
      .init(id: "express", destination: "San Francisco", mode: "train", line: "Caltrain", x: 1073.08, y: 678.6, angle: 8, time: time, service: "Express"),
      .init(id: "limited", destination: "San Francisco", mode: "train", line: "Caltrain", x: 1053.79, y: 802.24, angle: 8, time: time, service: "Limited")
    ]
    if shot == "train" || shot == "express" {
      state.toggleMode("train")
      state.camera.focus(vehicles.map { CityPlanner.Point(x: $0.x, y: $0.y) }, in: openMap, maxScale: 2)
      if shot == "express" { state.vehicleID = "express" }
    } else if shot == "buses" || shot == "bus-card" {
      vehicles = [
        .init(id: "a", destination: "Northbound", mode: "bus", line: "GG:101", x: 1048.24, y: 381.98, angle: 233.71, time: time),
        .init(id: "b", destination: "Southbound", mode: "bus", line: "GG:154", x: 1036.324, y: 438.413, angle: 307.63, time: time),
        .init(id: "c", destination: "Southbound", mode: "bus", line: "SM:FCX", x: 1050.674, y: 384.225, angle: 53.71, time: time),
        .init(id: "d", destination: "Northbound", mode: "bus", line: "SM:EPX", x: 1044.792, y: 443.154, angle: 228.41, time: time)
      ]
      state.camera.focus([CityPlanner.Point(x: 1040, y: 442)], in: openMap, maxScale: 14)
      if shot == "bus-card" { state.vehicleID = "d" }
    } else {
      vehicles += [
        .init(id: "m", destination: "Embarcadero Station", mode: "metro", line: "M", x: 686.67, y: 599.71, angle: 58, time: time),
        .init(id: "k", destination: "Balboa Park", mode: "metro", line: "K", x: 835, y: 511, angle: 235, time: time),
        .init(id: "l", destination: "Embarcadero Station", mode: "metro", line: "L", x: 739.79, y: 581.25, angle: 58, time: time),
        .init(id: "n", destination: "Ocean Beach", mode: "metro", line: "N", x: 624.1, y: 551.2, angle: 256, time: time),
        .init(id: "blue", destination: "Daly City", mode: "bart", line: "Blue", x: 903, y: 462, angle: 233, time: time),
        .init(id: "yellow", destination: "Antioch", mode: "bart", line: "Yellow", x: 867, y: 668, angle: 354, time: time),
        .init(id: "f", destination: "Castro", mode: "f", line: "F", x: 990, y: 398, angle: 235, time: time),
        .init(id: "t", destination: "Chinatown", mode: "metro", line: "T", x: 1059, y: 610, angle: 0, time: time)
      ]
    }
    revision += 1
    if shot == "bart" { state.selected = rail?.aligningStops().stops.first { $0.name == "16th Street / Mission" } }
    if shot == "station" { state.selected = rail?.aligningStops().stops.first { $0.name == "Church" } }
    if shot == "home" || shot == "night" {
      vehicles += [
        .init(id: "j", destination: "Balboa Park", mode: "metro", line: "J", x: 799.61, y: 719.37, angle: 174, time: time),
        .init(id: "ph", destination: "Hyde & Beach", mode: "cable", line: "PH", x: 862.9, y: 305.09, angle: 349, time: time)
      ]
    }
    if ["home", "night", "choices", "preview", "short-preview", "short-choices"].contains(shot) {
      guard let me = try? await journey.planner.locate(.init(lat: 37.7675, lon: -122.431)) else { return }
      journey.location.place = me
      if shot.hasSuffix("choices") || shot.hasSuffix("preview") {
        let query = shot.hasPrefix("short-") ? "Embarcadero" : "Ferry Building"
        guard let destination = try? await journey.planner.search(query).first else { return }
        plan(.init(from: me, to: destination))
        try? await Task.sleep(for: .seconds(3))
        if shot.hasSuffix("preview") { journey.phase = .preview }
      }
    }
  }

''' + locate)
