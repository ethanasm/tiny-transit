import Foundation
import Testing
@testable import TinyTransit

@Suite("Live Activity state")
struct LiveActivityTests {
  @Test func turnsServerTimesIntoPhoneDates() {
    // Server clock 1000 s behind the phone: a boarding at server 4060 is phone 5060.
    var clock = ServerClock(monotonic: { 0 }, wall: { 5000 })
    clock.sync(4000)
    let o = TripOption(
      tripId: "t", agency: .muni, line: "N", headsign: "Ocean Beach", vehicleId: "muni:2112", vehicleLabel: "2112", boardStopId: "s",
      boardStopName: "Powell", boardAt: 4060.4, alightStopId: "a", arriveAt: 4500, status: .live)
    let s = activityState(o, clock: clock, whereText: "In the tunnel")
    #expect(s.boardAt == Date(timeIntervalSince1970: 5060))
    #expect(s.arriveAt == Date(timeIntervalSince1970: 5500))
    #expect(s.status == "live" && s.statusLabel == "Live" && s.vehicleText == "#2112")
  }

  @Test func encodesTheContentStateAPushWouldCarry() throws {
    // The APNs payload's content-state must decode as this type; keep the keys stable.
    let s = TripActivityAttributes.ContentState(
      boardAt: Date(timeIntervalSince1970: 0), arriveAt: Date(timeIntervalSince1970: 60), vehicleLabel: "", status: "estimated",
      whereText: "")
    let keys = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(s)) as? [String: Any]).keys
    #expect(Set(keys) == ["boardAt", "arriveAt", "vehicleLabel", "status", "whereText"])
  }

  @Test func resolvesOlderBartActivities() {
    #expect(TripActivityAttributes.resolve("BART", lineName: "Yellow Line") == "Y")
    #expect(TripActivityAttributes.resolve("BART", lineName: "Orange Line") == "BART")
    #expect(TripActivityAttributes.resolve("J", lineName: "Church") == "J")
  }

  @Test func namesVehicleKinds() {
    #expect(vehicleKind(.bart, .bart) == "BART")
    #expect(vehicleKind(.muni, .metro) == "train")
    #expect(vehicleKind(.muni, .streetcar) == "car")
    #expect(vehicleKind(.muni, nil) == "bus")
  }
}

extension LiveActivityTests {
  @Test func cityTracksTheWholeTripAcrossStepsWithoutPuttingCoordinatesInTheWidget() throws {
    let clock = ServerClock(monotonic: { 0 }, wall: { 5000 })
    let walk = CityPlanner.Leg(kind: "walk", from: "My location", to: "Church", line: "", mode: "",
                               destination: "", vehicleId: "", path: [.init(x: 123.45, y: 456.7)],
                               minutes: 3, stops: 0, wait: 0, metres: 230)
    let ride = CityPlanner.Leg(kind: "ride", from: "Church", to: "Powell", line: "K", mode: "metro",
                               destination: "Embarcadero", vehicleId: "private-id", path: [],
                               minutes: 7, stops: 3, wait: 2, metres: 0)
    let trip = CityPlanner.Trip(legs: [walk, ride], minutes: 12, walking: 3, live: true)
    func make(_ step: Int) -> CityActivity? {
      CityActivity(id: "sf", trip: trip, step: step, estimatedAt: 5000, clock: clock, styles: [:])
    }
    let start = try #require(make(0))
    let next = try #require(make(1))
    #expect(make(2) == nil)
    #expect(start.state.boardAt == Date(timeIntervalSince1970: 5300))
    #expect(start.state.cityStep?.title == "Walk to Church")
    #expect(next.state.cityStep?.badge == "K")
    #expect(next.state.cityStep?.number == 2)
    #expect(start.state.countdown == next.state.countdown && next.state.countdown == Date(timeIntervalSince1970: 5720))
    #expect(next.state.staleDate == next.state.arriveAt)
    let data = try JSONEncoder().encode(next.state)
    let decoded = try JSONDecoder().decode(TripActivityAttributes.ContentState.self, from: data)
    #expect(decoded == next.state)
    let json = String(decoding: data, as: UTF8.self)
    #expect(!json.contains("private-id") && !json.contains("123.45") && !json.contains("My location"))
    #expect(data.count < 2048)
  }
}
