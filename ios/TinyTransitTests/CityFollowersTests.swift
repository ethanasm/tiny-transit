import Foundation
import Testing
import UIKit
@testable import TinyTransit

@MainActor
struct CityFollowersTests {
  typealias Fix = CitySnapshot.Vehicle
  private let rail = CityRail(routes: [], stops: [], labels: [])

  private var bus: CityBus {
    let route = CityBus.Route(line: "GG:101", name: "Golden Gate",
      paths: [[[450, 516], [1050, 516]], [[1050, 516], [450, 516]]], directions: [0, 1],
      stops: [
        .init(name: "A", x: 450, y: 516, direction: 0),
        .init(name: "B", x: 750, y: 516, direction: 0),
        .init(name: "C", x: 1050, y: 516, direction: 0),
        .init(name: "Return", x: 900, y: 516, direction: 1),
      ])
    return CityBus(routes: [route])
  }

  private func fix(_ id: String, _ x: Double, direction: Int? = 0, angle: Double = 90, time: Double = 1000) -> Fix {
    Fix(id: id, destination: nil, mode: "bus", line: "GG:101",
        x: x, y: 516, angle: angle, time: time, direction: direction)
  }

  @Test func selectedBusHasOrderedStopsAndOnlyFreshFollowingVehicles() async throws {
    let lead = fix("lead", 850)
    let vehicles = [
      lead, fix("before", 680), fix("behind", 530), fix("ahead", 1010),
      fix("opposite", 610, direction: 1), fix("west", 620, direction: nil, angle: 270),
      fix("old", 590, time: 800), fix("east", 760, direction: nil),
      Fix(id: "other", destination: nil, mode: "bus", line: "SM:101", x: 570, y: 516, angle: 90, time: 1000)
    ]
    let planner = CityPlanner()
    let details = try await planner.followers(of: lead, rail: rail, bus: bus, vehicles: vehicles, now: 1000)
    #expect(details.direction == 0)
    #expect(details.stops.map(\.name) == ["A", "B", "C"])
    #expect(details.ids == ["east", "before", "behind"])
    #expect(details.following(in: vehicles, now: 1190).isEmpty)
    let next = fix("before", 680)
    let following = try await planner.followers(of: next, rail: rail, bus: bus, vehicles: vehicles, now: 1000)
    #expect(following.ids == ["behind"])
    let filtered = HiddenAgencies.goldenGate.visible(vehicles)
    let hidden = try await planner.followers(of: lead, rail: rail, bus: bus, vehicles: filtered, now: 1000)
    #expect(hidden.ids.isEmpty && hidden.stops.isEmpty)
  }

  @Test func lTaravalIncludesMinorStopsAndVehiclesBehindTheBend() async throws {
    let network = try BundleData.decode(CityRail.self, "sf/rail.json")
    let line = try #require(network.routes.first { $0.line == "L" })
    let path = try #require(line.paths.first)
    try #require(path.count > 110)
    func train(_ id: String, _ i: Int, direction: Int = 0) -> Fix {
      Fix(id: id, destination: "SF Zoo", mode: nil, line: "L", x: path[i][0], y: path[i][1],
          angle: 270, time: 1000, direction: direction)
    }
    let lead = train("lead", 80)
    let vehicles = [lead, train("near", 60), train("other", 35, direction: 1), train("ahead", 108), train("far", 20)]
    let details = try await CityPlanner().followers(of: lead, rail: network, bus: bus, vehicles: vehicles, now: 1000)
    let names = Set(network.stops.filter { $0.lines.contains("L") }.map(\.name))
    #expect(Set(details.stops.map(\.name)) == names)
    #expect(details.stops.last?.name == "SF Zoo")
    #expect(details.ids == ["near", "far"])
  }

  @Test func busStopsAndFollowerHitsRemainAvailableAtOverview() throws {
    let state = CityMapState()
    let canvas = CityCanvas(rail: rail, bus: bus, styles: [:], state: state, tileHost: nil)
    defer { canvas.cancelTiles() }
    canvas.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
    canvas.layoutIfNeeded()
    state.camera.resize(canvas.bounds.size)
    state.camera.fit()
    let camera = state.camera
    #expect(!camera.showBuses)
    let vehicles = [fix("lead", 950), fix("behind", 550), fix("opposite", 750, direction: 1)]
    let details = CityPlanner.Followers(direction: 0, stops: [.init(name: "B", x: 750, y: 516)], ids: ["behind"])
    canvas.update(camera: camera, selected: nil, night: false, safe: .init(), vehicles: vehicles,
                  selectedID: "lead", now: 1000, followers: details)
    let buttons = try #require(canvas.accessibilityElements as? [UIAccessibilityElement])
    #expect(buttons.contains { $0.accessibilityLabel == "B bus stop" })
    let fleet = try #require(canvas.subviews.compactMap { $0 as? CityVehicles }.first)
    func draw() {
      _ = UIGraphicsImageRenderer(size: camera.size).image { _ in fleet.draw(fleet.bounds) }
    }
    draw()
    #expect(fleet.hit(at: camera.screen(950, 516)) == "lead")
    #expect(fleet.hit(at: camera.screen(550, 516)) == "behind")
    #expect(fleet.hit(at: camera.screen(750, 516)) == nil)
    fleet.update(camera: camera, selected: "behind", vehicles: vehicles, now: 1000)
    #expect(fleet.hit(at: camera.screen(950, 516)) == nil)
    draw()
    #expect(fleet.hit(at: camera.screen(550, 516)) == "behind")
    #expect(fleet.hit(at: camera.screen(950, 516)) == nil)
  }
}
