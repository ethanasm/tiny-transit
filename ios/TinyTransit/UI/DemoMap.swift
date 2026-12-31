import SwiftUI

/// All SF with the recording's vehicles on it, to pan and zoom. Nothing on it opens.
struct DemoMap: View {
  let night: Bool
  let screen: CGSize
  let safe: EdgeInsets
  @State private var state = CityMapState()
  @State private var rail: CityRail?
  @State private var bus = CityBus(routes: [])
  @State private var styles: [String: LineInfo] = [:]
  @State private var vehicles: [CitySnapshot.Vehicle] = []
  @State private var round = 0

  var body: some View {
    ZStack {
      Theme.surface
      if let rail {
        TimelineView(.periodic(from: .now, by: 15)) { tick in
          CityMapView(state: state, rail: rail, bus: bus, styles: styles, night: night, safe: safe, vehicles: vehicles,
                      hiddenAgencies: [], followers: nil, now: tick.date.timeIntervalSince1970, tileHost: CityTiles.host(fixture: nil),
                      location: nil, trip: nil, openMap: openMap, stationBrowsing: false)
            // Everything jumps back when the recording starts over.
            .id(round)
        }
      }
    }
    .accessibilityElement()
    .accessibilityLabel("Map of San Francisco with recorded trains and buses")
    .onChange(of: cameraSize, initial: true) { _, size in state.camera.resize(size) }
    .onChange(of: state.vehicleID) { _, id in if id != nil { state.clearSelection() } }
    .onChange(of: state.selected) { _, stop in if stop != nil { state.clearSelection() } }
    .task {
      let lines = (try? BundleData.staticData().lines) ?? []
      styles = Dictionary(lines.map { ($0.line, $0) }, uniquingKeysWith: { first, _ in first })
      bus = (try? BundleData.decode(CityBus.self, "sf/bus.json")) ?? bus
      rail = try? BundleData.decode(CityRail.self, "sf/rail.json")
      await play()
    }
  }

  /// In portrait, the southern stations sit above what covers the bottom edge.
  private var cameraSize: CGSize {
    CGSize(width: screen.width, height: screen.height - (screen.height > screen.width ? max(safe.bottom, 14) : 0))
  }

  private var openMap: CGRect {
    CGRect(x: safe.leading, y: safe.top, width: max(1, screen.width - safe.leading - safe.trailing), height: max(1, screen.height - safe.top - safe.bottom))
  }

  private func play() async {
    var feed: DemoFeed?
    while !Task.isCancelled {
      if feed == nil { feed = try? await DemoFeed.load(from: AppConfig.defaultBaseURL, began: Date.now.timeIntervalSince1970) }
      if let now = try? await feed?.feed(at: Date.now.timeIntervalSince1970) {
        vehicles = now.snapshot.vehicles
        round = now.round
      }
      try? await Task.sleep(for: .seconds(15))
    }
  }
}
