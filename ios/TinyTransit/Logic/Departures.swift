// Soonest-first departure board for the place in view. Mirrors web/src/ui/departures.ts.
import Foundation

struct DepartureTime: Codable, Sendable, Hashable {
  var tripId: String
  var vehicleId: String?
  var at: Double
  /// Same meaning as a trip option's status.
  var status: TripStatus
}

enum DepartureTone: String, Codable, Sendable, Hashable {
  case live, estimated, scheduled
}

struct DepartureRow: Codable, Sendable, Hashable, Identifiable {
  /// Stable across refreshes: agency, line, headsign, direction and boarding stop.
  var key: String
  var agency: Agency
  var line: String
  var headsign: String
  /// The run's, nil when the feed gives none.
  var direction: Direction?
  var badge: String
  var color: String
  var textColor: String
  /// Signed destination, falling back to the route when the sign is missing.
  var title: String
  /// "Ocean View · Metro platform", "Blue Line · BART platform".
  var sub: String
  /// "3 min", "now", "~4 min".
  var first: String
  /// "then 11, 19", "estimated", "scheduled", or "".
  var next: String
  var live: Bool
  var tone: DepartureTone
  var times: [DepartureTime]
  /// The soonest of its runs with a vehicle on it, to show on the map; nil when none has one.
  var vehicleId: String?

  var id: String { key }
}

private let departureTimes = 3
private let horizonSeconds = 60.0 * 60
private let shortHeadsign = ["San Francisco International Airport": "SFO Airport"]
/// Signs that name a place by another name, folded: the N's inbound runs are signed for the
/// Caltrain station and the ballpark and end at 4th & King, its terminus.
let signPlaces = ["caltrain ballpark": "4th-king"]

/// A sign as a row shows it: "Balboa Park", not "Balboa Park Station".
func shortSign(_ headsign: String) -> String {
  var s = tidy(headsign)
  if s.hasSuffix(" Station") { s.removeLast(" Station".count) }
  return shortHeadsign[s] ?? s
}

private func wholeMinutes(_ at: Double, _ now: Double) -> Int { max(0, Int(((at - now) / 60).rounded(.down))) }

private func boardingLocation(_ stop: Stop?, place: Place) -> String {
  guard let stop else { return place.name }
  switch stop.level {
  case .bart: return "BART platform"
  case .metro: return "Metro platform"
  case .street:
    let name = tidy(stop.name).replacingOccurrences(of: #" St(?= & |$)"#, with: "", options: .regularExpression)
    return name.isEmpty ? place.name : name
  }
}

/// Each service at each boarding stop gets its next three departures in the coming hour.
/// Keep direction in the key even when two runs have identical signs.
func departures(snapshot: Snapshot, staticData: StaticData, placeId: String, now: Double) -> [DepartureRow] {
  guard let place = staticData.places.first(where: { $0.id == placeId }) else { return [] }
  let stops = Dictionary(place.stops.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
  let lines = Dictionary(staticData.lines.map { ("\($0.agency.rawValue):\($0.line)", $0) }, uniquingKeysWith: { _, b in b })
  // A major station ahead distinguishes a real departure from a tail past the signed terminus.
  let major = Set(staticData.places.filter { p in p.station && p.stops.contains { $0.level != .street } }.map(\.id))
  // The places each line calls at, with their names as words, for reading a run's sign.
  var calls: [String: [(id: String, words: [String])]] = [:]
  for p in staticData.places {
    let named = (id: p.id, words: words(p.name))
    for key in Set(p.stops.flatMap { s in s.lines.map { "\(s.agency.rawValue):\($0)" } }) { calls[key, default: []].append(named) }
  }
  let hereWords = Set(words(place.name))

  var order: [String] = []
  var rows: [String: DepartureRow] = [:]
  for t in snapshot.trips {
    let visits = t.stops.indices.filter { i in
      let stop = t.stops[i]
      return stop.placeId == placeId && stop.depart >= now && stop.depart - now <= horizonSeconds
    }
    guard !visits.isEmpty else { continue }
    // Its sign names a place on its line that is not ahead of it, and no big station is ahead: it
    // ends here, or what is left is a tail past the place on its sign (a late K signed "Embarcadero
    // Station" runs on to the platform at Folsom). The sign means the place with the most words of
    // its name on it, whole words only: "Church + Duboce" is Duboce & Church, not Church.
    let sign = Set(words(t.headsign))
    let called = calls["\(t.agency.rawValue):\(t.line)"] ?? []
    let signed = called
      .filter { c in c.words.allSatisfy { sign.contains($0) } }
      .stableSorted { a, b in a.words.count != b.words.count ? a.words.count > b.words.count : jsLocaleLess(a.id, b.id) }
      .first ?? signPlaces[foldName(t.headsign)].flatMap { id in called.first { $0.id == id } }
    let dir = t.direction?.rawValue ?? "other"
    // One trip can board at several stops in a station, as the 5 does at Montgomery.
    // A second visit to the same curb is still the same trip, not a later service.
    var seen = Set<String>()
    for i in visits {
      let ahead = t.stops[(i + 1)...]
      if let signed, !ahead.contains(where: { $0.placeId == signed.id }),
         !ahead.contains(where: { $0.placeId != placeId && major.contains($0.placeId) }) { continue }
      // Or its sign is part of this place's name and it calls nowhere else: the N signed "Folsom" ends
      // at Embarcadero & Folsom.
      if !ahead.contains(where: { $0.placeId != placeId }) && sign.allSatisfy({ hereWords.contains($0) }) { continue }
      let stop = t.stops[i]
      guard seen.insert(stop.stopId).inserted else { continue }
      let key = "\(t.agency.rawValue):\(t.line):\(t.headsign):\(dir):\(stop.stopId)"
      if rows[key] == nil {
        let info = lines["\(t.agency.rawValue):\(t.line)"]
        let badge = badgeLabel(agency: t.agency, line: t.line)
        let location = boardingLocation(stops[stop.stopId], place: place)
        let destination = shortSign(t.headsign)
        var route = tidy(info?.name ?? "")
        if route.isEmpty && t.agency == .bart { route = "\(t.line) Line" }
        if route == badge { route = "" }
        if route.hasPrefix(badge + " ") { route.removeFirst(badge.count + 1) }
        let title = destination.isEmpty ? (route.isEmpty ? t.line : route) : destination
        let sub = [destination.isEmpty ? "" : route, location].filter { !$0.isEmpty }.joined(separator: " · ")
        rows[key] = DepartureRow(
          key: key, agency: t.agency, line: t.line, headsign: t.headsign, direction: t.direction, badge: badge,
          color: info?.color ?? "#5b6272", textColor: info?.textColor ?? "#ffffff",
          title: title, sub: sub, first: "", next: "", live: false, tone: .scheduled, times: [], vehicleId: nil)
        order.append(key)
      }
      let onTrip = t.vehicleId != nil && t.vehicleOnTrip
      rows[key]!.times.append(
        DepartureTime(tripId: t.tripId, vehicleId: t.vehicleId, at: stop.depart, status: !onTrip ? .assigned : t.agency == .bart ? .estimated : .live))
    }
  }

  return order.compactMap { key -> DepartureRow? in
    guard var row = rows[key] else { return nil }
    let times = Array(row.times.stableSorted { $0.at < $1.at }.prefix(departureTimes))
    let f = times[0]
    let bart = row.agency == .bart
    let m = wholeMinutes(f.at, now)
    let tone: DepartureTone = f.status == .live ? .live : bart ? .estimated : .scheduled
    let rest = times.dropFirst().map { String(wholeMinutes($0.at, now)) }
    row.times = times
    row.first = m == 0 ? "now" : "\(bart ? "~" : "")\(m) min"
    row.next = !rest.isEmpty ? "then \(rest.joined(separator: ", "))" : bart ? "estimated" : tone == .scheduled ? "scheduled" : ""
    row.live = tone == .live
    row.tone = tone
    row.vehicleId = times.first { $0.status != .assigned }?.vehicleId ?? nil
    return row
  }.stableSorted { $0.times[0].at < $1.times[0].at }
}

/// A name as the page's `fold(name).split(" ")` gives it: lower-case words, and one empty word for
/// an empty name (so an empty sign matches no place).
private func words(_ s: String) -> [String] { foldName(s).components(separatedBy: " ") }

/// A way to leave a place, as the direction control names it.
struct DepartureDirection: Sendable, Hashable, Identifiable {
  var direction: Direction
  var name: String
  /// Its arrow, in degrees clockwise from up on the map; nil when no shape gives one.
  var angle: Double?

  var id: Direction { direction }
}

/// The directions a board can be narrowed to, inbound first, or none when no row has a direction.
/// The names are the ones All SF gives the same station (`board` in shared/src/city-lines.ts).
func departureDirections(placeId: String, rows: [DepartureRow]) -> [DepartureDirection] {
  guard rows.contains(where: { $0.direction != nil }) else { return [] }
  let names: (String, String) =
    if rows.allSatisfy({ $0.agency == .bart }) {
      ("East Bay", "Daly City")
    } else if placeId == "church" {
      ("Downtown", "Outbound")
    } else if placeId == "castro" {
      ("Downtown", "West Portal")
    } else if rows.allSatisfy({ $0.agency == .muni && $0.line == "T" }) {
      ("Chinatown", "Sunnydale")
    } else {
      ("Inbound", "Outbound")
    }
  return [DepartureDirection(direction: .inbound, name: names.0), DepartureDirection(direction: .outbound, name: names.1)]
}

/// The same with their arrows, from the shape of the rows' lines that passes nearest the place.
/// The map is never rotated, so its image's up is the screen's.
func departureDirections(at place: Place, rows: [DepartureRow], geometry geo: MapGeometry) -> [DepartureDirection] {
  var out = departureDirections(placeId: place.id, rows: rows)
  guard !out.isEmpty else { return out }
  let p = geo.toEN(place)
  let serving = Set(rows.map { "\($0.agency.rawValue):\($0.line)" })
  var best: (on: OnLine, direction: Direction)?
  for (i, shape) in geo.staticData.shapes.enumerated() where serving.contains("\(shape.agency.rawValue):\(shape.line)") {
    guard let on = nearestOnLine(geo.lines[i], p) else { continue }
    if best == nil || on.dist < best!.on.dist { best = (on, shape.direction) }
  }
  guard let best else { return out }
  let a = enToPx(geo.manifest, EN(e: best.on.e, n: best.on.n))
  let b = enToPx(geo.manifest, EN(e: best.on.e + best.on.t.e, n: best.on.n + best.on.t.n))
  let along = atan2(b.x - a.x, a.y - b.y) * 180 / Double.pi
  for i in out.indices {
    let turned = along + (out[i].direction == best.direction ? 0 : 180)
    out[i].angle = (turned + 360).truncatingRemainder(dividingBy: 360)
  }
  return out
}

/// The row as one sentence, for VoiceOver.
func departureLabel(_ r: DepartureRow, now: Double) -> String {
  let m = wholeMinutes(r.times[0].at, now)
  let when = m == 0 ? "leaving now" : "in \(m) \(m == 1 ? "minute" : "minutes")"
  let state = r.tone == .live ? ", live" : r.tone == .estimated ? ", estimated" : ", scheduled"
  let then = r.next.hasPrefix("then") ? ", \(r.next) minutes" : ""
  let service = r.agency == .muni ? "Muni \(r.line)" : ""
  let title = r.agency == .muni && r.title == r.line ? "" : r.title
  let description = [service, title, r.sub].filter { !$0.isEmpty }.joined(separator: ", ")
  return "\(description): \(when)\(state)\(then)."
}

/// The places the art shows: those whose own point is on the drawn map (placesOnArt in
/// web/src/ui/departures.ts). `extent` is the art's extent, nil when it fills the image.
/// The sheet follows only these as the map moves, so a stop just past the map's edge, or on the
/// image but off the drawn part of it, does not take the board from the station the rider is
/// looking at.
func placesOnArt(_ places: [Place], _ m: MapManifest, _ extent: [ImageRect]?) -> [Place] {
  let drawn = drawnRects(extent, width: m.width, height: m.height)
  return places.filter { isDrawn(drawn, project(m, $0)) }
}

/// The place nearest `at`, the middle of the open map. It stays `current` until another place is
/// `slack` metres nearer, so the sheet does not flick between two neighbouring stops as the map drifts.
func placeInView(_ places: [Place], at: some Located, current: Place?, slack: Double = 40) -> Place? {
  var best: Place?
  var bestD = Double.infinity
  for p in places {
    let d = metresBetween(at, p)
    if d < bestD {
      best = p
      bestD = d
    }
  }
  if let current, let best, current.id != best.id, metresBetween(at, current) - bestD < slack { return current }
  return best
}
