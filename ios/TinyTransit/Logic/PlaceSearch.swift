// "Where to?" on either map: one list of places, and one store of recent ones, for the corridor's
// places and the whole city's.
import Foundation

enum PickerStep: String, Identifiable {
  case from, to
  var id: String { rawValue }
}

/// A place the search can offer. A station both maps know is one place, named by its corridor id.
struct SearchPlace: Codable, Sendable, Hashable, Identifiable {
  let name: String
  /// Its id on Market Street, for a place on that map.
  var corridor: String? = nil
  /// Where it is on All SF; nil for one chosen on Market Street, which knows it by coordinates.
  var city: CityPlanner.Place? = nil

  init(_ place: Place) {
    name = place.name
    corridor = place.id
  }

  init(_ place: CityPlanner.Place, corridor: String? = nil) {
    name = place.name
    city = place
    self.corridor = corridor
  }

  var id: String { corridor ?? city.map { "\($0.name)@\($0.x),\($0.y)" } ?? name }
  var isLocation: Bool { city?.isLocation ?? false }
}

extension CityPlanner.Place {
  /// Stations are the places with a departures board.
  var station: Bool { recent.detail == "Station" }

  /// The corridor's name for this place. `points` are the corridor's places on All SF's map, and
  /// the two name a stop differently: "Duboce & Church" is "Church St & Duboce Ave".
  func corridorTwin(in places: [Place], at points: [String: CityPlanner.Point]) -> Place? {
    let words = nameWords(name)
    return places.first { place in
      guard let at = points[place.id], hypot(at.x - x, at.y - y) <= 9, place.name.contains("&") == name.contains("&") else { return false }
      let own = nameWords(place.name)
      return station ? own.isSubset(of: words) : own == words
    }
  }
}

private func nameWords(_ name: String) -> Set<Substring> {
  Set(foldName(name).split(separator: " ")).subtracting(["st", "street", "the", "ave"])
}

/// "My location" as an end of a trip. As on the web, Market Street uses its own nearest place when
/// there is one in reach; otherwise it is where the phone is in the city.
func placeHere(_ fix: LatLon?, city: CityPlanner.Place?, on market: StaticData?) -> SearchPlace? {
  if let fix, let market, let place = nearestPlace(market, fix, maxMetres: 400) { return SearchPlace(place) }
  return city.map { SearchPlace($0) }
}

/// What typing finds. On Market Street its own places come first, then the rest of the city, each once.
func searchResults(
  _ query: String, places: [Place], city: [CityPlanner.Place], at points: [String: CityPlanner.Point], onMarket: Bool
) -> [SearchPlace] {
  var found = onMarket ? searchPlaces(query, places).map { SearchPlace($0) } : []
  for place in city {
    let twin = place.corridorTwin(in: places, at: points)
    let result = twin.flatMap { onMarket ? SearchPlace($0) : nil } ?? SearchPlace(place, corridor: twin?.id)
    if !found.contains(where: { $0.id == result.id }) { found.append(result) }
  }
  return found
}

// MARK: - Recent places

/// Where recents are kept: UserDefaults in the app, a dictionary in tests.
protocol KeyValueStore: AnyObject {
  func string(forKey key: String) -> String?
  func data(forKey key: String) -> Data?
  func set(_ value: Any?, forKey key: String)
}

extension UserDefaults: KeyValueStore {}

/// The places used last, newest first, on either map.
enum Recents {
  static let key = "recentPlaces"
  /// Before one search covered both maps, each kept its own five.
  static let marketKey = "tiny-transit:recent-places"
  static let cityKey = "cityRecentPlaces"
  static let max = 8

  /// `places` are the corridor's, empty until they load: the ones it no longer has are dropped, and
  /// the list Market Street used to keep, of their ids alone, waits for them.
  static func load(_ store: KeyValueStore, places: [Place]) -> [SearchPlace] {
    var recents = decode([SearchPlace].self, store.data(forKey: key))
    let known = Set(places.map(\.id))
    if !places.isEmpty { recents.removeAll { $0.corridor.map { !known.contains($0) } ?? false } }
    var old: [SearchPlace] = []
    if let data = store.data(forKey: cityKey) {
      old += decode([CityPlanner.Place].self, data).map { SearchPlace($0.recent) }
    }
    let ids = places.isEmpty ? nil : store.string(forKey: marketKey)
    if let ids {
      old += decode([String].self, Data(ids.utf8)).compactMap { id in places.first { $0.id == id } }.map { SearchPlace($0) }
    }
    guard !old.isEmpty else { return recents }
    recents = save(store, recents: recents, used: [], older: old)
    store.set(nil, forKey: cityKey)
    if ids != nil { store.set(nil, forKey: marketKey) }
    return recents
  }

  /// Puts places at the front of the recents without repeats. "My location" is wherever the rider
  /// is, so it is never one.
  @discardableResult
  static func save(_ store: KeyValueStore, recents: [SearchPlace], used: [SearchPlace], older: [SearchPlace] = []) -> [SearchPlace] {
    var next: [SearchPlace] = []
    for place in used.map(\.recent) + recents + older where !place.isLocation && !next.contains(where: { $0.id == place.id }) {
      next.append(place)
    }
    next = Array(next.prefix(max))
    if let data = try? JSONEncoder().encode(next) { store.set(data, forKey: key) }
    return next
  }

  /// Includes the lists from before one search covered both maps.
  static func clear(_ store: KeyValueStore) {
    for key in [key, marketKey, cityKey] { store.set(nil, forKey: key) }
  }

  private static func decode<T: Decodable>(_ type: [T].Type, _ data: Data?) -> [T] {
    data.flatMap { try? JSONDecoder().decode(type, from: $0) } ?? []
  }
}

private extension SearchPlace {
  var recent: SearchPlace { city.map { SearchPlace($0.recent, corridor: corridor) } ?? self }
}
