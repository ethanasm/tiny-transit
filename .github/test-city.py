"""Set up example journeys and user selections on the ephemeral macOS runner only.

Run before building the Release simulator configuration. Use the normal release
views and real routing engine, with a recorded trip and boarding location.
"""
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
    vehicles = [
      .init(id: "local", destination: "San Francisco", mode: "train", line: "Caltrain", x: 1048.757, y: 554.851, angle: 305, time: time, service: "Local"),
      .init(id: "express", destination: "San Francisco", mode: "train", line: "Caltrain", x: 1073.08, y: 678.6, angle: 8, time: time, service: "Express"),
      .init(id: "limited", destination: "San Francisco", mode: "train", line: "Caltrain", x: 1053.79, y: 802.24, angle: 8, time: time, service: "Limited")
    ]
    vehicles += [
      .init(id: "m", destination: "Embarcadero Station", mode: "metro", line: "M", x: 686.67, y: 599.71, angle: 58, time: time),
      .init(id: "k", destination: "Balboa Park", mode: "metro", line: "K", x: 835, y: 511, angle: 235, time: time),
      .init(id: "l", destination: "Embarcadero Station", mode: "metro", line: "L", x: 739.79, y: 581.25, angle: 58, time: time)
    ]
    revision += 1
    guard let me = try? await journey.planner.locate(.init(lat: 37.7675, lon: -122.431)) else { return }
    journey.location.place = me
    guard let ferry = try? await journey.planner.search("Ferry Building").first else { return }
    plan(.init(from: me, to: ferry))
    try? await Task.sleep(for: .seconds(3))
    journey.phase = .preview
  }

''' + locate)
