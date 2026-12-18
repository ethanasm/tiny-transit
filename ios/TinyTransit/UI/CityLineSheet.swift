import SwiftUI

/// The list stays usable when two vehicles or several stops share a marker
/// at city scale. Selecting any row returns the rider to that point.
struct CityLineSheet: View {
  typealias Stop = CityPlanner.Followers.Stop
  typealias Vehicle = CitySnapshot.Vehicle

  let vehicle: Vehicle
  let styles: [String: LineInfo]
  let stops: [Stop]
  let followers: [Vehicle]
  let directed: Bool
  let locate: (CityPlanner.Point, String?) -> Void
  @State private var following = false
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    let badge = CityBadge(line: vehicle.line, styles: styles, service: vehicle.caltrainService)
    VStack(spacing: 0) {
      HStack(spacing: 12) {
        BadgeChip(text: badge.text, color: badge.color, textColor: badge.textColor, size: 18)
          .accessibilityLabel(badge.regional?.name ?? vehicle.line)
        VStack(alignment: .leading, spacing: 2) {
          Text("Line details").font(.title2.bold()).accessibilityAddTraits(.isHeader)
          Text(directed ? (vehicle.destination ?? vehicle.heading) : "Direction unknown").font(.subheadline).foregroundStyle(Theme.subtle)
        }
        Spacer()
        Button { dismiss() } label: {
          Image(systemName: "xmark.circle.fill").font(.title2).foregroundStyle(Theme.subtle)
            .frame(width: 44, height: 44)
        }.accessibilityLabel("Close line details")
      }
      .padding(.horizontal, 18).padding(.top, 20).padding(.bottom, 8)
      if !followers.isEmpty && !stops.isEmpty {
        Picker("Line details", selection: $following) {
          Text("Stops (\(stops.count))").tag(false)
          Text("Following (\(followers.count))").tag(true)
        }
        .pickerStyle(.segmented)
        .padding(.horizontal, 18).padding(.vertical, 4)
      }
      List {
        if !stops.isEmpty && (!following || followers.isEmpty) {
          ForEach(stops.indices, id: \.self) { index in
            let stop = stops[index]
            Button {
              locate(.init(x: stop.x, y: stop.y), nil)
            } label: {
              HStack(spacing: 10) {
                if directed {
                  Text("\(index + 1)").monospacedDigit().font(.subheadline.bold())
                    .foregroundStyle(Theme.subtle).frame(minWidth: 24)
                }
                Text(stop.name)
                Spacer()
                Image(systemName: "scope").foregroundStyle(Theme.blue)
              }.frame(minHeight: 44).contentShape(.rect)
            }
            .accessibilityLabel(directed ? "Stop \(index + 1), \(stop.name)" : stop.name)
            .accessibilityHint("Locate on map")
          }
        } else {
          Section("Following in this direction") {
            if followers.isEmpty { Text("No following vehicles reported.").foregroundStyle(Theme.subtle) }
            ForEach(followers, id: \.key) { fix in
              Button {
                locate(.init(x: fix.x, y: fix.y), fix.key)
              } label: {
                HStack {
                  VStack(alignment: .leading) {
                    Text(fix.destination ?? fix.heading).font(.headline)
                    if let nearest = nearestStop(to: fix) {
                      Text("Near \(nearest)").font(.subheadline).foregroundStyle(Theme.subtle)
                    }
                  }
                  Spacer()
                  Image(systemName: "chevron.right").foregroundStyle(Theme.blue)
                }.frame(minHeight: 44).contentShape(.rect)
              }.accessibilityHint("Select following vehicle")
            }
          }
        }
      }
      .listStyle(.plain)
    }
    .foregroundStyle(Theme.ink)
  }

  private func nearestStop(to fix: Vehicle) -> String? {
    stops.min { hypot($0.x - fix.x, $0.y - fix.y) < hypot($1.x - fix.x, $1.y - fix.y) }?.name
  }
}
