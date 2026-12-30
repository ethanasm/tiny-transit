// Port of cardModel in web/src/ui/vehicle-card.ts: the vehicle card's words, without the view.
import Foundation

enum CardStatus: String, Sendable, Hashable { case live, faded, estimated, gone }

struct CardStop: Sendable, Hashable, Identifiable {
  var placeId: String
  var name: String
  /// "now", "3 min", or "~3 min" on All SF, where every time is an estimate.
  var minutes: String
  /// "9:41", or "~9:41" for an estimated time.
  var clock: String
  /// Tapping it plans a trip there on this vehicle.
  var rideable: Bool
  var id: String { placeId }
}

struct CardYours: Sendable, Hashable {
  var text: String
  var tripId: String
}

struct VehicleCardModel: Sendable, Hashable {
  var vehicleId: String
  var badge: String
  var color: RGB
  var textColor: RGB
  var title: String
  var subtitle: String
  var status: CardStatus
  var statusText: String
  /// One more sentence under the status, or "".
  var statusNote: String
  var whereText: String
  var stops: [CardStop]
  /// Under the stop list: "Leaves the map after Embarcadero", "12 more stops, to Embarcadero", or "".
  var footer: String
  /// No stop predictions to list: says why.
  var noStops: String
  /// Set when this vehicle is one of the trip options on screen.
  var yours: CardYours?
  var following: Bool
  var regionalIcon: String? = nil
  /// Tapping a stop finds it on the map: All SF's buses, which its planner has no trips for.
  var findsStops = false
  /// Over the stops. A vehicle still outside the corridor makes others first.
  var stopsTitle = "Next stops"
}

private let clockFormatter: DateFormatter = {
  let f = DateFormatter()
  f.locale = Locale(identifier: "en_US_POSIX")
  f.timeZone = TimeZone(identifier: "America/Los_Angeles")
  f.dateFormat = "h:mm"
  return f
}()

/// "9:41", in San Francisco time, without AM or PM. `t` is server time in seconds.
func clockTime(_ t: Double) -> String {
  clockFormatter.string(from: Date(timeIntervalSince1970: t))
}

/// "15 s ago" under a minute (to the nearest 5 s, so it doesn't flicker), then "3 min ago".
func ageText(_ seconds: Double) -> String {
  let s = max(0, seconds)
  if s < 60 { return "\(min(55, max(5, Int((s / 5).rounded()) * 5))) s ago" }
  return "\(Int((s / 60).rounded(.down))) min ago"
}

private func kindName(_ mode: Mode?, bart: Bool) -> String {
  switch mode ?? (bart ? .bart : .bus) {
  case .metro, .bart: "train"
  case .streetcar: "streetcar"
  case .cablecar: "cable car"
  case .bus: "bus"
  }
}

func cardModel(
  info: VehicleInfo, line: LineInfo?, fresh: Freshness, reporting: Bool, whereText: String, now: Double,
  options: [TripOption], rideable: (String) -> Bool, following: Bool, beyond: Bool = false
) -> VehicleCardModel {
  let bart = info.agency == .bart
  let label = !info.label.isEmpty ? info.label : (bart ? "" : String(info.vehicleId.split(separator: ":", maxSplits: 1).last ?? ""))
  let parts = [
    info.headsign.isEmpty ? "" : "To \(info.headsign)",
    info.direction?.rawValue ?? "",
    bart ? "\(info.cars) cars" : (label.isEmpty ? "" : "\(kindName(line?.mode, bart: bart)) \(label)"),
  ]

  let age = ageText(now - info.fixTime)
  let status: CardStatus
  let statusText: String
  var statusNote = ""
  if !reporting {
    status = .gone
    statusText = "No longer reporting"
    statusNote = "It has dropped out of the live feed, maybe at the end of its run."
  } else {
    switch fresh {
    case .estimated:
      status = .estimated
      statusText = "Estimated · updated \(age)"
      statusNote = "The dashed outline marks an estimated position. BART provides arrival predictions, and Muni reports GPS positions."
    case .faded:
      status = .faded
      statusText = "Last seen \(age)"
      statusNote = "It may have moved on since."
    case .live:
      status = .live
      statusText = "Live · position \(age)"
    }
  }

  let stops: [CardStop] =
    reporting
    ? info.nextStops.map { s in
      let m = max(0, Int(((s.at - now) / 60).rounded(.down)))
      return CardStop(
        placeId: s.placeId, name: s.placeName, minutes: m == 0 ? "now" : "\(m) min", clock: (bart ? "~" : "") + clockTime(s.at),
        rideable: rideable(s.placeId))
    } : []

  var footer = ""
  if !stops.isEmpty, info.moreStops > 0 {
    footer = "\(info.moreStops) more \(info.moreStops == 1 ? "stop" : "stops") on the map, to \(info.lastOnMap ?? "")"
  } else if !stops.isEmpty, let last = info.lastOnMap {
    footer = "Leaves the map after \(last)"
  }

  let noStops =
    !reporting ? "" : info.tripId == nil ? "No stop predictions for this one right now." : stops.isEmpty ? "No more stops on the map: it's on its way out." : ""

  var yours: CardYours?
  if reporting, let mine = options.first(where: { $0.vehicleId == info.vehicleId && $0.status != .assigned }) {
    let m = max(0, Int(((mine.boardAt - now) / 60).rounded(.down)))
    let when = m == 0 ? "now" : "in \(m) min"
    let stop = mine.boardStopName.isEmpty ? "your stop" : mine.boardStopName
    yours = CardYours(text: "Board at \(stop) \(when), arrive \(clockTime(mine.arriveAt))", tripId: mine.tripId)
  }

  return VehicleCardModel(
    vehicleId: info.vehicleId, badge: badgeLabel(agency: info.agency, line: info.line),
    color: line.flatMap { RGB(hex: $0.color) } ?? .neutral, textColor: line.flatMap { RGB(hex: $0.textColor) } ?? .white,
    title: bart ? (line?.name ?? "\(info.line) Line") : (line?.name ?? info.line),
    subtitle: parts.filter { !$0.isEmpty }.joined(separator: " · "),
    status: status, statusText: statusText, statusNote: statusNote, whereText: reporting ? whereText : "",
    stops: stops, footer: footer, noStops: noStops, yours: yours, following: following && reporting,
    stopsTitle: beyond ? "Stops on the map" : "Next stops")
}
