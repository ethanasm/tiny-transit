import SwiftUI

/// A part of what the sheet holds. The sheet keeps the header still above the scrolling body and
/// pins the footer (the card's Follow, the following view's Track) below it; the docked panel
/// shows them all in one scroll.
enum SheetPart: Sendable {
  case header, body, footer, all

  func has(_ p: SheetPart) -> Bool { self == .all || self == p }
}

/// What the bottom sheet (or the docked panel) holds: a vehicle's card, the ride you are
/// following, a trip's options, or departures from the place in view. Same screens as
/// web/src/ui/sheet.ts and follow-panel.ts. The sheet keeps the header still and scrolls the
/// body under it, as the page does; the docked panel shows both in one scroll.
struct PlannerContent: View {
  let model: AppModel
  let planner: CityPlanner
  let choose: (PickerStep) -> Void
  var part = SheetPart.all
  /// Docked with room on the map, the card floats there instead.
  var showCard = true

  var body: some View {
    Group {
      if showCard, let card = model.card {
        MarketCard(model: model, planner: planner, card: card, part: part)
        .id(card.vehicleId)
        .transition(.opacity)
      } else if let follow = model.follow {
        FollowView(model: model, follow: follow, part: part).transition(.opacity)
      } else if model.mode == .trip {
        VStack(alignment: .leading, spacing: 0) {
          if part.has(.header) { ResultsHeader(model: model) }
          if part.has(.body) { ResultsBody(model: model, choose: choose).padding(.top, part == .all ? 12 : 0) }
        }
        .transition(.opacity)
      } else {
        VStack(alignment: .leading, spacing: 0) {
          if part.has(.header) { DeparturesHeader(model: model) }
          if part.has(.body) { DeparturesBody(model: model, choose: choose).padding(.top, part == .all ? 14 : 0) }
        }
        .transition(.opacity)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .animation(.easeOut(duration: 0.2), value: model.card?.vehicleId)
    .animation(.easeOut(duration: 0.2), value: model.follow == nil)
    .animation(.easeOut(duration: 0.2), value: model.mode)
  }
}

/// A vehicle's card with its line under the stops, as on All SF.
struct MarketCard: View {
  let model: AppModel
  let planner: CityPlanner
  let card: VehicleCardModel
  var part = SheetPart.all

  var body: some View {
    if part == .all {
      VStack(alignment: .leading, spacing: 14) {
        ForEach([SheetPart.header, .body, .footer], id: \.self) { MarketCard(model: model, planner: planner, card: card, part: $0) }
      }
    } else {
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
}

/// Words and a button where a list would be.
struct EmptyState: View {
  let text: String
  var action: String?
  var perform: () -> Void = {}

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text(text).font(.system(size: 15)).foregroundStyle(Theme.subtle).fixedSize(horizontal: false, vertical: true)
      if let action {
        Button(action: perform) {
          Text(action).font(.system(size: 16, weight: .bold)).foregroundStyle(Theme.onBlue).padding(.horizontal, 8).padding(.vertical, 4)
        }
        .buttonStyle(.glassProminent)
        .tint(Theme.blue)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.vertical, 6)
  }
}

private let loadingText = "Getting live vehicles…"
private let offlineText = "Live data is not reaching the app. It will keep trying."

// MARK: - Departures

struct DeparturesHeader: View {
  let model: AppModel

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text(model.here.map { "Leaving \($0.name)" } ?? "Where are you going?")
        .font(.system(size: 26, weight: .heavy)).foregroundStyle(Theme.ink)
        .lineLimit(2)
        .minimumScaleFactor(0.8)
        .accessibilityAddTraits(.isHeader)
        .contentTransition(.opacity)
      if !model.boardDirections.isEmpty {
        let times = model.departureRows.reduce(0) { $0 + $1.times.count }
        DirectionPicker<Direction>(
          choices: model.boardDirections.map { d in
            let count = model.departureRows.filter { $0.direction == d.direction }.reduce(0) { $0 + $1.times.count }
            return DirectionPicker<Direction>.Choice(value: d.direction, name: d.name, angle: d.angle, count: count)
          },
          total: times, selected: model.shownDirection?.direction
        ) { model.chooseDirection($0) }
      }
    }
  }
}

struct DeparturesBody: View {
  let model: AppModel
  let choose: (PickerStep) -> Void

  var body: some View {
    if let here = model.here {
      if !model.store.hasSnapshot {
        EmptyState(text: model.store.status == .reconnecting ? offlineText : loadingText)
      } else if model.departureRows.isEmpty {
        let text = model.hiddenAgencies.filtersMarket
          ? "No departures in the next hour with these filters. Change vehicles and services in Settings."
          : "Nothing leaves \(here.name) in the next hour."
        EmptyState(text: text, action: "Where to?") { choose(.to) }
      } else if model.shownDepartures.isEmpty, let shown = model.shownDirection {
        EmptyState(text: "No \(shown.name) departures in the next hour.")
      } else {
        LazyVStack(spacing: 8) {
          ForEach(model.shownDepartures) { row in
            DepartureRowView(row: row, now: model.store.serverNow) { model.showDeparture(row) }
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
      badge: row.badge, color: row.color, textColor: row.textColor, title: row.title, sub: row.sub,
      first: row.first, next: row.next, tone: row.tone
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

@MainActor private func resultsHeading(_ model: AppModel) -> String {
  guard let o = model.origin, let d = model.dest else { return "" }
  return model.optionsReady && !model.options.isEmpty ? resultsTitle(model.options.count, dest: d.name) : "\(o.name) to \(d.name)"
}

/// The strip, the heading and the mode chips: they stay put while the rows scroll.
struct ResultsHeader: View {
  let model: AppModel

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      let ready = model.optionsReady && !model.resultRows.isEmpty
      if ready, let strip = model.strip {
        StripView(strip: strip, selected: model.selectedTripId) { model.pick($0) }
          .padding(.bottom, 12)
      }
      Text(resultsHeading(model)).font(.system(size: 26, weight: .heavy)).foregroundStyle(Theme.ink)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .accessibilityAddTraits(.isHeader)
      if ready {
        let note = resultsNote(model.options, walkMinutes: nil, origin: model.origin?.name ?? "")
        if !note.isEmpty {
          Text(note).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.subtle).padding(.top, 1)
        }
        chips.padding(.top, 12)
      }
    }
  }

  @ViewBuilder private var chips: some View {
    let list = modeChips(model.resultRows.map(\.mode))
    if !list.isEmpty {
      let current = model.activeFilter
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          ForEach(list) { c in
            let on = c.mode == current
            Button {
              withAnimation(.snappy) { model.resultFilter = c.mode }
            } label: {
              HStack(spacing: 6) {
                Text(c.label).font(.system(size: 15, weight: .bold))
                if c.mode != "all" { Text("\(c.count)").font(.system(size: 14, weight: .semibold)).opacity(0.65) }
              }
              .foregroundStyle(on ? Theme.surface : Theme.text)
              .padding(.horizontal, 15)
              .frame(height: 36)
              .background(on ? Theme.ink : Theme.ink.opacity(0.07), in: Capsule())
            }
            .buttonStyle(PressScale())
            .accessibilityLabel(c.mode == "all" ? "All, \(c.count)" : "\(c.label), \(c.count)")
            .accessibilityAddTraits(on ? .isSelected : [])
          }
        }
      }
      .scrollClipDisabled()
    }
  }
}

struct ResultsBody: View {
  let model: AppModel
  let choose: (PickerStep) -> Void

  var body: some View {
    if !model.optionsReady {
      EmptyState(text: model.store.status == .reconnecting ? offlineText : loadingText)
    } else if model.resultRows.isEmpty {
      let text = model.hiddenAgencies.filtersMarket
        ? "No direct trips with these filters. Change vehicles and services in Settings."
        : "No direct trips from \(model.origin?.name ?? "") to \(model.dest?.name ?? "") right now."
      EmptyState(text: text, action: "Change trip") {
        choose(.to)
      }
    } else {
      let f = model.activeFilter
      LazyVStack(spacing: 8) {
        ForEach(f == "all" ? model.resultRows : model.resultRows.filter { $0.mode.rawValue == f }) { r in
          ResultRowView(row: r, selected: r.tripId == model.selectedTripId, following: model.following) { model.take(r.tripId) }
        }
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

  var body: some View {
    let fit = self.fit
    Button(action: tap) {
      HStack(spacing: 12) {
        BadgeTile(text: row.badge, color: row.color, textColor: row.textColor, size: 42)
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
            Text(statusText).font(.system(size: 13.5)).foregroundStyle(Theme.subtle)
          }
        }
        .lineLimit(1)
        Spacer(minLength: 4)
        VStack(alignment: .trailing, spacing: 0) {
          Text(row.board).font(.system(size: 28, weight: .heavy, design: .rounded)).foregroundStyle(Theme.ink).monospacedDigit()
            .contentTransition(.numericText(countsDown: true))
          Text(fit == .full ? row.boardUnit : shortUnit).font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.muted)
        }
        .fixedSize()
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 10)
      .background(selected ? Theme.blueWash : Theme.ink.opacity(0.055), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(selected ? Theme.blue : .clear, lineWidth: 2))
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

  private var shortUnit: String { row.boardUnit == "min to board" ? "min" : row.boardUnit }

  /// In a narrow sheet or panel, "min to board" shortens, then the ride time drops, so the arrive
  /// time and the status are not cut short.
  private var fit: RowFit {
    guard width > 0 else { return .full }
    // Row padding, the badge, the spacer and the gaps around it.
    let space = width - 20 - 42 - 12 - 4 - 24
    return rowFit(
      space: space, arrive: textWidth(row.arrive, size: 17, weight: .bold) + 2, ride: textWidth(row.ride, size: 13, weight: .semibold),
      gap: 8, number: textWidth(row.board, size: 28, weight: .heavy, rounded: true), unit: textWidth(row.boardUnit, size: 12, weight: .semibold),
      shortUnit: textWidth(shortUnit, size: 12, weight: .semibold))
  }

  /// The map is tracking this one: say so where "Live" was; the dot still says live.
  private var statusText: String {
    selected && following && row.tone == .live && row.status.hasPrefix("Live · ") ? "Following · " + row.status.dropFirst(7) : row.status
  }
}
