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

private func wholeMinutes(_ at: Double, _ now: Double) -> Int { max(0, Int(((at - now) / 60).rounded(.down))) }

/// What leaves `placeId` in the next hour, grouped by direction (inbound first, then outbound),
/// each line and destination one row with its next three times. A run that ends here is not a
/// departure.
func departures(snapshot: Snapshot, staticData: StaticData, placeId: String, now: Double) -> [DepartureGroup] {
  guard let place = staticData.places.first(where: { $0.id == placeId }) else { return [] }
  let stops = Dictionary(place.stops.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
  let placeName = Dictionary(staticData.places.map { ($0.id, $0.name) }, uniquingKeysWith: { _, b in b })
  let lines = Dictionary(staticData.lines.map { ("\($0.agency.rawValue):\($0.line)", $0) }, uniquingKeysWith: { _, b in b })
  let here = foldName(place.name)

  struct Acc {
    var row: DepartureRow
    var dir: String
    var ends: [String]
  }
  var order: [String] = []
  var rows: [String: Acc] = [:]
  for t in snapshot.trips {
    guard let i = t.stops.firstIndex(where: { $0.placeId == placeId && $0.depart >= now && $0.depart - now <= horizonSeconds }) else { continue }
    let stop = t.stops[i]
    let last = t.stops[t.stops.count - 1]
    // Its last corridor stop is here and it says it goes here: it ends here.
    if i == t.stops.count - 1 && foldName(t.headsign).contains(here) { continue }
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
      rows[key] = Acc(row: row, dir: dir, ends: [])
      order.append(key)
    }
    rows[key]!.ends.append(last.placeId)
    let onTrip = t.vehicleId != nil && t.vehicleOnTrip
    rows[key]!.row.times.append(
      DepartureTime(tripId: t.tripId, vehicleId: t.vehicleId, at: stop.depart, status: !onTrip ? .assigned : t.agency == .bart ? .estimated : .live))
  }

  var groups: [String: (rows: [DepartureRow], ends: [String])] = [:]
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
    var g = groups[acc.dir] ?? ([], [])
    g.rows.append(acc.row)
    g.ends.append(contentsOf: acc.ends)
    groups[acc.dir] = g
  }

  return ["inbound", "outbound", "other"].compactMap { d in
    guard let g = groups[d] else { return nil }
    return DepartureGroup(
      direction: d, title: groupTitle(d, ends: g.ends, here: placeId, names: placeName),
      rows: g.rows.stableSorted { $0.times[0].at < $1.times[0].at })
  }
}

/// "Toward Castro": the station most of the group's runs reach last, other than here.
private func groupTitle(_ d: String, ends: [String], here: String, names: [String: String]) -> String {
  var count: [String: Int] = [:]
  var seen: [String] = []
  for e in ends where e != here {
    if count[e] == nil { seen.append(e) }
    count[e, default: 0] += 1
  }
  let top = seen.stableSorted { a, b in
    count[a]! != count[b]! ? count[a]! > count[b]! : jsLocaleLess(a, b)
  }.first
  if let top { return "Toward \(names[top] ?? top)" }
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
