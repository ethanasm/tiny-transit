"""Set up example journeys and user selections on the ephemeral macOS runner only.

Run before building the Release simulator configuration. Use the normal release
views and real routing engine, with a fixed map clock to match the status bar.
All SF gets its vehicles from serve.py, as it would from the server.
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
        'var serverNow: Double { AppConfig.fixtureValue("fixedNow").flatMap(Double.init) ?? clock.now() }')
replace('UI/TopBar.swift', 'if let f = model.fixture { return f == .recorded ? "Recorded data" : "Sample data" }',
        'if model.fixture != nil { return nil }')
replace('Data/AppConfig.swift', 'URL(string: "https://tiny-transit.ethanasm.me")!', 'URL(string: "http://localhost:8790")!')
hook = '      guard fixture == nil, let source = store.source as? LiveSource else { return journey.feedLost(.off) }'
replace('UI/AllSFView.swift', hook,
        '      if let shot = AppConfig.fixtureValue("cityShot"), feedStore != nil { Task { await sampleScreen(shot) } }\n' + hook)
locate = '  private func locate() async {'
replace('UI/AllSFView.swift', locate, '''  @MainActor private func sampleScreen(_ shot: String) async {
    guard !AppConfig.sampled else { return }
    AppConfig.sampled = true
    for _ in 0..<60 where vehicles.isEmpty || rail == nil { try? await Task.sleep(for: .milliseconds(500)) }
    try? await Task.sleep(for: .seconds(3))
    let stops = rail?.aligningStops().stops ?? []
    if !["home", "night"].contains(shot) {
      nearbyClosed = true
      try? await Task.sleep(for: .seconds(1))
    }
    if ["home", "night", "choices", "preview"].contains(shot), journey.location.place == nil {
      journey.location.place = try? await journey.planner.locate(.init(lat: 37.7693, lon: -122.4292))
    }
    switch shot {
    case "choices", "preview":
      guard let me = journey.location.place, let destination = try? await journey.planner.search("Ferry Building").first else { return }
      plan(.init(from: me, to: destination))
      try? await Task.sleep(for: .seconds(3))
      if shot == "preview" { journey.phase = .preview }
    case "station":
      state.selected = stops.first { $0.name == "Church" && $0.lines.contains("K") }
    case "bart":
      state.selected = stops.first { $0.name == "16th Street / Mission" }
    case "express":
      state.toggleMode("train")
      state.camera.focus(vehicles.filter { $0.line == "Caltrain" }.map { CityPlanner.Point(x: $0.x, y: $0.y) }, in: openMap, maxScale: 2)
      state.openCard("caltrain:Express")
    case "card":
      guard let train = vehicles.first(where: { $0.key == "muni:2124" }) else { return }
      state.camera.focus([CityPlanner.Point(x: train.x, y: train.y)], in: openMap, maxScale: 5)
      state.openCard(train.key)
    case "exits":
      guard let stop = stops.first(where: { $0.name == "Powell" }) else { return }
      state.camera.focus([CityPlanner.Point(x: stop.x, y: stop.y)], in: openMap, maxScale: 8.5)
    default: break
    }
  }

''' + locate)
replace('Data/AppConfig.swift', '  static let fixtureKey = "fixture"', '  @MainActor static var sampled = false\n  static let fixtureKey = "fixture"')
