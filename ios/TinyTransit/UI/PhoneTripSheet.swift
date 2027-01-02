import SwiftUI

/// Where the rider is among the sheets of a trip under way.
enum PhoneTripPage: Hashable {
  case ride
  /// A ride that may have gone, and with `next` the trip on the one after it.
  case change(TripChange.Of, next: Bool)
  /// The link to the ride.
  case share
  case finished
}

/// A trip under way on the phone's new home: what to do next, what may have to change, and its end.
struct PhoneTripSheet: View {
  /// The rider's Lock Screen card.
  enum Updates: Equatable {
    /// Sent while the phone is locked, which the rider is asked about for each trip.
    case on, refused
    /// Only what the phone counts down by itself.
    case local(shown: Bool)
  }

  let page: PhoneTripPage
  /// Another screen's sheet is over this one.
  let covered: Bool
  let journey: CityJourney
  let lines: CityLines
  let fresh: PhoneFresh
  let lost: Bool
  let now: Double
  let updates: Updates
  let layout: PhoneLayout
  let safe: EdgeInsets
  let settled: (Double) -> Void
  let go: (PhoneTripPage) -> Void
  let back: () -> Void
  let press: (PhoneTrip.Does) -> Void
  let accept: (TripChange.Of) -> Void
  let changeUpdates: () -> Void
  let stop: () -> Void
  let reconnect: () -> Void
  let credits: () -> Void
  let share: RideShare
  /// What a link would be for, with word of its vehicle.
  let shared: SharedRide?

  /// How asking for live times again went.
  private enum Tried { case no, waiting, failed }
  @State private var tried = Tried.no
  @State private var content = 0.0
  @State private var head = PhoneSheetMetrics.stopHeader
  /// What stays under the content: "Stop trip", so that it is never below the edge, and the credits.
  @State private var foot = 45.0
  @State private var presses = PhonePress()
  @State private var showsRest = false
  @AccessibilityFocusState private var focus: String?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var form: PhoneLayout.Form { layout.form }
  private var height: Double { layout.trip(content: content + head + foot) }
  /// An iPad has no Island.
  private var card: String { UIDevice.current.userInterfaceIdiom == .pad ? "Lock Screen" : "Lock Screen & Island" }
  private var name: String { journey.pair?.to.name ?? "" }
  /// While they are asked for again, the saved times stay.
  private var old: Bool { lost || (tried == .waiting && journey.feed == .waiting) }

  var body: some View {
    PhoneSheet(form: form, onTop: !covered, top: safe.top, height: height, range: nil, dragged: { _ in }, lowers: true, hints: true) {
      header.modifier(OneColumn(on: form == .tall))
        .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { head = $0 }
    } content: {
      VStack(alignment: .leading, spacing: 0) {
        switch page {
        case .ride: if let trip = journey.selected { ride(trip) }
        case .change(let of, let next): if let trip = journey.selected { change(trip, of, next) }
        case .share: PhoneShare(share: share, ride: shared, now: now, focus: focusOn)
        case .finished: PhoneAction("Back to map", id: "phone-trip-done", action: back)
        }
      }
      .padding(.bottom, 12)
      .modifier(OneColumn(on: form == .tall))
      .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { content = $0 + PhoneSheetMetrics.top }
    } footer: {
      VStack(spacing: 0) {
        if page == .ride, journey.selected != nil {
          PhoneAction("Stop trip", kind: .grave, id: "phone-stop-trip", action: stop).modifier(OneColumn(on: form == .tall))
        }
        PhoneTheme.rule.frame(height: 1)
        PhoneCredits(all: credits)
      }
      .padding(.bottom, max(8, safe.bottom - 10))
      .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { foot = $0 }
    }
    .frame(width: form == .side ? layout.page : layout.screen.width, height: layout.screen.height, alignment: .bottom)
    .foregroundStyle(PhoneTheme.ink)
    .onChange(of: height, initial: true) { _, height in settled(height) }
    .onChange(of: page, initial: true) { _, _ in focusOn("title") }
    .onChange(of: journey.feed) { _, feed in
      guard tried == .waiting, feed != .waiting else { return }
      tried = lost ? .failed : .no
      if !lost { focusOn("onward") }
    }
    .onChange(of: lost) { _, lost in if !lost, tried == .failed { tried = .no } }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("phone-trip")
    .accessibilityAction(.escape, back)
  }

  /// A moment later, when it is on screen.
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
        Text(page == .finished ? "Trip complete" : page == .share ? "Watch My Train" : name).phoneType(form == .phone ? 26.4 : form == .tall ? 25.3 : 23.7, .bold, tight: 0.035, as: .title2)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityAddTraits(.isHeader)
          .accessibilityFocused($focus, equals: "title")
          .accessibilityIdentifier("phone-trip-title")
        status
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      switch page {
      case .ride: PhoneRound(symbol: "xmark", label: "Close trip", action: back)
      case .share: PhoneRound(symbol: "xmark", label: "Close sharing", action: back)
      case .change: PhoneRound(symbol: "chevron.left", label: "Back to your trip", action: back)
      case .finished: PhoneRound(symbol: "xmark", label: "Close", action: back)
      }
    }
    .frame(minHeight: PhoneSheetMetrics.stopHeader)
  }

  @ViewBuilder private var status: some View {
    if page == .finished {
      words("Tracking, live updates and sharing have ended.")
    } else if page == .share {
      words("One read-only link for this ride.")
    } else if let trip = journey.selected, let ride = PhoneTrip.ride(trip, journey.progress), !journey.off {
      if journey.feed == .waiting, tried == .no {
        words("Checking live times…")
      } else if ride.scheduled == true {
        words("From the timetable · \(updates == .on ? "Updates on" : "Local guidance")")
      } else {
        PhoneStatus(status: fresh.status(ride), before: journey.saysRestored(at: now) ? "Trip restored" : nil, after: updates == .on ? "Updates on" : "Local guidance")
      }
    } else {
      words("On foot")
    }
  }

  private func words(_ text: String) -> some View {
    Text(text).phoneType(13.8).foregroundStyle(PhoneTheme.sub).fixedSize(horizontal: false, vertical: true)
  }

  // MARK: - What to do next

  @ViewBuilder private func ride(_ trip: CityPlanner.Trip) -> some View {
    let words = PhoneTrip(trip, journey.progress, off: journey.off, to: name, now: now)
    let (own, connection) = (journey.change(.own, now: now), journey.change(.connection, now: now))
    let off = own?.off == true ? own : nil, later = connection?.off == true ? connection : nil, passes = journey.skipsExit
    let noun = words.ride.map(PhoneTrip.noun) ?? "train", small = off == nil ? words.small : "From \(words.ride?.from ?? "")"
    HStack(spacing: 13) {
      if let ride = words.ride {
        PhoneBadge(badge: lines.style(ride), text: 24, width: 43.6, height: 38.4)
      } else {
        Image(systemName: "figure.walk").phoneType(22, .semibold).frame(width: 40, height: 38).background(PhoneTheme.well, in: RoundedRectangle(cornerRadius: 12))
          .accessibilityHidden(true)
      }
      VStack(alignment: .leading, spacing: 4) {
        Text(words.ride.map { shortSign($0.destination) } ?? name).phoneType(19, .bold, tight: 0.03)
        Text(small).phoneType(14.6).foregroundStyle(PhoneTheme.sub)
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.vertical, 13)
    .frame(minHeight: 78)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel([words.ride.map { "\(lines.name($0)) to \(shortSign($0.destination))" } ?? name, small].joined(separator: ", "))
    // Here rather than on the box below, which is another view for each thing it says.
    .onChange(of: journey.offWords) { _, said in if let said { AccessibilityNotification.Announcement(said).post() } }
    .onChange(of: words.title) { _, title in AccessibilityNotification.Announcement(title).post() }
    Group {
      if let passes {
        TripFact(kind: .warn, title: "This \(noun) skips \(passes)", lines: ["Ask the driver for the closest stop", old ? "Using saved times" : "Tracking this trip"])
      } else if let off {
        let another = off.trip == nil ? "No later \(noun) in sight yet" : "Arrival depends on another \(noun)"
        TripFact(kind: .warn, title: old ? "Using saved times" : calledOff(off, trip), lines: [old ? calledOff(off, trip) : another, old ? "Check station displays" : "Tracking this trip"])
      } else if old {
        TripFact(kind: .warn, title: "Using saved times", lines: [words.title, later.map { "Connecting \(calledOff($0, trip))" } ?? "", "Last confirmed · Check station displays"])
      } else if let later {
        TripFact(kind: .warn, title: words.title, lines: ["Connecting \(calledOff(later, trip))", "Arrival depends on your connection"])
      } else {
        TripFact(kind: .good, title: words.title, lines: [
          connection == nil ? words.arrive : "Arrival depends on your connection", updates == .refused ? "Notifications off · Guidance stays here" : "Tracking this trip",
        ])
      }
    }
    if old {
      if tried != .no {
        Text(tried == .waiting ? "Reconnecting…" : "Still no live times. Your trip goes on by the saved ones.").phoneType(14.6).foregroundStyle(PhoneTheme.sub)
          .fixedSize(horizontal: false, vertical: true)
      }
      PhoneAction("Reconnect", id: "phone-reconnect") {
        guard tried != .waiting else { return }
        tried = .waiting
        reconnect()
      }
      .opacity(tried == .waiting ? 0.6 : 1)
    }
    PhoneAction(words.press, kind: old || off != nil ? .soft : .main, id: "phone-onward") {
      if let does = presses.press(words.does, at: ProcessInfo.processInfo.systemUptime) { press(does) }
    }
    .accessibilityFocused($focus, equals: "onward")
    .onChange(of: words.does, initial: true) { _, does in presses.says(does, at: ProcessInfo.processInfo.systemUptime) }
    if let own, let next = own.trip?.legs[own.step], let at = next.startAt, let missed = words.ride {
      PhoneChoice(symbol: "arrow.left.arrow.right", title: off == nil ? "Missed the \(PhoneTrip.noun(missed))?" : "Take another \(PhoneTrip.noun(missed))", sub: "Next \(PhoneTrip.noun(next)) · \(clockAndHalf(at))", id: "phone-own") { go(.change(.own, next: false)) }
    }
    if let later {
      let after = later.trip?.legs[later.step]
      PhoneChoice(symbol: "arrow.left.arrow.right", title: "Check my connection", sub: after.flatMap { ride in ride.startAt.map { "Next \(PhoneTrip.noun(ride)) · \(clockAndHalf($0))" } } ?? "No later one in sight yet",
                  id: "phone-connection") { go(.change(.connection, next: false)) }
    } else if let connection, let arrive = connection.arrive {
      PhoneChoice(symbol: "arrow.left.arrow.right", title: "Check my connection", sub: "New arrival · \(clockAndHalf(arrive))", id: "phone-connection") { go(.change(.connection, next: false)) }
    }
    if share.isOn, words.stage != .off, off == nil {
      PhoneChoice(symbol: "square.and.arrow.up", title: "Watch My Train", id: "phone-share") { go(.share) }
    }
    updatesRow
    // For a rider who pressed the main button too early.
    if journey.progress.step > 0 || journey.progress.aboard {
      PhoneChoice(symbol: "arrow.uturn.backward", title: "Undo last step", id: "phone-undo") { journey.stepBack() }
    }
    PhoneChoice(symbol: "list.bullet", title: showsRest ? "Hide the rest of the trip" : "See the rest of the trip", id: "phone-rest") { showsRest.toggle() }
      .accessibilityValue(showsRest ? "Expanded" : "Collapsed")
    if showsRest { rest(trip) }
  }

  // MARK: - The rest of the trip

  /// Where the next vehicle is, the stops ahead while on board, and every part still to come.
  @ViewBuilder private func rest(_ trip: CityPlanner.Trip) -> some View {
    let step = journey.progress.step, aboard = journey.progress.aboard
    if let next = trip.legs.dropFirst(step).first(where: { !$0.walking }), let seen = next.trainNow(aboard: aboard, now: now, badge: lines.name(next)) {
      restRow(seen.title, seen.detail, nil)
    }
    ForEach(Array(trip.legs.indices.dropFirst(step)), id: \.self) { i in
      let part = trip.legs[i]
      if part.walking {
        restRow("Walk to \(part.to)", "\(part.minutes) min · \(TripStage.miles(part.metres))", part.startAt)
      } else if i == step, aboard {
        let ahead = (part.calls ?? []).filter { $0.passed > now }
        ForEach(ahead.indices, id: \.self) { n in
          restRow(ahead[n].name, n == ahead.count - 1 ? "Get off here" : n == 0 ? "Next stop" : "", ahead[n].at > now ? ahead[n].at : nil)
        }
      } else {
        restRow("\(lines.name(part)) to \(shortSign(part.destination))", "From \(part.from) to \(part.to)", part.startAt)
      }
    }
  }

  private func restRow(_ title: String, _ sub: String, _ at: Double?) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      VStack(alignment: .leading, spacing: 3) {
        Text(title).phoneType(16.3, .semibold, tight: 0.014)
        if !sub.isEmpty { Text(sub).phoneType(14.6).foregroundStyle(PhoneTheme.sub) }
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
      if let at { Text(clockAndHalf(at)).phoneType(15.4, .semibold) }
    }
    .padding(.vertical, 10)
    .frame(minHeight: 49)
    .overlay(alignment: .bottom) { PhoneTheme.rule.frame(height: 1) }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("phone-rest-row")
  }

  private func calledOff(_ change: TripChange, _ trip: CityPlanner.Trip) -> String { PhoneTrip.off(trip.legs[change.step], skips: journey.off(change.step)?.skips) }

  @ViewBuilder private var updatesRow: some View {
    switch updates {
    case .on: PhoneChoice(symbol: UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone", title: card, id: "phone-updates", action: changeUpdates)
    case .refused: PhoneChoice(symbol: "bell", title: "Trip updates", sub: "Notifications are off", id: "phone-updates", action: changeUpdates)
    case .local(let shown): PhoneChoice(symbol: UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone", title: card, sub: shown ? "On" : "Off", id: "phone-updates", action: changeUpdates)
    }
  }

  // MARK: - A ride that may have to change

  @ViewBuilder private func change(_ trip: CityPlanner.Trip, _ of: TripChange.Of, _ next: Bool) -> some View {
    if let change = journey.change(of, now: now), trip.legs.indices.contains(change.step), let at = trip.legs[change.step].startAt {
      let ride = trip.legs[change.step], other = change.trip, shown = next ? other ?? trip : trip, taken = shown.legs[change.step]
      let board = clockAndHalf(at)
      VStack(alignment: .leading, spacing: 0) {
        if let before = shown.legs[..<change.step].last(where: { !$0.walking }) {
          let boarded = journey.progress.aboard && journey.progress.step < change.step
          leg(before, "\(boarded ? "Boarded at" : "From") \(before.from)")
        }
        ChangeBox(look: next ? .next : change.missed ? .missed : .unsure, place: ride.from, arrive: change.arrive.map(clockAndHalf),
                  title: title(change, next: next, ride: ride, board: board, taken: taken), why: why(change, next: next, ride: ride, board: board, first: shown.legs[..<change.step].allSatisfy(\.walking)))
        leg(taken, next ? "From \(taken.from)\(taken.scheduled == true ? " · Scheduled" : "")" : change.off ? journey.off(change.step)?.skips.map { "Skips \($0)" } ?? "Canceled · \(ride.from)" : change.missed ? (at < now ? "Departed · \(ride.from)" : "Leaves too soon") : "Not confirmed · \(ride.from)")
        if next, let end = shown.arriveAt {
          HStack(spacing: 11) {
            Circle().strokeBorder(PhoneTheme.spine, lineWidth: 4).background(Circle().fill(.white)).frame(width: 17, height: 17).padding(.horizontal, 12)
            Text("Arrive at \(name)").phoneType(16, .semibold).frame(maxWidth: .infinity, alignment: .leading)
            Text(clockAndHalf(end)).phoneType(17.6, .bold, tight: 0.025)
          }
          .frame(minHeight: 46)
          .accessibilityElement(children: .combine)
        }
      }
      .background(alignment: .leading) { PhoneTheme.spine.frame(width: 5).padding(.vertical, 30).padding(.leading, 18).accessibilityHidden(true) }
      if let other, let start = other.legs[change.step].startAt {
        let noun = PhoneTrip.noun(other.legs[change.step])
        if next {
          PhoneAction("Use the \(clockAndHalf(start)) \(noun)", id: "phone-use") { accept(of) }
        } else {
          PhoneAction("See next \(noun) · \(clockAndHalf(start))", id: "phone-see") { go(.change(of, next: true)) }
        }
      } else {
        Text("No later \(PhoneTrip.noun(ride)) is in sight yet.").phoneType(16).foregroundStyle(PhoneTheme.sub).padding(.vertical, 12)
      }
    } else {
      if old {
        TripFact(kind: .warn, title: "Using saved times", lines: ["Check station displays"])
      } else {
        TripFact(kind: .good, title: "Nothing to change now", lines: ["Your trip has the latest times."])
      }
      PhoneAction("Back to your trip", id: "phone-keep", action: back)
    }
  }

  private func title(_ change: TripChange, next: Bool, ride: CityPlanner.Leg, board: String, taken: CityPlanner.Leg) -> String {
    if next { return "Board at \(taken.startAt.map(clockAndHalf) ?? "")" }
    if change.off { return PhoneTrip.off(ride, skips: journey.off(change.step)?.skips) }
    if change.arrive != nil { return change.missed ? "Connection missed" : "Connection unconfirmed" }
    return change.missed ? "The \(board) has left" : "The \(board) may have left"
  }

  private func why(_ change: TripChange, next: Bool, ride: CityPlanner.Leg, board: String, first: Bool) -> String {
    if next { return "Your trip changes only if you use this one." }
    if change.off { return journey.off(change.step)?.skips.map { "This \(PhoneTrip.noun(ride)) won’t stop at \($0)." } ?? "This \(PhoneTrip.noun(ride)) won’t run." }
    if !change.missed { return "Check departures at the station." }
    return change.arrive != nil && !first ? "The \(board) \(PhoneTrip.noun(ride)) leaves before you arrive." : "It was due to leave \(ride.from) at \(board)."
  }

  private func leg(_ ride: CityPlanner.Leg, _ under: String) -> some View {
    HStack(spacing: 11) {
      PhoneBadge(badge: lines.style(ride), text: 24, width: 43.6, height: 38.4)
      SideBySide(spacing: 8, stackedSpacing: 2) {
        VStack(alignment: .leading, spacing: 4) {
          Text(shortSign(ride.destination)).phoneType(19, .bold, tight: 0.03)
          Text(under).phoneType(14.6).foregroundStyle(PhoneTheme.sub)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        if let at = ride.startAt { Text(clockAndHalf(at)).phoneType(17.6, .bold, tight: 0.025).fixedSize() }
      }
    }
    .padding(.vertical, 8)
    .frame(minHeight: 71)
    .accessibilityElement(children: .combine)
  }
}

// MARK: - Its parts

/// In the middle of an upright iPad's wide sheet, no wider than is easy to read.
private struct OneColumn: ViewModifier {
  let on: Bool

  func body(content: Content) -> some View {
    if on { content.frame(maxWidth: 620).frame(maxWidth: .infinity) } else { content }
  }
}

/// What counts now, with a check, or with a warning when it is from before the signal went.
private struct TripFact: View {
  enum Kind { case good, warn }
  let kind: Kind
  let title: String
  let lines: [String]

  var body: some View {
    let (ink, back) = kind == .good ? (PhoneTheme.goodInk, PhoneTheme.good) : (PhoneTheme.warnInk, PhoneTheme.warn), lines = lines.filter { !$0.isEmpty }
    HStack(alignment: .top, spacing: 11) {
      Image(systemName: kind == .good ? "checkmark.circle" : "exclamationmark.triangle").phoneType(20, .semibold).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 5) {
        Text(title).phoneType(17, .bold, tight: 0.022)
        if let first = lines.first { Text(first).phoneType(15.5, .semibold) }
        ForEach(lines.dropFirst(), id: \.self) { Text($0).phoneType(14, .semibold).padding(.top, 2) }
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .foregroundStyle(ink)
    .padding(.horizontal, 14).padding(.vertical, 15)
    .background(back, in: RoundedRectangle(cornerRadius: 17))
    .padding(.top, 6).padding(.bottom, 6)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("phone-fact")
  }
}

/// A ride that is gone or may be, or the one in its place.
private struct ChangeBox: View {
  enum Look { case missed, unsure, next }
  let look: Look
  let place: String
  let arrive: String?
  let title, why: String

  var body: some View {
    let (ink, back, symbol) = switch look {
    case .missed: (PhoneTheme.warnInk, PhoneTheme.warn, "exclamationmark.triangle")
    case .unsure: (PhoneTheme.unsureInk, PhoneTheme.unsure, "info.circle")
    case .next: (PhoneTheme.goodInk, PhoneTheme.good, "arrow.left.arrow.right")
    }
    VStack(alignment: .leading, spacing: 5) {
      SideBySide(spacing: 5, stackedSpacing: 2) {
        Text(place).phoneType(18, .bold, tight: 0.02).frame(maxWidth: .infinity, alignment: .leading)
        if let arrive { Text(arrive).phoneType(17.6, .bold, tight: 0.025).fixedSize() }
      }
      HStack(spacing: 6) {
        Image(systemName: symbol).phoneType(16, .bold).accessibilityHidden(true)
        Text(title).phoneType(16.6, .bold, tight: 0.02)
      }
      .foregroundStyle(ink)
      Text(why).phoneType(14.6).foregroundStyle(PhoneTheme.boxSub)
    }
    .fixedSize(horizontal: false, vertical: true)
    .foregroundStyle(PhoneTheme.boxInk)
    .padding(.horizontal, 15).padding(.vertical, 13)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(back, in: RoundedRectangle(cornerRadius: 17))
    .padding(.vertical, 6)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("phone-change")
  }
}

/// A button as wide as the sheet.
struct PhoneAction: View {
  enum Kind { case main, soft, grave }
  let words: String
  let kind: Kind
  let symbol: String?
  let id: String
  let action: () -> Void

  init(_ words: String, kind: Kind = .main, symbol: String? = nil, id: String, action: @escaping () -> Void) {
    (self.words, self.kind, self.symbol, self.id, self.action) = (words, kind, symbol, id, action)
  }

  var body: some View {
    Button(action: action) {
      HStack(spacing: 9) {
        Text(words).phoneType(16.6, .bold, tight: 0.018).multilineTextAlignment(.center)
        if let symbol { Image(systemName: symbol).phoneType(15, .bold).accessibilityHidden(true) }
      }
        .padding(14)
        .frame(maxWidth: .infinity, minHeight: kind == .main ? 54 : 52)
        .foregroundStyle(kind == .main ? PhoneTheme.onAction : kind == .soft ? PhoneTheme.action : PhoneTheme.danger)
        .background(kind == .main ? PhoneTheme.action : PhoneTheme.well, in: RoundedRectangle(cornerRadius: 17))
        .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .padding(.vertical, 6)
    .accessibilityIdentifier(id)
  }
}

/// A row that opens something, under a line of its own.
struct PhoneChoice: View {
  let symbol, title: String
  var sub = ""
  let id: String
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: 13) {
        Image(systemName: symbol).phoneType(18, .semibold).foregroundStyle(PhoneTheme.action).frame(minWidth: 22)
        VStack(alignment: .leading, spacing: 4) {
          Text(title).phoneType(17, .bold, tight: 0.019).foregroundStyle(PhoneTheme.ink)
          if !sub.isEmpty { Text(sub).phoneType(14.6).foregroundStyle(PhoneTheme.sub) }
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
    .overlay(alignment: .bottom) { PhoneTheme.rule.frame(height: 1) }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(sub.isEmpty ? title : "\(title), \(sub)")
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier(id)
  }
}

// MARK: - Around it

/// What the rider is asked about a trip.
enum PhoneTripAlert: Hashable { case updates, noUpdates, stop, replace }

struct PhoneTripRoute: Equatable {
  let id: String
  let vehicles, lines: [String]
  let step: Int
}

/// What a trip under way needs of the rest of the screen, and its questions. On its own, as the compiler gives up on a longer chain.
struct PhoneTripChanges: ViewModifier {
  let on: Bool
  /// The map is there.
  let ready: Bool
  let trip: PhoneTripRoute?
  /// The sheet's, and 0 without it.
  let height: Double
  @Binding var page: PhoneTripPage
  @Binding var alert: PhoneTripAlert?
  let journey: CityJourney
  let restore: () -> Void
  let draw: () -> Void
  let fit: () -> Void
  let answer: (PhoneTripAlert, Bool) -> Void
  let ended: () -> Void

  func body(content: Content) -> some View {
    content
      .onChange(of: on, initial: true) { _, on in
        journey.asks = on
        // Without these sheets there is no way back to it.
        if !on { journey.aside = false }
      }
      .onChange(of: on && ready, initial: true) { _, ready in if ready { restore() } }
      .onChange(of: trip, initial: true) { _, _ in draw() }
      // A sheet that opens is measured twice in one frame, and SwiftUI tells of only the first. This has the last.
      .task(id: height) {
        guard height > 0, (try? await Task.sleep(for: .milliseconds(50))) != nil else { return }
        fit()
      }
      // Also one from the other map, which was asked before this one was here.
      .onChange(of: journey.replacements, initial: true) { _, _ in if journey.replacing != nil { alert = .replace } }
      .onChange(of: journey.phase) { _, phase in
        guard phase != .active else { return }
        // A question about a trip goes with it, or it would end the next one.
        (alert, journey.replacing) = (nil, nil)
        if page != .finished { page = .ride }
        UserDefaults.standard.removeObject(forKey: ActivityPush.key)
        ended()
      }
      .onChange(of: journey.shownPair != nil) { _, shown in if shown { page = .ride } }
      .alert(title, isPresented: Binding(get: { alert != nil }, set: { if !$0 { alert = nil } }), presenting: alert) { alert in
        switch alert {
        case .updates:
          Button("Allow updates") { answer(alert, true) }
          Button("Continue without updates", role: .cancel) { answer(alert, false) }
        case .noUpdates:
          Button("Turn off updates", role: .destructive) { answer(alert, true) }
          Button("Cancel", role: .cancel) { answer(alert, false) }
        case .stop:
          Button("Stop trip", role: .destructive) { answer(alert, true) }
          Button("Cancel", role: .cancel) { answer(alert, false) }
        case .replace:
          Button(journey.replacing?.trip == nil ? "Plan another trip" : "Start this trip", role: .destructive) { answer(alert, true) }
          Button("Cancel", role: .cancel) { answer(alert, false) }
        }
      } message: { alert in
        switch alert {
        case .updates: Text("Show changes on your Lock Screen for this trip only. No background location needed.")
        case .noUpdates: Text("Guidance stays here.")
        case .stop: Text("Trip updates and ride links will end.")
        case .replace: Text("Your current updates and ride link will end.")
        }
      }
  }

  private var title: String {
    switch alert {
    case .updates: "Trip updates"
    case .noUpdates: "Turn off trip updates?"
    case .stop: "Stop tracking?"
    case .replace: "Replace active trip?"
    case nil: ""
    }
  }
}
