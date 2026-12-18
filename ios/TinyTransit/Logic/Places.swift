// Port of web/src/ui/places.ts: the place picker's data. Places in corridor order, the lines each
// one serves, word-prefix search, ride times from the origin and recent places.
import Foundation

/// A place this close to Market (the F's route) is listed along it; farther ones are off Market.
/// Every place on the F's route is within 35 m of it; the nearest station off it is Union Square,
/// a block away at 150 m (tools/gtfs/extent.test.ts holds that gap).
private let onMarketMetres = 75.0
/// Stations off Market this close along it count as one cross street and list nearest Market
/// first (4th St's three meet Market at 4th, within a metre of each other).
private let crossStreetMetres = 100.0

/// Off-Market places in order: along Market, a cross street at a time, nearest Market first within one.
private func offOrder(_ off: [(ListedPlace, Double)]) -> [ListedPlace] {
  let byS = off.stableSorted { a, b in
    // a.s - b.s || name: equal or both infinite falls through to the name.
    if a.0.s != b.0.s && !(a.0.s.isInfinite && b.0.s.isInfinite) { return a.0.s < b.0.s }
    return jsLocaleLess(a.0.place.name, b.0.place.name)
  }
  var out: [ListedPlace] = []
  var i = 0
  while i < byS.count {
    var j = i + 1
    while j < byS.count, byS[j].0.s - byS[i].0.s <= crossStreetMetres { j += 1 }
    out += byS[i..<j].stableSorted { a, b in a.1 != b.1 ? a.1 < b.1 : jsLocaleLess(a.0.place.name, b.0.place.name) }.map(\.0)
    i = j
  }
  return out
}

struct ListedPlace: Sendable, Hashable, Identifiable {
  var place: Place
  /// Metres along Market from the Embarcadero end; infinite for a place with no Market line.
  var s: Double
  var id: String { place.id }
}

struct PlaceList: Sendable, Hashable {
  /// Stations and street stops along Market: Embarcadero first, then the F's waterfront stops walking away from it, then out along Market.
  var market: [ListedPlace]
  /// Stations off Market (16th St Mission, the J and N stops), nearest to Embarcadero first.
  var off: [ListedPlace]

  static let empty = PlaceList(market: [], off: [])
}

private func marketLine(_ staticData: StaticData, origin: LatLon) -> Line? {
  let shapes = staticData.shapes
    .filter { $0.agency == .muni && $0.line == "F" && $0.direction == .outbound && $0.points.count >= 2 }
    .stableSorted { $0.seq < $1.seq }
  let pts = shapes.flatMap { $0.points.map { toMetres(origin, $0) } }
  return pts.count >= 2 ? Line(pts) : nil
}

/// Every place: along Market from Embarcadero outward (the F's waterfront stops right after Embarcadero), then the stations off it.
func placeList(_ staticData: StaticData, _ m: MapManifest) -> PlaceList {
  let line = marketLine(staticData, origin: m.origin)
  var market: [ListedPlace] = []
  var off: [(ListedPlace, Double)] = []
  for place in staticData.places {
    let on = line.flatMap { nearestOnLine($0, toMetres(m.origin, place)) }
    if let on, on.dist <= onMarketMetres {
      market.append(ListedPlace(place: place, s: on.s))
    } else if place.station {
      off.append((ListedPlace(place: place, s: on?.s ?? .infinity), on?.dist ?? .infinity))
    }
  }
  // The F starts on the waterfront, before Market's first station. The list still opens with that
  // station; the stops before it follow, walking away from it up the waterfront, then Market.
  var along = market.stableSorted { $0.s < $1.s }
  if let first = along.firstIndex(where: { $0.place.station }), first > 0 {
    along = [along[first]] + along[..<first].reversed() + along[(first + 1)...]
  }
  return PlaceList(
    market: along,
    off: offOrder(off))
}

struct PlaceBadge: Codable, Sendable, Hashable {
  var text: String
  var name: String
  var color: String
  var textColor: String
}

private let metroOrder = ["J", "K", "L", "M", "N", "T"]

/// Shuttle and owl buses that stand in for rail lines; not worth a badge of their own.
private func isStandIn(_ line: String) -> Bool {
  if line == "KLM" { return true }
  let upper = line.allSatisfy { $0.isASCII && $0.isUppercase }
  if upper && line.count > 3 && line.hasSuffix("BUS") { return true }
  if upper && line.count == 4 && line.hasSuffix("OWL") { return true }
  return false
}

/// The badges a place gets: each BART line, each Metro line, the F, and "Bus" when ordinary buses stop there.
func placeBadges(_ place: Place, lines: [LineInfo], hidden: HiddenAgencies = []) -> [PlaceBadge] {
  let info = Dictionary(lines.map { ("\($0.agency.rawValue):\($0.line)", $0) }, uniquingKeysWith: { _, b in b })
  var served: [String] = []
  for s in place.stops {
    for l in s.lines {
      let k = "\(s.agency.rawValue):\(l)"
      if !hidden.hides(s.agency, line: l, mode: info[k]?.mode), !served.contains(k) { served.append(k) }
    }
  }
  var out: [PlaceBadge] = []
  func badge(_ line: LineInfo) -> PlaceBadge {
    PlaceBadge(text: badgeLabel(agency: line.agency, line: line.line), name: line.agency == .bart ? "BART \(line.name)" : line.name,
               color: line.color, textColor: line.textColor)
  }
  for line in BadgeShape.bartLines {
    let key = "bart:\(line)"
    if served.contains(key), let l = info[key] { out.append(badge(l)) }
  }
  if served.contains(where: { $0.hasPrefix("bart:") && (info[$0] == nil || BadgeShape.bartLabels[String($0.dropFirst(5))] == nil) }) {
    out.append(PlaceBadge(text: "BART", name: "BART", color: "#ffd200", textColor: "#10131b"))
  }
  let metro = served.compactMap { info[$0] }.filter { $0.mode == .metro }
    .stableSorted { (metroOrder.firstIndex(of: $0.line) ?? -1) < (metroOrder.firstIndex(of: $1.line) ?? -1) }
  out += metro.map(badge)
  for k in served {
    if let l = info[k], l.mode == .streetcar || l.mode == .cablecar { out.append(badge(l)) }
  }
  if served.contains(where: { k in info[k].map { $0.mode == .bus && !isStandIn($0.line) } ?? false }) {
    out.append(PlaceBadge(text: "Bus", name: "Bus", color: "#e6e8ed", textColor: "#3a4050"))
  }
  return out
}

/// Places whose name has a word starting with each word of the query, so "16" finds 16th St
/// Mission and Church & 16th, and "van" finds Van Ness. Stations first, then by name.
func searchPlaces(_ query: String, _ places: [Place]) -> [Place] {
  let words = foldName(query).split(separator: " ")
  if words.isEmpty { return [] }
  return places
    .filter { p in
      let name = foldName(p.name).split(separator: " ")
      return words.allSatisfy { w in name.contains { $0.hasPrefix(w) } }
    }
    .stableSorted { a, b in a.station != b.station ? a.station : jsLocaleLess(a.name, b.name) }
}

/// Shortest ride from the origin to each place, in whole minutes, from the trips in the snapshot.
func rideMinutes(_ snapshot: Snapshot, originId: String, now: Double) -> [String: Int] {
  var best: [String: Int] = [:]
  for t in snapshot.trips {
    guard let i = t.stops.firstIndex(where: { $0.placeId == originId && $0.depart >= now }) else { continue }
    let from = t.stops[i].depart
    for s in t.stops[(i + 1)...] where s.placeId != originId {
      let m = max(1, jsRound((s.arrive - from) / 60))
      if m < best[s.placeId] ?? .max { best[s.placeId] = m }
    }
  }
  return best
}

// MARK: - Recent places

/// Where recents are kept: UserDefaults in the app, a dictionary in tests.
protocol KeyValueStore: AnyObject {
  func string(forKey key: String) -> String?
  func set(_ value: Any?, forKey key: String)
}

extension UserDefaults: KeyValueStore {}

enum Recents {
  static let key = "tiny-transit:recent-places"
  static let max = 5

  /// Recently chosen place ids, newest first, known places only.
  static func load(_ store: KeyValueStore?, known: Set<String>) -> [String] {
    guard let raw = store?.string(forKey: key), let data = raw.data(using: .utf8),
      let ids = try? JSONSerialization.jsonObject(with: data) as? [Any]
    else { return [] }
    return Array(ids.compactMap { $0 as? String }.filter { known.contains($0) }.prefix(max))
  }

  /// Puts places at the front of the recents, newest first, without repeats.
  @discardableResult
  static func save(_ store: KeyValueStore?, recents: [String], used: [String]) -> [String] {
    var next: [String] = []
    for id in used + recents where !next.contains(id) { next.append(id) }
    next = Array(next.prefix(max))
    if let data = try? JSONSerialization.data(withJSONObject: next), let s = String(data: data, encoding: .utf8) {
      store?.set(s, forKey: key)
    }
    return next
  }
}
