from pathlib import Path


def replace(path, old, new):
    file = Path('ios/TinyTransit') / path
    text = file.read_text()
    assert text.count(old) == 1, path
    file.write_text(text.replace(old, new))


hook = '      guard fixture == nil, let source = store.source as? LiveSource else { return }'
replace('UI/AllSFView.swift', hook,
        '      if let shot = AppConfig.fixtureValue("cityShot") { await sampleScreen(shot); return }\n' + hook)
locate = '  private func locate() async {'
replace('UI/AllSFView.swift', locate, '''  @MainActor private func sampleScreen(_ shot: String) async {
    try? await Task.sleep(for: .seconds(2))
    let time = store.serverNow
    if shot.hasPrefix("rail") {
      vehicles = [
        .init(id: "example0", destination: "Embarcadero", mode: "metro", line: "L", x: 530.98, y: 692, angle: 54, time: time, direction: 1),
        .init(id: "example1", destination: "Embarcadero", mode: "metro", line: "L", x: 394.08, y: 730.82, angle: 86, time: time, direction: 1),
        .init(id: "example2", destination: "Embarcadero", mode: "metro", line: "L", x: 215.52, y: 746.62, angle: 87, time: time, direction: 1),
        .init(id: "example3", destination: "Embarcadero", mode: "metro", line: "L", x: 839.08, y: 510.75, angle: 54, time: time, direction: 1),
        .init(id: "example4", destination: "Opposite direction", mode: "metro", line: "L", x: 304.35, y: 739.27, angle: 264, time: time, direction: 0),
      ]
    }
    if shot.hasPrefix("bus") {
      vehicles = [
        .init(id: "example0", destination: "Southbound", mode: "bus", line: "GG:154", x: 782.06, y: 299.23, angle: 83, time: time, direction: 1),
        .init(id: "example1", destination: "Southbound", mode: "bus", line: "GG:154", x: 593.97, y: 280.62, angle: 82, time: time, direction: 1),
        .init(id: "example2", destination: "Southbound", mode: "bus", line: "GG:154", x: 421.21, y: 257.27, angle: 128, time: time, direction: 1),
        .init(id: "example3", destination: "Southbound", mode: "bus", line: "GG:154", x: 1007.64, y: 316.38, angle: 168, time: time, direction: 1),
        .init(id: "example4", destination: "Opposite direction", mode: "bus", line: "GG:154", x: 672.14, y: 313.08, angle: 263, time: time, direction: 0),
      ]
    }
    revision += 1
    state.camera.focus(vehicles.map { CityPlanner.Point(x: $0.x, y: $0.y) }, in: openMap, maxScale: 1)
    state.vehicleID = vehicles.first?.key
    try? await Task.sleep(for: .seconds(2))
    if shot.contains("detail") || shot.contains("following") { expandedRoute = true }
  }

''' + locate)
replace('UI/CityLineSheet.swift','@State private var following = false','@State private var following = AppConfig.fixtureValue("cityShot")?.contains("following") == true')
