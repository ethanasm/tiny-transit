import SwiftUI

// What every list of departures shares, on both maps: the direction tabs and the row.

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
    FlowRow(spacing: 20) {
      tab("Both", value: nil, angle: nil, count: total)
      ForEach(choices.indices, id: \.self) { i in
        let c = choices[i]
        tab(c.name, value: c.value, angle: c.angle, count: c.count)
      }
    }
  }

  private func tab(_ label: String, value: Value?, angle: Double?, count: Int) -> some View {
    let on = selected == value
    return Button {
      select(on ? nil : value)
    } label: {
      HStack(spacing: 4) {
        if let angle {
          Image(systemName: "arrow.up").font(.system(size: 12, weight: .bold)).rotationEffect(.degrees(angle)).accessibilityHidden(true)
        }
        Text(label).multilineTextAlignment(.leading)
      }
      .font(.system(.subheadline, weight: on ? .bold : .medium))
      .foregroundStyle(on ? Theme.ink : Theme.muted)
      .frame(minWidth: 44, minHeight: 44)
      .overlay(alignment: .bottom) { if on { Capsule().fill(Theme.ink).frame(height: 3) } }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(value == nil ? "Both directions" : label)
    .accessibilityValue(count == 1 ? "1 arrival" : "\(count) arrivals")
    .accessibilityHint(value == nil || on ? "Shows both directions" : "Shows only arrivals in this direction")
    .accessibilityAddTraits(on ? .isSelected : [])
  }
}

/// Lays its views out in a row, and in more rows when they don't fit one.
struct FlowRow: Layout {
  var spacing = 8.0

  private func rows(_ subviews: Subviews, width: Double) -> [[(view: LayoutSubview, size: CGSize)]] {
    var rows: [[(view: LayoutSubview, size: CGSize)]] = [[]]
    var used = 0.0
    for view in subviews {
      let size = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
      if !rows[rows.count - 1].isEmpty, used + size.width > width {
        rows.append([])
        used = 0
      }
      rows[rows.count - 1].append((view, size))
      used += size.width + spacing
    }
    return rows
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let rows = rows(subviews, width: proposal.width ?? .infinity)
    let widths = rows.map { row in row.reduce(0) { $0 + $1.size.width } + spacing * Double(max(0, row.count - 1)) }
    return CGSize(width: widths.max() ?? 0, height: rows.reduce(0) { $0 + ($1.map(\.size.height).max() ?? 0) })
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    var y = bounds.minY
    for row in rows(subviews, width: bounds.width) {
      let height = row.map(\.size.height).max() ?? 0
      var x = bounds.minX
      for item in row {
        item.view.place(at: CGPoint(x: x, y: y + (height - item.size.height) / 2), proposal: ProposedViewSize(item.size))
        x += item.size.width + spacing
      }
      y += height
    }
  }
}

/// A time as a row or a trip shows it: a number with its unit beside it.
struct BigTime: Equatable {
  let number: String
  let unit: String

  /// From "Leave in ~5 min", "~3 min", "3 stops", "now" or "You’re there".
  init(_ text: String) {
    var text = text
    for lead in ["Leave in ", "Leave "] where text.hasPrefix(lead) { text.removeFirst(lead.count) }
    let words = text.split(separator: " ")
    if words.count == 2, let first = words[0].first(where: { $0 != "~" }), first.isNumber {
      (number, unit) = (String(words[0]), String(words[1]))
    } else {
      (number, unit) = (text.prefix(1).uppercased() + text.dropFirst(), "")
    }
  }

  /// A minute or less.
  var soon: Bool { number == "Now" || (unit == "min" && ["0", "1", "~1"].contains(number)) }
}

/// One service: its badge, where it goes, and the minutes to its next one. VoiceOver's words are the caller's.
struct StationRow: View {
  let badge: String
  let color: String
  let textColor: String
  let title: String
  /// Under the title: the way it goes and the times after the first.
  let sub: String
  let first: String
  let tone: DepartureTone
  @Environment(\.dynamicTypeSize) private var typeSize
  /// 1 at the default text size.
  @ScaledMetric(relativeTo: .title) private var scale: CGFloat = 1

  var body: some View {
    // At the largest text sizes the time goes under the name, so neither is squeezed.
    let stacked = typeSize.isAccessibilitySize
    let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
    layout {
      HStack(spacing: 12) {
        BadgeTile(text: badge, color: color, textColor: textColor, size: 38).fixedSize()
        VStack(alignment: .leading, spacing: 1) {
          Text(title).font(.rowTitle).foregroundStyle(Theme.ink)
          if !sub.isEmpty { Text(sub).font(.rowDetail).foregroundStyle(Theme.muted).monospacedDigit() }
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      time
    }
    .padding(.vertical, 9)
    .frame(minHeight: 60)
    .contentShape(.rect)
  }

  private var time: some View {
    let time = BigTime(first)
    return HStack(alignment: .firstTextBaseline, spacing: 4) {
      Text(time.number)
        .font(.system(size: (time.unit.isEmpty ? 22 : 27) * scale, weight: .bold).width(.expanded))
        .monospacedDigit()
        .contentTransition(.numericText(countsDown: true))
      if !time.unit.isEmpty { Text(time.unit).font(.system(.subheadline, weight: .semibold)) }
    }
    .foregroundStyle(tone == .scheduled ? Theme.muted : time.soon ? Theme.now : Theme.ink)
    .fixedSize()
  }
}

/// What the rows of a list say under their titles.
func rowDetail(_ way: String, next: String, tone: DepartureTone) -> String {
  var next = next
  if next.hasPrefix("then "), !next.hasSuffix(" min") { next += " min" }
  next = next.replacingOccurrences(of: "arrives ", with: "arrives in ")
  if next == "estimated" { next = "estimate" }
  // Not live, said in words and not only in grey.
  if tone == .scheduled, next != "scheduled" { next = next.isEmpty ? "scheduled" : "scheduled, " + next }
  let parts = [way, next].filter { !$0.isEmpty }
  guard let first = parts.first else { return "" }
  return ([first.prefix(1).uppercased() + first.dropFirst()] + parts.dropFirst()).joined(separator: " · ")
}

/// The directions with the word over the times beside them, or under them at the largest text sizes.
struct BoardTop<Picker: View>: View {
  let times: String
  @ViewBuilder let picker: () -> Picker
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 8))
    layout {
      picker().frame(maxWidth: .infinity, alignment: .leading)
      TimeHeading(text: times)
    }
  }
}

/// The word over the column of times, said with each row for VoiceOver.
struct TimeHeading: View {
  let text: String
  var body: some View {
    Text(text).font(.system(.footnote, weight: .semibold)).foregroundStyle(Theme.muted).fixedSize()
      .accessibilityHidden(true)
  }
}
