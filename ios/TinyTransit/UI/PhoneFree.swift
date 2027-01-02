import SwiftUI

/// What the free map's sheet shows. Nothing in it says when a vehicle comes.
struct FreeContent {
  struct Vehicle {
    let title, mode: String
    /// Seconds since its last report. Nil for a line with nothing on the map.
    let age: Double?
    let badge: CityBadge
    let heading: String
    let next: CityRail.Stop?
    let recent, following: Bool
  }
  struct Line: Identifiable {
    let line, name, note: String
    var id: String { line }
  }
  /// The stops near the rider, or some to start with.
  let stops: [CityRail.Stop]
  let located, finding: Bool
  /// Whether the map has recent positions. Nil until the first answer.
  let positions: Bool?
  /// A stop's lines each way. Nil until they are worked out.
  let rows: (CityRail.Stop) -> [PhoneRow]?
  let note: ([PhoneRow]) -> String
  let way: (CityRail.Stop, PhoneRow.Key) -> PhoneWay?
  let badge: (String) -> CityBadge
  let isRail: (CityRail.Stop) -> Bool
  let vehicle: Vehicle?
  let lines: [Line]
  let found: [CityRail.Stop]
  /// The stops that the search goes by are loaded.
  let ready: Bool
  /// No stop is near the chosen point.
  let far: Bool
  let denied: Bool
  let service: ServiceSummary
}

enum FreeAction {
  case open(FreeFlow.Page, from: String)
  /// The vehicle of a line that is nearest to the rider, or to a stop.
  case line(String, near: CityRail.Stop?, from: String)
  case back, follow, unfollow, retry, locate, usePoint, offer, notices, credits
}

/// The free map's pages, one at a time.
struct FreeSheets: View {
  let flow: FreeFlow
  /// Another screen's sheet is over these.
  let covered: Bool
  let layout: PhoneLayout
  let safe: EdgeInsets
  let content: FreeContent
  /// "Service & accessibility", over the page that it was opened from.
  let over: PhoneOver?
  @Binding var query: String
  @Binding var expanded: Bool
  /// The height of the sheet.
  let settled: (Double) -> Void
  let act: (FreeAction) -> Void

  @State private var stopHeight = 0.0
  @State private var overHeight = 0.0
  /// The page that it was opened from.
  @State private var overPage: String?
  /// A notice in its own words.
  @State private var words: PhoneWords?
  @FocusState private var typing: Bool
  @AccessibilityFocusState private var focus: String?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var typeSize

  private var form: PhoneLayout.Form { layout.form }
  private var height: Double {
    over != nil ? layout.stop(content: overHeight) : pageHeight
  }
  private var pageHeight: Double {
    switch flow.page {
    case .explore: expanded ? layout.tallest : layout.home
    case .stop, .group, .way: layout.stop(content: stopHeight)
    // Over the map, to leave room for the keyboard.
    case .search: form == .side ? layout.home : max(layout.home, layout.screen.height - layout.top - 8)
    default: layout.home
    }
  }

  var body: some View {
    ZStack(alignment: .bottom) {
      sheet.modifier(OnTop(shown: over == nil))
      if let over {
        PhoneFactsSheet(over: over, covered: covered, layout: layout, safe: safe, height: $overHeight, open: { words = $0 }, credits: { act(.credits) })
          .transition(reduceMotion ? .identity : .opacity)
      }
    }
    .frame(width: form == .side ? layout.page : layout.screen.width, height: layout.screen.height, alignment: .bottom)
    .foregroundStyle(PhoneTheme.ink)
    .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: flow.page.id)
    .animation(reduceMotion ? nil : .spring(response: 0.34, dampingFraction: 0.9), value: expanded)
    .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: over == nil)
    .sheet(item: $words) { PhoneWordsSheet(words: $0) }
    .onChange(of: over == nil) { _, closed in
      // Another page that closed it has its own title to go to.
      guard closed, overPage == flow.page.id else { return overPage = flow.page.id }
      Task {
        try? await Task.sleep(for: .milliseconds(200))
        focus = "notices"
      }
    }
    .onChange(of: height, initial: true) { _, height in settled(height) }
    .onChange(of: flow.page.id) { _, _ in
      typing = flow.page == .search && flow.returned == nil
      let target = flow.returned.flatMap { $0.hasPrefix("map") ? nil : $0 } ?? "title"
      guard !typing else { return }
      // A moment later, when it is on screen.
      Task {
        try? await Task.sleep(for: .milliseconds(200))
        focus = target
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("free-sheet")
    .accessibilityAction(.escape) { if let over { over.back() } else if !flow.isHome { act(.back) } }
  }

  private var sheet: some View {
    PhoneSheet(form: form, onTop: over == nil && !covered, top: safe.top, height: pageHeight, range: flow.isHome ? layout.home...layout.tallest : nil, dragged: dragged,
               lowers: flow.page != .search, pulls: flow.page != .search) {
      header
    } content: {
      page.id(flow.page.id).transition(reduceMotion ? .identity : .opacity)
    } footer: {
      VStack(spacing: 0) {
        PhoneTheme.rule.frame(height: 1)
        PhoneCredits { act(.credits) }
      }
      .padding(.bottom, max(8, safe.bottom - 10))
    }
  }

  private func dragged(_ up: Bool) {
    if flow.isHome { expanded = up } else if !up, flow.page == .search { act(.back) }
  }

  // MARK: - The title

  private var header: some View {
    let (title, under) = titles
    return HStack(spacing: 11) {
      if !flow.isHome, !flow.closes { PhoneRound(symbol: "chevron.left", label: "Back") { act(.back) } }
      VStack(alignment: .leading, spacing: 5) {
        Text(title).phoneType(form == .phone ? 26.4 : form == .tall ? 25.3 : 23.7, .bold, tight: 0.035, as: .title2)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityAddTraits(.isHeader)
          .accessibilityFocused($focus, equals: "title")
          .accessibilityIdentifier("free-title")
        if !under.isEmpty {
          Text(under).phoneType(14.5).foregroundStyle(PhoneTheme.sub).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("free-under")
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if !flow.isHome, flow.closes { PhoneRound(symbol: "xmark", label: "Close") { act(.back) } }
    }
    .frame(minHeight: PhoneSheetMetrics.stopHeader)
  }

  private var titles: (String, String) {
    switch flow.page {
    case .explore:
      return ("Explore San Francisco", content.positions == false ? "Vehicle positions aren’t available right now." : "Choose a stop or tap a vehicle to follow.")
    case .stop(let stop):
      let rows = content.rows(stop) ?? []
      return (stop.name, FreeMap.isStation(FreeMap.groups(rows)) ? "Station · San Francisco" : content.note(rows))
    case .group(let stop, _), .way(let stop, _): return (stop.name, content.note(shown(stop)))
    case .vehicle:
      guard let vehicle = content.vehicle else { return ("", "") }
      return (vehicle.title, [vehicle.mode, vehicle.age.map { (vehicle.recent ? "Position " : "Last position ") + FreeMap.ago($0) }]
        .compactMap { $0 }.joined(separator: " · "))
    case .search: return ("Find a stop or line", "San Francisco")
    case .nowhere(let why):
      let title = switch why {
      case .off: "Location is off"
      case .outside: "You’re outside San Francisco"
      case .unknown: "Location unavailable"
      }
      return (title, "You can still explore the whole city.")
    case .manual: return ("Start from the map", "Move the map to set your starting point.")
    }
  }

  // MARK: - The pages

  @ViewBuilder private var page: some View {
    VStack(alignment: .leading, spacing: 0) {
      switch flow.page {
      case .explore: explore
      case .stop(let stop), .group(let stop, _), .way(let stop, _): atStop(stop)
      case .vehicle: if let vehicle = content.vehicle { self.vehicle(vehicle) }
      case .search: search
      case .nowhere: nowhere
      case .manual: manual
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.bottom, 12)
  }

  @ViewBuilder private var explore: some View {
    if content.located { Text("Near you").phoneType(15, .bold).foregroundStyle(PhoneTheme.sub).padding(.vertical, 6).accessibilityAddTraits(.isHeader) }
    ForEach(content.stops, id: \.key) { choice($0, "near") }
    if !content.located {
      choice("use", "location.fill", "Use my location", content.finding ? "Finding you…" : "") { act(.locate) }
    }
    notices
  }

  /// A stop's lines, or those of the page that is open.
  private func shown(_ stop: CityRail.Stop) -> [PhoneRow] {
    let rows = content.rows(stop) ?? []
    return switch flow.page {
    case .group(_, let mode): rows.filter { $0.mode == mode }
    case .way(_, let way): rows.filter { $0.key.way == way }
    default: rows
    }
  }

  private func atStop(_ stop: CityRail.Stop) -> some View {
    let rows = shown(stop), groups = FreeMap.groups(rows)
    return VStack(alignment: .leading, spacing: 0) {
      if content.rows(stop) == nil {
        EmptyState(text: "Loading lines…", busy: true)
      } else if rows.isEmpty {
        EmptyState(text: "No lines are running here right now.")
      } else if flow.page == .stop(stop), FreeMap.isStation(groups) {
        ForEach(groups) { group in
          let id = "group \(group.id)"
          choice(id, group.mode == "bus" ? "arrow.right" : "tram", group.title, group.sub) {
            if let line = group.line { act(.line(line, near: stop, from: id)) } else { act(.open(.group(stop, group.mode), from: id)) }
          }
        }
      } else {
        ForEach(rows) { row in
          if row.id != rows.first?.id { PhoneTheme.rule.frame(height: 1) }
          if case .way = flow.page { lineRow(stop, row, opens: false).accessibilityElement(children: .combine) } else {
            let id = "way \(row.key.way)"
            Button { act(.open(.way(stop, row.key.way), from: id)) } label: { lineRow(stop, row, opens: true) }
              .buttonStyle(PressScale())
              .accessibilityElement(children: .ignore)
              .accessibilityLabel(["\(row.key.line) to \(row.key.sign)", content.way(stop, row.key)?.title].compactMap { $0 }.joined(separator: ", "))
              .accessibilityAddTraits(.isButton)
              .accessibilityFocused($focus, equals: id)
              .accessibilityIdentifier("free-way")
          }
        }
      }
      FreeButton(title: "See live departures") { act(.offer) }.accessibilityFocused($focus, equals: "offer").accessibilityIdentifier("free-offer")
      PhoneNotice(summary: content.service, card: true) { act(.notices) }.accessibilityFocused($focus, equals: "notices")
    }
    .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { height in
      // With what is pinned over and under it.
      stopHeight = height + 12 + PhoneSheetMetrics.top + PhoneSheetMetrics.stopHeader + 45 + max(8, safe.bottom - 10)
    }
  }

  private func lineRow(_ stop: CityRail.Stop, _ row: PhoneRow, opens: Bool) -> some View {
    HStack(alignment: .top, spacing: 12) {
      PhoneBadge(badge: content.badge(row.key.line), text: 24, width: 43.6, height: 38.4)
      VStack(alignment: .leading, spacing: 2) {
        Text(row.key.sign).phoneType(form == .side ? 17.9 : 20.6, .bold, tight: 0.03).multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, minHeight: 38, alignment: .leading)
        if let way = content.way(stop, row.key) {
          HStack(alignment: .firstTextBaseline, spacing: 4) {
            Image(systemName: way.symbol).phoneType(13.5, .semibold).accessibilityHidden(true)
            Text(way.title).phoneType(14.75, tight: 0.02)
          }
          .foregroundStyle(PhoneTheme.sub)
        }
      }
      if opens { Image(systemName: "chevron.right").font(.system(size: 13, weight: .bold)).foregroundStyle(PhoneTheme.chevron).frame(height: 38) }
    }
    .padding(.vertical, 14)
    .frame(maxWidth: .infinity, minHeight: 91, alignment: .top)
    .contentShape(.rect)
  }

  @ViewBuilder private func vehicle(_ vehicle: FreeContent.Vehicle) -> some View {
    HStack(spacing: 13) {
      PhoneBadge(badge: vehicle.badge, text: 22, width: 41, height: 37)
      VStack(alignment: .leading, spacing: 4) {
        Text(vehicle.heading).phoneType(19, .bold, tight: 0.03)
        if let next = vehicle.next { Text("Next · \(next.name)").phoneType(14.5).foregroundStyle(PhoneTheme.sub) }
      }
    }
    .frame(minHeight: 72)
    .accessibilityElement(children: .combine)
    if !vehicle.recent {
      say("Position unavailable", vehicle.following ? "Following pauses until this vehicle reports again." : "This vehicle hasn’t reported lately.")
      FreeButton(title: "Retry") { act(.retry) }.accessibilityIdentifier("free-retry")
    }
    if vehicle.following {
      FreeButton(title: "Stop following", soft: true) { act(.unfollow) }.accessibilityIdentifier("free-follow")
    } else if vehicle.recent {
      FreeButton(title: "Follow vehicle") { act(.follow) }.accessibilityIdentifier("free-follow")
    }
    if let next = vehicle.next { choice("next", "tram", "View \(next.name)") { act(.open(.stop(next), from: "next")) } }
    notices
  }

  @ViewBuilder private var search: some View {
    TextField("Street, station or destination", text: $query)
      .focused($typing)
      .autocorrectionDisabled()
      .submitLabel(.search)
      .phoneType(17)
      .padding(.horizontal, 15)
      .frame(minHeight: 52)
      .background(PhoneTheme.card, in: RoundedRectangle(cornerRadius: 15))
      .onSubmit {
        guard !query.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        if let line = content.lines.first { act(.line(line.line, near: nil, from: "line \(line.line)")) }
        else if let stop = content.found.first { act(.open(.stop(stop), from: "found \(stop.key)")) }
      }
      .accessibilityLabel("Search")
      .accessibilityIdentifier("free-query")
      .padding(.bottom, 6)
    ForEach(content.lines) { line in
      let id = "line \(line.line)"
      choice(id, "magnifyingglass", line.name, line.note) { act(.line(line.line, near: nil, from: id)) }
    }
    ForEach(content.found, id: \.key) { choice($0, "found", symbol: "magnifyingglass") }
    if !content.ready {
      EmptyState(text: "The stops are still loading.", busy: true)
    } else if content.lines.isEmpty, content.found.isEmpty {
      say("No matching stops", "Try a street, line number or destination.")
      FreeButton(title: "Clear search", soft: true) {
        query = ""
        typing = true
      }
    }
    if query.trimmingCharacters(in: .whitespaces).isEmpty { point("Use a map point", "Set a manual starting point") }
    // The keyboard covers the end of the list otherwise.
    Color.clear.frame(height: typing ? 300 : 0)
  }

  @ViewBuilder private var nowhere: some View {
    FreeButton(title: "Search manually") { act(.open(.search, from: "title")) }
    choice("again", "location.fill", "Try location again", content.finding ? "Finding you…" : content.denied ? "Opens this app’s settings" : "") { act(.locate) }
    point("Choose a point on the map")
  }

  @ViewBuilder private var manual: some View {
    if content.far {
      Text("No stops are near this point. Move the map over the city.").phoneType(16).foregroundStyle(PhoneTheme.sub).padding(.vertical, 6)
    }
    FreeButton(title: "Use this point") { act(.usePoint) }.accessibilityIdentifier("free-point")
  }

  // MARK: - Their parts

  private func point(_ title: String, _ sub: String = "") -> some View {
    choice("point", "scope", title, sub) { act(.open(.manual, from: "point")) }
  }

  private func choice(_ stop: CityRail.Stop, _ list: String, symbol: String? = nil) -> some View {
    let id = "\(list) \(stop.key)", note = content.rows(stop).map(FreeMap.linesNote) ?? stop.lines.prefix(7).joined(separator: " · ")
    return choice(id, symbol ?? (content.isRail(stop) ? "tram" : "arrow.right"), stop.name, note) { act(.open(.stop(stop), from: id)) }
  }

  private func choice(_ id: String, _ symbol: String, _ title: String, _ sub: String = "", action: @escaping () -> Void) -> some View {
    VStack(spacing: 0) {
      Button(action: action) {
        HStack(spacing: 13) {
          Image(systemName: symbol).font(.system(size: 18, weight: .semibold)).foregroundStyle(FreeButton.accent).frame(width: 22)
          VStack(alignment: .leading, spacing: 4) {
            Text(title).phoneType(17, .semibold, tight: 0.02)
            if !sub.isEmpty { Text(sub).phoneType(14.5).foregroundStyle(PhoneTheme.sub) }
          }
          .multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, alignment: .leading)
          Image(systemName: "chevron.right").font(.system(size: 13, weight: .bold)).foregroundStyle(PhoneTheme.chevron)
        }
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, minHeight: 64)
        .contentShape(.rect)
      }
      .buttonStyle(PressScale())
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(title)
      .accessibilityValue(sub)
      .accessibilityAddTraits(.isButton)
      .accessibilityFocused($focus, equals: id)
      .accessibilityIdentifier("free-choice")
      PhoneTheme.rule.frame(height: 1)
    }
  }

  private var notices: some View {
    PhoneNotice(summary: content.service, card: false) { act(.notices) }.frame(minHeight: 64).accessibilityFocused($focus, equals: "notices")
  }

  private func say(_ title: String, _ text: String) -> some View {
    HStack(alignment: .top, spacing: 11) {
      Image(systemName: "info.circle").phoneType(19, .semibold).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 3) {
        Text(title).phoneType(16, .semibold).foregroundStyle(PhoneTheme.ink)
        Text(text).phoneType(16)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .foregroundStyle(PhoneTheme.sub)
    .padding(14)
    .background(PhoneTheme.card, in: RoundedRectangle(cornerRadius: 16))
    .accessibilityElement(children: .combine)
  }
}

private struct FreeButton: View {
  static let accent = Theme.adaptive(0x005b95, dark: 0x8fc2ff)
  let title: String
  var soft = false
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Text(title).phoneType(17, .bold, tight: 0.015).multilineTextAlignment(.center)
        .foregroundStyle(soft ? Self.accent : PhoneTheme.paper)
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, minHeight: 52)
        .background(soft ? PhoneTheme.card : PhoneTheme.ink, in: RoundedRectangle(cornerRadius: 16))
        .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .padding(.vertical, 12)
  }
}
