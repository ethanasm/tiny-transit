import Foundation
import JavaScriptCore
import Testing
@testable import TinyTransit

/// Saved commutes, which only the phone's new home shows, from the planner that ships in the app.
struct CommutesTests {
  @Test func bundledPlannerSavesACommuteAndSaysWhenToLeave() throws {
    let context = try #require(JSContext())
    context.setObject(String(decoding: try Repo.data("shared/data/city-network.json"), as: UTF8.self), forKeyedSubscript: "cityNetworkJSON" as NSString)
    context.evaluateScript(String(decoding: try Repo.data("shared/data/city-planner.js"), as: UTF8.self))
    let answer = context.evaluateScript("""
      const end = name => CityPlanner.commuteEnd(CityPlanner.search(name)[0]);
      const { commutes } = CityPlanner.putCommute([], { id: "1", name: "Work", from: "here", to: end("Ferry Building"), avoid: [] });
      const [kept] = CityPlanner.readCommutes(JSON.stringify(commutes));
      const train = { id: "first", line: "M", x: 665.21, y: 609.74, angle: 58, time: 1000 };
      const now = CityPlanner.commuteNow(kept, CityPlanner.locate(37.7675, -122.431), [train], 1000);
      [kept.name, now.state, now.trip.legs.find(l => l.kind === "ride").line, now.leaveAt >= 1000 && now.arriveAt > now.leaveAt].join(" ");
      """)?.toString()
    #expect(context.exception == nil)
    #expect(answer == "Work trip M true")
  }

  private let castro = Commute.Spot(name: "Castro", detail: "Station", lat: 37.7627, lon: -122.4352)
  private let ferry = Commute.Spot(name: "Ferry Building", detail: "Landmark", lat: 37.7955, lon: -122.3937)

  @Test func savesAndReadsCommutesThroughThePlanner() async throws {
    let planner = CityPlanner()
    let work = Commute(id: "1", name: " Work ", from: .place(castro), to: ferry, direct: true, after: 17 * 60 + 30)
    let saved = try await planner.put(work, in: [])
    let commutes = try #require(saved.commutes)
    #expect(commutes.first?.name == "Work" && commutes.first?.direct == true && commutes.first?.after == 1050)
    let store = try #require(UserDefaults(suiteName: "commutes \(UUID().uuidString)"))
    try Commutes.save(store, commutes)
    #expect(try await planner.commutes(in: Commutes.load(store)) == commutes)
    #expect(try await planner.put(Commute(id: "2", name: "", from: .here, to: ferry), in: commutes).problem == .name)
    #expect(try await planner.put(Commute(id: "2", name: "Round", from: .place(ferry), to: ferry), in: commutes).problem == .same)
    let home = Commute(id: "3", name: "Home", from: .place(ferry), to: castro)
    let order = try await planner.nearestFirst(commutes + [home], here: LatLon(lat: ferry.lat, lon: ferry.lon))
    #expect(order.map(\.id) == ["3", "1"])
    #expect(home.reversed?.from == .place(castro) && Commute(id: "4", name: "A", from: .here, to: ferry).reversed == nil)
  }

  @Test @MainActor func keepsNothingThatHasGoneSinceItWasOpened() async throws {
    let store = try #require(UserDefaults(suiteName: "commutes \(UUID().uuidString)"))
    let commutes = PhoneCommutes(planner: CityPlanner(), store: store)
    let work = Commute(id: "1", name: "Work", from: .place(castro), to: ferry)
    var office = work
    office.name = "Office"
    #expect(await commutes.save(work) == nil)
    #expect(await commutes.save(office, was: work) == nil)
    #expect(await commutes.delete(work) == .changed)
    #expect(commutes.list == [office] && commutes.shown == office)
    // As a session that runs out does.
    Commutes.clear(store)
    #expect(await commutes.save(work, was: office) == .changed)
    #expect(commutes.list.isEmpty && commutes.shown == nil)
    #expect(Commutes.load(store) == nil)
  }

  @Test func saysWhenToLeaveAndKeepsItWithoutASignal() async throws {
    let planner = CityPlanner()
    let here = try #require(try await planner.locate(LatLon(lat: 37.7675, lon: -122.431)))
    let train = CitySnapshot.Vehicle(id: "first", destination: "Embarcadero", mode: "metro", line: "M", x: 665.21, y: 609.74, angle: 58, time: 1000)
    let work = Commute(id: "1", name: "Work", from: .here, to: ferry, avoid: ["bus"])
    let now = try await planner.now(work, here: here, vehicles: [train], now: 1000)
    #expect(now.state == .trip && now.lines == "M" && now.times(at: 1000, later: nil)?.hasPrefix("Board ") == true)
    // The signal is gone, and so is every report. What was known stands until the train has left.
    let board = try #require(now.trip?.rides.first?.startAt)
    let down = try await planner.now(work, here: here, vehicles: [], now: 1010, down: true, before: now)
    #expect(down.trip?.rides.first?.vehicleId == "first" && down.confidence?.leave == .estimated)
    #expect(now.times(at: board + 1, later: nil) == nil)
    #expect(try await planner.now(work, here: nil, vehicles: [train], now: 1000).state == .locate)
  }
}
