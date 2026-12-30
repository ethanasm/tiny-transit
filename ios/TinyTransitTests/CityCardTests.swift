import Foundation
import Testing
@testable import TinyTransit

@Suite("All SF's vehicle card")
struct CityCardTests {
  private let now = 1_797_097_260.0  // 9:41
  private let styles = ["Yellow": LineInfo(agency: .bart, line: "Yellow", name: "Yellow Line", mode: .bart, color: "#ffd200", textColor: "#000000", cars: 5)]

  private func fix(_ line: String, mode: String? = nil, to: String? = nil, service: String? = nil, age: Double = 14) -> CitySnapshot.Vehicle {
    CitySnapshot.Vehicle(id: "v", destination: to, mode: mode, line: line, x: 0, y: 0, angle: 90, time: now - age, service: service)
  }

  private func card(_ fix: CitySnapshot.Vehicle, name: String = "Hayes-Parnassus", stops: Int? = 0, predicted: Bool = false, following: Bool = true) -> VehicleCardModel {
    let next = stops.map { n in (0..<n).map { CityPlanner.NextStop(name: "Stop \($0)", x: Double($0), y: 0, minutes: $0 * 3, at: now + Double($0) * 180, predicted: predicted) } }
    return cityCardModel(fix, badge: CityBadge(line: fix.line, styles: styles, service: fix.caltrainService),
                         lineName: name, next: next, now: now, following: following)
  }

  @Test func usesMarketStreetsWordsForHowSureThePositionIs() {
    let bus = card(fix("6", mode: "bus", to: "Civic Center Station"))
    #expect(bus.badge == "6" && bus.title == "Hayes-Parnassus" && bus.subtitle == "To Civic Center Station")
    #expect(bus.status == .live && bus.statusText == "Live · position 15 s ago" && bus.following)
    let old = card(fix("6", mode: "bus", age: 200))
    #expect(old.status == .faded && old.statusText == "Last seen 3 min ago")
    #expect(old.subtitle == "Eastbound")
    let bart = card(fix("Yellow", to: "Antioch", age: 20), name: "Yellow Line")
    #expect(bart.title == "BART Yellow Line" && bart.badge == "Y")
    #expect(bart.status == .estimated && bart.statusText == "Estimated · updated 20 s ago")
    #expect(card(fix("Yellow", age: 200), name: "Yellow Line").status == .estimated)
  }

  @Test func namesCaltrainServicesAndRegionalBuses() {
    let train = card(fix("Caltrain", to: "San Jose", service: "Express"), name: "Caltrain")
    #expect(train.title == "Caltrain Express" && train.badge == "CT»" && train.regionalIcon == nil)
    let bus = card(fix("GG:101", mode: "bus", to: "Northbound"), name: "GG:101")
    #expect(bus.title == "Golden Gate Transit" && bus.badge == "101" && bus.regionalIcon == "gg_icon")
    #expect(bus.subtitle == "Northbound")
  }

  @Test func listsFiveStopsAsEstimatesAndSaysHowManyMore() {
    let train = card(fix("J"), stops: 8)
    #expect(train.stops.map(\.minutes) == ["now", "~3 min", "~6 min", "~9 min", "~12 min"])
    #expect(train.stops.map(\.clock) == ["~9:41", "~9:44", "~9:47", "~9:50", "~9:53"])
    #expect(train.footer == "3 more stops, to Stop 7")
    // There is nothing to ride to the stop it reaches first.
    #expect(train.stops.map(\.rideable) == [false, true, true, true, true] && !train.findsStops)
    #expect(card(fix("J"), stops: 6).footer == "1 more stop, to Stop 5")
    #expect(card(fix("J"), stops: 5).footer.isEmpty)
  }

  @Test func dropsTheTildeFromMunisPredictionsOnly() {
    let train = card(fix("J"), stops: 2, predicted: true)
    #expect(train.stops.map(\.minutes) == ["now", "3 min"] && train.stops.map(\.clock) == ["9:41", "9:44"])
    #expect(card(fix("Yellow"), stops: 2, predicted: true).stops.map(\.clock) == ["~9:41", "~9:44"])
  }

  @Test func saysThatAWaitingCaltrainsTimesAreTheTimetables() {
    let train = fix("Caltrain", to: "San Jose Diridon", service: "Local")
    let next = ["4th & King", "22nd Street"].enumerated().map { i, name in
      CityPlanner.NextStop(name: name, x: Double(i), y: 0, minutes: 2 + 4 * i, at: now + 120 + Double(i) * 240, predicted: false, scheduled: true)
    }
    let model = cityCardModel(train, badge: CityBadge(line: train.line, styles: styles, service: train.caltrainService),
                              lineName: "Caltrain", next: next, now: now, following: true)
    #expect(model.status == .live && model.statusNote == "Waiting to leave. These are timetable times.")
    #expect(model.stops.map(\.minutes) == ["2 min", "6 min"] && model.stops.map(\.clock) == ["9:43", "9:47"])
    // It may leave late, so it is followed only once it moves.
    #expect(model.stops.map(\.rideable) == [false, false])
  }

  @Test func busStopsAreFoundOnTheMapInstead() {
    let bus = card(fix("6", mode: "bus"), stops: 3)
    #expect(bus.findsStops && !bus.stops.contains(where: \.rideable))
  }

  @Test func saysSoOnlyOnceThereAreKnownToBeNoTimes() {
    #expect(card(fix("6", mode: "bus"), stops: 0).noStops == "No stop times for this one right now.")
    #expect(card(fix("6", mode: "bus"), stops: nil).noStops.isEmpty)
  }
}
