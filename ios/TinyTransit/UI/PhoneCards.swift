import SwiftUI

/// What a screen of cards shows, and where its way back goes.
struct PhoneOver {
  let facts: PhoneFacts
  let backLabel: String
  let back: () -> Void
}

/// The colours of the cards. The design keeps the ones that change a rider's plans, or say that all is well, as they are at night.
private extension PhoneFact.Kind {
  var fill: Color {
    switch self {
    case .warn: Color(hex: "#fff0d8")
    case .good: Color(hex: "#dff5ed")
    case .neutral: Theme.adaptive(0xedf2f6, dark: 0x1e2c4c)
    }
  }
  var ink: Color {
    switch self {
    case .warn: Color(hex: "#733800")
    case .good: Color(hex: "#07594c")
    case .neutral: Theme.adaptive(0x31475d, dark: 0xcbd7f2)
    }
  }
  var symbol: String {
    switch self {
    case .warn: "exclamationmark.triangle"
    case .good: "checkmark.circle"
    case .neutral: "info.circle"
    }
  }
}

/// A card. One that opens something may cut its words short, as the rest is there.
struct PhoneCard: View {
  let fact: PhoneFact
  let form: PhoneLayout.Form
  let open: (PhoneWords) -> Void
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    if let words = fact.opens {
      Button { open(words) } label: { card }
        .buttonStyle(PressScale())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
        .accessibilityHint("Shows all of it")
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("phone-fact")
    } else {
      card
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
        .accessibilityIdentifier("phone-fact")
    }
  }

  private var spoken: String { [fact.title, fact.text, fact.source].compactMap { $0 }.joined(separator: ". ") }
  private var lines: Int? { fact.opens == nil ? nil : typeSize.isAccessibilitySize ? 8 : 4 }

  private var card: some View {
    HStack(alignment: .top, spacing: 11) {
      Image(systemName: fact.lift ? "figure.roll" : fact.kind.symbol).phoneType(19, .semibold)
      VStack(alignment: .leading, spacing: 4) {
        Text(fact.title).phoneType(17.3, .bold, tight: 0.02).lineLimit(lines)
        if let text = fact.text { Text(text).phoneType(15.5, tight: 0.012).lineLimit(lines) }
        Text(fact.source).phoneType(13.8, .semibold, tight: 0.012).padding(.top, 4)
      }
      .fixedSize(horizontal: false, vertical: true)
      .multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
      if fact.opens != nil { Image(systemName: "chevron.right").font(.system(size: 13, weight: .bold)).frame(maxHeight: .infinity) }
    }
    .foregroundStyle(fact.kind.ink)
    .padding(.horizontal, form == .phone ? 14 : 18)
    .padding(.vertical, form == .phone ? 15 : 18)
    .background(fact.kind.fill, in: RoundedRectangle(cornerRadius: 17))
    .contentShape(.rect)
  }
}

/// The cards under a row, or all of a screen's.
struct PhoneCards: View {
  let facts: [PhoneFact]
  let form: PhoneLayout.Form
  let open: (PhoneWords) -> Void

  var body: some View {
    ForEach(facts) { fact in PhoneCard(fact: fact, form: form, open: open).padding(.top, 6).padding(.bottom, 12) }
  }
}

/// A row that goes further, such as "Service spacing".
struct PhoneMore: View {
  let symbol, text: String
  let form: PhoneLayout.Form
  let open: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      PhoneTheme.rule.frame(height: 1)
      Button(action: open) {
        HStack(spacing: 11) {
          Image(systemName: symbol).phoneType(18, .semibold).foregroundStyle(Theme.adaptive(0x005b95, dark: 0x91cdff)).accessibilityHidden(true)
          Text(text).phoneType(16, .bold, tight: 0.015).foregroundStyle(PhoneTheme.ink).multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
          Image(systemName: "chevron.right").font(.system(size: 13, weight: .bold)).foregroundStyle(PhoneTheme.chevron).accessibilityHidden(true)
        }
        .padding(.vertical, 8)
        .frame(minHeight: form == .phone ? 58 : 64)
        .contentShape(.rect)
      }
      .buttonStyle(PressScale())
    }
  }
}

/// A BART train's platform, cars and delay.
struct PhoneTrainStats: View {
  let train: PhoneTrain
  let color: Color
  let form: PhoneLayout.Form
  let open: (PhoneWords) -> Void
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    if let lost = train.lost { PhoneCards(facts: [lost], form: form, open: open) }
    if let stats = train.stats {
      Button { open(stats.opens) } label: { card(stats) }
        .buttonStyle(PressScale())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Platform \(stats.platform), \(stats.cars) cars, delay \(stats.delay)")
        .accessibilityHint("Shows more about this train")
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("phone-train")
        .padding(.top, 4)
        .padding(.bottom, train.reason == nil ? 18 : 12)
    }
    if let reason = train.reason {
      Text(reason).phoneType(15, tight: 0.01).foregroundStyle(PhoneTheme.stop).fixedSize(horizontal: false, vertical: true).padding(.bottom, 18)
    }
  }

  private func card(_ stats: PhoneTrain.Stats) -> some View {
    VStack(alignment: .leading, spacing: 18) {
      if typeSize.isAccessibilitySize {
        VStack(alignment: .leading, spacing: 10) { cells(stats) }
      } else {
        HStack(alignment: .top, spacing: 0) { cells(stats) }
      }
      if let count = stats.count, count > 0 {
        HStack(spacing: 3) { ForEach(0..<min(count, 12), id: \.self) { PhoneCar(front: $0 == 0, back: $0 == min(count, 12) - 1, color: color) } }
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 18)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(PhoneTheme.card, in: RoundedRectangle(cornerRadius: 19))
    .contentShape(.rect)
  }

  @ViewBuilder private func cells(_ stats: PhoneTrain.Stats) -> some View {
    cell("Platform", stats.platform)
    divider
    cell("Cars", stats.cars)
    divider
    cell("Delay", stats.delay, late: stats.late)
  }
  @ViewBuilder private var divider: some View {
    if !typeSize.isAccessibilitySize { PhoneTheme.grabber.frame(width: 1).frame(maxHeight: 44).padding(.trailing, 14) }
  }

  private func cell(_ name: String, _ value: String, late: Bool = false) -> some View {
    let label = Text(name).phoneType(14.3, .semibold).foregroundStyle(PhoneTheme.sub)
    let text = Text(value).phoneType(19.8, .bold, tight: 0.038).foregroundStyle(late ? Theme.adaptive(0x914100, dark: 0xffc27a) : PhoneTheme.ink)
    return Group {
      if typeSize.isAccessibilitySize {
        // On one line where they fit, so that the delay isn't far down.
        ViewThatFits(in: .horizontal) {
          HStack(alignment: .firstTextBaseline, spacing: 12) { label; Spacer(minLength: 0); text }
          VStack(alignment: .leading, spacing: 5) { label; text }
        }
      } else {
        VStack(alignment: .leading, spacing: 5) { label; text.lineLimit(1).minimumScaleFactor(0.7) }
      }
    }
    .multilineTextAlignment(.leading)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

private struct PhoneCar: View {
  let front, back: Bool
  let color: Color

  var body: some View {
    let shape = UnevenRoundedRectangle(topLeadingRadius: front ? 11 : 4, bottomLeadingRadius: 3, bottomTrailingRadius: 3, topTrailingRadius: back ? 11 : 4)
    VStack(spacing: 0) {
      HStack(spacing: 2) { ForEach(0..<3, id: \.self) { _ in RoundedRectangle(cornerRadius: 1).fill(.white) } }
        .padding(.horizontal, 5).padding(.vertical, 4)
      color.frame(height: 4)
    }
    .frame(maxWidth: .infinity)
    .frame(height: 18)
    .background(Theme.adaptive(0x22374d, dark: 0x667fa6))
    .clipShape(shape)
  }
}

/// "Service & accessibility" or "Service spacing", over the stop or the home that it was opened from.
struct PhoneFactsSheet: View {
  let over: PhoneOver
  /// Another screen's sheet is over this one.
  let covered: Bool
  let layout: PhoneLayout
  let safe: EdgeInsets
  /// The height that its cards need.
  @Binding var height: Double
  let open: (PhoneWords) -> Void
  let credits: () -> Void
  @AccessibilityFocusState private var titled: Bool

  private var form: PhoneLayout.Form { layout.form }

  var body: some View {
    let facts = over.facts
    PhoneSheet(form: form, onTop: !covered, top: safe.top, height: layout.stop(content: height), range: nil, dragged: { if !$0 { over.back() } }) {
      HStack(spacing: 11) {
        PhoneRound(symbol: "chevron.left", label: over.backLabel, action: over.back)
        VStack(alignment: .leading, spacing: 5) {
          Text(facts.title).phoneType(form == .phone ? 26.4 : form == .tall ? 25.3 : 23.7, .bold, tight: 0.035, as: .title2)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
            .accessibilityFocused($titled)
            .accessibilityIdentifier("phone-over-title")
          Text(facts.status).phoneType(13.8).foregroundStyle(PhoneTheme.sub).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .frame(minHeight: PhoneSheetMetrics.stopHeader)
    } content: {
      VStack(alignment: .leading, spacing: 0) {
        if let wait = facts.wait { EmptyState(text: wait, busy: true) }
        PhoneCards(facts: facts.facts, form: form, open: open)
        if let note = facts.note {
          Text(note).phoneType(15, tight: 0.01).foregroundStyle(PhoneTheme.sub).fixedSize(horizontal: false, vertical: true).padding(.vertical, 4)
        }
        if facts.elevators { elevators }
        if form == .phone { PhoneCredits(all: credits).padding(.top, 5).padding(.bottom, max(8, safe.bottom)) }
      }
      .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { height = $0 + PhoneSheetMetrics.top + PhoneSheetMetrics.stopHeader }
    } footer: {
      if form != .phone {
        VStack(spacing: 0) {
          PhoneTheme.rule.frame(height: 1)
          PhoneCredits(all: credits)
        }
        .padding(.bottom, max(8, safe.bottom - 10))
      }
    }
    .task {
      try? await Task.sleep(for: .milliseconds(200))
      titled = true
    }
  }

  private var elevators: some View {
    Link(destination: Self.status) {
      HStack(spacing: 10) {
        Text("Check BART elevator status").phoneType(17, .bold, tight: 0.015)
        Image(systemName: "arrow.right").phoneType(16, .bold).accessibilityHidden(true)
      }
      .foregroundStyle(Theme.adaptive(0xffffff, dark: 0x0d182d))
      .padding(11)
      .frame(maxWidth: .infinity, minHeight: 54)
      .background(Theme.adaptive(0x005b95, dark: 0x94d0ff), in: RoundedRectangle(cornerRadius: 16))
      .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .padding(.vertical, 15)
  }
  private static let status = URL(string: "https://www.bart.gov/stations/elevators")!
}

/// All of a card's words, a train's facts, or the stops ahead.
struct PhoneWordsSheet: View {
  let words: PhoneWords
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: words.calls ? 14 : 12) {
          // In the list, as a bar cuts a long one short.
          Text(words.title).font(.title2.bold()).foregroundStyle(PhoneTheme.ink).accessibilityAddTraits(.isHeader)
          ForEach(Array(words.lines.enumerated()), id: \.offset) { i, line in
            Text(line).font(words.calls ? .body.weight(.semibold) : .body).foregroundStyle(words.calls && i == 0 ? PhoneTheme.ink : PhoneTheme.sub)
          }
          if let link = words.link { Link("More about this", destination: link).font(.body.weight(.semibold)).foregroundStyle(Theme.adaptive(0x005b95, dark: 0x91cdff)).frame(minHeight: 44) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(20)
      }
      .background(PhoneTheme.paper)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
    .presentationDetents([.medium, .large])
  }
}
