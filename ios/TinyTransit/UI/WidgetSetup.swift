import SwiftUI

/// What the setup needs to know of the map.
struct WidgetStops {
  /// Near the rider, nearest first.
  let near: [WidgetChoice]
  let badge: (String) -> CityBadge
  /// "Yellow Line · Antioch".
  let detail: (PhoneRow.Key) -> String
  /// What leaves a stop, both ways. Nil when that couldn't be worked out.
  let choices: (CityRail.Stop) async -> [WidgetChoice]?
  /// As the widget keeps it.
  let stop: (WidgetChoice) async -> WidgetStop?
  let finder: PhoneFinder
  let nearby: [CityRail.Stop]
  let here: CityPlanner.Point?
}

/// Chooses the stops that the departures widget may show.
struct WidgetSetup: View {
  let desk: WidgetDesk
  let stops: WidgetStops
  let credits: () -> Void

  private enum Screen: Equatable {
    case setup
    /// Which way from a stop that the search found.
    case ways(CityRail.Stop, Found)
    case preview(WidgetStop)
  }
  private enum Found: Equatable { case loading, failed, choices([WidgetChoice]) }
  @State private var screen = Screen.setup
  @State private var saved: [WidgetStop] = []
  @State private var hides = true
  @State private var searching = false
  @State private var problem: String?
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    Group {
      switch screen {
      case .setup: setup
      case .ways(let stop, let found): ways(stop, found)
      case .preview(let stop): WidgetPreview(desk: desk, stop: stop, remove: remove) { screen = .setup }
      }
    }
    .foregroundStyle(PhoneTheme.ink)
    .presentationDetents([.fraction(0.72), .large])
    .presentationDragIndicator(.visible)
    .presentationCornerRadius(30)
    .onChange(of: screen) { old, _ in
      // What went wrong was with the last thing that was tried.
      if old == .setup { problem = nil }
    }
    .onAppear { (saved, hides) = (desk.stops, desk.hidesWhenLocked) }
    .sheet(isPresented: $searching) {
      PhoneSearch(finder: stops.finder, nearby: stops.nearby, here: stops.here, badge: stops.badge, choose: { stop in
        searching = false
        screen = .ways(stop, .loading)
      }, plan: nil)
    }
  }

  // MARK: - The stops

  private var setup: some View {
    page {
      header("Departures widget", "For your Home Screen") { PhoneRound(symbol: "xmark", label: "Close", action: { dismiss() }) }
    } content: {
      Text("Choose a favorite. Long-press your Home Screen, add Tiny Transit, then select the stop in Edit Widget.")
        .phoneType(16).foregroundStyle(PhoneTheme.sub).padding(.vertical, 12)
      if let problem { Text(problem).phoneType(16, .semibold).padding(.bottom, 12).accessibilityIdentifier("widget-problem") }
      if !saved.isEmpty {
        label("Your favorites")
        ForEach(saved) { stop in
          row(stop.title, stop.detail ?? "", badges: (stop.lines ?? []).compactMap { stop.badges?[$0] }) { screen = .preview(stop) }
            .accessibilityIdentifier("widget-saved")
        }
      }
      let near = stops.near.filter { choice in !saved.contains { $0.isAt(choice.stop) && $0.isAbout(choice.key) } }.prefix(4)
      if !near.isEmpty, !desk.isFull {
        label("Near you")
        ForEach(near) { choice($0, $0.stop.name) }
      }
      if desk.isFull {
        Text("You have \(WidgetStore.most) favorites, the most there can be. Remove one to add another.")
          .phoneType(16).foregroundStyle(PhoneTheme.sub).padding(.vertical, 14)
      } else {
        link("Find another stop", "magnifyingglass") { searching = true }.accessibilityIdentifier("widget-find")
      }
      Toggle("Hide details when locked", isOn: Binding(get: { hides }, set: { on in
        hides = on
        desk.hidesWhenLocked = on
      }))
      .phoneType(16.5, .semibold).tint(PhoneTheme.live).frame(minHeight: 60)
      .accessibilityIdentifier("widget-hides")
      rule
      if let first = saved.first {
        link("Preview widget", "iphone") { screen = .preview(first) }.accessibilityIdentifier("widget-preview")
      }
      Text("Live Activities begin only after you start a trip.").phoneType(14.5).foregroundStyle(PhoneTheme.sub).padding(.vertical, 12)
      PhoneCredits { credits(); dismiss() }
    }
  }

  // MARK: - One stop's ways

  private func ways(_ stop: CityRail.Stop, _ found: Found) -> some View {
    page {
      header(stop.name, "Choose a line and direction") { PhoneRound(symbol: "chevron.left", label: "Back to the widget", action: { screen = .setup }) }
    } content: {
      switch found {
      case .loading: EmptyState(text: "Loading departures…", busy: true)
      case .failed:
        EmptyState(text: "Departures are unavailable right now.", action: "Try again") { screen = .ways(stop, .loading) }
      case .choices(let choices):
        ForEach(choices) { choice($0, $0.key.sign) }
        if choices.isEmpty { EmptyState(text: "Nothing leaves here right now, so there is no line to choose yet.") }
      }
    }
    .task(id: found == .loading) {
      guard found == .loading else { return }
      let choices = await stops.choices(stop)
      guard !Task.isCancelled, screen == .ways(stop, .loading) else { return }
      screen = .ways(stop, choices.map(Found.choices) ?? .failed)
    }
  }

  private func choice(_ choice: WidgetChoice, _ title: String) -> some View {
    let badge = stops.badge(choice.key.line), detail = stops.detail(choice.key)
    return row(title, title == choice.key.sign ? detail.components(separatedBy: " · ")[0] : detail,
               badges: [StopBadge(text: badge.text, color: badge.color, textColor: badge.textColor)]) { add(choice) }
      .accessibilityIdentifier("widget-choice")
  }

  private func add(_ choice: WidgetChoice) {
    problem = nil
    let era = desk.era, from = screen
    Task {
      let stop = await stops.stop(choice)
      // The rider went on to something else meanwhile.
      guard screen == from else { return }
      guard let stop, let kept = desk.add(stop, in: era) else {
        problem = desk.isFull ? nil : "That stop couldn’t be saved. Try again."
        screen = .setup
        return
      }
      saved = desk.stops
      screen = .preview(kept)
    }
  }

  private func remove(_ stop: WidgetStop) {
    desk.remove(stop)
    saved = desk.stops
    screen = .setup
  }

  // MARK: - Parts

  private func page(@ViewBuilder header: () -> some View, @ViewBuilder content: () -> some View) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        header()
        content()
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 20)
      .padding(.top, 24)
      .padding(.bottom, 12)
    }
    .background(PhoneTheme.paper)
  }

  private func header(_ title: String, _ under: String, @ViewBuilder button: () -> some View) -> some View {
    HStack(alignment: .top, spacing: 12) {
      VStack(alignment: .leading, spacing: 3) {
        Text(title).phoneType(26.4, .bold, tight: 0.035, as: .title2).fixedSize(horizontal: false, vertical: true)
          .accessibilityAddTraits(.isHeader).accessibilityIdentifier("widget-title")
        Text(under).phoneType(14.5).foregroundStyle(PhoneTheme.sub)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      button()
    }
  }

  private var rule: some View { PhoneTheme.rule.frame(height: 1).accessibilityHidden(true) }

  private func label(_ text: String) -> some View {
    Text(text).phoneType(14.5, .semibold).foregroundStyle(PhoneTheme.stop).padding(.top, 10).accessibilityAddTraits(.isHeader)
  }

  private func row(_ title: String, _ detail: String, badges: [StopBadge], open: @escaping () -> Void) -> some View {
    VStack(spacing: 0) {
      Button(action: open) {
        HStack(spacing: 12) {
          if let badge = badges.first { FaceBadge(badge: badge).accessibilityHidden(true) }
          VStack(alignment: .leading, spacing: 2) {
            Text(title).phoneType(16.5, .semibold, tight: 0.015)
            Text(detail).phoneType(14.5).foregroundStyle(PhoneTheme.sub)
          }
          .multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, alignment: .leading)
          chevron
        }
        .padding(.vertical, 8).frame(minHeight: 66).contentShape(.rect)
      }
      .buttonStyle(PressScale())
      .accessibilityElement(children: .combine)
      rule
    }
  }

  private func link(_ title: String, _ symbol: String, open: @escaping () -> Void) -> some View {
    VStack(spacing: 0) {
      Button(action: open) {
        HStack(spacing: 12) {
          Image(systemName: symbol).font(.system(size: 18, weight: .semibold)).foregroundStyle(PhoneTheme.locate).frame(width: 36).accessibilityHidden(true)
          Text(title).phoneType(16.5, .semibold, tight: 0.015).frame(maxWidth: .infinity, alignment: .leading)
          chevron
        }
        .frame(minHeight: 60).contentShape(.rect)
      }
      .buttonStyle(PressScale())
      rule
    }
  }

  private var chevron: some View {
    Image(systemName: "chevron.right").font(.system(size: 14, weight: .bold)).foregroundStyle(PhoneTheme.chevron).accessibilityHidden(true)
  }
}

/// The widget as it would be now, in both sizes, locked or not.
private struct WidgetPreview: View {
  let desk: WidgetDesk
  let stop: WidgetStop
  let remove: (WidgetStop) -> Void
  let close: () -> Void

  @State private var answer: WidgetFeed.Answer?
  @State private var small = false
  @State private var locked = false
  @State private var tries = 0

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        Text("Departures").phoneType(28, .bold, tight: 0.035, as: .title).accessibilityAddTraits(.isHeader)
        TimelineView(.everyMinute) { tick in
          face(max(tick.date, .now))
        }
        .frame(maxWidth: .infinity)
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible())], spacing: 10) {
          button("Change size") { small.toggle() }
          button("Refresh") { tries += 1 }
          button(locked ? "Unlock" : "Lock") { locked.toggle() }
          button("Close", action: close)
        }
        button("Remove this favorite") { remove(stop) }
      }
      .padding(20)
      .padding(.top, 20)
    }
    .foregroundStyle(.white)
    .background(LinearGradient(colors: [Color(red: 0.19, green: 0.41, blue: 0.48), Color(red: 0.08, green: 0.28, blue: 0.38), DeparturesFace.paper],
                               startPoint: .topLeading, endPoint: .bottomTrailing).ignoresSafeArea())
    .task(id: tries) {
      if answer != nil {
        answer = nil
        // Long enough to see that something was done, as the last answer stands for half a minute.
        try? await Task.sleep(for: .milliseconds(400))
      }
      answer = await desk.answer(for: stop)
    }
  }

  /// About the size that iOS gives them.
  private func face(_ now: Date) -> some View {
    Group {
      if let answer {
        DeparturesFace(content: content(answer, now), small: small, hidden: locked && desk.hidesWhenLocked)
      } else {
        ProgressView().tint(.white).frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .padding(16)
    .frame(width: small ? 164 : nil, height: 164)
    .frame(maxWidth: small ? nil : 350)
    .background(DeparturesFace.paper, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    .overlay { RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(.white.opacity(0.26)) }
    .accessibilityIdentifier("widget-face")
  }

  private func content(_ answer: WidgetFeed.Answer, _ now: Date) -> DeparturesContent {
    switch answer {
    case .noStop: .noStop
    case .locked: .locked
    case .unreachable: .unreachable(stop)
    case .board(let board, let reached): .moment(board.stop, board.moment(at: now, reached: reached))
    }
  }

  private func button(_ title: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title).phoneType(16, .semibold).frame(maxWidth: .infinity, minHeight: 48)
        .background(Color(red: 0.12, green: 0.19, blue: 0.28), in: RoundedRectangle(cornerRadius: 14)).contentShape(.rect)
    }
    .buttonStyle(PressScale())
  }
}
