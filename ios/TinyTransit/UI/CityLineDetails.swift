import SwiftUI

/// Under an All SF card's next stops: every stop on the line, and the vehicles behind this one.
struct CityLineDetails: View {
  typealias Vehicle = CitySnapshot.Vehicle

  let details: CityPlanner.Followers
  let followers: [Vehicle]
  let locate: (CityPlanner.Point) -> Void
  let select: (Vehicle) -> Void
  @State private var showsStops = false
  @State private var showsFollowers = false

  var body: some View {
    VStack(spacing: 0) {
      if details.stops.isEmpty {
        Text("Stop list unavailable").font(.system(size: 13)).foregroundStyle(Theme.muted)
          .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 4).padding(.vertical, 8)
      } else {
        disclosure(details.stops.count == 1 ? "1 stop" : "All \(details.stops.count) stops", open: $showsStops)
          .accessibilityIdentifier("city-line-stops")
        if showsStops { stops }
      }
      if !followers.isEmpty {
        Divider()
        disclosure("\(followers.count) behind it", open: $showsFollowers)
          .accessibilityIdentifier("city-line-followers")
        if showsFollowers { behind }
      }
    }
    .foregroundStyle(Theme.ink)
  }

  private func disclosure(_ title: String, open: Binding<Bool>) -> some View {
    Button { open.wrappedValue.toggle() } label: {
      HStack {
        Text(title).font(.system(size: 14, weight: .bold))
        Spacer(minLength: 4)
        Image(systemName: open.wrappedValue ? "chevron.up" : "chevron.down").font(.system(size: 13, weight: .bold))
      }
      .foregroundStyle(Theme.blue)
      .padding(.horizontal, 4)
      .frame(minHeight: 44)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityValue(open.wrappedValue ? "Expanded" : "Collapsed")
  }

  private var stops: some View {
    // Without a direction the list is not in the order this one calls.
    let directed = details.direction >= 0
    return LazyVStack(spacing: 0) {
      ForEach(details.stops.indices, id: \.self) { i in
        let stop = details.stops[i]
        Button { locate(.init(x: stop.x, y: stop.y)) } label: {
          HStack(spacing: 10) {
            if directed {
              Text("\(i + 1)").monospacedDigit().font(.system(size: 13, weight: .bold))
                .foregroundStyle(Theme.muted).frame(minWidth: 24)
            }
            Text(stop.name).font(.system(size: 14.5)).multilineTextAlignment(.leading)
            Spacer(minLength: 4)
            Image(systemName: "scope").foregroundStyle(Theme.blue)
          }
          .padding(.horizontal, 4)
          .frame(minHeight: 44)
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(directed ? "Stop \(i + 1), \(stop.name)" : stop.name)
        .accessibilityHint("Finds it on the map")
      }
    }
  }

  private var behind: some View {
    ForEach(followers, id: \.key) { fix in
      Button { select(fix) } label: {
        HStack {
          VStack(alignment: .leading, spacing: 2) {
            Text(fix.destination ?? fix.heading).font(.system(size: 14.5, weight: .semibold))
            if let nearest = nearestStop(to: fix) {
              Text("Near \(nearest)").font(.system(size: 13)).foregroundStyle(Theme.subtle)
            }
          }
          Spacer(minLength: 4)
          Image(systemName: "chevron.right").font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.blue)
        }
        .padding(.horizontal, 4)
        .frame(minHeight: 52)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityHint("Shows this vehicle on the map")
    }
  }

  private func nearestStop(to fix: Vehicle) -> String? {
    details.stops.min { hypot($0.x - fix.x, $0.y - fix.y) < hypot($1.x - fix.x, $1.y - fix.y) }?.name
  }
}
