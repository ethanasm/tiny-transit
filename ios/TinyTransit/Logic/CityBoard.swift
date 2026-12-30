// All SF's station board: its arrivals as the rows Market Street's departures use.
import Foundation

/// The next arrivals of one service: the same line, destination, direction and kind of Caltrain.
struct CityBoardRow: Sendable, Identifiable {
  /// The soonest of them.
  let arrival: CityPlanner.Arrival
  let service: CaltrainService?
  /// Up to three, soonest first.
  let times: [CityPlanner.Arrival]

  var minutes: [Int] { times.map(\.minutes) }

  var id: String { Self.key(arrival, service) }

  var title: String { shortSign(arrival.destination) }
  /// Muni's own predictions are live, as on Market Street. BART's are marked as estimates there
  /// too, and so is any time worked out from where the vehicle is.
  var tone: DepartureTone { arrival.live ? .live : leaves == nil ? .estimated : .scheduled }
  /// "now", "3 min", or "~3 min" for an estimate.
  var first: String { arrival.minutes == 0 ? "now" : "\(arrival.live || leaves != nil ? "" : "~")\(arrival.minutes) min" }
  /// "then 7, 12", "leaves 4:20", or "estimated" for an estimate with none after it.
  var next: String { leaves ?? (minutes.count > 1 ? "then " + later : arrival.live ? "" : "estimated") }

  /// "leaves 4:20, 4:50" for a Caltrain that has yet to leave, from its timetable.
  private var leaves: String? {
    guard arrival.scheduled == true else { return nil }
    return "leaves " + times.filter { $0.scheduled == true }.map { clockTime($0.at) }.joined(separator: ", ")
  }

  private var later: String { later("~") }

  /// The row's tone covers later times of the same kind. An estimate after a live time is marked.
  private func later(_ about: String) -> String {
    times.dropFirst().map { "\(arrival.live && !$0.live ? about : "")\($0.minutes)" }.joined(separator: ", ")
  }

  /// One swipe per row: the soonest arrival, then the later ones.
  func spoken(service name: String, lineName: String?, directions: [CityPlanner.Direction]) -> String {
    let soonest = arrival.spokenArrival(service: name, lineName: lineName, directions: directions)
    if let leaves { return "\(soonest), scheduled, \(leaves)" }
    return minutes.count > 1 ? "\(soonest), then \(later("about ")) minutes" : soonest
  }

  fileprivate static func key(_ a: CityPlanner.Arrival, _ service: CaltrainService?) -> String {
    "\(a.line):\(shortSign(a.destination)):\(a.direction):\(service?.rawValue ?? "")"
  }
}

/// A run signed for this stop ends here, so it is not leaving.
func endsHere(_ destination: String, stop: String) -> Bool {
  let sign = foldName(shortSign(destination))
  return foldName(signPlaces[sign] ?? sign) == foldName(stop)
}

/// Groups arrivals into rows, the row with the soonest arrival first.
func cityBoardRows(_ arrivals: [CityPlanner.Arrival], service: (CityPlanner.Arrival) -> CaltrainService?) -> [CityBoardRow] {
  var order: [String] = []
  var groups: [String: (service: CaltrainService?, arrivals: [CityPlanner.Arrival])] = [:]
  for a in arrivals.stableSorted(by: { $0.at < $1.at }) {
    let kind = service(a)
    let key = CityBoardRow.key(a, kind)
    if groups[key] == nil {
      groups[key] = (kind, [])
      order.append(key)
    }
    groups[key]!.arrivals.append(a)
  }
  return order.compactMap { key in
    guard let group = groups[key], let soonest = group.arrivals.first else { return nil }
    return CityBoardRow(arrival: soonest, service: group.service, times: Array(group.arrivals.prefix(3)))
  }
}
