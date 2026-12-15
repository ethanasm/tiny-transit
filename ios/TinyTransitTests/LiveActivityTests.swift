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
