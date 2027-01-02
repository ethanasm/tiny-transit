import SwiftUI

/// What the phone's sheet shows over the whole city.
struct PhoneHomeContent {
  enum List {
    case stops([PhoneStop])
    case wait(String)
    /// With a button to share the rider's location.
    case ask(String)
    case note(String)
  }
  let list: List
  /// Nil until there is something to be about.
  let status: PhoneFresh.Status?
  let service: ServiceSummary
  /// The way back to a trip under way.
  struct Trip {
    let title, sub: String
    let open: () -> Void
  }
  var trip: Trip? = nil
  /// The saved commute that matters now.
  var commute: PhoneCommutes.Line?
  /// Where the rider has moved the map to, when the list is about that.
  var place: String? = nil
  /// Every station, while there is no place to list.
  var stations: [CityRail.Station] = []
  var openStation: (CityRail.Station) -> Void = { _ in }
}

/// What the sheets about one stop show.
struct PhoneStopContent {
  enum State: Equatable { case loading, failed, ready }
  let name: String
  let rows: [PhoneRow]
  let state: State
  let status: PhoneFresh.Status
  let service: ServiceSummary
  let way: (PhoneRow.Key) -> PhoneWay?
  /// What a line runs on.
  let mode: (String) -> String?
  /// The cards under each row, and under all of them.
  let facts: ([PhoneRow]) -> [PhoneRow.Key?: [PhoneFact]]
  /// A BART row's train.
  let train: (PhoneRow) -> PhoneTrain?
  let platform: (PhoneRow) -> String?
  /// What a line without a prediction says, when its agency's feed works.
  let unpredicted: (PhoneRow) -> PhoneFact?
  /// Turns hidden services back on, when that could be why nothing is listed.
  let showHidden: (() -> Void)?
  /// Opens the card of a vehicle that the map has: its line in its color, and its stops with their times.
  let vehicle: (String) -> (() -> Void)?
}

/// Home, a stop both ways and one way from it. Those the rider came through stay as they were under the top one.
struct PhoneSheets: View {
  let flow: PhoneFlow
  /// Another screen's sheet is over all of these.
  var covered = false
  let layout: PhoneLayout
  let safe: EdgeInsets
  let home: PhoneHomeContent
  let stop: PhoneStopContent?
  /// On top of either.
  let over: PhoneOver?
  /// Listed beside an open stop on an iPad.
  let others: [PhoneStop]
  let badge: (PhoneRow) -> CityBadge
  @Binding var expanded: Bool
  /// The height of the sheet on top.
  let settled: (Double) -> Void
  let locate: () -> Void
  let openCommute, startCommute: (PhoneCommutes.Line) -> Void
  /// With what was pressed.
  let openStop: (PhoneStop, String) -> Void
  /// A row at home.
  let openHomeRow: (PhoneStop, PhoneRow) -> Void
  /// A row of the open stop.
  let openRow: (PhoneRow) -> Void
  let back: () -> Void
  let notices: () -> Void
  /// A Muni line's.
  let spacing: (PhoneRow.Key) -> Void
  let credits: () -> Void

  @State private var bothHeight = 0.0
  @State private var detailHeight = 0.0
  @State private var overHeight = 0.0
  @State private var words: PhoneWords?
  @Environment(\.phoneLow) private var low
  @AccessibilityFocusState private var focus: String?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var typeSize

  private var form: PhoneLayout.Form { layout.form }
  /// Two columns, while the words leave room for them.
  private var columns: Bool { form == .tall && !typeSize.isAccessibilitySize }
  private var inDetail: Bool {
    if case .detail = flow.screen { return true }
    return false
  }
  @ScaledMetric(relativeTo: .body) private var commuteHeight = 78.0
  /// A saved commute doesn't take its room from the stops, of which an iPad shows more.
  private var homeLeast: Double { home.commute == nil || form != .phone ? layout.home : min(layout.tallest, layout.home + commuteHeight) }
  private var homeHeight: Double { expanded ? layout.tallest : homeLeast }
  private var height: Double {
    if over != nil { return layout.stop(content: overHeight) }
    return switch flow.screen {
    case .home: homeHeight
    case .both: layout.stop(content: bothHeight)
    case .detail: layout.stop(content: detailHeight)
    }
  }

  var body: some View {
    ZStack(alignment: .bottom) {
      homeSheet.modifier(OnTop(shown: flow.isHome && over == nil))
      if let stop {
        if !inDetail || flow.before == .both { both(stop).modifier(OnTop(shown: !inDetail && over == nil)) }
        if case .detail(let key) = flow.screen { detail(stop, key).modifier(OnTop(shown: over == nil)).transition(arrival) }
      }
      if let over {
        PhoneFactsSheet(over: over, covered: covered, layout: layout, safe: safe, height: $overHeight, open: { words = $0 }, credits: credits).transition(arrival)
      }
    }
    .frame(width: form == .side ? layout.page : layout.screen.width, height: layout.screen.height, alignment: .bottom)
    .foregroundStyle(PhoneTheme.ink)
    .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: flow.screen)
    .animation(reduceMotion ? nil : .spring(response: 0.34, dampingFraction: 0.9), value: expanded)
    .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: over == nil)
    .sheet(item: $words) { PhoneWordsSheet(words: $0) }
    .onChange(of: height, initial: true) { _, height in settled(height) }
    .onChange(of: flow.screen) { _, _ in
      // Back where the rider was, or to the title of something new. A moment later, when it is on screen.
      let target = flow.returned.flatMap { $0.hasPrefix("map") ? nil : $0 } ?? "title"
      Task {
        try? await Task.sleep(for: .milliseconds(200))
        focus = target
      }
    }
    .onChange(of: over?.facts.title) { old, title in
      guard title == nil, let old else { return }
      let target = old == PhoneFacts.spacing ? "spacing" : "notices"
      Task {
        try? await Task.sleep(for: .milliseconds(200))
        focus = target
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("phone-sheet")
    .accessibilityAction(.escape) { if let over { over.back() } else if !flow.isHome { back() } }
  }

  private var arrival: AnyTransition { reduceMotion ? .identity : .opacity }

  /// Focus only goes to the sheet on top, though the ones under it have the same title.
  private func target(_ id: String, _ shown: Bool) -> String { shown ? id : "under " + id }

  // MARK: - Home

  private var homeSheet: some View {
    PhoneSheet(form: form, onTop: flow.isHome && over == nil && !covered, top: safe.top, height: homeHeight, range: homeLeast...layout.tallest,
               dragged: { up in expanded = up }, lowers: true) {
      if !isLow, let line = home.commute { PhoneCommuteRow(line: line, open: { openCommute(line) }, start: line.going == nil ? nil : { startCommute(line) }) }
      SideBySide(spacing: 8, stackedSpacing: 2) {
        homeTitle
          .accessibilityFocused($focus, equals: target("title", flow.isHome))
          .accessibilityIdentifier("phone-nearby")
          .frame(maxWidth: .infinity, alignment: .leading)
        if let status = home.status { PhoneStatus(status: status) }
      }
      .padding(.top, form == .tall ? 10 : 2)
    } content: {
      homeList
    } footer: {
      VStack(spacing: 0) {
        PhoneTheme.rule.frame(height: 1)
        if columns {
          HStack(spacing: 16) {
            homeNotice.fixedSize()
            Spacer(minLength: 0)
            PhoneCredits(all: credits).fixedSize()
          }
        } else {
          homeNotice
          PhoneCredits(all: credits)
        }
      }
      // On the phone as high as the rule over the third stop, so that there aren't two.
      .padding(.bottom, max(8, form == .phone ? safe.bottom : safe.bottom - 10))
    }
  }

  private var isLow: Bool { low?.on.wrappedValue == true }

  private var homeNotice: some View {
    PhoneNotice(summary: home.service, card: false, open: notices).accessibilityFocused($focus, equals: target("notices", flow.isHome))
  }

  @ViewBuilder private var homeTitle: some View {
    let words = Text(home.place.map { "Near \($0)" } ?? "Nearby stops").phoneType(form == .phone ? 28.3 : form == .tall ? 30.9 : 25.6, .bold, tight: 0.035, as: .title)
      .multilineTextAlignment(.leading).lineLimit(isLow ? 1 : nil).frame(minHeight: 44)
    if form == .side {
      words.accessibilityAddTraits(.isHeader)
    } else {
      Button { if isLow { low?.on.wrappedValue = false } else { expanded.toggle() } } label: { words.contentShape(.rect) }
        .buttonStyle(.plain)
        .accessibilityAddTraits(.isHeader)
        .accessibilityValue(isLow ? "Hidden" : expanded ? "Expanded" : "Collapsed")
        .accessibilityHint(isLow ? "Shows the list" : expanded ? "Makes the list smaller" : "Makes the list taller")
    }
  }

  /// Nearest first, across and then down.
  private func pairs(_ stops: [PhoneStop]) -> [[PhoneStop]] {
    let across = columns ? 2 : 1
    return stride(from: 0, to: stops.count, by: across).map { Array(stops[$0..<min(stops.count, $0 + across)]) }
  }

  @ViewBuilder private var homeList: some View {
    if let trip = home.trip {
      PhoneChoice(symbol: "point.topleft.down.to.point.bottomright.curvepath", title: trip.title, sub: trip.sub, id: "phone-return", action: trip.open).padding(.bottom, 6)
    }
    switch home.list {
    case .stops(let stops):
      VStack(alignment: .leading, spacing: 0) {
        ForEach(pairs(stops), id: \.first?.id) { row in
          HStack(alignment: .top, spacing: 44) {
            ForEach(row) { stop in
              VStack(spacing: 0) {
                if row.first?.id != stops.first?.id { PhoneTheme.rule.frame(height: 1).padding(.top, form == .phone ? 7 : 10).padding(.bottom, form == .phone ? 1 : 6) }
                group(stop)
              }
            }
            if columns, row.count == 1 { Color.clear.frame(maxWidth: .infinity, maxHeight: 1) }
          }
        }
      }
      .padding(.bottom, 8)
    case .wait(let text): EmptyState(text: text, busy: true)
    case .ask(let text):
      EmptyState(text: text, action: "Use my location", perform: locate)
      stationList
    case .note(let text):
      EmptyState(text: text)
      stationList
    }
  }

  @ViewBuilder private var stationList: some View {
    if !home.stations.isEmpty {
      Text("Stations").phoneType(18.9, .bold, tight: 0.03).padding(.top, 14).padding(.bottom, 4).accessibilityAddTraits(.isHeader)
      LazyVStack(alignment: .leading, spacing: 0) {
        ForEach(home.stations) { station in
          PhoneTheme.rule.frame(height: 1)
          Button { home.openStation(station) } label: {
            HStack(spacing: 8) {
              Text(station.id).phoneType(16.3, .semibold, tight: 0.014).multilineTextAlignment(.leading)
              Spacer(minLength: 0)
              Image(systemName: "chevron.right").font(.system(size: 11, weight: .bold)).foregroundStyle(PhoneTheme.chevron)
            }
            .frame(maxWidth: .infinity, minHeight: 49)
            .contentShape(.rect)
          }
          .buttonStyle(PressScale())
          .accessibilityLabel(station.id)
          .accessibilityValue(station.lines.joined(separator: ", "))
          .accessibilityIdentifier("home-station")
        }
      }
    }
  }

  private func group(_ stop: PhoneStop) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Button { openStop(stop, PhoneOrigin.stop(stop)) } label: { heading(stop) }
        .buttonStyle(PressScale())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(stop.stop.name + stop.spokenWalk)
        .accessibilityHint("Shows both directions")
        .accessibilityAddTraits([.isButton, .isHeader])
        .accessibilityFocused($focus, equals: PhoneOrigin.stop(stop))
        .accessibilityIdentifier("phone-stop")
      ForEach(stop.rows) { row in
        Button { openHomeRow(stop, row) } label: { PhoneHomeRow(row: row, note: row.note(stop.leave(row)), badge: badge(row), form: form) }
          .buttonStyle(PressScale())
          .accessibilityElement(children: .ignore)
          .accessibilityLabel("\(row.key.line) to \(row.key.sign), \(row.spokenTimes(stop.leave(row)))")
          .accessibilityAddTraits(.isButton)
          .accessibilityFocused($focus, equals: PhoneOrigin.row(stop, row))
          .accessibilityIdentifier("phone-row")
      }
    }
  }

  private func heading(_ stop: PhoneStop) -> some View {
    SideBySide(spacing: 6, stackedSpacing: 2) {
      HStack(spacing: 6) {
        Text(stop.stop.name).phoneType(16.3, .semibold, tight: 0.014).multilineTextAlignment(.leading)
        Image(systemName: "chevron.right").font(.system(size: 11, weight: .bold)).foregroundStyle(PhoneTheme.chevron)
      }
      .foregroundStyle(PhoneTheme.stop)
      .frame(maxWidth: .infinity, alignment: .leading)
      if let walk = stop.walk { PhoneWalk(minutes: walk) }
    }
    .padding(.vertical, typeSize.isAccessibilitySize ? 8 : 0)
    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
    .contentShape(.rect)
  }

  private func spoken(_ row: PhoneRow, _ way: PhoneWay?) -> String {
    ["\(row.key.line) to \(row.key.sign)", way?.title, row.spokenTimes].compactMap { $0 }.joined(separator: ", ")
  }

  // MARK: - A stop

  private func both(_ stop: PhoneStopContent) -> some View {
    // Back to another stop, or closed to the home.
    let other = flow.before == .otherStop
    let back = other ? PhoneRound(symbol: "chevron.left", label: "Back to the last stop", action: back) : nil
    let facts = stop.facts(stop.rows)
    return stopSheet(stop, shown: !inDetail && over == nil, height: $bothHeight) {
      title(stop, shown: !inDetail, leading: back) { if !other { PhoneRound(symbol: "xmark", label: "Close stop", action: self.back) } }
    } rows: {
      if stop.rows.isEmpty { empty(stop) }
      ForEach(stop.rows) { row in
        if row.id != stop.rows.first?.id { PhoneTheme.rule.frame(height: 1) }
        Button { openRow(row) } label: { PhoneStopRow(row: row, badge: badge(row), way: stop.way(row.key), platform: stop.platform(row), form: form) }
          .buttonStyle(PressScale())
          .accessibilityElement(children: .ignore)
          .accessibilityLabel(spoken(row, stop.way(row.key)) + (stop.platform(row).map { ", platform \($0)" } ?? ""))
          .accessibilityAddTraits(.isButton)
          .accessibilityFocused($focus, equals: PhoneOrigin.way(row.key))
          .accessibilityIdentifier("phone-way")
        cards(facts[row.key])
      }
      cards(facts[nil])
    }
  }

  private func cards(_ facts: [PhoneFact]?) -> some View { PhoneCards(facts: facts ?? [], form: form) { words = $0 } }

  private func detail(_ stop: PhoneStopContent, _ key: PhoneRow.Key) -> some View {
    // A line that has stopped running keeps its place, with nothing to say.
    let row = stop.rows.first { $0.key == key } ?? PhoneRow(gone: key, mode: stop.mode(key.line))
    let label = switch flow.before {
    case .both: "Back to both directions"
    case .home: "Back to nearby stops"
    case .otherStop: "Back to the last stop"
    }
    let train = stop.train(row), unpredicted = stop.unpredicted(row)
    return stopSheet(stop, shown: over == nil, height: $detailHeight) {
      title(stop, shown: true, leading: PhoneRound(symbol: "chevron.left", label: label, action: back)) { EmptyView() }
    } rows: {
      OpensVehicle(open: row.times.first.flatMap { stop.vehicle($0.id) }, id: "phone-next") {
        PhoneNext(row: row, badge: badge(row), way: stop.way(key), under: train?.under, silent: unpredicted != nil, form: form)
      }
      cards(unpredicted.map { [$0] })
      if let train { PhoneTrainStats(train: train, color: Color(hex: badge(row).color), form: form) { words = $0 } }
      cards(stop.facts([row])[key])
      ForEach(row.listed.dropFirst()) { time in
        PhoneTheme.rule.frame(height: 1)
        OpensVehicle(open: stop.vehicle(time.arrival.id), id: "phone-later") { PhoneLater(time: time) }
      }
      if let train {
        if let next = train.next, let calls = train.calls { PhoneMore(symbol: "tram", text: next, form: form) { words = calls } }
      } else if TransitFeed(line: key.line) == .muni {
        PhoneMore(symbol: "dot.radiowaves.left.and.right", text: PhoneFacts.spacing, form: form) { spacing(key) }
          .accessibilityFocused($focus, equals: "spacing")
          .accessibilityIdentifier("phone-spacing")
      }
    }
  }

  /// A stop's departures, with the other stops under them or beside them where there is room.
  private func stopSheet(_ stop: PhoneStopContent, shown: Bool, height: Binding<Double>, @ViewBuilder header: () -> some View,
                         @ViewBuilder rows: () -> some View) -> some View {
    let (header, rows) = (header(), rows()), columns = columns
    let notice = PhoneNotice(summary: stop.service, card: true, open: notices).accessibilityFocused($focus, equals: target("notices", shown))
    return PhoneSheet(form: form, onTop: shown && !covered, top: safe.top, height: layout.stop(content: height.wrappedValue), range: nil, dragged: { _ in }, lowers: true) {
      // Pulled down, the heading is all that there is.
      if !columns || isLow { header }
    } content: {
      if columns {
        HStack(alignment: .top, spacing: 0) {
          VStack(alignment: .leading, spacing: 0) {
            if !isLow { header.padding(.top, 6) }
            rows
            notice.padding(.vertical, 14)
          }
          .padding(.trailing, 43)
          .frame(maxWidth: .infinity)
          PhoneTheme.rule.frame(width: 1)
          VStack(spacing: 0) {
            alternatives
            Color.clear.frame(maxWidth: .infinity, maxHeight: 1)
          }
          .padding(.leading, 24)
        }
      } else {
        VStack(alignment: .leading, spacing: 0) {
          rows
          notice.padding(.top, 14)
          if form == .phone {
            PhoneCredits(all: credits).padding(.top, 5).padding(.bottom, max(8, safe.bottom))
          } else if !others.isEmpty {
            PhoneTheme.rule.frame(height: 1).padding(.top, 24).padding(.bottom, 12)
            alternatives
          }
        }
        .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { height.wrappedValue = $0 + PhoneSheetMetrics.top + PhoneSheetMetrics.stopHeader }
      }
    } footer: {
      if form != .phone {
        VStack(spacing: 0) {
          PhoneTheme.rule.frame(height: 1)
          if columns { PhoneCredits(all: credits).fixedSize().frame(maxWidth: .infinity, alignment: .trailing) } else { PhoneCredits(all: credits) }
        }
        .padding(.bottom, max(8, safe.bottom - 10))
      }
    }
  }

  @ViewBuilder private var alternatives: some View {
    if !others.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        Text("Other nearby stops").phoneType(18.9, .bold, tight: 0.03).padding(.vertical, 10).accessibilityAddTraits(.isHeader)
        ForEach(others) { stop in
          Button { openStop(stop, PhoneOrigin.other(stop)) } label: {
            HStack(spacing: 10) {
              if let row = stop.rows.first { PhoneBadge(badge: badge(row), text: 17, width: 34, height: 30) }
              SideBySide(spacing: 8, stackedSpacing: 2) {
                Text(stop.stop.name).phoneType(form == .side ? 14.7 : 16, .semibold, tight: 0.02).multilineTextAlignment(.leading)
                  .frame(maxWidth: .infinity, alignment: .leading)
                if let walk = stop.walk { PhoneWalk(minutes: walk) }
              }
              Image(systemName: "chevron.right").font(.system(size: 12, weight: .bold)).foregroundStyle(PhoneTheme.chevron)
            }
            .frame(maxWidth: .infinity, minHeight: form == .tall ? 66 : 60)
            .contentShape(.rect)
          }
          .buttonStyle(PressScale())
          .accessibilityElement(children: .ignore)
          .accessibilityLabel(stop.stop.name + stop.spokenWalk)
          .accessibilityAddTraits(.isButton)
          .accessibilityFocused($focus, equals: PhoneOrigin.other(stop))
          .accessibilityIdentifier("phone-other")
        }
      }
    }
  }

  private func title(_ stop: PhoneStopContent, shown: Bool, leading: PhoneRound? = nil, @ViewBuilder trailing: () -> some View) -> some View {
    HStack(spacing: 11) {
      if let leading { leading }
      VStack(alignment: .leading, spacing: 5) {
        Text(stop.name).phoneType(form == .phone ? 26.4 : form == .tall ? 25.3 : 23.7, .bold, tight: 0.035, as: .title2).fixedSize(horizontal: false, vertical: true)
          .accessibilityAddTraits(.isHeader)
          .accessibilityFocused($focus, equals: target("title", shown))
          .accessibilityIdentifier("phone-title")
        PhoneStatus(status: stop.status)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      trailing()
    }
    .frame(minHeight: PhoneSheetMetrics.stopHeader)
  }

  @ViewBuilder private func empty(_ stop: PhoneStopContent) -> some View {
    switch stop.state {
    case .loading: EmptyState(text: "Loading departures…", busy: true)
    case .failed: EmptyState(text: "Departures are unavailable right now.")
    case .ready:
      EmptyState(text: "Nothing leaves here right now.", action: stop.showHidden == nil ? nil : "Show hidden services") { stop.showHidden?() }
    }
  }
}

/// What was pressed, so that focus goes back to it.
enum PhoneOrigin {
  static func stop(_ stop: PhoneStop) -> String { "stop \(stop.id)" }
  static func other(_ stop: PhoneStop) -> String { "other \(stop.id)" }
  static func row(_ stop: PhoneStop, _ row: PhoneRow) -> String { "row \(stop.id) \(way(row.key))" }
  static func way(_ key: PhoneRow.Key) -> String { "way \(key.line) \(key.direction) \(key.sign)" }
}

/// A sheet under the one on top keeps its place, out of sight.
struct OnTop: ViewModifier {
  let shown: Bool

  func body(content: Content) -> some View {
    content.opacity(shown ? 1 : 0).allowsHitTesting(shown).accessibilityHidden(!shown)
  }
}

enum PhoneSheetMetrics {
  /// The grabber.
  static let top = 20.0
  static let stopHeader = 80.0
}

/// What a sheet pins above or below its list. Under another sheet only its room is left, as hiding the sheet leaves these to VoiceOver.
private struct Pinned<Content: View>: View {
  let onTop: Bool
  @ViewBuilder let content: () -> Content
  @State private var height = 0.0

  var body: some View {
    if onTop {
      content().onGeometryChange(for: Double.self) { $0.size.height } action: { height = $0 }
    } else {
      Color.clear.frame(height: height)
    }
  }
}

/// Whether the sheet over the map is pulled down to its heading, so that the map has the rest of the screen.
struct PhoneLow {
  let on: Binding<Bool>
  /// How much of the screen that leaves to it.
  let strip: Binding<Double>
  /// Under its heading, clear of the screen's edge.
  let under: Double
}

private struct PhoneLowKey: EnvironmentKey {
  static var defaultValue: PhoneLow? { nil }
}

extension EnvironmentValues {
  var phoneLow: PhoneLow? {
    get { self[PhoneLowKey.self] }
    set { self[PhoneLowKey.self] = newValue }
  }
}

/// Paper on the bottom edge, or beside the map. Its header and what is under its list stay in view, but for the largest text, when all of it scrolls.
struct PhoneSheet<Header: View, Content: View, Footer: View>: View {
  let form: PhoneLayout.Form
  let onTop: Bool
  /// The window's safe area over a page.
  let top: Double
  let height: Double
  /// The heights that it can be dragged between. One without them can only be dragged away.
  let range: ClosedRange<Double>?
  /// Up or down, far enough to mean it.
  let dragged: (Bool) -> Void
  /// Pulled down it makes way for the map, and only its heading stays. Another one is closed by that.
  var lowers = false
  /// The list can be pulled down too. Not over what the rider is filling in, which closing would lose.
  var pulls = true
  /// What is in it. Something else starts at its top.
  var scrolled: PhonePlanning.Page? = nil
  /// Shows when there is more under the edge.
  var hints = false
  @ViewBuilder let header: () -> Header
  @ViewBuilder let content: () -> Content
  @ViewBuilder let footer: () -> Footer

  @GestureState private var pull = 0.0
  @State private var more = false
  @State private var heading = 0.0
  /// A finger is on the list, rather than the list running on after it.
  @State private var held = false
  /// The list is pulled down past its top.
  @State private var pulled = false
  @State private var caught = false
  @Environment(\.phoneLow) private var low
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @Environment(\.accessibilitySwitchControlEnabled) private var switchControl

  private var pinned: Bool { !typeSize.isAccessibilitySize }
  /// With the largest text the heading is in the list, whose top shows.
  private var strip: Double { PhoneSheetMetrics.top + (pinned ? (heading > 0 ? heading : 64) : 96) + max(8, low?.under ?? 0) }
  private var isLow: Bool { lowers && form != .side && low?.on.wrappedValue == true }
  private var snap: Snap { isLow ? .peek : range.map { height > $0.lowerBound + 1 } == true ? .full : .half }
  private var snaps: SheetSnaps {
    let half = range?.lowerBound ?? height
    return SheetSnaps(peek: lowers ? min(strip, half) : half - 90, half: half, full: range?.upperBound ?? height)
  }
  /// As the finger has it.
  private var shown: Double {
    min(snaps.full + 12, max(snaps.peek - (lowers ? 24 : 0), (isLow ? snaps.peek : height) - pull))
  }
  /// What is under the heading comes in as the sheet goes up.
  private var inside: Double { lowers && form != .side ? min(1, max(0, (shown - snaps.peek) / 60)) : 1 }

  private func go(to next: Snap) {
    let now = snap
    guard next != now else { return }
    switch next {
    case .peek:
      if lowers { low?.on.wrappedValue = true }
      if !lowers || now == .full { dragged(false) }
    case .half: if now == .full { dragged(false) } else { low?.on.wrappedValue = false }
    case .full:
      if now == .peek { low?.on.wrappedValue = false }
      dragged(true)
    }
  }

  var body: some View {
    let side = form == .side, radius = side ? 0.0 : 30, edge = form == .phone ? 20.0 : side ? 21 : 28
    let shape = UnevenRoundedRectangle(topLeadingRadius: radius, topTrailingRadius: radius, style: .continuous)
    return VStack(spacing: 0) {
      VStack(spacing: 0) {
        if side {
          Color.clear.frame(height: max(top, 20))
        } else {
          handle
        }
        if pinned { Pinned(onTop: onTop, content: header).onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { heading = $0 }.padding(.horizontal, edge)
          .contentShape(.rect)
          // Not on the handle too, whose own press this would undo.
          .onTapGesture { if isLow { go(to: .half) } } }
      }
      .contentShape(.rect)
      .gesture(drag, isEnabled: !side)
      list(edge: edge)
        .opacity(pinned ? inside : 1)
        .accessibilityHidden(isLow && pinned)
      if pinned { Pinned(onTop: onTop && !isLow, content: footer).padding(.horizontal, edge).opacity(inside) }
    }
    .frame(height: side ? height : shown, alignment: .top)
    .animation(reduceMotion ? nil : .spring(response: 0.34, dampingFraction: 0.9), value: isLow)
    .onChange(of: onTop && lowers ? strip : 0, initial: true) { _, strip in if strip > 0 { low?.strip.wrappedValue = strip } }
    .background(PhoneTheme.paper)
    .clipShape(shape)
    .background { shape.fill(PhoneTheme.paper).shadow(color: Color(red: 22 / 255, green: 44 / 255, blue: 66 / 255).opacity(0.18), radius: 11, x: side ? 2 : 0, y: side ? 0 : -3) }
  }

  private func list(edge: Double) -> some View {
    let side = form == .side
    // A drag on the list first makes the sheet as tall as it goes, and then the list scrolls. VoiceOver and Switch Control scroll it at any height.
    let grows = !side && snaps.grows(at: snap) && !voiceOver && !switchControl
    return ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if !pinned { header() }
        content()
        if !pinned { footer() }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, edge)
    }
    // A low one with the largest text shows its top.
    .id("\(scrolled.map { "\($0)" } ?? "") \(isLow && !pinned)")
    .scrollIndicators(.hidden)
    .scrollDisabled(grows)
    .scrollDismissesKeyboard(.immediately)
    .scrollBounceBehavior(side || !pulls ? .basedOnSize : .always)
    .onScrollPhaseChange { was, phase in
      // A finger that catches the list as it bounces at its top isn't pulling it down.
      if was == .idle || was == .decelerating { caught = was == .decelerating && phase != .idle && pulled }
      held = phase == .interacting && !caught
    }
    // Pulled down from its top, the list hands the drag on to the sheet.
    .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top < -24 } action: { pulled = $1 }
    // Either can be told first.
    .onChange(of: held && pulled) { _, now in
      if now, pulls, !side, !isLow { go(to: snap.previous(in: snaps)) }
    }
    // With the largest text a low sheet has a new list, which starts afresh.
    .onChange(of: isLow) { _, _ in (held, pulled, caught) = (false, false, false) }
    .highPriorityGesture(drag, including: grows ? .all : .subviews)
    .onScrollGeometryChange(for: Bool.self) { $0.contentSize.height - $0.contentOffset.y - $0.containerSize.height > 8 } action: { more = $1 }
    .overlay(alignment: .bottom) {
      if hints, more {
        Image(systemName: "chevron.down").font(.system(size: 13, weight: .bold)).foregroundStyle(PhoneTheme.sub)
          .frame(maxWidth: .infinity).frame(height: 24, alignment: .bottom).padding(.bottom, pinned ? 2 : 24)
          .background(LinearGradient(colors: [PhoneTheme.paper.opacity(0), PhoneTheme.paper], startPoint: .top, endPoint: .bottom))
          .allowsHitTesting(false)
          .accessibilityHidden(true)
      }
    }
  }

  /// A button as well as a handle: a press goes to the next height, and from the tallest to the lowest.
  @ViewBuilder private var handle: some View {
    let bar = Capsule().fill(PhoneTheme.grabber).frame(width: 38, height: 5).padding(.top, 9).frame(height: PhoneSheetMetrics.top, alignment: .top)
      .frame(maxWidth: .infinity)
    if lowers, low != nil, onTop {
      let tallest = snaps.height(snap) >= snaps.full - 1
      Button { go(to: tallest ? .peek : snap.next(in: snaps)) } label: { bar.contentShape(Rectangle().inset(by: -8)) }
        .buttonStyle(.plain)
        .accessibilityLabel(tallest ? "Make the panel smaller" : "Make the panel taller")
        .accessibilityAdjustableAction { go(to: $0 == .increment ? snap.next(in: snaps) : snap.previous(in: snaps)) }
        .accessibilityIdentifier("sheet-grabber")
    } else {
      bar.accessibilityHidden(true)
    }
  }

  private var drag: some Gesture {
    DragGesture(minimumDistance: 8, coordinateSpace: .global)
      .updating($pull) { g, pull, _ in
        guard pull != 0 || abs(g.translation.height) > abs(g.translation.width) else { return }
        pull = g.translation.height
      }
      .onEnded { g in
        let (x, y) = (g.translation.width, g.translation.height)
        if abs(y) > abs(x) { go(to: settle(snap, pulled: y, velocity: -g.velocity.height / 1000, snaps)) }
      }
  }
}

struct PhoneRound: View {
  let symbol, label: String
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Image(systemName: symbol).font(.system(size: 17, weight: .semibold)).foregroundStyle(PhoneTheme.ink)
        .frame(width: 44, height: 44).background(PhoneTheme.round, in: Circle()).contentShape(.circle)
    }
    .buttonStyle(PressScale())
    .accessibilityLabel(label)
    .accessibilityIdentifier("phone-back")
  }
}

// MARK: - Rows

private struct PhoneWalk: View {
  let minutes: Int

  var body: some View {
    HStack(spacing: 4) {
      Image(systemName: "figure.walk").phoneType(14)
      Text(walkTime(minutes)).phoneType(14)
    }
    .foregroundStyle(PhoneTheme.sub)
  }
}

private struct PhoneHomeRow: View {
  let row: PhoneRow
  let note: String
  let badge: CityBadge
  let form: PhoneLayout.Form

  @Environment(\.dynamicTypeSize) private var typeSize
  private var large: Bool { form != .phone }

  var body: some View {
    HStack(spacing: 10) {
      PhoneBadge(badge: badge, text: large ? 19.7 : 18.7, width: large ? 39.2 : 36.8, height: large ? 34.4 : 32)
      SideBySide(spacing: 8, stackedSpacing: 2) {
        VStack(alignment: .leading, spacing: 1) {
          Text(row.key.sign).phoneType(17.4, .bold, tight: 0.025)
          if !note.isEmpty { Text(note).phoneType(14).foregroundStyle(PhoneTheme.sub) }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        if let first = row.first { PhoneTime(time: first, size: large ? 29.6 : 25.8, clock: large ? 19.7 : 18, unit: 15) }
      }
    }
    .padding(.vertical, typeSize.isAccessibilitySize ? 8 : 0)
    .frame(maxWidth: .infinity, minHeight: form == .phone ? 50 : form == .tall ? 60 : 54)
    .contentShape(.rect)
  }
}

private struct PhoneStopRow: View {
  let row: PhoneRow
  let badge: CityBadge
  let way: PhoneWay?
  /// In place of the way, as a station's signs have it.
  let platform: String?
  let form: PhoneLayout.Form

  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      PhoneBadge(badge: badge, text: 24, width: 43.6, height: 38.4)
      VStack(alignment: .leading, spacing: 2) {
        SideBySide(spacing: 8, stackedSpacing: 2) {
          Text(row.key.sign).phoneType(form == .side ? 17.9 : 20.6, .bold, tight: 0.03).multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, minHeight: 38, alignment: .leading)
          if let first = row.first { PhoneTime(time: first, size: form == .side ? 31.2 : 34.9, clock: form == .side ? 18.4 : 21.4, unit: 15) }
        }
        follow
      }
      Image(systemName: "chevron.right").font(.system(size: 13, weight: .bold)).foregroundStyle(PhoneTheme.chevron).frame(height: 38)
    }
    .padding(.vertical, 14)
    .frame(maxWidth: .infinity, minHeight: 91, alignment: .top)
    .contentShape(.rect)
  }

  private var follow: some View {
    HStack(alignment: .firstTextBaseline, spacing: 4) {
      if platform == nil, let way { Image(systemName: way.symbol).phoneType(13.5, .semibold) }
      Text([platform.map { "Platform \($0)" } ?? way?.title, row.note.isEmpty ? nil : whole(row.note)].compactMap { $0 }.joined(separator: " · ")).phoneType(14.75, tight: 0.02)
        .multilineTextAlignment(.leading)
    }
    .foregroundStyle(PhoneTheme.sub)
  }

  /// A narrow column breaks it before "then ~33 min", not in it.
  private func whole(_ note: String) -> String {
    note.replacing("then ", with: "then\u{a0}").replacing(" min", with: "\u{a0}min")
  }
}

/// The next departure one way.
private struct PhoneNext: View {
  let row: PhoneRow
  let badge: CityBadge
  let way: PhoneWay?
  /// Where a BART train goes, in place of the way.
  let under: String?
  /// Something else says that nothing is predicted.
  let silent: Bool
  let form: PhoneLayout.Form

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 12) {
        PhoneBadge(badge: badge, text: 24, width: 43.6, height: 38.4)
        SideBySide(spacing: 8, stackedSpacing: 6) {
          VStack(alignment: .leading, spacing: 3) {
            Text(row.key.sign).phoneType(form == .side ? 17.9 : 20.6, .bold, tight: 0.03).accessibilityAddTraits(.isHeader)
            if let under {
              Text(under).phoneType(15.4, tight: 0.012).foregroundStyle(PhoneTheme.sub)
            } else if let way {
              HStack(spacing: 5) {
                Image(systemName: way.symbol).phoneType(13.5, .semibold).accessibilityHidden(true)
                Text(way.title).phoneType(15.4, tight: 0.012)
              }
              .foregroundStyle(PhoneTheme.sub)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          if let first = row.first, let time = row.times.first { next(first, time) }
        }
      }
      if row.times.isEmpty, !silent { Text("No prediction available").phoneType(16).foregroundStyle(PhoneTheme.sub) }
    }
    .padding(.vertical, 12)
    .frame(maxWidth: .infinity, minHeight: 88, alignment: .leading)
  }

  private func next(_ first: PhoneRow.Time, _ time: CityPlanner.Arrival) -> some View {
    VStack(alignment: .trailing, spacing: 2) {
      PhoneTime(time: first, size: 41, clock: 21.4, unit: 15)
      Text(time.tone == .scheduled ? "Scheduled" : (time.tone == .estimated ? "Estimated" + (form == .side ? "\n" : " · ") : "") + clockAndHalf(time.at)).phoneType(14)
        .multilineTextAlignment(.trailing)
        .foregroundStyle(PhoneTheme.sub)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(PhoneRow.spoken(time) + (time.tone == .scheduled ? "" : ", at \(clockAndHalf(time.at))"))
  }
}

/// A departure whose vehicle is on the map opens its card, as a row of a station's board does.
private struct OpensVehicle<Content: View>: View {
  let open: (() -> Void)?
  let id: String
  @ViewBuilder let content: () -> Content

  var body: some View {
    if let open {
      Button(action: open) {
        HStack(spacing: 10) {
          content()
          Image(systemName: "chevron.right").font(.system(size: 11, weight: .bold)).foregroundStyle(PhoneTheme.chevron).accessibilityHidden(true)
        }
        .contentShape(.rect)
      }
      .buttonStyle(PressScale())
      .accessibilityHint("Shows this vehicle on the map, with its next stops")
      .accessibilityIdentifier(id)
    } else {
      content()
    }
  }
}

private struct PhoneLater: View {
  let time: PhoneRow.Listed

  var body: some View {
    let planned = time.arrival.tone == .scheduled
    HStack(spacing: 12) {
      Text(time.clock).phoneType(17, .semibold)
      Spacer(minLength: 0)
      Text(time.right).phoneType(planned ? 16 : 18.6, planned ? .medium : .bold, tight: 0.02)
        .foregroundStyle(planned ? PhoneTheme.sub : PhoneTheme.ink)
    }
    .frame(minHeight: 49)
    .accessibilityElement(children: .combine)
  }
}

// MARK: - What opens over them

/// Finds a stop or a line's stops. Its look has yet to be designed.
struct PhoneSearch: View {
  let finder: PhoneFinder
  let nearby: [CityRail.Stop]
  let here: CityPlanner.Point?
  let badge: (String) -> CityBadge
  let choose: (CityRail.Stop) -> Void
  /// Places to go to from where the rider is.
  var recents: [SearchPlace] = []
  var go: (SearchPlace) -> Void = { _ in }
  /// Every station, for when there are no stops nearby to list.
  var stations: [CityRail.Station] = []
  /// Nil where only a stop is wanted.
  let plan: (() -> Void)?
  var saved: (() -> Void)? = nil
  @State private var query = ""
  @FocusState private var typing: Bool
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    let asked = !query.trimmingCharacters(in: .whitespaces).isEmpty
    let found = asked ? finder.find(query, near: here) : nearby.map { PhoneFinder.Found(stop: $0) }
    NavigationStack {
      List {
        // Also while typing: a place or an address is found there.
        if let plan {
          Button(action: plan) { Label("Plan a trip", systemImage: "arrow.triangle.turn.up.right.diamond") }.accessibilityIdentifier("phone-plan")
        }
        if !asked {
          if let saved { Button(action: saved) { Label("Saved commutes", systemImage: "bookmark") }.accessibilityIdentifier("phone-saved") }
          ForEach(recents.prefix(3)) { place in
            Button { go(place) } label: { Label(place.name, systemImage: "clock") }
              .accessibilityLabel("Go to \(place.name)").accessibilityIdentifier("phone-recent")
          }
        }
        ForEach(found) { item in
          Button { choose(item.stop) } label: { row(item.stop) }.accessibilityIdentifier("phone-found")
        }
        if asked, found.isEmpty { Text(plan == nil ? "No matching stops or lines" : "No matching stops or lines. For a place or an address, plan a trip.").foregroundStyle(Theme.muted) }
        if !asked, !stations.isEmpty {
          Section("Stations") {
            ForEach(stations) { station in
              Button { choose(station.platform) } label: { row(station.platform) }.accessibilityIdentifier("phone-station")
            }
          }
        }
      }
      .foregroundStyle(Theme.ink)
      .safeAreaInset(edge: .top) {
        TextField("Stop or line", text: $query)
          .focused($typing)
          .autocorrectionDisabled()
          .submitLabel(.search)
          .padding(.horizontal, 16)
          .frame(minHeight: 48)
          .background(Theme.sunken, in: Capsule())
          .padding(.horizontal, 16)
          .padding(.bottom, 8)
          .accessibilityIdentifier("phone-query")
      }
      .navigationTitle("Find a stop")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
    }
    .onAppear { typing = true }
  }

  private func row(_ stop: CityRail.Stop) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(stop.name).font(.rowTitle)
      FlowRow(spacing: 4) {
        ForEach(stop.lines, id: \.self) { line in
          let badge = badge(line)
          BadgeChip(text: badge.text, color: badge.color, textColor: badge.textColor, size: 12)
        }
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("\(stop.name), \(stop.lines.joined(separator: ", "))")
    .accessibilityAddTraits(.isButton)
  }
}
