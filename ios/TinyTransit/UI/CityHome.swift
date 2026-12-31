import SwiftUI

/// What leaves around the rider on All SF and when to set off for each, or around the place the map
/// was moved to. Until there is a place to list, every station.
struct CityNearby: View {
  enum Content {
    /// Nobody has said yet whether the app may see where the rider is.
    case ask
    case wait(String)
    case note(String)
    /// `at` names the place the map was moved to, when that isn't where the rider is.
    case list([CityPlanner.NearbyStop], at: String?, empty: String)
  }

  let content: Content
  let styles: [String: LineInfo]
  let service: (CityPlanner.Arrival) -> CaltrainService?
  let stations: [CityRail.Station]
  let locate: () -> Void
  let open: (CityPlanner.NearbyStop, Int) -> Void
  let openStation: (CityRail.Stop) -> Void

  private var place: String? {
    if case .list(_, let at, _) = content { return at }
    return nil
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      switch content {
      case .ask:
        EmptyState(text: "See what’s leaving near you", action: "Use my location", perform: locate)
        stationList
      case .wait(let message): EmptyState(text: message, busy: true)
      case .note(let message):
        EmptyState(text: message)
        stationList
      case .list(let stops, _, let empty):
        if let place {
          Text("Leaving near \(place)").font(.sheetTitle).foregroundStyle(Theme.ink)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
        }
        if stops.isEmpty { EmptyState(text: empty) } else {
          ForEach(Array(stops.enumerated()), id: \.element.id) { i, stop in group(stop, first: i == 0) }
        }
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("city-nearby")
  }

  private func group(_ stop: CityPlanner.NearbyStop, first: Bool) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      SideBySide(alignment: .firstTextBaseline) {
        heading(stop).frame(maxWidth: .infinity, alignment: .leading)
        if first { TimeHeading(text: place == nil ? "Leave in" : "Arrives in") }
      }
      .padding(.bottom, 2)
      ForEach(stop.lines.compactMap { CityNearbyRow($0, looking: place != nil) }) { row in
        line(row, at: stop)
        Hairline()
      }
    }
  }

  private func heading(_ stop: CityPlanner.NearbyStop) -> some View {
    let walk = Text(stop.walk == 0 ? "you’re here" : "\(stop.walk) min walk").foregroundStyle(Theme.muted)
    let name = Text(stop.name).fontWeight(.bold).foregroundStyle(Theme.ink)
    return Text(place == nil ? "\(name)  \(walk)" : "\(name)").font(.subheadline)
      .accessibilityAddTraits(.isHeader)
  }

  private func line(_ row: CityNearbyRow, at stop: CityPlanner.NearbyStop) -> some View {
    let kind = service(row.arrival)
    let badge = CityBadge(line: row.arrival.line, styles: styles, service: kind)
    let name = kind?.name ?? CityRail.serviceName(row.arrival.mode)
    return Button { open(stop, row.arrival.direction) } label: {
      StationRow(badge: badge.text, color: badge.color, textColor: badge.textColor, title: row.title,
                 sub: rowDetail(row.next.isEmpty ? name : "", next: row.next, tone: row.tone), first: row.first, tone: row.tone)
    }
    .buttonStyle(PressScale())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("\(styles[row.arrival.line]?.name ?? row.arrival.line), \(row.title), \(name): \(row.spoken)")
    .accessibilityAddTraits(.isButton)
    .accessibilityHint("Shows this stop’s departures")
  }

  // MARK: - Every station

  private var stationList: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("Stations").font(.system(.subheadline, weight: .bold)).foregroundStyle(Theme.ink).accessibilityAddTraits(.isHeader)
      LazyVStack(spacing: 0) {
        ForEach(stations) { station in
          Button { openStation(station.platform) } label: { row(station) }
            .buttonStyle(PressScale())
            .accessibilityValue(station.lines.joined(separator: ", "))
          Hairline()
        }
      }
    }
  }

  private func row(_ station: CityRail.Station) -> some View {
    HStack(spacing: 10) {
      Text(station.id).font(.rowTitle).foregroundStyle(Theme.ink).multilineTextAlignment(.leading)
      Spacer(minLength: 4)
      HStack(spacing: 3) {
        ForEach(station.lines.prefix(4), id: \.self) { line in
          let badge = CityBadge(line: line, styles: styles)
          BadgeChip(text: badge.text, color: badge.color, textColor: badge.textColor, size: 12)
        }
        if station.lines.count > 4 { Text("+\(station.lines.count - 4)").font(.system(.footnote, weight: .bold)).foregroundStyle(Theme.muted) }
      }
      .accessibilityHidden(true)
    }
    .frame(minHeight: 52)
    .contentShape(.rect)
  }
}

extension CityRail {
  struct Station: Identifiable {
    let platform: Stop
    let lines: [String]
    var id: String { platform.name }
  }

  /// Every rail station once, by name.
  func stations(hidden: HiddenAgencies = []) -> [Station] {
    let modes = Dictionary(routes.map { ($0.line, $0.mode) }, uniquingKeysWith: { a, _ in a })
    let stops = aligningStops().stops.filter { stop in
      CityCamera.contains(stop.x, stop.y) && stop.lines.contains { ["metro", "train", "bart"].contains(modes[$0] ?? "") }
    }
    return Dictionary(grouping: stops, by: \.name).values.compactMap { group -> Station? in
      guard let first = group.first else { return nil }
      // Keep the station available even when all its services are off.
      return Station(platform: first, lines: services(at: first, hidden: hidden).map(\.line).sorted())
    }.sorted { $0.id.localizedStandardCompare($1.id) == .orderedAscending }
  }
}
