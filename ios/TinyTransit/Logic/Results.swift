// Port of web/src/ui/results.ts: the trip rows as plain strings. Arrive time, ride length, minutes
// to board and a status in words.
import Foundation

enum RowTone: String, Codable, Sendable, Hashable {
  case live, estimated, faded, scheduled
}

/// A line's mode, or "other" when the line is unknown.
enum RowMode: String, Codable, Sendable, Hashable {
  case metro, streetcar, bus, cablecar, bart, other
}

struct ResultRow: Codable, Sendable, Hashable, Identifiable {
  var tripId: String
  var badge: String
  var color: String
  var textColor: String
  var mode: RowMode
  /// "Arrive 9:52", "Arrive ~9:52" for an estimated train.
  var arrive: String
  /// "9 min ride".
  var ride: String
  /// The big number on the right: "3", or "now".
  var board: String
  /// Under it: "min to board", or "boarding".
  var boardUnit: String
  var tone: RowTone
  /// "Live · between Montgomery and Powell", "Scheduled · not on its way yet".
  var status: String
  /// The whole row as one sentence, for VoiceOver.
  var label: String

  var id: String { tripId }
}

struct RowInput {
  var line: LineInfo?
  /// How its vehicle is drawn, or nil when it has none on the map or in the feed.
  var fresh: Freshness?
  /// describeVehicle's words for where its vehicle is, or "" with no position.
  var whereText: String
  /// Seconds since its vehicle's position was true.
  var fixAge: Double
  /// Corridor stops its vehicle makes before yours, when known.
  var stopsAway: Int?
  var now: Double
}

private func lowerFirst(_ s: String) -> String { s.prefix(1).lowercased() + s.dropFirst() }

/// describeVehicle's sentence cut down to fit after "Live · ": "at Powell", "between Montgomery and
/// Powell", else how many stops away it is, else the distance.
func shortWhere(_ whereText: String, stopsAway: Int?) -> String {
  let away = stopsAway.flatMap { $0 != 0 ? "\(plural($0, "stop")) away" : nil }
  if whereText.isEmpty { return away ?? "not reporting a position" }
  if let m = whereText.wholeMatch(of: #/At the (?:platform|stop) at (.+)/#) { return "at \(m.1)" }
  if let m = whereText.wholeMatch(of: #/(?:In the tunnel|On the street), (between .+)/#) { return String(m.1) }
  if let away { return away }
  if let m = whereText.wholeMatch(of: #/(?:In the tunnel|On the street|Off [^,]+), (.+) from .+/#) { return "\(m.1) away" }
  return lowerFirst(whereText)
}

/// Distinct corridor places a run calls at, from now, before the stop you board at. Nil if it doesn't call there.
func stopsBefore(_ trip: TripPrediction, boardStopId: String, now: Double) -> Int? {
  let ahead = trip.stops.filter { $0.depart >= now }
  guard let i = ahead.firstIndex(where: { $0.stopId == boardStopId }) else { return nil }
  return Set(ahead[..<i].map(\.placeId)).count
}

func rowModel(_ o: TripOption, _ r: RowInput) -> ResultRow {
  let bart = o.agency == .bart
  let min = minutesUntil(o.boardAt, now: r.now)
  let ride = max(1, jsRound((o.arriveAt - o.boardAt) / 60))
  let arrive = "\(bart ? "~" : "")\(clockTime(o.arriveAt))"

  let tone: RowTone
  let status: String
  if o.status == .assigned {
    // BART predicts trains before they reach the corridor; they just aren't drawn yet.
    tone = .scheduled
    status = bart ? "Estimated · not on the map yet" : "Scheduled · not on its way yet"
  } else if let fresh = r.fresh {
    switch fresh {
    case .estimated:
      tone = .estimated
      status = "Estimated · \(shortWhere(r.whereText, stopsAway: r.stopsAway))"
    case .faded:
      tone = .faded
      status = "Last seen \(ageText(r.fixAge))"
    case .live:
      tone = .live
      status = "Live · \(shortWhere(r.whereText, stopsAway: r.stopsAway))"
    }
  } else {
    tone = .faded
    status = "Not reporting a position"
  }

  let name = r.line?.name ?? (bart ? "\(o.line) Line" : o.line)
  let boardWhen = min == 0 ? "board now" : "board in \(plural(min, "minute"))"
  var spoken = status
  if let range = spoken.range(of: " · ") { spoken.replaceSubrange(range, with: ", ") }
  return ResultRow(
    tripId: o.tripId, badge: badgeLabel(agency: o.agency, line: o.line), color: r.line?.color ?? "#5b6272",
    textColor: r.line?.textColor ?? "#ffffff", mode: rowMode(o, r.line), arrive: "Arrive \(arrive)", ride: "\(ride) min ride",
    board: min == 0 ? "now" : String(min), boardUnit: min == 0 ? "boarding" : "min to board", tone: tone, status: status,
    label: "\(name)\(o.headsign.isEmpty ? "" : " to \(o.headsign)"): \(boardWhen), arrive \(arrive), \(ride) minute ride. \(spoken).")
}

func rowMode(_ o: TripOption, _ line: LineInfo?) -> RowMode {
  if let mode = line?.mode { return RowMode(rawValue: mode.rawValue) ?? .other }
  return o.agency == .bart ? .bart : .other
}

struct ModeChip: Codable, Sendable, Hashable, Identifiable {
  /// "all" or a mode.
  var mode: String
  var label: String
  var count: Int
  var id: String { mode }
}

private let modeOrder: [RowMode] = [.metro, .bart, .streetcar, .bus, .cablecar]
private let modeLabel: [RowMode: String] = [.metro: "Metro", .bart: "BART", .streetcar: "Streetcar", .bus: "Bus", .cablecar: "Cable car"]

/// "All" then one chip per mode present, or none when every row is the same mode.
func modeChips(_ modes: [RowMode]) -> [ModeChip] {
  var counts: [RowMode: Int] = [:]
  for m in modes where m != .other { counts[m, default: 0] += 1 }
  if counts.count < 2 { return [] }
  return [ModeChip(mode: "all", label: "All", count: modes.count)]
    + modeOrder.filter { counts[$0] != nil }.map { ModeChip(mode: $0.rawValue, label: modeLabel[$0]!, count: counts[$0]!) }
}

/// The heading: "8 ways to Castro".
func resultsTitle(_ count: Int, dest: String) -> String {
  "\(count == 1 ? "1 way" : "\(count) ways") to \(dest)"
}

/// Beside the heading: "fastest arrives 9:52", plus the walk to the origin when known.
func resultsNote(_ options: [TripOption], walkMinutes: Int?, origin: String) -> String {
  var parts: [String] = []
  if let first = options.first { parts.append("fastest arrives \(first.agency == .bart ? "~" : "")\(clockTime(first.arriveAt))") }
  if let walkMinutes { parts.append("\(walkMinutes) min walk to \(origin)") }
  return parts.joined(separator: " · ")
}
