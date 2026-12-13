import Foundation
import Testing
@testable import TinyTransit

/// A dictionary standing in for UserDefaults.
private final class MemoryStore: KeyValueStore {
  var values: [String: Any] = [:]
  func string(forKey key: String) -> String? { values[key] as? String }
  func set(_ value: Any?, forKey key: String) { values[key] = value }
}

@Suite("Planner")
struct PlannerTests {
  @Test func recentsKeepFiveNewestFirstWithoutRepeats() {
    let store = MemoryStore()
    var r = Recents.save(store, recents: [], used: ["castro", "powell"])
    #expect(r == ["castro", "powell"])
    r = Recents.save(store, recents: r, used: ["church", "powell"])
    #expect(r == ["church", "powell", "castro"])
    r = Recents.save(store, recents: r, used: ["a", "b", "c"])
    #expect(r == ["a", "b", "c", "church", "powell"])
    let known: Set = ["a", "c", "church", "powell", "castro"]
    #expect(Recents.load(store, known: known) == ["a", "c", "church", "powell"])
  }

  @Test func recentsSurviveJunk() {
    let store = MemoryStore()
    store.values[Recents.key] = "not json"
    #expect(Recents.load(store, known: ["powell"]).isEmpty)
    store.values[Recents.key] = "[1, \"powell\", null]"
    #expect(Recents.load(store, known: ["powell"]) == ["powell"])
    #expect(Recents.load(nil, known: ["powell"]).isEmpty)
  }

  @Test func searchMatchesWordPrefixesStationsFirst() throws {
    let places = try Repo.recordedStatic.places
    let sixteen = searchPlaces("16", places).map(\.name)
    #expect(sixteen.first == "16th St Mission")
    #expect(sixteen.contains("Church & 16th"))
    #expect(searchPlaces("van", places).map(\.name) == ["Van Ness"])
    #expect(searchPlaces("  ", places).isEmpty)
  }

  @Test func departuresGroupByDirectionWithThreeTimes() throws {
    let f = try Repo.fixture("recorded")
    let now = f.snapshot.generatedAt
    let groups = departures(snapshot: f.snapshot, staticData: f.staticData, placeId: "embarcadero", now: now)
    #expect(!groups.isEmpty)
    for g in groups {
      #expect(g.title.hasPrefix("Toward ") || ["Inbound", "Outbound", "Other departures"].contains(g.title))
      for r in g.rows {
        #expect(r.times.count <= 3 && !r.times.isEmpty)
        #expect(r.times == r.times.sorted { $0.at < $1.at })
      }
    }
  }

  @Test func placeInViewHoldsTheCurrentPlaceWithinSlack() throws {
    let places = try Repo.recordedStatic.places
    let powell = try #require(places.first { $0.id == "powell" })
    let market4th = try #require(places.first { $0.id == "market-4th" })
    // Halfway between them, Powell is kept; right at the 4th St stop, it moves.
    let mid = LatLon(lat: (powell.lat + market4th.lat) / 2, lon: (powell.lon + market4th.lon) / 2)
    #expect(placeInView(places, at: mid, current: powell)?.id == "powell")
    #expect(placeInView(places, at: market4th, current: powell)?.id == "market-4th")
  }

  @Test func sliderStepsStationToStation() {
    let stations = [CorridorStation(id: "a", name: "A", s: 100), CorridorStation(id: "b", name: "B", s: 300)]
    let range = CorridorRange(lo: 0, hi: 400)
    #expect(stepStation(stations, range, 0, 1) == 100)
    #expect(stepStation(stations, range, 101, 1) == 300)
    #expect(stepStation(stations, range, 300, 1) == 400)
    #expect(stepStation(stations, range, 300, -1) == 100)
    #expect(stepStation(stations, range, 50, -1) == 0)
    #expect(sliderValueText(stations, 260) == "Near B")
    #expect(fractionOf(range, 100) == 0.25 && sAtFraction(range, 0.75) == 300)
  }
}
