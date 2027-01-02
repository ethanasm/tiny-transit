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
  /// The line's own, for the vehicles in the list of stops. Market Street's card has none.
  var badge: CityBadge? = nil
  /// A stop, by its place in the list.
  let locate: (Int) -> Void
  let select: (String) -> Void
  @State private var showsStops = false
  @State private var showsPassed = false
  @State private var showsAhead = false
  @State private var showsBehind = false

  var body: some View {
    if let badge, let here = line.here { along(badge, here) } else { lists }
  }

  // MARK: - In order, with times

  /// The closest vehicle each way, then the whole line with this one in its place.
  private func along(_ badge: CityBadge, _ here: Int) -> some View {
    VStack(spacing: 0) {
      if let next = line.ahead.first { beside(next, badge, next.gap ?? "Ahead") }
      if let next = line.behind.first { beside(next, badge, next.gap ?? "Behind") }
      Hairline()
      disclosure("All \(line.stops.count) stops", open: $showsStops).accessibilityIdentifier("line-stops")
      if showsStops { route(badge, here) }
    }
    .foregroundStyle(Theme.ink)
  }

  private func beside(_ vehicle: LineAlong.Near, _ badge: CityBadge, _ sub: String) -> some View {
    VStack(spacing: 0) {
      Hairline()
      Button { select(vehicle.id) } label: {
        HStack(spacing: 12) {
          BadgeChip(text: badge.text, color: badge.color, textColor: badge.textColor, size: 17)
          VStack(alignment: .leading, spacing: 2) {
            Text(vehicle.toward).font(.rowTitle)
            Text(sub).font(.rowDetail).foregroundStyle(Theme.muted)
          }
          .multilineTextAlignment(.leading)
          Spacer(minLength: 4)
          Image(systemName: "chevron.right").font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.ink)
        }
        .frame(minHeight: 60)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel("\(vehicle.toward), \(sub.replacingOccurrences(of: "~", with: "about "))")
      .accessibilityHint("Shows this vehicle on the map")
      .accessibilityAddTraits(.isButton)
      .accessibilityIdentifier("line-beside")
    }
  }

  private func route(_ badge: CityBadge, _ here: Int) -> some View {
    let first = showsPassed ? 0 : max(0, here - 1)
    return LazyVStack(spacing: 0) {
      if here > 1 {
        Button { showsPassed.toggle() } label: {
          Text(showsPassed ? "Hide earlier stops" : here == 2 ? "1 earlier stop" : "\(here - 1) earlier stops").font(.rowTitle).foregroundStyle(Theme.link)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("line-passed")
      }
      ForEach(first..<line.stops.count, id: \.self) { i in
        // Those waiting at the line's start.
        if i == 0 { ForEach(line.behind.filter { $0.after == -1 }.reversed()) { passing($0, badge) } }
        if i == here {
          thisOne(badge)
          // In front of this one, with the same stop next.
          ForEach(line.ahead.filter { $0.after == here - 1 }) { passing($0, badge) }
        }
        call(i, badge, passed: i < here)
        ForEach(line.behind.filter { $0.after == i }.reversed() + line.ahead.filter { $0.after == i && i >= here }) { passing($0, badge) }
      }
    }
  }

  private func track(_ badge: CityBadge) -> some View { Rectangle().fill(Color(hex: badge.color)).frame(width: 5) }

  private func thisOne(_ badge: CityBadge) -> some View {
    HStack(spacing: 12) {
      BadgeChip(text: badge.text, color: badge.color, textColor: badge.textColor, size: 14).frame(width: 44).accessibilityHidden(true)
      Text("This \(line.kind)").font(.rowTitle)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .padding(.horizontal, 12)
        .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Color(hex: badge.color), lineWidth: 2) }
    }
    .padding(.vertical, 6)
    .background(alignment: .leading) { track(badge).frame(width: 44) }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("line-this")
  }

  private func call(_ i: Int, _ badge: CityBadge, passed: Bool) -> some View {
    let time = line.times[i]
    return Button { locate(i) } label: {
      HStack(spacing: 12) {
        Circle().fill(Theme.surface).overlay { Circle().strokeBorder(Color(hex: badge.color), lineWidth: 2.5) }.frame(width: 14, height: 14).frame(width: 44)
        Text(line.stops[i]).font(.body).foregroundStyle(passed ? Theme.muted : Theme.ink).multilineTextAlignment(.leading)
        Spacer(minLength: 4)
        if let time {
          Text(time.minutes == "now" ? "Now" : time.minutes).font(.rowTitle).monospacedDigit().foregroundStyle(time.minutes == "now" ? Theme.now : Theme.ink)
          Text(time.clock).font(.rowDetail).monospacedDigit().foregroundStyle(Theme.muted).frame(minWidth: 48, alignment: .trailing)
        }
      }
      .frame(minHeight: 48)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .background(alignment: .leading) { track(badge).frame(width: 44) }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel([line.stops[i], time.map { "\($0.minutes), \($0.clock)".replacingOccurrences(of: "~", with: "about ") } ?? (passed ? "passed" : "")]
      .filter { !$0.isEmpty }.joined(separator: ", "))
    .accessibilityHint("Finds it on the map")
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("line-stop")
  }

  private func passing(_ vehicle: LineAlong.Near, _ badge: CityBadge) -> some View {
    Button { select(vehicle.id) } label: {
      HStack(spacing: 12) {
        BadgeChip(text: badge.text, color: badge.color, textColor: badge.textColor, size: 14).frame(width: 44)
        Text(vehicle.toward).font(.rowDetail).multilineTextAlignment(.leading)
        Spacer(minLength: 4)
        Image(systemName: "chevron.right").font(.system(size: 11, weight: .bold)).foregroundStyle(Theme.muted)
      }
      .frame(minHeight: 44)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .background(alignment: .leading) { track(badge).frame(width: 44) }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Another \(line.kind), \(vehicle.toward)")
    .accessibilityHint("Shows this vehicle on the map")
    .accessibilityAddTraits(.isButton)
  }

  // MARK: - Without

  private var lists: some View {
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
