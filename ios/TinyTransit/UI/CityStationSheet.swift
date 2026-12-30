import SwiftUI

/// A line's badge and names on All SF. A Caltrain's depend on the train.
struct CityLines {
  let styles: [String: LineInfo]
  let vehicles: [CitySnapshot.Vehicle]

  func service(_ line: String, id: String) -> CaltrainService? {
    guard line == "Caltrain", !id.isEmpty else { return nil }
    return vehicles.first { $0.key == id }?.caltrainService
  }

  func style(_ leg: CityPlanner.Leg) -> CityBadge {
    CityBadge(line: leg.line, styles: styles, service: service(leg.line, id: leg.vehicleId))
  }

  /// A ride's line as its badge has it.
  func name(_ leg: CityPlanner.Leg) -> String { style(leg).text }

  func badge(_ line: String, id: String = "", size: Double = 17) -> some View {
    let service = service(line, id: id)
    let style = CityBadge(line: line, styles: styles, service: service)
    return BadgeChip(text: style.text, color: style.color, textColor: style.textColor, size: size)
      .accessibilityLabel(service?.name ?? styles[line]?.name ?? line)
  }
}

/// A station's or a bus stop's departures.
struct CityStationSheet: View {
  let journey: CityJourney
  let stop: CityRail.Stop
  let rail: CityRail
  let lines: CityLines
  /// Which feeds are behind, if any.
  let behind: String?
  /// Minutes on foot, when the list around the rider has this stop.
  let walk: Int?
  let part: SheetPart
  let show: (CitySnapshot.Vehicle) -> Void
  let showHidden: () -> Void
  let close: () -> Void
  @AccessibilityFocusState(for: .voiceOver) private var focused: Bool

  private var directions: [CityPlanner.Direction] { journey.board?.directions ?? [] }
  private var services: [CityRail.Route] { rail.services(at: stop, hidden: journey.hiddenAgencies) }
  private var buses: [String] { rail.isBusStop(stop) && !journey.hiddenAgencies.contains(.buses) ? stop.lines : [] }

  var body: some View {
    if part == .header { header } else { list }
  }

  // MARK: - The top

  private var header: some View {
    VStack(alignment: .leading, spacing: 4) {
      SheetHeader(title: stop.name, closeLabel: "Close stop", closeID: "city-close", close: close) {
        Text(under).font(.rowDetail).foregroundStyle(Theme.muted)
      }
      .accessibilityFocused($focused)
      // Focus the new board once. Polls and filter changes must leave the rider in place.
      .onChange(of: stop, initial: true) { _, _ in focused = true }
      if !directions.isEmpty {
        HStack(alignment: .center, spacing: 8) {
          picker.frame(maxWidth: .infinity, alignment: .leading)
          TimeHeading(text: "Arrives in")
        }
        Hairline()
      }
    }
  }

  private var under: String {
    if let walk { return walk == 0 ? "You’re here" : "\(walk) min walk from you" }
    let modes = Set(services.map(\.mode) + (buses.isEmpty ? [] : ["bus"])).sorted()
    return modes.map(CityRail.serviceName).joined(separator: " · ")
  }

  private var picker: some View {
    DirectionPicker<Int>(
      choices: directions.indices.map { i in
        DirectionPicker<Int>.Choice(value: i, name: directions[i].name, angle: directions[i].angle,
                                    count: journey.board?.arrivals(toward: i).count ?? 0)
      },
      total: journey.board?.arrivals.count ?? 0, selected: journey.direction
    ) { journey.direction = $0 }
  }

  // MARK: - The departures

  @ViewBuilder private var list: some View {
    let here = services.map(\.line) + buses
    if here.isEmpty {
      EmptyState(text: "The services here are hidden.", action: "Show them", perform: showHidden)
    } else if journey.loading || (journey.feed == .waiting && journey.arrivals.isEmpty) {
      EmptyState(text: "Loading departures…", busy: true)
    } else if journey.arrivals.isEmpty {
      VStack(alignment: .leading, spacing: 6) {
        EmptyState(text: empty)
        FlowRow(spacing: 6) { ForEach(here.sorted(), id: \.self) { line in lines.badge(line) } }
      }
    } else {
      LazyVStack(spacing: 0) {
        ForEach(cityBoardRows(journey.arrivals, service: { lines.service($0.line, id: $0.id) })) { row in
          line(row)
          Hairline()
        }
      }
    }
  }

  private var empty: String {
    if journey.feed == .lost { return "Live departures are unavailable right now." }
    if journey.failed || (directions.isEmpty && buses.isEmpty) { return "Arrival estimates unavailable." }
    return behind.map { $0 + "." } ?? "Nothing leaves here right now."
  }

  @ViewBuilder private func line(_ row: CityBoardRow) -> some View {
    let line = row.arrival.line
    let style = CityBadge(line: line, styles: lines.styles, service: row.service)
    let service = row.service?.name ?? CityRail.serviceName(row.arrival.mode)
    let toward = journey.direction == nil && directions.indices.contains(row.arrival.direction) ? directions[row.arrival.direction].name : ""
    let content = StationRow(
      badge: style.text, color: style.color, textColor: style.textColor, title: row.title,
      sub: rowDetail(toward.isEmpty && row.next.isEmpty ? service : toward, next: row.next, tone: row.tone), first: row.first, tone: row.tone
    )
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(row.spoken(service: service, lineName: lines.styles[line]?.name, directions: directions))
    // As on Market Street, a row opens its soonest vehicle.
    if let vehicle = lines.vehicles.first(where: { $0.key == row.arrival.id }) {
      Button { show(vehicle) } label: { content }.buttonStyle(PressScale())
        .accessibilityHint("Shows this vehicle on the map")
    } else {
      content
    }
  }
}

extension CityPlanner.Arrival {
  /// One swipe per arrival, including the route even when its badge is a single letter.
  func spokenArrival(service: String, lineName: String?, directions: [CityPlanner.Direction]) -> String {
    let route = mode == "train" ? service : service + " " + (lineName ?? line)
    let heading = directions.indices.contains(direction) ? directions[direction].name : ""
    let when = minutes == 0 ? "now" : "in \(minutes) \(minutes == 1 ? "minute" : "minutes")"
    return [route, destination.isEmpty ? "" : "to " + destination, heading, when]
      .filter { !$0.isEmpty }.joined(separator: ", ")
  }
}
