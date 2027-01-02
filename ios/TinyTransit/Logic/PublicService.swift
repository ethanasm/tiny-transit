// What the agencies say about service. See PublicService in worker/src/public-data.ts.
import Foundation

struct PublicService: Decodable, Sendable, Equatable {
  struct Scope: Decodable, Sendable, Equatable {
    var line: String? = nil
    var routeType: Int? = nil
    var stop: String? = nil
    var stopId: String? = nil
  }
  struct Notice: Decodable, Sendable, Equatable, Identifiable {
    let id, header: String
    var description: String? = nil
    var url: String? = nil
    var about: [Scope] = []
  }
  struct Notices: Decodable, Sendable, Equatable {
    /// Without it, an empty list doesn't mean that all is well.
    let known: Bool
    let items: [Notice]
  }
  struct Agencies: Decodable, Sendable, Equatable {
    let muni, bart: Notices
  }
  struct Elevators: Decodable, Sendable, Equatable {
    let known: Bool
    let text: String
    let stations: [String]
  }
  let notices: Agencies
  let elevators: Elevators

  /// What is known for these lines. It is only clear when every agency that they belong to has said so.
  func summary(lines: Set<String>) -> ServiceSummary {
    let feeds = Set(lines.map(TransitFeed.init))
    var found: [Notice] = [], known = !feeds.isEmpty && !feeds.contains(.caltrain)
    if feeds.contains(.muni) {
      found += notices.muni.items.filter { $0.concerns(lines) }
      known = known && notices.muni.known
    }
    if feeds.contains(.bart) {
      found += notices.bart.items
      known = known && notices.bart.known && elevators.known
    }
    let out = feeds.contains(.bart) && !elevators.stations.isEmpty ? 1 : 0
    return ServiceSummary(notices: found, elevators: out == 1 ? elevators.text : nil, known: known)
  }
}

extension PublicService.Notice {
  /// Without a line it is about a kind of service or a place, so it may be about these too.
  func concerns(_ lines: Set<String>) -> Bool {
    let named = about.compactMap(\.line)
    return named.isEmpty || about.contains { $0.line == nil } || named.contains(where: lines.contains)
  }
}

struct ServiceSummary: Equatable, Sendable {
  let notices: [PublicService.Notice]
  /// BART's words about the elevators that are out.
  let elevators: String?
  let known: Bool

  static let unknown = ServiceSummary(notices: [], elevators: nil, known: false)

  var count: Int { notices.count + (elevators == nil ? 0 : 1) }
  var clear: Bool { known && count == 0 }
  var text: String {
    if count > 0 { return count == 1 ? "1 active notice" : "\(count) active notices" }
    return known ? "No active notices" : "Notices unavailable"
  }
}
