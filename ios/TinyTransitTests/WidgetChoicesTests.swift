import Foundation
import Testing
@testable import TinyTransit

/// What the widget's setup offers, and what a tap on the widget opens.
struct WidgetChoicesTests {
  private func station(_ name: String) throws -> CityRail.Stop {
    try #require(BundleData.decode(CityRail.self, "sf/rail.json").stops.first { $0.name == name && $0.lines.contains("Yellow") })
  }
  /// A train that has times but is outside the city.
  private func feed() throws -> [CitySnapshot.Vehicle] {
    let json = #"{"vehicles":[],"upcoming":[{"id":"bart:1","line":"Yellow","direction":0,"destination":"Antioch","time":1000,"stops":{"16th Street / Mission":1840,"Powell":2200}}]}"#
    return try JSONDecoder().decode(CitySnapshot.self, from: Data(json.utf8)).upcoming.map(\.vehicle)
  }
  private func row(_ line: String, _ sign: String, _ direction: Int, at: Double) -> PhoneRow {
    PhoneRow(key: .init(line: line, sign: sign, direction: direction), mode: "bart", times: [
      .init(id: sign, line: line, mode: "bart", destination: sign, minutes: 5, direction: direction, at: at, predicted: true),
    ])
  }

  @Test func offersTrainsThatAreNotOnTheMapYet() async throws {
    let stop = try station("16th Street / Mission"), trains = try feed()
    let board = try await CityPlanner().board(stop, vehicles: trains, now: 1000)
    let fresh = PhoneFresh(trains, now: 1000, answered: 1000, stale: nil)
    #expect(widgetChoices(at: stop, board: board, planned: [], fresh: fresh).map(\.key) == [.init(line: "Yellow", sign: "Antioch", direction: 0)])
  }

  /// Hiding services changes what a board calls its two ways.
  @Test func hidingServicesDoesNotTurnAWayAround() async throws {
    let stop = try station("Powell"), trains = try feed(), planner = CityPlanner()
    let all = try await planner.board(stop, vehicles: trains, now: 1000), some = try await planner.board(stop, vehicles: trains, now: 1000, hidden: [.metro, .buses])
    #expect(all.directions.map(\.name) != some.directions.map(\.name))
    #expect(all.arrivals.map(\.direction) == some.arrivals.map(\.direction) && !all.arrivals.isEmpty)
  }

  @Test func aTapOpensItsLineItsWayAndTheFirstToLeave() {
    let widget = WidgetStop(id: "1", title: "16th St Mission", name: "16th St Mission", x: 1, y: 2, lines: ["Yellow"], toward: "East Bay", way: 0)
    let rows = [row("Yellow", "Antioch", 0, at: 900), row("Yellow", "Pittsburg / Bay Point", 0, at: 600), row("Yellow", "SFO Airport", 1, at: 100), row("Red", "Richmond", 0, at: 50)]
    #expect(widget.row(of: rows)?.key.sign == "Pittsburg / Bay Point")
    #expect(widget.row(of: [rows[2], rows[3]]) == nil)
  }

  @Test func theStopAcrossTheStreetIsAnother() {
    let widget = WidgetStop(id: "1", title: "A", name: "A", x: 0, y: 0)
    #expect(widget.isAt(.init(name: "A", x: 5, y: 5, lines: [])) && !widget.isAt(.init(name: "A", x: 40, y: 0, lines: [])))
  }
}
