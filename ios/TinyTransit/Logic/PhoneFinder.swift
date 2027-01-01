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

  init(_ stops: [CityRail.Stop], lineNames: [String: [String]] = [:]) {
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
}
