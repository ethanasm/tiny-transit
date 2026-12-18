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
replace('UI/CityLineSheet.swift', '@State private var following = false',
        '@State private var following = AppConfig.fixtureValue("cityShot") == "following"')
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
    if ["train", "express", "stops", "following"].contains(shot) {
      state.toggleMode("train")
      state.camera.focus(vehicles.map { CityPlanner.Point(x: $0.x, y: $0.y) }, in: openMap, maxScale: 2)
      if shot == "express" { state.vehicleID = "express" }
      if shot == "stops" || shot == "following" { state.vehicleID = "local" }
    } else if ["regional", "bus-card", "golden-gate"].contains(shot) {
      vehicles = [
        .init(id: "sample0", destination: "Southbound", mode: "bus", line: "GG:101", x: 894.749, y: 462.513, angle: 167.84, time: time),
        .init(id: "sample1", destination: "Southbound", mode: "bus", line: "GG:101", x: 840.183, y: 395.815, angle: 168.25, time: time),
        .init(id: "sample2", destination: "Northbound", mode: "bus", line: "GG:101", x: 849.244, y: 435.500, angle: 348.92, time: time),
        .init(id: "sample3", destination: "Northbound", mode: "bus", line: "GG:101", x: 1048.240, y: 381.980, angle: 233.71, time: time),
        .init(id: "sample4", destination: "Northbound", mode: "bus", line: "GG:101", x: 638.513, y: 303.741, angle: 301.83, time: time),
        .init(id: "sample5", destination: "Southbound", mode: "bus", line: "GG:101", x: 491.115, y: 287.601, angle: 93.39, time: time),
        .init(id: "sample6", destination: "Northbound", mode: "bus", line: "GG:114", x: 720.227, y: 306.468, angle: 262.49, time: time),
        .init(id: "sample7", destination: "Northbound", mode: "bus", line: "GG:114", x: 1059.464, y: 391.155, angle: 301.66, time: time),
        .init(id: "sample8", destination: "Northbound", mode: "bus", line: "GG:120", x: 882.538, y: 468.959, angle: 347.96, time: time),
        .init(id: "sample9", destination: "Northbound", mode: "bus", line: "GG:120", x: 648.288, y: 309.809, angle: 301.83, time: time),
        .init(id: "sample10", destination: "Southbound", mode: "bus", line: "GG:120", x: 869.360, y: 446.666, angle: 83.66, time: time),
        .init(id: "sample11", destination: "Northbound", mode: "bus", line: "GG:132", x: 999.811, y: 325.391, angle: 348.65, time: time),
        .init(id: "sample12", destination: "Northbound", mode: "bus", line: "GG:154", x: 1036.324, y: 438.413, angle: 307.63, time: time),
        .init(id: "sample13", destination: "Northbound", mode: "bus", line: "GG:154", x: 748.459, y: 302.787, angle: 262.81, time: time),
        .init(id: "sample14", destination: "Northbound", mode: "bus", line: "GG:172", x: 854.863, y: 259.620, angle: 265.70, time: time),
        .init(id: "sample15", destination: "Northbound", mode: "bus", line: "GG:172X", x: 913.772, y: 254.596, angle: 261.52, time: time),
        .init(id: "sample16", destination: "Northbound", mode: "bus", line: "SM:122", x: 410.720, y: 864.445, angle: 180.49, time: time),
        .init(id: "sample17", destination: "Southbound", mode: "bus", line: "SM:FCX", x: 1050.674, y: 384.225, angle: 53.71, time: time),
        .init(id: "sample18", destination: "Southbound", mode: "bus", line: "SM:122", x: 380.653, y: 868.584, angle: 261.09, time: time),
        .init(id: "sample19", destination: "Southbound", mode: "bus", line: "SM:292", x: 979.583, y: 425.625, angle: 232.83, time: time),
        .init(id: "sample20", destination: "Southbound", mode: "bus", line: "SM:292", x: 972.363, y: 690.633, angle: 149.12, time: time),
        .init(id: "sample21", destination: "Northbound", mode: "bus", line: "SM:292", x: 959.852, y: 773.049, angle: 358.46, time: time),
        .init(id: "sample22", destination: "Northbound", mode: "bus", line: "SM:292", x: 1000.729, y: 865.105, angle: 341.10, time: time),
        .init(id: "sample23", destination: "Northbound", mode: "bus", line: "SM:EPX", x: 1044.792, y: 443.154, angle: 228.41, time: time)
      ]
      if shot == "golden-gate" {
        state.camera.focus([CityPlanner.Point(x: 894.749, y: 462.513)], in: openMap, maxScale: 3)
        state.vehicleID = "sample0"
      }
      if shot == "bus-card" {
        state.camera.focus([CityPlanner.Point(x: 1040, y: 442)], in: openMap, maxScale: 14)
        state.vehicleID = "sample23"
      }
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
    if shot == "stops" || shot == "following" {
      try? await Task.sleep(for: .seconds(3))
      expandedRoute = true
    }
    if shot == "bart" {
      vehicles = [
        .init(id: "yellow", destination: "Antioch", mode: "bart", line: "Yellow", x: 825.98, y: 758.45, angle: 45, time: time),
        .init(id: "blue", destination: "Daly City", mode: "bart", line: "Blue", x: 1046.68, y: 356.34, angle: 233, time: time),
        .init(id: "green", destination: "Daly City", mode: "bart", line: "Green", x: 852.39, y: 527.76, angle: 174, time: time),
        .init(id: "red", destination: "Richmond", mode: "bart", line: "Red", x: 861.34, y: 611.62, angle: 354, time: time)
      ]
      state.selected = rail?.aligningStops().stops.first { $0.name == "16th Street / Mission" }
    }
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
