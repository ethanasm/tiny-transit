import SwiftUI
import Testing
import UIKit
@testable import TinyTransit

/// The trip's sheet on screen, in the app's own window, while the trip goes away under it.
@MainActor
struct LeavingATripTests {
  private struct Screen: View {
    let journey: CityJourney
    let rail: CityRail

    var body: some View {
      if journey.pair != nil {
        TimelineView(.periodic(from: .now, by: 15)) { _ in
          CityTripSheet(journey: journey, stop: nil, rail: rail, styles: [:], vehicles: [], tracking: false, toggleTracking: {},
                        compact: false, now: 1000, show: { _ in }, close: { journey.plan(nil) })
            .frame(height: 404)
        }
      }
    }
  }

  private func draw(_ window: UIWindow) async throws {
    for _ in 0..<3 {
      window.layoutIfNeeded()
      try await Task.sleep(for: .milliseconds(40))
    }
  }

  /// The list of options must not read a trip that has gone: that stopped the app.
  @Test func theOptionsOnScreenSurviveTheirTripsGoing() async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let rail = try BundleData.decode(CityRail.self, "sf/rail.json")
    let journey = CityJourney()
    let window = UIWindow(windowScene: scene)
    window.rootViewController = UIHostingController(rootView: Screen(journey: journey, rail: rail))
    window.isHidden = false
    defer { window.isHidden = true }
    let church = try #require(try await journey.planner.search("Church").first)
    let ferry = try #require(try await journey.planner.search("Ferry Building").first)
    let leaving: [(leave: (CityJourney) -> Void, then: CityJourney.Phase)] = [
      ({ $0.plan(nil) }, .browse),
      ({ $0.applyFilters(.all) }, .choices),
      ({ $0.plan(.init(from: ferry, to: church)) }, .choices),
    ]
    for (leave, phase) in leaving {
      journey.applyFilters([])
      journey.plan(.init(from: church, to: ferry))
      await journey.refresh(stop: nil, vehicles: [], now: 1000)
      try #require(journey.phase == .choices && !journey.trips.isEmpty)
      try await draw(window)
      let count = journey.trips.count
      leave(journey)
      #expect(journey.phase == phase && journey.trips.count < count)
      try await draw(window)
    }
  }
}
