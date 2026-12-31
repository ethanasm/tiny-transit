import SwiftUI

/// The way back to the vehicle opened first. Over the rest of the card, so it is in sight without scrolling.
struct BackToOpened: View {
  let back: LineAlong.Back
  let select: (String) -> Void

  var body: some View {
    Button { select(back.id) } label: {
      HStack(spacing: 8) {
        Image(systemName: "arrow.uturn.backward").font(.system(size: 13, weight: .bold))
        Text(back.text).font(.rowTitle).multilineTextAlignment(.leading)
        Spacer(minLength: 4)
        if !back.place.isEmpty {
          Text(back.place).font(.rowDetail).foregroundStyle(Theme.muted)
        }
      }
      .foregroundStyle(Theme.ink)
      .padding(.horizontal, 12)
      .padding(.vertical, 6)
      .frame(minHeight: 44)
      .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 22))
      .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .accessibilityIdentifier("line-back")
  }
}

/// Under a card's next stops on both maps: every stop on the line, and the vehicles in front of
/// this one and behind it.
struct LineDetails: View {
  let line: LineAlong
  /// A stop, by its place in the list.
  let locate: (Int) -> Void
  let select: (String) -> Void
  @State private var showsStops = false
  @State private var showsAhead = false
  @State private var showsBehind = false

  var body: some View {
    VStack(spacing: 0) {
      if !line.stops.isEmpty {
        disclosure((line.stops.count == 1 ? "1 stop" : "All \(line.stops.count) stops") + (line.onMap ? " on the map" : ""), open: $showsStops)
          .accessibilityIdentifier("line-stops")
        if showsStops { stops }
      } else if !line.onMap {
        Text("Stop list unavailable").font(.rowDetail).foregroundStyle(Theme.muted)
          .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 8)
      }
      if !line.ahead.isEmpty {
        Hairline()
        disclosure("\(line.ahead.count) ahead of it", open: $showsAhead)
          .accessibilityIdentifier("line-ahead")
        if showsAhead { list(line.ahead) }
      }
      if !line.behind.isEmpty {
        Hairline()
        disclosure("\(line.behind.count) behind it", open: $showsBehind)
          .accessibilityIdentifier("line-behind")
        if showsBehind { list(line.behind) }
      }
    }
    .foregroundStyle(Theme.ink)
  }

  private func disclosure(_ title: String, open: Binding<Bool>) -> some View {
    Button { open.wrappedValue.toggle() } label: {
      HStack {
        Text(title).font(.rowTitle)
        Spacer(minLength: 4)
        Image(systemName: open.wrappedValue ? "chevron.up" : "chevron.down").font(.system(size: 13, weight: .bold))
      }
      .foregroundStyle(Theme.ink)
      .frame(minHeight: 44)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityValue(open.wrappedValue ? "Expanded" : "Collapsed")
  }

  private var stops: some View {
    LazyVStack(spacing: 0) {
      ForEach(line.stops.indices, id: \.self) { i in
        let name = line.stops[i]
        Button { locate(i) } label: {
          HStack(spacing: 10) {
            if line.ordered {
              Text("\(i + 1)").monospacedDigit().font(.rowDetail)
                .foregroundStyle(Theme.muted).frame(minWidth: 24)
            }
            Text(name).font(.body).multilineTextAlignment(.leading)
            Spacer(minLength: 4)
            Image(systemName: "scope").foregroundStyle(Theme.ink)
          }
          .frame(minHeight: 44)
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(line.ordered ? "Stop \(i + 1), \(name)" : name)
        .accessibilityHint("Finds it on the map")
      }
    }
  }

  private func list(_ vehicles: [LineAlong.Near]) -> some View {
    ForEach(vehicles) { vehicle in
      Button { select(vehicle.id) } label: {
        HStack {
          VStack(alignment: .leading, spacing: 2) {
            Text(vehicle.title).font(.rowTitle)
            if let stop = vehicle.stop {
              Text("Near \(stop)").font(.rowDetail).foregroundStyle(Theme.muted)
            }
          }
          Spacer(minLength: 4)
          Image(systemName: "chevron.right").font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.ink)
        }
        .frame(minHeight: 52)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityHint("Shows this vehicle on the map")
    }
  }
}

/// Market Street's: the planner puts the line in order, again for each snapshot and as reports grow old.
struct MarketLineDetails: View {
  let model: AppModel
  let planner: CityPlanner

  private struct Request: Equatable {
    let id: String?
    let revision: Int
    let hidden: Int
  }

  var body: some View {
    VStack(spacing: 0) {
      if let line = model.cardLine {
        LineDetails(line: line, locate: { model.findStop($0) }, select: { model.tapVehicle($0, stepping: true) })
      }
    }
    .task(id: Request(id: model.inspectedVehicleId, revision: model.store.revision, hidden: model.hiddenAgencies.rawValue)) {
      repeat {
        await model.loadLine(from: planner)
        try? await Task.sleep(for: .seconds(15))
      } while !Task.isCancelled
    }
  }
}
