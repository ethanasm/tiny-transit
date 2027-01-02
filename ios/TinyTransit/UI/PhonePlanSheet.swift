import SwiftUI

/// Planning a trip on the phone's new home: where from and to, when, the ways to go, and one of them step by step.
struct PhonePlanSheet: View {
  let planning: PhonePlanning
  /// The rider can pick a time to leave by or to be there by, and which routes.
  let timed: Bool
  let lines: CityLines
  let fresh: PhoneFresh
  let now: Double
  /// Where the phone is, or why that can't be known.
  let here: CityPlanner.Place?
  let problem: String?
  /// The vehicles are being asked for again, after a while away.
  let checking: Bool
  /// Another page is in its place.
  let covered: Bool
  let service: (Set<String>) -> ServiceSummary
  let layout: PhoneLayout
  let safe: EdgeInsets
  let settled: (Double) -> Void
  /// Opens the search for one end.
  let choose: (PickerStep) -> Void
  let find: () -> Void
  let again: () -> Void
  let start: (CityPlanner.Trip, CityJourney.Pair) -> Void
  let notices: () -> Void
  /// Opens the saved commutes.
  let commutes: () -> Void
  /// Keeps the way between these ends as a commute. True for one without a change.
  /// False when its places can’t be kept.
  let save: (Bool) async -> Bool
  let credits: () -> Void

  /// What a part of a trip says when it is pressed.
  private struct Told: Equatable {
    let title, text: String
    /// A trip for later offers those that leave now.
    var later = false
  }
  @State private var told: Told?
  @State private var content = 0.0
  @State private var pinned = 0.0
  /// What opened the page that is over this one.
  @State private var pressed: String?
  @AccessibilityFocusState private var focus: String?
  @Environment(\.dynamicTypeSize) private var typeSize

  private var form: PhoneLayout.Form { layout.form }
  private var height: Double { layout.trip(content: content + pinned) }
  private var page: PhonePlanning.Page { planning.page ?? .plan }
  private var ask: PhonePlanning.Ask { planning.ask }
  /// A commute's time to leave after, while that is still to come.
  private var later: Double? { ask.later(than: now) }

  var body: some View {
    PhoneSheet(form: form, onTop: !covered, top: safe.top, height: height, range: nil, dragged: { _ in }, lowers: true, scrolled: page) {
      header
    } content: {
      VStack(alignment: .leading, spacing: 0) {
        switch page {
        case .plan: ends
        case .time: time
        case .trips: choices
        case .trip: if let open = planning.open { trip(open) }
        }
      }
      .padding(.bottom, 10)
      .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { content = $0 + PhoneSheetMetrics.top + PhoneSheetMetrics.stopHeader }
    } footer: {
      VStack(spacing: 0) {
        action
        PhoneTheme.rule.frame(height: 1)
        PhoneCredits(all: credits)
      }
      .padding(.bottom, max(8, safe.bottom - 10))
      .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { pinned = typeSize.isAccessibilitySize ? 0 : $0 }
    }
    .frame(width: form == .side ? layout.page : layout.screen.width, height: layout.screen.height, alignment: .bottom)
    .foregroundStyle(PhoneTheme.ink)
    .onChange(of: height, initial: true) { _, height in settled(height) }
    .onChange(of: page, initial: true) { _, _ in
      // Back where the rider was, or to the title of something new. A moment later, when it is on screen.
      pressed = nil
      focusOn(planning.returned ?? "title")
    }
    .onChange(of: covered) { _, covered in
      // The account takes care of its own way back.
      guard !covered, let target = pressed else { return }
      pressed = nil
      focusOn(target)
    }
    .onChange(of: planning.hint) { _, hint in if !hint.isEmpty { AccessibilityNotification.Announcement(hint).post() } }
    .alert(told?.title ?? "", isPresented: Binding(get: { told != nil }, set: { if !$0 { told = nil } }), presenting: told) { told in
      if told.later { Button("Find trips leaving now") { planning.leaveNow() } }
      Button("OK", role: .cancel) {}
    } message: { Text($0.text) }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("phone-planning")
    .accessibilityAction(.escape) { planning.back() }
  }

  private func showNotices() {
    pressed = "notices"
    notices()
  }

  private func focusOn(_ target: String) {
    Task {
      try? await Task.sleep(for: .milliseconds(200))
      focus = target
    }
  }

  // MARK: - The top

  private var header: some View {
    HStack(spacing: 11) {
      VStack(alignment: .leading, spacing: 5) {
        Text(title).phoneType(form == .phone ? 26.4 : form == .tall ? 25.3 : 23.7, .bold, tight: 0.035, as: .title2)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityAddTraits(.isHeader)
          .accessibilityFocused($focus, equals: "title")
          .accessibilityIdentifier("phone-plan-title")
        under
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if page == .time {
        Button { planning.back() } label: { Text("Cancel").phoneType(16, .semibold).foregroundStyle(PhoneTheme.action).frame(minWidth: 44, minHeight: 44).contentShape(.rect) }
          .buttonStyle(PressScale())
          .accessibilityIdentifier("phone-time-cancel")
      } else {
        PhoneRound(symbol: planning.isFirst ? "xmark" : "chevron.left", label: planning.isFirst ? "Close" : "Back") { planning.back() }
      }
    }
    .frame(minHeight: PhoneSheetMetrics.stopHeader)
  }

  private var title: String {
    switch page {
    case .plan: "Plan a trip"
    case .time: "Trip time"
    case .trips: ask.to?.name ?? "Trip options"
    case .trip: ask.time == nil ? ask.to?.name ?? "Trip details" : "Trip details"
    }
  }

  @ViewBuilder private var under: some View {
    switch page {
    case .plan: if let later, !timed { words("Leave after \(riderClock(later))") }
    case .time: EmptyView()
    case .trips: words(timed ? "From \(from)" : "\(later.map { "Leave after \(riderClock($0))" } ?? "Leave now") · From \(from)")
    case .trip:
      if let open = planning.open {
        let rides = open.trip.rides, what = rides.count > 1 ? "1 transfer" : rides.isEmpty ? "On foot" : "No transfers"
        if let time = ask.time {
          words("\(open.trip.live ? "" : "Scheduled · ")\(time.said) · \(CityTime.day(time.at, now: now))")
          if open.trip.live { status(rides) }
        } else if rides.isEmpty { words("\(what) · From \(from)") } else { status(rides, before: what) }
      }
    }
  }

  @ViewBuilder private func status(_ rides: [CityPlanner.Leg], before: String? = nil) -> some View {
    if checking { words("Checking live times…") } else { PhoneStatus(status: fresh.status(rides), before: before) }
  }

  private func words(_ text: String) -> some View {
    Text(text).phoneType(14.6).foregroundStyle(PhoneTheme.sub).fixedSize(horizontal: false, vertical: true)
  }

  private var from: String { ask.from.map { $0.isLocation ? "your location" : $0.name } ?? "" }

  /// What stays in view under the rest.
  @ViewBuilder private var action: some View {
    if page == .time {
      PhoneAction("Apply", id: "phone-time-apply") { planning.applyTime(here: here, problem: problem, now: now) }
        .disabled(planning.draft.problem(now: now) != nil)
        .opacity(planning.draft.problem(now: now) == nil ? 1 : 0.5)
    } else if page == .trip, let open = planning.open, !open.gone {
      if planning.canStart(open, now: now), let pair = planning.pair(here: here) {
        PhoneAction("Start trip", symbol: "arrow.right", id: "phone-start") { start(open.trip, pair) }
      } else if ask.time != nil || later != nil, !(open.trip.live && planning.isOld(open, now: now)) {
        PhoneAction("Check before starting", id: "phone-check") { told = check(open.trip) }
      }
    }
  }

  /// Nothing follows a trip until the rider starts it.
  private func check(_ trip: CityPlanner.Trip) -> Told {
    let day = CityTime.day(trip.sets, now: now), when = day.hasPrefix("To") ? day.lowercased() : day
    return Told(title: trip.live ? "Planned trip" : "Scheduled trip",
                text: "Leave \(when) at \(riderClock(trip.sets)), San Francisco time. Check again when you’re ready to go.\n\nTracking hasn’t started.", later: true)
  }

  // MARK: - Where from and to

  private var ends: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 8) {
        VStack(spacing: 0) {
          end(.from, ask.from)
          PhoneTheme.rule.frame(height: 1).padding(.leading, 32)
          end(.to, ask.to)
        }
        .background(alignment: .leading) { Dots().frame(width: 2).padding(.vertical, 34).padding(.leading, 8) }
        turn("phone-swap") { planning.swap() }
      }
      .padding(.leading, 14).padding(.trailing, 8)
      .background(PhoneTheme.well, in: RoundedRectangle(cornerRadius: 18))
      if timed {
        SideBySide(spacing: 6, stackedSpacing: 0) {
          timeControl.frame(maxWidth: .infinity, alignment: .leading)
          filter
        }
        .padding(.top, 10)
      }
      if !planning.hint.isEmpty {
        Text(planning.hint).phoneType(15, .semibold).foregroundStyle(PhoneTheme.sub).fixedSize(horizontal: false, vertical: true).padding(.vertical, 6)
          .accessibilityIdentifier("phone-plan-hint")
      }
      PhoneAction("Find trips", symbol: "arrow.right", id: "phone-find", action: find).padding(.top, timed ? 0 : 8).accessibilityFocused($focus, equals: "find")
      PhoneMoreRow(symbol: "bookmark", title: "Saved commutes") {
        // On a phone these have a sheet of their own, which gives the focus back.
        if form != .phone { pressed = "saved" }
        commutes()
      }
      .accessibilityFocused($focus, equals: "saved")
      .accessibilityIdentifier("phone-saved")
      .padding(.top, 14)
    }
  }

  private func end(_ step: PickerStep, _ place: CityPlanner.Place?) -> some View {
    let name = step == .from ? "From" : "To"
    return Button { choose(step) } label: {
      HStack(spacing: 14) {
        Group {
          if step == .from { Circle().strokeBorder(PhoneTheme.action, lineWidth: 3).background(Circle().fill(PhoneTheme.paper)) } else {
            RoundedRectangle(cornerRadius: 3).fill(PhoneTheme.ink)
          }
        }
        .frame(width: 13, height: 13).padding(.horizontal, 2)
        Text(place?.name ?? "\(name): stop, place or address").phoneType(17, place == nil ? .medium : .semibold, tight: 0.02)
          .foregroundStyle(place == nil ? PhoneTheme.sub : PhoneTheme.ink)
          .multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      .padding(.vertical, 8)
      .frame(minHeight: 57)
      .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(name)
    .accessibilityValue(place?.name ?? "Not chosen")
    .accessibilityHint("Opens the search")
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("phone-\(step.rawValue)")
  }

  private func turn(_ id: String, on ground: Color = PhoneTheme.paper, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: "arrow.up.arrow.down").font(.system(size: 17, weight: .semibold)).foregroundStyle(PhoneTheme.action)
        .frame(width: 46, height: 46).background(ground, in: Circle()).contentShape(.circle)
    }
    .buttonStyle(PressScale())
    .accessibilityLabel("Reverse trip")
    .accessibilityIdentifier(id)
  }

  /// What the trip is set to, which opens the editor.
  private var timeControl: some View {
    let day = (ask.time?.at ?? later).map { "\(CityTime.day($0, now: now)) · San Francisco time" }
    let said = ask.time?.said ?? later.map { "Leave after \(riderClock($0))" } ?? TripTimeDraft.Mode.now.name
    return Button { planning.openTime(from: "time", now: now) } label: {
      HStack(spacing: 8) {
        Image(systemName: "clock").phoneType(18, .semibold)
        VStack(alignment: .leading, spacing: 2) {
          Text(said).phoneType(16, .bold, tight: 0.02)
          if let day { Text(day).phoneType(14).foregroundStyle(PhoneTheme.sub) }
        }
        .multilineTextAlignment(.leading)
        if page == .trips { Spacer(minLength: 0) }
        Image(systemName: "chevron.right").font(.system(size: 13, weight: .bold)).foregroundStyle(PhoneTheme.chevron)
      }
      .foregroundStyle(PhoneTheme.action)
      .padding(.horizontal, 8)
      .frame(minHeight: 48)
      .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Trip time")
    .accessibilityValue([said, day].compactMap { $0 }.joined(separator: ", "))
    .accessibilityAddTraits(.isButton)
    .accessibilityFocused($focus, equals: "time")
    .accessibilityIdentifier("phone-time")
  }

  private var filter: some View {
    Menu {
      Picker("Routes", selection: Binding(get: { ask.kind }, set: { planning.show($0) })) {
        ForEach(TripKind.allCases, id: \.self) { Text($0.name).tag($0) }
      }
    } label: {
      HStack(spacing: 5) {
        Image(systemName: "square.3.layers.3d").phoneType(15, .semibold)
        Text(ask.kind.name).phoneType(15.7, .bold, tight: 0.018)
        Image(systemName: "chevron.down").font(.system(size: 11, weight: .bold))
      }
      .foregroundStyle(PhoneTheme.action)
      .padding(.horizontal, 4)
      .frame(minHeight: 46)
      .contentShape(.rect)
    }
    .accessibilityLabel("Routes")
    .accessibilityValue(ask.kind.name)
    .accessibilityIdentifier("phone-kind")
  }

  // MARK: - When

  @ViewBuilder private var time: some View {
    // All of it stays over Apply on an iPhone SE too.
    let draft = planning.draft, chosen = draft.at.timeIntervalSince1970, wrong = draft.problem(now: now), short = layout.screen.height < 700
    SideBySide(spacing: 0, stackedSpacing: 4) {
      ForEach(TripTimeDraft.Mode.allCases, id: \.self) { mode in
        let on = mode == draft.mode
        Button { planning.draft.mode = mode } label: {
          Text(mode.name).phoneType(15.5, .bold, tight: 0.02).foregroundStyle(on ? PhoneTheme.action : PhoneTheme.ink)
            .lineLimit(1).minimumScaleFactor(0.8)
            .frame(maxWidth: .infinity, minHeight: 46)
            .background { if on { RoundedRectangle(cornerRadius: 13).fill(PhoneTheme.paper).shadow(color: Color.black.opacity(0.12), radius: 3, y: 1) } }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("phone-mode-\(mode.rawValue)")
      }
    }
    .padding(4)
    .background(PhoneTheme.well, in: RoundedRectangle(cornerRadius: 17))
    if draft.mode != .now {
      let binding = Binding(get: { planning.draft.at }, set: { planning.draft.at = $0 })
      HStack(spacing: 8) {
        day("chevron.left", "Previous day", -1).disabled(!draft.canGoBack(now: now)).opacity(draft.canGoBack(now: now) ? 1 : 0.4)
        VStack(spacing: 2) {
          Text(CityTime.day(chosen, now: now)).phoneType(16, .bold, tight: 0.02).accessibilityHidden(true)
          DatePicker("Travel date", selection: binding, in: CityTime.calendar.startOfDay(for: Date(timeIntervalSince1970: now))..., displayedComponents: .date)
            .labelsHidden().datePickerStyle(.compact).modifier(InTheCity()).fixedSize().accessibilityIdentifier("phone-day")
            // The picker shortens a date that is wider than today's, to one side. It stays for the presses, under these words.
            .colorMultiply(.clear)
            .background {
              Text(draft.at.formatted(Self.date)).phoneType(16).lineLimit(1).fixedSize().dynamicTypeSize(...DynamicTypeSize.accessibility1)
                .padding(.horizontal, 12).padding(.vertical, 6)
                .background(PhoneTheme.well, in: Capsule()).accessibilityHidden(true)
            }
        }
        .frame(maxWidth: .infinity)
        day("chevron.right", "Next day", 1)
      }
      .padding(.top, short ? 4 : 10)
      // The wheel is taller than what shows of it, and would take the presses on the row above.
      .background(PhoneTheme.paper)
      .zIndex(1)
      DatePicker("Time", selection: binding, displayedComponents: .hourAndMinute)
        .labelsHidden().datePickerStyle(.wheel).modifier(InTheCity())
        .frame(maxWidth: .infinity).frame(height: short ? 92 : 120).clipped().contentShape(.rect)
        .mask { LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.2), .init(color: .black, location: 0.8), .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom) }
        .padding(.vertical, short ? 0 : 4)
        .accessibilityIdentifier("phone-clock")
      if wrong == nil, !short { Text("San Francisco time").phoneType(14.6, .semibold).foregroundStyle(PhoneTheme.sub).frame(maxWidth: .infinity) }
    }
    // In place of the other words, where it is in view without scrolling.
    if let wrong {
      Text(wrong).phoneType(15.5, .bold).foregroundStyle(PhoneTheme.danger).fixedSize(horizontal: false, vertical: true).padding(.top, 2)
        .onChange(of: wrong, initial: true) { AccessibilityNotification.Announcement(wrong).post() }
        .accessibilityIdentifier("phone-time-wrong")
    } else {
      Text(about(draft.mode, short: short)).phoneType(15.5).foregroundStyle(PhoneTheme.sub).fixedSize(horizontal: false, vertical: true).padding(.top, short && draft.mode != .now ? 2 : 10)
    }
  }

  /// The day as the rider writes it, in San Francisco.
  private static let date: Date.FormatStyle = {
    var style = Date.FormatStyle(date: .abbreviated, time: .omitted)
    style.timeZone = CityTime.zone
    style.calendar = CityTime.calendar
    return style
  }()

  private func day(_ symbol: String, _ label: String, _ days: Int) -> some View {
    Button {
      planning.draft.move(days: days, now: now)
      AccessibilityNotification.Announcement(CityTime.day(planning.draft.at.timeIntervalSince1970, now: now)).post()
    } label: {
      Image(systemName: symbol).font(.system(size: 16, weight: .semibold)).foregroundStyle(PhoneTheme.action)
        .frame(width: 48, height: 48).background(PhoneTheme.well, in: Circle()).contentShape(.circle)
    }
    .buttonStyle(PressScale())
    .accessibilityLabel(label)
  }

  /// A short one says whose time it is too, in place of a line of its own.
  private func about(_ mode: TripTimeDraft.Mode, short: Bool) -> String {
    switch mode {
    case .now: "Start from your door at \(riderClock(now)), San Francisco time. Walking time is included."
    case .leave where short: "Leave by this time in San Francisco. We’ll include the walk to your first stop."
    case .arrive where short: "Arrive by this time in San Francisco, including the final walk."
    case .leave: "Leave your starting point by this time. We’ll include the walk to your first stop."
    case .arrive: "Reach your destination by this time, including the final walk."
    }
  }

  // MARK: - The ways to go

  @ViewBuilder private var choices: some View {
    let found = planning.trips(now: now), trips = found?.trips ?? []
    if timed {
      HStack(spacing: 8) {
        timeControl.frame(maxWidth: .infinity, alignment: .leading)
        turn("phone-turn") { planning.swap() }
      }
      .padding(.horizontal, 6).padding(.vertical, 5)
      .background(PhoneTheme.well, in: RoundedRectangle(cornerRadius: 18))
    }
    SideBySide(spacing: 6, stackedSpacing: 0) {
      Group {
        if trips.isEmpty { words("Trip options") } else if ask.time != nil, !trips.contains(where: \.live) { words("Scheduled · Door to door") } else {
          status(trips.flatMap(\.rides))
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if timed { filter } else { turn("phone-turn", on: PhoneTheme.well) { planning.swap() } }
    }
    .padding(.vertical, 2)
    if trips.isEmpty { empty } else {
      if ask.time != nil, let missing = found?.missing, !missing.isEmpty {
        PlanNote(title: "Some trips may be missing", text: "There is no \(PlanWords.gaps(missing)) timetable for this time yet.")
      }
      ForEach(Array(trips.enumerated()), id: \.offset) { _, trip in
        PhoneTheme.rule.frame(height: 1)
        let words = ask.time.map { PlanWords.Choice(trip, for: $0) } ?? PlanWords.Choice(trip), origin = "trip \(trip.route) \(ask.time == nil ? 0 : trip.sets)"
        Button { planning.choose(trip, origin: origin) } label: { PlanRow(trip: trip, words: words, lines: lines) }
          .buttonStyle(PressScale())
          .accessibilityElement(children: .ignore)
          .accessibilityLabel((trip.rides.map { "\(CityRail.serviceName($0.mode)) \(lines.name($0))" } + [words.spoken]).joined(separator: ", "))
          .accessibilityAddTraits(.isButton)
          .accessibilityFocused($focus, equals: origin)
          .accessibilityIdentifier("phone-choice")
      }
      saver(direct: false)
      PhoneTheme.rule.frame(height: 1)
      PhoneNotice(summary: service(Set(trips.flatMap(\.rides).map(\.line))), card: false, open: showNotices).accessibilityFocused($focus, equals: "notices").padding(.top, 4)
    }
  }

  @ViewBuilder private var empty: some View {
    switch planning.empty(here: here, problem: problem, now: now) {
    case .finding: EmptyState(text: "Finding trips…", busy: true)
    case .lost(let text):
      PlanNote(title: "Where are you?", text: text)
      change
    case .offline:
      PlanNote(title: "Trip search offline", text: "Your places\(ask.time == nil ? "" : " and time") are still here.")
      PhoneAction("Try again", id: "phone-again", action: again)
      change
    case .passed(let text):
      PlanNote(title: "Choose a different time", text: text)
      retime
    case .untimed(let text):
      PlanNote(title: "Timetable unavailable", text: text)
      retime
    case .none(let text):
      PlanNote(title: ask.time == nil ? "No trips found" : "No matching service", text: text)
      if ask.time == nil {
        PhoneAction("Try again", id: "phone-again", action: again)
        change
      } else { retime }
    }
  }

  @ViewBuilder private var retime: some View {
    PhoneAction("Change time", id: "phone-retime") { planning.openTime(from: "time", now: now) }
    change
  }

  private var change: some View { PhoneChoice(symbol: "magnifyingglass", title: "Change the trip", id: "phone-edit") { planning.edit() } }

  // MARK: - One of them

  @ViewBuilder private func trip(_ open: PhonePlanning.Open) -> some View {
    let old = planning.isOld(open, now: now), stale = old && (ask.time == nil || open.trip.live), trip = old ? open.trip.aged : open.trip
    if open.gone {
      warning(ask.time.map { "This trip no longer fits “\($0.said)”, or can’t be made. Go back and choose another." } ?? "This trip can’t be made any more. Go back for the others.")
    } else if stale, !checking {
      warning("These times may be out of date. \(problem != nil && here == nil && ask.from?.isLocation == true ? problem ?? "" : "The trip search is offline.")")
    }
    if let time = ask.time {
      PlanSteps(steps: PlanWords.steps(trip, for: time, from: ask.from?.name ?? "", to: ask.to?.name ?? ""), lines: lines)
    } else {
      PlanLegs(trip: trip, lines: lines, now: now, open: { told = Told(title: $0.title, text: $0.text) })
    }
    saver(direct: trip.rides.count == 1)
    if !trip.rides.isEmpty { PhoneNotice(summary: service(Set(trip.rides.map(\.line))), card: false, open: showNotices).accessibilityFocused($focus, equals: "notices").padding(.top, 6) }
  }

  /// A commute ends at a place, and not wherever the rider is.
  @ViewBuilder private func saver(direct: Bool) -> some View {
    if ask.to?.isLocation == false {
      PhoneMoreRow(symbol: "bookmark", title: "Save commute", under: ask.time == nil ? nil : "The chosen time isn’t saved",
                   spoken: ask.time == nil ? nil : "Save commute. The chosen time isn’t saved") {
        if form != .phone { pressed = "save" }
        Task {
          guard await !save(direct) else { return }
          pressed = nil
          told = Told(title: "Couldn’t save this commute", text: "These places can’t be saved. Choose them again in Plan a trip.")
        }
      }
        .accessibilityFocused($focus, equals: "save")
        .accessibilityIdentifier("phone-save-commute")
    }
  }

  private func warning(_ text: String) -> some View {
    Text(text).phoneType(15.5, .semibold).foregroundStyle(PhoneTheme.warnInk).fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, 14).padding(.vertical, 13)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(PhoneTheme.warn, in: RoundedRectangle(cornerRadius: 17))
      .padding(.bottom, 8)
      .accessibilityIdentifier("phone-plan-warning")
  }
}

// MARK: - Its parts

/// The pickers show San Francisco's day and time wherever the phone is, on a 12 or 24-hour clock as the phone has it.
private struct InTheCity: ViewModifier {
  func body(content: Content) -> some View { content.environment(\.timeZone, CityTime.zone).environment(\.calendar, CityTime.calendar) }
}

/// The dotted way between two marks.
private struct Dots: View {
  var body: some View {
    GeometryReader { geo in
      Path { path in
        path.move(to: CGPoint(x: 1, y: 0))
        path.addLine(to: CGPoint(x: 1, y: geo.size.height))
      }
      .stroke(PhoneTheme.sub, style: StrokeStyle(lineWidth: 2, lineCap: .round, dash: [0.1, 4.5]))
    }
    .accessibilityHidden(true)
  }
}

private struct PlanNote: View {
  let title, text: String

  var body: some View {
    HStack(alignment: .top, spacing: 11) {
      Image(systemName: "info.circle").phoneType(19, .semibold).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 3) {
        Text(title).phoneType(16.6, .bold, tight: 0.02).foregroundStyle(PhoneTheme.boxInk)
        Text(text).phoneType(15.3)
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .foregroundStyle(PhoneTheme.unsureInk)
    .padding(.horizontal, 14).padding(.vertical, 13)
    .background(PhoneTheme.unsure, in: RoundedRectangle(cornerRadius: 17))
    .padding(.vertical, 8)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("phone-plan-note")
  }
}

/// The lines of a trip, in order.
private struct PlanBadges: View {
  let trip: CityPlanner.Trip
  let lines: CityLines

  var body: some View {
    HStack(spacing: 6) {
      if trip.rides.isEmpty { Image(systemName: "figure.walk").phoneType(20, .semibold).frame(width: 42, height: 38).background(PhoneTheme.well, in: RoundedRectangle(cornerRadius: 11)) }
      ForEach(Array(trip.rides.enumerated()), id: \.offset) { i, ride in
        if i > 0 { Image(systemName: "arrow.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(PhoneTheme.sub) }
        PhoneBadge(badge: lines.style(ride), text: 21, width: 42, height: 38)
      }
    }
    .accessibilityHidden(true)
  }
}

private struct PlanRow: View {
  let trip: CityPlanner.Trip
  let words: PlanWords.Choice
  let lines: CityLines

  private var tone: Color {
    switch words.tone { case .safe: PhoneTheme.live; case .tight: Theme.adaptive(0x813c00, dark: 0xffcf9a); case .unconfirmed: PhoneTheme.sub }
  }

  var body: some View {
    HStack(spacing: 8) {
      SideBySide(spacing: 12, stackedSpacing: 8) {
        PlanBadges(trip: trip, lines: lines)
        VStack(alignment: .leading, spacing: 3) {
          Text(words.times).phoneType(17.2, .bold, tight: 0.023).monospacedDigit()
          Text(words.what).phoneType(14.6).foregroundStyle(PhoneTheme.sub)
          Text(words.last).phoneType(15.6, .bold, tight: 0.018).foregroundStyle(tone)
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      Image(systemName: "chevron.right").font(.system(size: 13, weight: .bold)).foregroundStyle(PhoneTheme.chevron)
    }
    .padding(.vertical, 14)
    .contentShape(.rect)
  }
}

/// From door to door, with a time at each step.
private struct PlanSteps: View {
  let steps: [PlanWords.Step]
  let lines: CityLines
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    VStack(spacing: 0) {
      ForEach(steps) { step in
        HStack(spacing: 11) {
          Group {
            if let ride = step.ride { PhoneBadge(badge: lines.style(ride), text: 21, width: 42, height: 38) } else {
              Circle().strokeBorder(PhoneTheme.action, lineWidth: 3).background(Circle().fill(PhoneTheme.paper)).frame(width: 13, height: 13).frame(minWidth: 42)
            }
          }
          .accessibilityHidden(true)
          SideBySide(spacing: 8, stackedSpacing: 2) {
            VStack(alignment: .leading, spacing: 2) {
              Text(step.title).phoneType(16.3, .bold, tight: 0.02)
              Text(step.text).phoneType(14.6).foregroundStyle(PhoneTheme.sub)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(riderClock(step.at)).phoneType(15.7, .bold).monospacedDigit().fixedSize()
          }
        }
        .padding(.vertical, 6)
        .frame(minHeight: 57)
        .accessibilityElement(children: .combine)
      }
    }
    .background(alignment: .leading) { if !typeSize.isAccessibilitySize { Dots().frame(width: 2).padding(.vertical, 29).padding(.leading, 20) } }
    .accessibilityIdentifier("phone-steps")
  }
}

/// A trip that leaves now: its rides, and the change between them.
private struct PlanLegs: View {
  let trip: CityPlanner.Trip
  let lines: CityLines
  let now: Double
  let open: ((title: String, text: String)) -> Void
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let rides = trip.rides, change = PlanChange(trip)
    VStack(alignment: .leading, spacing: 0) {
      if let first = trip.legs.first, first.walking, let ride = rides.first {
        walk(first, "Walk \(first.minutes) min to \(ride.from)", (first.startAt ?? now) <= now + 30 ? "Leave now" : "Leave \(riderClock(trip.sets))")
      }
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(rides.enumerated()), id: \.offset) { i, ride in
          if i == 1, let change { box(change) }
          leg(ride, first: i == 0)
        }
        if let last = trip.legs.last, last.walking { walk(last, "\(PlanWords.wayOut(last))\(rides.isEmpty ? " there" : "")", "") }
        HStack(spacing: 11) {
          Circle().strokeBorder(PhoneTheme.spine, lineWidth: 4).background(Circle().fill(.white)).frame(width: 17, height: 17).padding(.horizontal, 12.5)
          Text(rides.last?.scheduled == true ? "Scheduled arrival" : "Arrive").phoneType(16, .semibold).frame(maxWidth: .infinity, alignment: .leading)
          Text(rides.last.map { PlanWords.time($0, trip.ends) } ?? riderClock(trip.ends)).phoneType(17.6, .bold, tight: 0.025).monospacedDigit()
        }
        .frame(minHeight: 46)
        .accessibilityElement(children: .combine)
      }
      .background(alignment: .leading) {
        if !rides.isEmpty, !typeSize.isAccessibilitySize { PhoneTheme.spine.frame(width: 5).padding(.vertical, 26).padding(.leading, 18.5).accessibilityHidden(true) }
      }
    }
  }

  private func walk(_ leg: CityPlanner.Leg, _ words: String, _ side: String) -> some View {
    HStack(spacing: 11) {
      Image(systemName: "figure.walk").phoneType(17, .semibold).frame(width: 42, height: 30).background(PhoneTheme.paper).accessibilityHidden(true)
      Text(words).phoneType(15.3).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
      if !side.isEmpty { Text(side).phoneType(15.3, .bold) }
    }
    .foregroundStyle(PhoneTheme.sub)
    .frame(minHeight: 44)
    .accessibilityElement(children: .combine)
  }

  private func leg(_ ride: CityPlanner.Leg, first: Bool) -> some View {
    let sign = shortSign(ride.destination), under = PlanWords.under(ride, first: first), time = PlanWords.time(ride, ride.startAt)
    return Button { open(PlanWords.about(ride)) } label: {
      HStack(spacing: 11) {
        PhoneBadge(badge: lines.style(ride), text: 21, width: 42, height: 38)
        SideBySide(spacing: 8, stackedSpacing: 2) {
          VStack(alignment: .leading, spacing: 3) {
            Text(sign).phoneType(17.6, .bold, tight: 0.025)
            Text(under).phoneType(14.6).foregroundStyle(PhoneTheme.sub)
          }
          .multilineTextAlignment(.leading)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
          Text(time).phoneType(17.6, .bold, tight: 0.025).monospacedDigit().fixedSize()
        }
        Image(systemName: "chevron.right").font(.system(size: 13, weight: .bold)).foregroundStyle(PhoneTheme.chevron)
      }
      .padding(.vertical, 8)
      .frame(minHeight: 62)
      .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(["\(lines.name(ride)) to \(sign)", under, time.replacingOccurrences(of: "~", with: "about ")].joined(separator: ", "))
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("phone-leg")
  }

  private func box(_ change: PlanChange) -> some View {
    let (ink, back, symbol) = switch change.state {
    case .safe: (PhoneTheme.goodInk, PhoneTheme.good, "arrow.left.arrow.right")
    case .tight: (PhoneTheme.warnInk, PhoneTheme.warn, "exclamationmark.triangle")
    case .unconfirmed: (PhoneTheme.unsureInk, PhoneTheme.unsure, "info.circle")
    }
    return Button { open(PlanWords.about(change)) } label: {
      HStack(spacing: 8) {
        VStack(alignment: .leading, spacing: 5) {
          SideBySide(spacing: 5, stackedSpacing: 2) {
            Text(change.from.to).phoneType(17, .bold, tight: 0.02).frame(maxWidth: .infinity, alignment: .leading)
            Text(PlanWords.time(change.from, change.arrive)).phoneType(17, .bold, tight: 0.025).monospacedDigit().fixedSize()
          }
          HStack(spacing: 6) {
            Image(systemName: symbol).phoneType(15, .bold).accessibilityHidden(true)
            Text(change.title).phoneType(16.3, .bold, tight: 0.02)
          }
          .foregroundStyle(ink)
          Text(change.reason).phoneType(14.6).foregroundStyle(PhoneTheme.boxSub)
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        Image(systemName: "chevron.right").font(.system(size: 13, weight: .bold)).foregroundStyle(PhoneTheme.boxSub)
      }
      .foregroundStyle(PhoneTheme.boxInk)
      .padding(.horizontal, 15).padding(.vertical, 12)
      .background(back, in: RoundedRectangle(cornerRadius: 17))
      .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .padding(.vertical, 6)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("phone-change")
  }
}
