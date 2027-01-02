// The stops and lines that the phone's search finds.
import Foundation

struct PhoneFinder: Sendable {
  struct Found: Identifiable, Sendable, Equatable {
    let stop: CityRail.Stop
    var id: String { "\(stop.name) \(Int(stop.x)) \(Int(stop.y))" }
  }
  private struct Entry: Sendable {
    let stop: CityRail.Stop
    let words: [String]
    /// Its lines, as their badges and as their names have them.
    let lines: Set<String>
  }
  private let entries: [Entry]
  private let names: [String: [String]]

  init(_ stops: [CityRail.Stop], lineNames: [String: [String]] = [:]) {
    names = lineNames
    entries = stops.filter { CityCamera.contains($0.x, $0.y) }.map { stop in
      let lines = stop.lines.flatMap { [$0] + (lineNames[$0] ?? []) }.map(foldName)
      return Entry(stop: stop, words: foldName(stop.name).components(separatedBy: " "), lines: Set(lines))
    }
  }

  /// Every word has to start one of a stop's words, or be one of its lines. The nearest stop comes first.
  func find(_ query: String, near here: CityPlanner.Point?, limit: Int = 30) -> [Found] {
    let words = foldName(query).components(separatedBy: " ").filter { !$0.isEmpty && $0 != "and" }
    guard !words.isEmpty else { return [] }
    let whole = words.joined(separator: " ")
    let from = here ?? CityPlanner.Point(x: CityCamera.visible.width / 2, y: CityCamera.visible.height / 2)
    var ranked: [(stop: CityRail.Stop, rank: Int, far: Double)] = []
    for entry in entries {
      let line = entry.lines.contains(whole)
      guard line || words.allSatisfy({ word in entry.lines.contains(word) || entry.words.contains { $0.hasPrefix(word) } }) else { continue }
      let rank = line ? 0 : entry.words.first?.hasPrefix(words[0]) == true ? 1 : 2
      ranked.append((entry.stop, rank, hypot(entry.stop.x - from.x, entry.stop.y - from.y)))
    }
    var out: [Found] = []
    for (stop, _, _) in ranked.sorted(by: { ($0.rank, $0.far, $0.stop.name) < ($1.rank, $1.far, $1.stop.name) }) {
      // The two sides of a street are one stop.
      if out.contains(where: { $0.stop.name == stop.name && hypot($0.stop.x - stop.x, $0.stop.y - stop.y) < 30 }) { continue }
      out.append(Found(stop: stop))
      if out.count == limit { break }
    }
    return out
  }

  /// The lines that the words name, as "n", "judah" or "38r".
  func lines(_ query: String, limit: Int = 3) -> [String] {
    let words = foldName(query).components(separatedBy: " ").filter { !$0.isEmpty }
    guard !words.isEmpty else { return [] }
    let found: [(line: String, rank: Int)] = names.compactMap { line, names in
      let own = foldName(line), all = names.flatMap { foldName($0).components(separatedBy: " ") } + [own]
      if own == words.joined() { return (line, 0) }
      // Night buses, and buses in place of trains, share the trains' names.
      guard !line.hasSuffix("OWL"), !line.hasSuffix("BUS"), words.allSatisfy({ word in word == own || all.contains { word.count > 2 && $0.hasPrefix(word) } }) else { return nil }
      return (line, 1)
    }
    return found.sorted { a, b in a.rank != b.rank ? a.rank < b.rank : a.line.localizedStandardCompare(b.line) == .orderedAscending }.prefix(limit).map(\.line)
  }

  /// The one with just this name.
  func named(_ name: String) -> CityRail.Stop? { entries.first { $0.stop.name == name }.map { whole($0.stop) } }

  /// With the lines of all its platforms.
  private func whole(_ stop: CityRail.Stop) -> CityRail.Stop {
    var lines = stop.lines
    for other in entries.map(\.stop) where other.name == stop.name && hypot(other.x - stop.x, other.y - stop.y) <= 20 {
      for line in other.lines where !lines.contains(line) { lines.append(line) }
    }
    return CityRail.Stop(name: stop.name, x: stop.x, y: stop.y, lines: lines, major: stop.major)
  }

  /// Lines with stations.
  private static let stations: Set = ["J", "K", "L", "M", "N", "T", "Yellow", "Blue", "Green", "Red", "Caltrain"]

  /// The nearest stops that each add a line to those before, by the lines that are `running`. A station comes before the bus stops
  /// around it. Map units: 30 is about five minutes' walk.
  func around(_ here: CityPlanner.Point, running: Set<String>? = nil, limit: Int = 4, reach: Double = 130) -> [CityRail.Stop] {
    func far(_ stop: CityRail.Stop) -> Double { hypot(stop.x - here.x, stop.y - here.y) - (Self.stations.isDisjoint(with: stop.lines) ? 0 : 30) }
    var out: [CityRail.Stop] = [], shown = Set<String>()
    for (stop, _) in entries.map({ ($0.stop, far($0.stop)) }).filter({ $0.1 <= reach }).sorted(by: { ($0.1, $0.0.name) < ($1.1, $1.0.name) }) {
      guard !out.contains(where: { $0.name == stop.name }) else { continue }
      let all = whole(stop), own = Set(all.lines).filter { running?.contains($0) != false }
      guard !own.isSubset(of: shown) else { continue }
      shown.formUnion(own)
      out.append(all)
      if out.count == limit { break }
    }
    return out
  }
}
