import SwiftUI

// What the two station boards share, Market Street's departures and All SF's station sheet: the
// direction control and the row.

/// Both, or one way out of the station. Tapping the chosen direction goes back to both.
struct DirectionPicker<Value: Hashable>: View {
  struct Choice {
    let value: Value
    let name: String
    /// Degrees clockwise from up on the map; nil draws no arrow.
    let angle: Double?
    let count: Int
  }

  let choices: [Choice]
  /// How many the board lists for both directions together.
  let total: Int
  let selected: Value?
  let select: (Value?) -> Void

  var body: some View {
    HStack(spacing: 3) {
      segment("Both", value: nil, angle: nil, count: total)
      ForEach(choices.indices, id: \.self) { i in
        let c = choices[i]
        segment(c.name, value: c.value, angle: c.angle, count: c.count)
      }
    }
    .padding(4)
    .background(Theme.muted.opacity(0.15), in: Capsule())
  }

  private func segment(_ label: String, value: Value?, angle: Double?, count: Int) -> some View {
    let on = selected == value
    return Button {
      select(on ? nil : value)
    } label: {
      HStack(spacing: 3) {
        if let angle {
          Image(systemName: "arrow.up").rotationEffect(.degrees(angle)).accessibilityHidden(true)
        }
        Text(label).lineLimit(2).minimumScaleFactor(0.75).multilineTextAlignment(.center)
      }
      .font(.system(size: 13, weight: .bold))
      .foregroundStyle(on ? Theme.onBlue : Theme.ink)
      .frame(minWidth: 50, maxWidth: value == nil ? 62 : .infinity, minHeight: 44)
      .background(on ? Theme.blue : Color.clear, in: Capsule())
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(value == nil ? "Both directions" : label)
    .accessibilityValue(count == 1 ? "1 arrival" : "\(count) arrivals")
    .accessibilityHint(value == nil || on ? "Shows both directions" : "Shows only arrivals in this direction")
    .accessibilityAddTraits(on ? .isSelected : [])
  }
}

/// One service leaving a station: its badge, where it goes, and its next three times.
/// VoiceOver's words are the caller's.
struct StationRow: View {
  let badge: String
  let color: String
  let textColor: String
  let title: String
  let sub: String
  let first: String
  let next: String
  let tone: DepartureTone
  var firstSize = 20.0
  @Environment(\.dynamicTypeSize) private var typeSize
  /// 1 at the default text size.
  @ScaledMetric(relativeTo: .headline) private var scale: CGFloat = 1

  var body: some View {
    // At the largest text sizes the times go under the name, so neither is squeezed.
    let stacked = typeSize.isAccessibilitySize
    let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 10))
    layout {
      HStack(spacing: 10) {
        BadgeTile(text: badge, color: color, textColor: textColor, size: 42)
          .fixedSize()
        VStack(alignment: .leading, spacing: 2) {
          Text(title).font(.system(size: 17 * scale, weight: .bold)).foregroundStyle(Theme.ink)
          Text(sub).font(.system(size: 13.5 * scale)).foregroundStyle(Theme.subtle)
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      VStack(alignment: stacked ? .leading : .trailing, spacing: 2) {
        HStack(spacing: 6) {
          if tone == .live { ToneDot(tone: .live, size: 8) }
          Text(first).font(.system(size: firstSize * scale, weight: .heavy, design: .rounded)).foregroundStyle(Theme.ink)
            .monospacedDigit()
        }
        if !next.isEmpty {
          Text(next).font(.system(size: 12.5 * scale, weight: .semibold))
            .foregroundStyle(tone == .estimated ? Theme.estimated : Theme.muted)
            .monospacedDigit()
        }
      }
      .fixedSize()
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 10)
    .background(Theme.ink.opacity(0.055), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    .contentShape(RoundedRectangle(cornerRadius: 20))
  }
}
