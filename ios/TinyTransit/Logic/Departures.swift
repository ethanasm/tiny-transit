// Port of web/src/ui/departures.ts: live departures from one place, grouped by direction. What the
// sheet shows before you have a trip.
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
  /// Stable across refreshes: agency, line, headsign and direction.
  var key: String
  var agency: Agency
  var line: String
  var headsign: String
  var badge: String
  var color: String
  var textColor: String
  /// "M Ocean View", or the headsign for BART.
  var title: String
  /// "To Balboa Park · Metro platform", "Blue Line · BART platform".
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

struct DepartureGroup: Codable, Sendable, Hashable, Identifiable {
  /// "inbound", "outbound" or "other".
  var direction: String
  /// "Toward Castro".
  var title: String
  var rows: [DepartureRow]

  var id: String { direction }
}

private let departureTimes = 3
private let horizonSeconds = 60.0 * 60
private let shortHeadsign = ["San Francisco International Airport": "SFO Airport"]
/// Signs that name a place by another name, folded: the N's inbound runs are signed for the
/// Caltrain station and the ballpark and end at 4th & King, its terminus.
private let signPlaces = ["caltrain ballpark": "4th-king"]

private func wholeMinutes(_ at: Double, _ now: Double) -> Int { max(0, Int(((at - now) / 60).rounded(.down))) }

/// What leaves `placeId` in the next hour, grouped by direction (inbound first, then outbound),
/// each line and destination one row with its next three times. A run that ends here is not a
/// departure.
func departures(snapshot: Snapshot, staticData: StaticData, placeId: String, now: Double) -> [DepartureGroup] {
  guard let place = staticData.places.first(where: { $0.id == placeId }) else { return [] }
  let stops = Dictionary(place.stops.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
  let placeName = Dictionary(staticData.places.map { ($0.id, $0.name) }, uniquingKeysWith: { _, b in b })
  let lines = Dictionary(staticData.lines.map { ("\($0.agency.rawValue):\($0.line)", $0) }, uniquingKeysWith: { _, b in b })
  // The big stations, with a BART or Metro platform underground: the names a heading can lean on.
  let major = Set(staticData.places.filter { p in p.station && p.stops.contains { $0.level != .street } }.map(\.id))
  let stations = Set(staticData.places.filter(\.station).map(\.id))
  // The places each line calls at, with their names as words, for reading a run's sign.
  var calls: [String: [(id: String, words: [String])]] = [:]
  for p in staticData.places {
    let named = (id: p.id, words: words(p.name))
    for key in Set(p.stops.flatMap { s in s.lines.map { "\(s.agency.rawValue):\($0)" } }) { calls[key, default: []].append(named) }
  }
  let hereWords = Set(words(place.name))

  struct Acc {
    var row: DepartureRow
    var dir: String
    var ends: Ends
  }
  var order: [String] = []
  var rows: [String: Acc] = [:]
  for t in snapshot.trips {
    guard let i = t.stops.firstIndex(where: { $0.placeId == placeId && $0.depart >= now && $0.depart - now <= horizonSeconds }) else { continue }
    let stop = t.stops[i]
    let last = t.stops[t.stops.count - 1]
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
    let ahead = t.stops[(i + 1)...]
    let bigAhead = ahead.filter { $0.placeId != placeId && major.contains($0.placeId) }
    if let signed, !ahead.contains(where: { $0.placeId == signed.id }), bigAhead.isEmpty { continue }
    // Or its sign is part of this place's name and it calls nowhere else: the N signed "Folsom" ends
    // at Embarcadero & Folsom.
    if !ahead.contains(where: { $0.placeId != placeId }) && sign.allSatisfy({ hereWords.contains($0) }) { continue }
    let dir = t.direction?.rawValue ?? "other"
    let key = "\(t.agency.rawValue):\(t.line):\(t.headsign):\(dir)"
    if rows[key] == nil {
      let info = lines["\(t.agency.rawValue):\(t.line)"]
      let s = stops[stop.stopId]
      let bart = t.agency == .bart
      let whereText = s?.level == .bart ? "BART platform" : s?.level == .metro ? "Metro platform" : s.map { tidy($0.name) } ?? ""
      var headsign = shortHeadsign[t.headsign] ?? tidy(t.headsign)
      if headsign.hasSuffix(" Station") { headsign = String(headsign.dropLast(" Station".count)) }
      let lineName = info?.name ?? "\(t.line) Line"
      let row = DepartureRow(
        key: key, agency: t.agency, line: t.line, headsign: t.headsign, badge: badgeLabel(agency: t.agency, line: t.line),
        color: info?.color ?? "#5b6272", textColor: info?.textColor ?? "#ffffff",
        title: bart ? (headsign.isEmpty ? "\(t.line) Line" : headsign) : (info?.name ?? t.line),
        sub: bart ? "\(lineName) · \(whereText)" : [headsign.isEmpty ? "" : "To \(headsign)", whereText].filter { !$0.isEmpty }.joined(separator: " · "),
        first: "", next: "", live: false, tone: .scheduled, times: [], vehicleId: nil)
      rows[key] = Acc(row: row, dir: dir, ends: Ends())
      order.append(key)
    }
    rows[key]!.ends.last.append(last.placeId)
    if signed?.id == last.placeId { rows[key]!.ends.signed.append(last.placeId) }
    if let big = bigAhead.last { rows[key]!.ends.major.append(big.placeId) }
    let onTrip = t.vehicleId != nil && t.vehicleOnTrip
    rows[key]!.row.times.append(
      DepartureTime(tripId: t.tripId, vehicleId: t.vehicleId, at: stop.depart, status: !onTrip ? .assigned : t.agency == .bart ? .estimated : .live))
  }

  var groups: [String: (rows: [DepartureRow], ends: Ends)] = [:]
  for key in order {
    guard var acc = rows[key] else { continue }
    let times = Array(acc.row.times.stableSorted { $0.at < $1.at }.prefix(departureTimes))
    let f = times[0]
    let bart = acc.row.agency == .bart
    let m = wholeMinutes(f.at, now)
    let tone: DepartureTone = f.status == .live ? .live : bart ? .estimated : .scheduled
    let rest = times.dropFirst().map { String(wholeMinutes($0.at, now)) }
    acc.row.times = times
    acc.row.first = m == 0 ? "now" : "\(bart ? "~" : "")\(m) min"
    acc.row.next = !rest.isEmpty ? "then \(rest.joined(separator: ", "))" : bart ? "estimated" : tone == .scheduled ? "scheduled" : ""
    acc.row.live = tone == .live
    acc.row.tone = tone
    acc.row.vehicleId = times.first { $0.status != .assigned }?.vehicleId ?? nil
    var g = groups[acc.dir] ?? ([], Ends())
    g.rows.append(acc.row)
    g.ends.last.append(contentsOf: acc.ends.last)
    g.ends.major.append(contentsOf: acc.ends.major)
    g.ends.signed.append(contentsOf: acc.ends.signed)
    groups[acc.dir] = g
  }

  return ["inbound", "outbound", "other"].compactMap { d in
    guard let g = groups[d] else { return nil }
    return DepartureGroup(
      direction: d, title: groupTitle(d, ends: g.ends, here: placeId, names: placeName, major: major, stations: stations),
      rows: g.rows.stableSorted { $0.times[0].at < $1.times[0].at })
  }
}

/// A name as the page's `fold(name).split(" ")` gives it: lower-case words, and one empty word for
/// an empty name (so an empty sign matches no place).
private func words(_ s: String) -> [String] { foldName(s).components(separatedBy: " ") }

/// Where a group's runs go, one entry per run.
private struct Ends {
  /// The last place each run calls at; here itself for a run with nothing beyond.
  var last: [String] = []
  /// The last big station each run reaches beyond here, for the runs that reach one.
  var major: [String] = []
  /// The last place of each run whose sign names that place: it is where the run says it is going.
  var signed: [String] = []
}

/// The commonest entry and how often it comes, ties to the first by id; nil for none.
private func commonest(_ ids: [String]) -> (id: String, count: Int)? {
  var count: [String: Int] = [:]
  var seen: [String] = []
  for id in ids {
    if count[id] == nil { seen.append(id) }
    count[id, default: 0] += 1
  }
  let top = seen.stableSorted { a, b in count[a]! != count[b]! ? count[a]! > count[b]! : jsLocaleLess(a, b) }.first
  return top.map { ($0, count[$0]!) }
}

/// "Toward Castro": the place most of the group's runs reach last, other than here, when that is a
/// big station a rider knows by name. When it is a small stop past the big ones, the heading names
/// the last big station most of the runs reach instead. With no big station ahead, a small stop is
/// named if it is a station and most of the group's runs go there: for an outbound group, where
/// they end; for an inbound group, only where their own signs say they end. Otherwise an inbound
/// group reads "Inbound". Port of groupTitle in web/src/ui/departures.ts, where the cases are
/// spelled out.
private func groupTitle(_ d: String, ends: Ends, here: String, names: [String: String], major: Set<String>, stations: Set<String>) -> String {
  let toward = { (id: String) in "Toward \(names[id] ?? id)" }
  let top = commonest(ends.last.filter { $0 != here })
  if let top, major.contains(top.id) { return toward(top.id) }
  if let station = commonest(ends.major), station.count * 2 > ends.last.count { return toward(station.id) }
  let small = d == "inbound" ? commonest(ends.signed.filter { $0 != here }) : top
  if let small, stations.contains(small.id), small.count * 2 > ends.last.count { return toward(small.id) }
  return d == "inbound" ? "Inbound" : d == "outbound" ? "Outbound" : "Other departures"
}

/// The row as one sentence, for VoiceOver.
func departureLabel(_ r: DepartureRow, now: Double) -> String {
  let m = wholeMinutes(r.times[0].at, now)
  let when = m == 0 ? "leaving now" : "in \(m) \(m == 1 ? "minute" : "minutes")"
  let state = r.tone == .live ? ", live" : r.tone == .estimated ? ", estimated" : ", scheduled"
  let then = r.next.hasPrefix("then") ? ", \(r.next) minutes" : ""
  return "\(r.title), \(r.sub): \(when)\(state)\(then)."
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
