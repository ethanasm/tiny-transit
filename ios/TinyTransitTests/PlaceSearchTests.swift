import Foundation
import Testing
@testable import TinyTransit

/// A dictionary standing in for UserDefaults.
private final class MemoryStore: KeyValueStore {
  var values: [String: Any] = [:]
  func string(forKey key: String) -> String? { values[key] as? String }
  func data(forKey key: String) -> Data? { values[key] as? Data }
  func set(_ value: Any?, forKey key: String) { values[key] = value }
}

@Suite("Where to?")
struct PlaceSearchTests {
  private let powell = CityPlanner.Place(name: "Powell", detail: "Muni · BART", x: 953.05, y: 425.31)
  private let mission = CityPlanner.Place(name: "16th Street / Mission", detail: "BART", x: 857.23, y: 571.83)
  private let hall = CityPlanner.Place(name: "City Hall", detail: "1 Dr Carlton B Goodlett Pl", x: 866.9, y: 462.6)
  private let points: [String: CityPlanner.Point] = [
    "powell": .init(x: 953.2, y: 424.9), "church": .init(x: 779.8, y: 552.6), "duboce-church": .init(x: 779, y: 535.9),
    "16th-st-mission": .init(x: 857.47, y: 572.04), "ferry-building": .init(x: 1067.91, y: 348.87),
  ]

  private func places() throws -> [Place] { try Repo.recordedStatic.places }
  private func place(_ id: String) throws -> Place { try #require(places().first { $0.id == id }) }

  @Test func myLocationIsTheNearestPlaceOnMarketStreet() throws {
    let data = try Repo.recordedStatic
    let powell = try place("powell")
    let near = LatLon(lat: powell.lat + 0.0005, lon: powell.lon)
    let zoo = LatLon(lat: 37.7345, lon: -122.5015)
    let city = CityPlanner.Place(name: "My location", detail: "San Francisco", x: 1, y: 2)
    #expect(placeHere(near, city: city, on: data)?.corridor == "powell")
    #expect(placeHere(near, city: city, on: nil)?.isLocation == true)
    #expect(placeHere(zoo, city: city, on: data)?.isLocation == true)
    #expect(placeHere(zoo, city: nil, on: data) == nil && placeHere(nil, city: nil, on: data) == nil)
  }

  @Test func aStationOnBothMapsIsOnePlace() throws {
    let places = try places()
    func twin(_ name: String, _ detail: String, _ x: Double, _ y: Double) -> String? {
      CityPlanner.Place(name: name, detail: detail, x: x, y: y).corridorTwin(in: places, at: points)?.id
    }
    #expect(twin("Powell", "Muni · BART", 953.05, 425.31) == "powell")
    #expect(twin("16th Street / Mission", "Station", 857.23, 571.83) == "16th-st-mission")
    #expect(twin("Church St & Duboce Ave", "Muni", 778.97, 535.73) == "duboce-church")
    #expect(twin("Ferry Building", "1 Ferry Building", 1066.94, 340.58) == "ferry-building")
    // A different stop, address or landmark is its own place, however near.
    #expect(twin("Powell St & Market St", "Muni", 952, 422) == nil)
    #expect(twin("The Embarcadero & Ferry Building", "Muni", 1066.37, 345.63) == nil)
    #expect(twin("200 Church St", "Approximate address · SF", 780, 553) == nil)
    #expect(twin("Powell", "Muni", 900, 425) == nil)
  }

  @Test func marketStreetsPlacesComeFirstAndOnce() throws {
    let places = try places()
    let clay = CityPlanner.Place(name: "Powell St & Clay St", detail: "Muni", x: 938.5, y: 346.16)
    let market = searchResults("pow", places: places, city: [clay, powell], at: points, onMarket: true)
    #expect(market.map(\.id) == ["powell", "Powell St & Clay St@938.5,346.16"])
    #expect(market[0].corridor == "powell" && market[1].corridor == nil)
    // Found by the city's name for it, but still the corridor's row.
    let street = searchResults("16th street", places: places, city: [mission], at: points, onMarket: true)
    #expect(street.map(\.name) == ["16th St Mission"])
    // All SF keeps its own order and names, and knows which are the corridor's.
    let city = searchResults("pow", places: places, city: [clay, powell], at: points, onMarket: false)
    #expect(city.map(\.name) == ["Powell St & Clay St", "Powell"] && city.map(\.corridor) == [nil, "powell"])
  }

  @Test func theCorridorSearchWorksWithoutTheCitys() throws {
    let found = searchResults("van", places: try places(), city: [], at: [:], onMarket: true)
    #expect(found.map(\.name) == ["Van Ness"])
  }

  @Test func onlyStationsHaveABoard() {
    #expect(powell.station && CityPlanner.Place(name: "Powell", detail: "Station", x: 0, y: 0).station)
    #expect(!hall.station && !CityPlanner.Place(name: "My location", detail: "San Francisco", x: 0, y: 0).station)
  }

  @Test func recentsAreNewestFirstWithoutRepeatsOrMyLocation() throws {
    let store = MemoryStore()
    let here = CityPlanner.Place(name: "My location", detail: "San Francisco", x: 1, y: 2)
    let castro = SearchPlace(try place("castro"))
    var recents = Recents.save(store, recents: [], used: [castro, SearchPlace(here)])
    #expect(recents == [castro])
    recents = Recents.save(store, recents: recents, used: [SearchPlace(powell, corridor: "powell"), SearchPlace(hall)])
    #expect(recents.map(\.name) == ["Powell", "City Hall", "Castro"])
    // Services change, so a station is kept without them.
    #expect(recents[0].city?.detail == "Station")
    // The same station chosen on the other map moves up instead of appearing twice.
    recents = Recents.save(store, recents: recents, used: [castro, SearchPlace(try place("powell"))])
    #expect(recents.map(\.id) == ["castro", "powell", "City Hall@866.9,462.6"])
    #expect(Recents.load(store, places: try places()) == recents)
  }

  @Test func bothOldListsAreKept() throws {
    let store = MemoryStore()
    store.values[Recents.cityKey] = try JSONEncoder().encode([powell, hall])
    store.values[Recents.marketKey] = "[\"castro\",\"gone\",\"church\"]"
    // The corridor's places are not in yet, so its list waits.
    #expect(Recents.load(store, places: []).map(\.name) == ["Powell", "City Hall"])
    #expect(store.values[Recents.cityKey] == nil && store.values[Recents.marketKey] != nil)
    let all = Recents.load(store, places: try places())
    #expect(all.map(\.name) == ["Powell", "City Hall", "Castro", "Church"])
    #expect(all[2].corridor == "castro" && store.values[Recents.marketKey] == nil)
    #expect(Recents.load(store, places: try places()) == all)
  }

  @Test func recentsSurviveJunk() throws {
    let store = MemoryStore()
    store.values = [Recents.key: Data("not json".utf8), Recents.cityKey: Data("[1]".utf8), Recents.marketKey: "[1, null]"]
    #expect(Recents.load(store, places: try places()).isEmpty)
    // A corridor place that is no longer in the data goes.
    let gone = Place(id: "gone", name: "Gone", station: true, stops: [], lat: 0, lon: 0)
    let saved = Recents.save(store, recents: [], used: [SearchPlace(gone), SearchPlace(hall)])
    #expect(saved.count == 2)
    #expect(Recents.load(store, places: try places()).map(\.name) == ["City Hall"])
  }
}
