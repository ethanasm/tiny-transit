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
      fix("old", 590, time: 700), fix("east", 760, direction: nil),
      Fix(id: "other", destination: nil, mode: "bus", line: "SM:101", x: 570, y: 516, angle: 90, time: 1000)
    ]
    let planner = CityPlanner()
    let details = try await planner.followers(of: lead, rail: rail, bus: bus, vehicles: vehicles, now: 1000)
    #expect(details.direction == 0)
    #expect(details.stops.map(\.name) == ["A", "B", "C"])
    #expect(details.ids == ["east", "before", "behind"])
    #expect(details.ahead == ["ahead"])
    // Golden Gate Transit reports stay live for five minutes.
    #expect(details.line(of: lead, in: vehicles, opened: "lead", now: 1299).behind.map(\.id) == ["east", "before", "behind"])
    #expect(details.line(of: lead, in: vehicles, opened: "lead", now: 1300).behind.isEmpty)
    let next = fix("before", 680)
    let following = try await planner.followers(of: next, rail: rail, bus: bus, vehicles: vehicles, now: 1000)
    #expect(following.ids == ["behind"])
    #expect(following.ahead == ["east", "lead", "ahead"])
    // Stepping back keeps the way to the one opened first, for as long as it is on the map.
    let card = following.line(of: next, in: vehicles, opened: "lead", now: 1000)
    #expect(card.back == .init(id: "lead", text: "Back to the bus you opened", place: "2 ahead"))
    #expect(card.ahead.first?.stop == "B")
    #expect(following.line(of: next, in: vehicles, opened: "before", now: 1000).back == nil)
    #expect(following.line(of: next, in: vehicles, opened: "gone", now: 1000).back == nil)
    #expect(details.line(of: lead, in: vehicles, opened: "lead", now: 1000).back == nil)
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
    // Every train outbound ends at 47th & Cutler; the stop named SF Zoo is where trains inbound start.
    let names = Set(network.stops.filter {
      $0.lines.contains("L") && ($0.oneWay?["L"] ?? 0) == 0 && $0.rarely?["L"]?.contains(0) != true
    }.map(\.name))
    #expect(names.contains("Taraval St & 23rd Ave") && !names.contains("SF Zoo"))
    #expect(Set(details.stops.map(\.name)) == names)
    #expect(details.stops.last?.name == "47th Ave & Cutler Ave")
    #expect(details.ids == ["near", "far"])
    #expect(details.ahead == ["ahead"])
  }

  @Test(arguments: [false, true])
  func overlappingFollowersHaveSeparateTappableShieldsAtPhoneOverview(busMode: Bool) throws {
    let fleet = CityVehicles(rail: rail, bus: bus, styles: [:])
    var camera = CityCamera()
    camera.resize(CGSize(width: 390, height: 844))
    camera.fit()
    fleet.frame = CGRect(origin: .zero, size: camera.size)
    func vehicle(_ id: String, _ x: Double) -> Fix {
      Fix(id: id, destination: nil, mode: busMode ? "bus" : nil,
          line: busMode ? "GG:101" : "L", x: x, y: 516, angle: 90, time: 1000)
    }
    var reports = [vehicle("lead", 865), vehicle("close", 858), vehicle("last", 703)]
    func draw(_ id: String, _ followers: Set<String>) -> [CGRect] {
      fleet.update(camera: camera, selected: id, vehicles: reports, now: 1000, followers: followers)
      let boxes = fleet.labelObstacles()
      _ = UIGraphicsImageRenderer(size: camera.size).image { _ in fleet.draw(fleet.bounds) }
      return boxes
    }
    let boxes = draw("lead", ["close", "last"])
    try #require(boxes.count == 3)
    let anchor = camera.screen(865, 516)
    #expect(boxes[0].contains(anchor))
    #expect(fleet.hit(at: anchor) == "lead")
    let hits = boxes.compactMap { fleet.hit(at: CGPoint(x: $0.midX, y: $0.midY)) }
    #expect(Set(hits) == ["lead", "close", "last"])
    for i in boxes.indices {
      #expect(fleet.bounds.contains(boxes[i]))
      for j in boxes.indices where j > i { #expect(!boxes[i].intersects(boxes[j])) }
    }
    // A small move of the one behind leaves every badge where it is.
    reports[1] = vehicle("close", 857.5)
    let moved = draw("lead", ["close", "last"])
    try #require(moved.count == 3)
    for (was, now) in zip(boxes, moved) { #expect(hypot(was.midX - now.midX, was.midY - now.midY) < 2) }
    #expect(Set(moved.compactMap { fleet.hit(at: CGPoint(x: $0.midX, y: $0.midY)) }) == ["lead", "close", "last"])
    let next = draw("close", ["last"])
    #expect(next.count == 2)
    #expect(fleet.hit(at: camera.screen(858, 516)) == "close")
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
    let details = CityPlanner.Followers(direction: 0, stops: [.init(name: "B", x: 750, y: 516)], ids: ["behind"], ahead: [])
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

  @Test func marketStreetPutsItsOwnLineInOrder() async throws {
    let data = try BundleData.staticData()
    let shape = try #require(data.shapes.first { $0.agency == .muni && $0.line == "K" && $0.direction == .inbound })
    func train(_ id: String, _ part: Double) -> Vehicle {
      let at = shape.points[Int(part * Double(shape.points.count - 1))]
      return Vehicle(id: id, agency: .muni, line: "K", headsign: "", label: "", direction: .inbound, bearing: nil, cars: 2,
                     source: .gps, fixTime: 1000, tripId: nil, lat: at.lat, lon: at.lon)
    }
    let trains = [train("far", 0.1), train("lead", 0.8), train("me", 0.5), train("near", 0.4)]
    let line = try await CityPlanner().marketLine(of: trains[2], staticData: data, vehicles: trains, now: 1000)
    #expect(line.ahead == ["lead"] && line.behind == ["near", "far"])
    #expect(line.stops.first?.name == "Castro" && line.stops.last?.placeId == data.places.first { $0.name == "Embarcadero & Folsom" }?.id)
  }

  /// A loop can call at two stops of one name. The later one is the one still ahead.
  @Test func stopsAheadKeepTheirOrderAndTimes() {
    func stop(_ name: String, _ x: Double, _ at: Double, sure: Bool = true) -> CityPlanner.NextStop {
      .init(name: name, x: x, y: 0, minutes: Int(at / 60), at: at, predicted: sure)
    }
    let stops = [("Loop", 0.0), ("A", 10), ("B", 20), ("Loop", 0)].map { CityPlanner.Followers.Stop(name: $0.0, x: $0.1, y: 0) }
    let next = [stop("B", 20, 120), stop("Loop", 0, 300)]
    #expect(LineAlong.places(next, in: stops).mapValues(\.at) == [2: 120, 3: 300])
    #expect(LineAlong.places([stop("Loop", 0, 60), stop("A", 10, 90)] + next, in: stops).mapValues(\.at) == [0: 60, 1: 90, 2: 120, 3: 300])
    // One that ends before it comes by again, past a corner whose two stops share a name.
    let corner = [("Corner", 0.0), ("A", 10), ("Corner", 5)].map { CityPlanner.Followers.Stop(name: $0.0, x: $0.1, y: 0) }
    #expect(LineAlong.places([stop("Corner", 0, 60)], in: corner).mapValues(\.at) == [0: 60])
    // Ahead by what it is earlier at the first stop that both still have, and nothing without one.
    let front = LineAlong.gap(next, [stop("Loop", 0, 60)], estimated: false)
    #expect(front?.minutes == -4)
    #expect(front?.about == false)
    let back = LineAlong.gap(next, [stop("A", 10, 300), stop("B", 20, 600, sure: false)], estimated: false)
    #expect(back?.minutes == 8)
    #expect(back?.about == true)
    #expect(LineAlong.gap(next, [stop("A", 10, 300)], estimated: false) == nil)
    // The other still passes the loop twice, so the first of those isn't the one to compare.
    #expect(LineAlong.gap([stop("Loop", 0, 300)], [stop("Loop", 0, 600), stop("A", 10, 660), stop("Loop", 0, 1200)], estimated: false) == nil)
  }

  @Test func theLineHasThisVehicleAndThoseAroundItInTheirPlaces() {
    func fix(_ id: String, _ x: Double) -> CitySnapshot.Vehicle {
      .init(id: id, destination: "End", mode: "metro", line: "N", x: x, y: 0, angle: 90, time: 1000)
    }
    func stop(_ name: String, _ x: Double, _ at: Double) -> CityPlanner.NextStop {
      .init(name: name, x: x, y: 0, minutes: Int((at - 1000) / 60), at: at, predicted: true)
    }
    let lead = fix("lead", 24), front = fix("front", 41), back = fix("back", 1), all = [lead, front, back]
    let line = CityPlanner.Followers(direction: 0, stops: [.init(name: "A", x: 0, y: 0), .init(name: "B", x: 20, y: 0), .init(name: "C", x: 40, y: 0), .init(name: "D", x: 60, y: 0)],
                                     ids: [back.key], ahead: [front.key])
      .line(of: lead, in: all, opened: nil, next: [stop("C", 40, 1180), stop("D", 60, 1300)],
            beside: [front.key: [stop("D", 60, 1060)], back.key: [stop("B", 20, 1400), stop("C", 40, 1660)]], now: 1000)
    #expect(line.here == 2)
    #expect(line.times.keys.sorted() == [2, 3])
    #expect(line.times[2]?.minutes == "3 min")
    #expect(line.ahead.first?.gap == "4 min ahead")
    #expect(line.ahead.first?.after == 2)
    #expect(line.behind.first?.gap == "8 min behind")
    #expect(line.behind.first?.after == 0)
    #expect(line.ahead.first?.toward == "To End")
    // By its times it has left C, though its last report is from B: after C, where the gap has it.
    let late = fix("front", 21)
    let moved = CityPlanner.Followers(direction: 0, stops: [.init(name: "A", x: 0, y: 0), .init(name: "B", x: 20, y: 0), .init(name: "C", x: 40, y: 0), .init(name: "D", x: 60, y: 0)],
                                      ids: [], ahead: [late.key])
    func after(_ next: [CityPlanner.NextStop]) -> Int? {
      moved.line(of: fix("lead", 1), in: [late], opened: nil, next: [stop("B", 20, 1120), stop("C", 40, 1180), stop("D", 60, 1300)], beside: [late.key: next], now: 1000).ahead.first?.after
    }
    #expect(after([stop("D", 60, 1000)]) == 2)
    // One that waits at the start is before every stop.
    let waiting = fix("back", 0)
    let start = CityPlanner.Followers(direction: 0, stops: moved.stops, ids: [waiting.key], ahead: [])
      .line(of: fix("lead", 41), in: [waiting], opened: nil, next: [stop("D", 60, 1060)], beside: [waiting.key: [stop("A", 0, 1060), stop("D", 60, 1600)]], now: 1000)
    #expect(start.here == 3 && start.behind.first?.after == -1)
    // With the same stop next it is between this one and that stop.
    #expect(after([stop("B", 20, 1060), stop("C", 40, 1120)]) == 0)
  }
}
