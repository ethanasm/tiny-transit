import SwiftUI

/// A part of what the sheet holds. The sheet keeps the header still above the scrolling body and
/// pins the footer below it.
enum SheetPart: Sendable {
  case header, body, footer
}

/// What Market Street's sheet holds: a vehicle's card, the ride you are following, a trip's
/// options, or departures from the place in view.
struct PlannerContent: View {
  let model: AppModel
  let planner: CityPlanner
  let choose: (PickerStep) -> Void
  let go: (SearchPlace) -> Void
  let account: () -> Void
  let part: SheetPart

  var body: some View {
    Group {
      if let card = model.card {
        MarketCard(model: model, planner: planner, card: card, part: part)
      } else if let follow = model.follow {
        FollowView(model: model, follow: follow, part: part)
      } else if model.mode == .trip {
        if part == .header { ResultsHeader(model: model, choose: choose) }
        if part == .body { ResultsBody(model: model, choose: choose) }
      } else {
        if part == .header { home }
        if part == .body { Departures(model: model, choose: choose) }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var home: some View {
    WhereBar(id: "where", from: model.here?.name, recents: model.recents.filter { $0.corridor == nil || $0.corridor != model.here?.id },
             billing: model.access.billing, search: { choose(model.here == nil ? .from : .to) }, go: go, account: account)
  }
}

/// A vehicle's card with its line under the stops, as on All SF.
struct MarketCard: View {
  let model: AppModel
  let planner: CityPlanner
  let card: VehicleCardModel
  let part: SheetPart

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      if part == .body, let back = model.cardLine?.back {
        BackToOpened(back: back) { model.tapVehicle($0, stepping: true) }
      }
      VehicleCard(
        card: card, close: { model.closeCard() }, follow: { model.toggleFollow() }, tapStop: { model.rideTo($0) },
        yours: { model.showYours($0) }, part: part
      )
      // The regional buses' lines aren't in this map's data.
      if part == .body, card.regionalIcon == nil { MarketLineDetails(model: model, planner: planner) }
    }
  }
}

private let loadingText = "Loading departures…"
private let offlineText = "Live departures are unavailable right now."

// MARK: - Departures

struct Departures: View {
  let model: AppModel
  let choose: (PickerStep) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(model.here.map { "Leaving \($0.name)" } ?? "Where are you going?")
        .font(.sheetTitle).foregroundStyle(Theme.ink)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityAddTraits(.isHeader)
        .contentTransition(.opacity)
      if !model.boardDirections.isEmpty {
        BoardTop(times: "Leaves in") { picker }
        Hairline()
      }
      list
    }
  }

  private var picker: some View {
    let times = model.departureRows.reduce(0) { $0 + $1.times.count }
    return DirectionPicker<Direction>(
      choices: model.boardDirections.map { d in
        let count = model.departureRows.filter { $0.direction == d.direction }.reduce(0) { $0 + $1.times.count }
        return DirectionPicker<Direction>.Choice(value: d.direction, name: d.name, angle: d.angle, count: count)
      },
      total: times, selected: model.shownDirection?.direction
    ) { model.chooseDirection($0) }
  }

  @ViewBuilder private var list: some View {
    if let here = model.here {
      if !model.store.hasSnapshot {
        EmptyState(text: model.store.status == .reconnecting ? offlineText : loadingText, busy: model.store.status != .reconnecting)
      } else if model.departureRows.isEmpty {
        EmptyState(text: model.hiddenAgencies.filtersMarket
          ? "Nothing leaves here with the services you have on. Turn on more in the map menu."
          : "Nothing leaves \(here.name) in the next hour.")
      } else if model.shownDepartures.isEmpty, let shown = model.shownDirection {
        EmptyState(text: "No \(shown.name) departures in the next hour.")
      } else {
        LazyVStack(spacing: 0) {
          ForEach(model.shownDepartures) { row in
            DepartureRowView(row: row, now: model.store.serverNow) { model.showDeparture(row) }
            Hairline()
          }
        }
      }
    } else {
      EmptyState(text: "Choose a place on Market Street.", action: "Choose places") { choose(.from) }
    }
  }
}

struct DepartureRowView: View {
  let row: DepartureRow
  let now: Double
  let tap: () -> Void

  var body: some View {
    let content = StationRow(
      badge: row.badge, color: row.color, textColor: row.textColor, title: row.title,
      sub: rowDetail(row.sub, next: row.next, tone: row.tone), first: row.first, tone: row.tone
    )
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(departureLabel(row, now: now))

    // A row with a vehicle to show is a button; one with only scheduled runs is plain.
    if row.vehicleId != nil {
      Button(action: tap) { content }.buttonStyle(PressScale())
        .accessibilityHint("Shows this vehicle on the map")
    } else {
      content
    }
  }
}

// MARK: - Results

/// Where the trip goes and from where, then the modes to choose from.
struct ResultsHeader: View {
  let model: AppModel
  let choose: (PickerStep) -> Void
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      SheetHeader(title: model.dest?.name ?? "", closeLabel: "Close trip", closeID: "close-trip", close: model.backToDepartures) {
        Button { choose(.from) } label: {
          HStack(spacing: 6) {
            Text("from \(model.origin?.name ?? "")").lineLimit(typeSize.isAccessibilitySize ? 3 : 1).multilineTextAlignment(.leading)
            Image(systemName: "pencil").font(.system(size: 13, weight: .bold))
          }
          .font(.rowDetail).foregroundStyle(Theme.muted)
          .padding(.vertical, 8)
          .contentShape(.rect)
        }
        .buttonStyle(PressScale())
        .padding(.vertical, -6)
        .accessibilityLabel("Change trip, \(model.origin?.name ?? "") to \(model.dest?.name ?? "")")
        .accessibilityIdentifier("route")
      }
      if model.optionsReady, !model.resultRows.isEmpty { chips }
    }
  }

  @ViewBuilder private var chips: some View {
    let list = modeChips(model.resultRows.map(\.mode))
    if !list.isEmpty {
      let current = model.activeFilter
      ChipRow {
        ForEach(list) { c in
          let on = c.mode == current
          Button {
            withAnimation(.snappy) { model.resultFilter = c.mode }
          } label: {
            ChipLabel(text: c.mode == "all" ? c.label : "\(c.label) \(c.count)", on: on)
          }
          .buttonStyle(PressScale())
          .accessibilityLabel(c.mode == "all" ? "All, \(c.count)" : "\(c.label), \(c.count)")
          .accessibilityAddTraits(on ? .isSelected : [])
        }
      }
    }
  }
}

struct ResultsBody: View {
  let model: AppModel
  let choose: (PickerStep) -> Void

  var body: some View {
    if !model.optionsReady {
      EmptyState(text: model.store.status == .reconnecting ? offlineText : "Looking for trips…", busy: model.store.status != .reconnecting)
    } else if model.resultRows.isEmpty {
      let text = model.hiddenAgencies.filtersMarket
        ? "No trips found with the services you have on. Turn on more in the map menu."
        : "No trips found right now."
      EmptyState(text: text, action: "Change places") {
        choose(.to)
      }
    } else {
      let f = model.activeFilter
      VStack(alignment: .leading, spacing: 10) {
        if let strip = model.strip { StripView(strip: strip, selected: model.selectedTripId) { model.pick($0) } }
        let note = resultsNote(model.options, walkMinutes: nil, origin: model.origin?.name ?? "")
        if !note.isEmpty { Text(note).font(.rowDetail).foregroundStyle(Theme.muted) }
        LazyVStack(spacing: 0) {
          ForEach(f == "all" ? model.resultRows : model.resultRows.filter { $0.mode.rawValue == f }) { r in
            ResultRowView(row: r, selected: r.tripId == model.selectedTripId, following: model.following) { model.take(r.tripId) }
          }
        }
        .padding(.horizontal, -10)
      }
    }
  }
}

struct ResultRowView: View {
  let row: ResultRow
  let selected: Bool
  let following: Bool
  let tap: () -> Void
  @State private var width = 0.0
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    Button(action: tap) {
      Group {
        if typeSize >= .xxxLarge { large } else { regular }
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 10)
      .background(selected ? Theme.sunken : .clear, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
      .contentShape(RoundedRectangle(cornerRadius: 20))
    }
    .buttonStyle(PressScale())
    .onGeometryChange(for: Double.self) { $0.size.width.rounded() } action: { width = $0 }
    .accessibilityLabel(row.label)
    .accessibilityHint("Follows this ride")
    .accessibilityAddTraits(selected ? .isSelected : [])
    .accessibilityIdentifier("option-\(row.tripId)")
    .animation(.snappy, value: row.board)
  }

  private var regular: some View {
    let fit = self.fit
    return HStack(spacing: 12) {
      BadgeTile(text: row.badge, color: row.color, textColor: row.textColor, size: 38)
        .opacity(row.tone == .scheduled ? 0.55 : 1)
      VStack(alignment: .leading, spacing: 3) {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(row.arrive).font(.system(size: 17, weight: .bold)).foregroundStyle(Theme.ink).monospacedDigit()
            .fixedSize()
          if fit != .noRide {
            Text(row.ride).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.muted).fixedSize()
          }
        }
        HStack(spacing: 7) {
          ToneDot(tone: .init(row.tone), size: 8)
          Text(statusText).font(.system(size: 13.5)).foregroundStyle(Theme.muted)
        }
      }
      .lineLimit(1)
      Spacer(minLength: 4)
      VStack(alignment: .trailing, spacing: 0) {
        Text(row.board == "now" ? "Now" : row.board).font(.system(size: 27, weight: .bold)).foregroundStyle(["now", "1"].contains(row.board) ? Theme.now : Theme.ink).monospacedDigit()
          .contentTransition(.numericText(countsDown: true))
        Text(fit == .full ? row.boardUnit : shortUnit).font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.muted)
      }
      .fixedSize()
    }
  }

  /// The row above has no room for the largest text, so it takes the shape of a station's rows.
  private var large: some View {
    let tone: DepartureTone = switch row.tone { case .live: .live; case .estimated, .faded: .estimated; case .scheduled: .scheduled }
    return StationRow(badge: row.badge, color: row.color, textColor: row.textColor, title: row.arrive,
                      sub: [row.ride, statusText].filter { !$0.isEmpty }.joined(separator: " · "),
                      first: row.board == "now" ? "now" : "\(row.board) \(shortUnit)", tone: tone)
  }

  private var shortUnit: String { row.boardUnit == "min to board" ? "min" : row.boardUnit }

  /// In a narrow sheet or panel, "min to board" shortens, then the ride time drops, so the arrive
  /// time and the status are not cut short.
  private var fit: RowFit {
    guard width > 0 else { return .full }
    // Row padding, the badge, the spacer and the gaps around it.
    let space = width - 20 - 38 - 12 - 4 - 24
    return rowFit(
      space: space, arrive: textWidth(row.arrive, size: 17, weight: .bold) + 2, ride: textWidth(row.ride, size: 13, weight: .semibold),
      gap: 8, number: textWidth(row.board, size: 27, weight: .bold), unit: textWidth(row.boardUnit, size: 12, weight: .semibold),
      shortUnit: textWidth(shortUnit, size: 12, weight: .semibold))
  }

  /// The map is tracking this one: say so where "Live" was; the dot still says live.
  private var statusText: String {
    selected && following && row.tone == .live && row.status.hasPrefix("Live · ") ? "Following · " + row.status.dropFirst(7) : row.status
  }
}
