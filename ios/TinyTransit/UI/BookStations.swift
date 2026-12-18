import SwiftUI

/// The page opposite the map when no route or station is selected.
struct BookStations: View {
  struct Station: Identifiable {
    let platform: CityRail.Stop
    let lines: [String]
    var id: String { platform.name }
  }

  let stops: [Station]
  let styles: [String: LineInfo]
  let select: (CityRail.Stop) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Station arrivals").font(.title2.bold()).accessibilityAddTraits(.isHeader)
      ScrollView {
        LazyVStack(spacing: 0) {
          ForEach(stops) { stop in
            Button {
              select(stop.platform)
            } label: {
              HStack {
                Text(stop.platform.name).font(.headline).multilineTextAlignment(.leading)
                Spacer()
                HStack(spacing: 3) {
                  ForEach(stop.lines.prefix(4), id: \.self) { line in
                    let badge = CityBadge(line: line, styles: styles)
                    BadgeChip(text: badge.text, color: badge.color, textColor: badge.textColor, size: 12)
                  }
                  if stop.lines.count > 4 { Text("+\(stop.lines.count - 4)").font(.caption.bold()) }
                }.accessibilityHidden(true)
                Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Theme.subtle)
              }
              .frame(minHeight: 52).contentShape(.rect)
            }
            .accessibilityValue(stop.lines.joined(separator: ", "))
            .buttonStyle(.plain)
            Divider()
          }
        }
      }
    }
    .padding(18)
    .foregroundStyle(Theme.ink)
    .background(Theme.sheetWash, in: RoundedRectangle(cornerRadius: 30))
    .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 30))
  }
}

extension CityRail {
  func bookStations(hidden: HiddenAgencies = []) -> [BookStations.Station] {
    let modes = Dictionary(routes.map { ($0.line, $0.mode) }, uniquingKeysWith: { a, _ in a })
    let stops = aligningStops().stops.filter { stop in
      CityCamera.contains(stop.x, stop.y) && stop.lines.contains { ["metro", "train", "bart"].contains(modes[$0] ?? "") }
    }
    return Dictionary(grouping: stops, by: \.name).values.compactMap { group -> BookStations.Station? in
      guard let first = group.first else { return nil }
      // Keep the station available even when all its services are off.
      let lines = services(at: first, hidden: hidden).map(\.line)
      return BookStations.Station(platform: first, lines: lines.sorted())
    }.sorted { $0.id.localizedStandardCompare($1.id) == .orderedAscending }
  }
}
