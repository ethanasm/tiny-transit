import Foundation
import Testing
@testable import TinyTransit

struct CityNearbyTests {
  private func arrival(_ minutes: Int, mode: String = "metro", predicted: Bool = true) -> CityPlanner.Arrival {
    .init(id: "\(minutes)", line: mode == "bart" ? "Yellow" : "M", mode: mode, destination: "Embarcadero Station",
          minutes: minutes, direction: 0, at: Double(minutes) * 60, predicted: predicted)
  }

  @Test func aRowLeadsWithWhenToSetOff() throws {
    let row = try #require(CityNearbyRow(.init(leave: 5, times: [arrival(11), arrival(21)])))
    #expect(row.title == "Embarcadero")
    #expect(row.first == "Leave in 5 min")
    #expect(row.next == "arrives 11, 21 min")
    #expect(row.tone == .live)
    #expect(row.spoken == "leave in 5 minutes, arrives in 11, 21 minutes")
    #expect(CityNearbyRow(.init(leave: 0, times: [arrival(6)]))?.first == "Leave now")
    #expect(CityNearbyRow(.init(leave: 1, times: [arrival(1)]))?.spoken == "leave in 1 minute, arrives in 1 minute")
    #expect(CityNearbyRow(.init(leave: 1, times: [])) == nil)
  }

  @Test func estimatesSayThatTheyAre() throws {
    let bart = try #require(CityNearbyRow(.init(leave: 2, times: [arrival(8, mode: "bart")])))
    #expect(bart.tone == .estimated)
    #expect(bart.first == "Leave in ~2 min")
    #expect(bart.next == "arrives ~8 min")
    #expect(bart.spoken == "leave in about 2 minutes, arrives in about 8 minutes")
    let mixed = try #require(CityNearbyRow(.init(leave: 2, times: [arrival(8), arrival(19, predicted: false)])))
    #expect(mixed.next == "arrives 8, ~19 min")
  }
}
