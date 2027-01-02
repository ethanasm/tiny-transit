import Foundation
import Testing
@testable import TinyTransit

struct CityNearbyTests {
  @Test func aPlaceThatIsOnlyLookedAtSaysWhenTheyCome() throws {
    let row = try #require(CityNearbyRow(.init(leave: 6, times: [arrival(6), arrival(19)]), looking: true))
    #expect(row.first == "6 min" && row.next == "then 19 min")
    #expect(row.spoken == "arrives in 6, 19 minutes")
    let now = try #require(CityNearbyRow(.init(leave: 0, times: [arrival(0)]), looking: true))
    #expect(now.first == "Now" && now.next == "")
  }

  @Test func theListIsAboutTheRiderUntilTheMapIsMovedAway() {
    let rider = CityPlanner.Point(x: 800, y: 500)
    #expect(CityLook.onRider(.init(x: 808, y: 500), rider: rider, scale: 3))
    #expect(!CityLook.onRider(.init(x: 815, y: 500), rider: rider, scale: 3))
    // Zoomed out, a few points on the screen are further.
    #expect(CityLook.onRider(.init(x: 815, y: 500), rider: rider, scale: 1))
    #expect(!CityLook.onRider(rider, rider: nil, scale: 3))
    var look = CityLook()
    #expect(look.isSettled(at: rider))
    look.settle(at: rider)
    #expect(look.isSettled(at: .init(x: 800.5, y: 500)))
    #expect(!look.isSettled(at: .init(x: 830, y: 500)))
  }

  @Test func thePlannerHasTheRidersWalkToAListElsewhere() async throws {
    let rail = try JSONDecoder().decode(CityRail.self, from: Repo.data("web/public/sf/rail.json"))
    let powell = try #require(rail.stops.first { $0.name == "Powell" })
    let stop = CityPlanner.NearbyStop(name: powell.name, x: powell.x, y: powell.y, walk: 0, lines: [])
    let found = try await CityPlanner().reach(from: .init(name: "Here", detail: "", x: 400, y: 600), to: [(stop, [arrival(5, mode: "bart"), arrival(5, mode: "none")]), (stop, [])])
    let walk = try #require(found.first?.walk), ready = try #require(found.first?.ready.first ?? nil)
    #expect(walk > 30 && ready >= Double(walk))
    #expect(found.last == .init(walk: nil, ready: []))
  }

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

  @Test func aWaitingCaltrainGivesTheClockTimeItLeaves() throws {
    // 4:20 PM on December 29, 2026.
    let train = CityPlanner.Arrival(id: "caltrain:518", line: "Caltrain", mode: "train", destination: "San Jose Diridon", minutes: 20,
                                    direction: 1, at: 1_798_590_000, predicted: false, scheduled: true)
    let row = try #require(CityNearbyRow(.init(leave: 12, times: [train])))
    #expect(row.first == "Leave in 12 min" && row.next == "departs 4:20" && row.tone == .scheduled)
    #expect(row.spoken == "leave in 12 minutes, departs 4:20")
  }
}
