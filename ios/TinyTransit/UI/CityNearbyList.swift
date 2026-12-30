import SwiftUI

/// What All SF opens on: the next departures around the rider, and when to set off for each. With the map
/// moved elsewhere, the departures there.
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
  /// The tallest it may be. It is only as tall as its rows need.
  let limit: Double
  let styles: [String: LineInfo]
  let service: (CityPlanner.Arrival) -> CaltrainService?
  let locate: () -> Void
  /// Takes the map back to the rider, when it is known where they are.
  let back: (() -> Void)?
  let open: (CityPlanner.NearbyStop, Int) -> Void
  let close: () -> Void

  @State private var rows = 0.0
  private var place: String? {
    if case .list(_, let at, _) = content { return at }
    return nil
  }
  /// The heading and the padding around it all.
  private static let heading = 44.0 + 10 + 32

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text("Leaving near \(place ?? "you")").font(.title2.bold()).lineLimit(2).minimumScaleFactor(0.7)
          .accessibilityAddTraits(.isHeader)
        Spacer()
        if place != nil, let back {
          Button(action: back) {
            Image(systemName: "location.fill").font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.blue)
              .frame(width: 32, height: 32)
              .background(Theme.subtle.opacity(0.2), in: Circle())
              .frame(width: 44, height: 44)
              .contentShape(.rect)
          }.accessibilityLabel("Back to my location")
        }
        Button(action: close) {
          Image(systemName: "xmark.circle.fill").font(.title2).foregroundStyle(Theme.subtle).frame(width: 44, height: 44)
        }.accessibilityLabel("Close departures near \(place ?? "you")")
      }
      switch content {
      case .ask:
        Text("See the next trains and buses around you and when to set off for them.").font(.subheadline).foregroundStyle(Theme.subtle)
        Button(action: locate) {
          Text("Use my location").font(.headline).foregroundStyle(Theme.onBlue)
            .frame(maxWidth: .infinity, minHeight: 46)
            .background(Theme.blue, in: Capsule())
        }.buttonStyle(PressScale())
      case .wait(let message):
        HStack(spacing: 10) {
          ProgressView()
          Text(message).font(.subheadline).foregroundStyle(Theme.subtle)
        }
      case .note(let message):
        Text(message).font(.subheadline).foregroundStyle(Theme.subtle)
      case .list(let stops, _, let empty):
        if stops.isEmpty {
          Text(empty).font(.subheadline).foregroundStyle(Theme.subtle)
        } else {
          ScrollView {
            VStack(alignment: .leading, spacing: 14) { ForEach(stops) { stop($0) } }
              .onGeometryChange(for: Double.self) { $0.size.height.rounded(.up) } action: { rows = $0 }
          }
          .frame(height: min(max(rows, 60), max(60, limit - Self.heading)))
          .scrollBounceBehavior(.basedOnSize)
          .id(place)  // Another place's list starts at its top.
        }
      }
    }
    .padding(16)
    .foregroundStyle(Theme.ink)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Theme.sheetWash, in: RoundedRectangle(cornerRadius: 30))
    .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 30))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("city-nearby")
  }

  private func stop(_ stop: CityPlanner.NearbyStop) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      let walk = Text(stop.walk == 0 ? "you’re here" : "\(stop.walk) min walk").foregroundStyle(Theme.subtle)
      let name = Text(stop.name).fontWeight(.bold)
      Text(place == nil ? "\(name)  \(walk)" : "\(name)")
        .font(.subheadline)
        .accessibilityAddTraits(.isHeader)
      ForEach(stop.lines.compactMap { CityNearbyRow($0, looking: place != nil) }) { row in
        let kind = service(row.arrival)
        let badge = CityBadge(line: row.arrival.line, styles: styles, service: kind)
        let name = kind?.name ?? CityRail.serviceName(row.arrival.mode)
        Button { open(stop, row.arrival.direction) } label: {
          StationRow(badge: badge.text, color: badge.color, textColor: badge.textColor, title: row.title, sub: name,
                     first: row.first, next: row.next, tone: row.tone, firstSize: 17)
        }
        .buttonStyle(PressScale())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(styles[row.arrival.line]?.name ?? row.arrival.line), \(row.title), \(name): \(row.spoken)")
        .accessibilityAddTraits(.isButton)
        .accessibilityHint("Shows this stop’s departures")
      }
    }
  }
}
