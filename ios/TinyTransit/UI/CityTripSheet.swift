import SwiftUI

/// The colour of a stage or a headline.
private func color(_ tone: TripStage.Tone) -> Color {
  switch tone {
  case .plain: Theme.ink
  case .good: Theme.live
  case .hurry: Theme.now
  }
}

@MainActor private func arrival(_ trip: CityPlanner.Trip, _ journey: CityJourney) -> String {
  let at = if let known = trip.arriveAt { known } else { journey.estimatedAt + Double(trip.minutes * 60) }
  return "Arrive \(clockTime(at))"
}

/// The ways to make a trip on All SF, soonest first. The open one is drawn on the map and starts with one tap.
struct CityOptionsSheet: View {
  let journey: CityJourney
  let lines: CityLines
  let now: Double
  let part: SheetPart
  let close: () -> Void
  let start: () -> Void
  /// Saves the open trip as a commute, on the phone's new home.
  var save: (() -> Void)?
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    if part == .header { header } else { list }
  }

  // MARK: - The top

  private var header: some View {
    SheetHeader(title: journey.pair?.to.name ?? "Trip options", closeLabel: "Close trip", closeID: "city-end", close: close) {
      if let pair = journey.pair {
        Button { journey.picker = .from } label: {
          HStack(spacing: 6) {
            Text("from \(pair.from.name)").lineLimit(typeSize.isAccessibilitySize ? 3 : 1).multilineTextAlignment(.leading)
            Image(systemName: "pencil").font(.system(size: 13, weight: .bold))
          }
          .font(.rowDetail).foregroundStyle(Theme.muted)
          .padding(.vertical, 8)
          .contentShape(.rect)
        }
        .buttonStyle(PressScale())
        .padding(.vertical, -6)
        .accessibilityLabel("Starting point, \(pair.from.name)")
        .accessibilityHint("Changes the trip")
        .accessibilityIdentifier("route")
      }
    }
  }

  // MARK: - The options

  /// The trip in hand is listed even before the planner has answered again.
  private var trips: [CityPlanner.Trip] {
    if journey.trips.isEmpty, let selected = journey.selected { return [selected] }
    return journey.trips
  }

  private var open: Int? {
    guard let selected = journey.selected else { return nil }
    return trips.firstIndex(of: selected) ?? trips.firstIndex { $0.follows(selected) }
  }

  @ViewBuilder private var list: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let notice = journey.notice {
        Text(notice).font(.rowDetail).foregroundStyle(Theme.text).padding(.bottom, 10)
          .onAppear { AccessibilityNotification.Announcement(notice).post() }
      }
      if let after = later {
        Text("After \(clockAndHalf(after))").font(.rowTitle).foregroundStyle(Theme.ink).padding(.horizontal, 14).padding(.bottom, 10)
          .accessibilityIdentifier("leave-after")
      }
      if journey.loading, trips.isEmpty {
        EmptyState(text: "Looking for trips…", busy: true)
      } else if trips.isEmpty {
        EmptyState(text: empty, action: "Change places") { journey.picker = .to }
      }
      // Each row holds its own trip. One that looked its trip up by index would read past the
      // end when the list empties under it, as it does on leaving the trip.
      let open = open
      ForEach(Array(trips.enumerated()), id: \.offset) { i, trip in
        option(trip, open: i == open)
        if i != open, i + 1 != open, i + 1 < trips.count { Hairline().padding(.horizontal, 14) }
      }
      if journey.riding != nil {
        Button("Other trips") { journey.showOptions() }.buttonStyle(.quiet).padding(.top, 14)
      }
    }
    .padding(.horizontal, -14)
    .padding(.horizontal, trips.isEmpty ? 14 : 0)
  }

  /// The commute's time to leave after, while that is still to come. Until then there is nothing to start.
  private var later: Double? { journey.after.flatMap { $0 > now ? $0 : nil } }

  private var empty: String {
    if journey.failed { return "Trip planning isn’t available." }
    if journey.closed { return journey.commute == nil ? "No trains are running there right now." : "Nothing is running there right now." }
    return journey.hiddenAgencies.excludedModes.isEmpty ? "No trips found right now." : "No trips found with the services you have on. Turn on more in the map menu."
  }

  private func option(_ trip: CityPlanner.Trip, open: Bool) -> some View {
    VStack(alignment: .leading, spacing: 14) {
      Button { journey.selected = trip } label: { label(trip) }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken(trip))
        .accessibilityAddTraits(open ? [.isButton, .isSelected] : .isButton)
        .accessibilityHint(open ? "" : "Draws this trip on the map")
      if open {
        if later == nil {
          Button("Start this trip") {
            if journey.selected != trip { journey.selected = trip }
            start()
          }
          .buttonStyle(.action)
          .accessibilityIdentifier("city-start")
        }
        if let save {
          Button("Save commute") { save() }.buttonStyle(.quiet).accessibilityIdentifier("save-commute")
        }
      }
    }
    .padding(14)
    .background(open ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: 20))
  }

  private func label(_ trip: CityPlanner.Trip) -> some View {
    let (title, tone) = headline(trip)
    return VStack(alignment: .leading, spacing: 9) {
      ViewThatFits(in: .horizontal) {
        HStack(alignment: .firstTextBaseline) {
          Text(title).font(.system(.title3, weight: .bold)).foregroundStyle(color(tone)).fixedSize()
          Spacer(minLength: 10)
          Text(arrival(trip, journey)).font(.rowTitle).foregroundStyle(Theme.ink).fixedSize()
        }
        VStack(alignment: .leading, spacing: 2) {
          Text(title).font(.system(.title3, weight: .bold)).foregroundStyle(color(tone))
          Text(arrival(trip, journey)).font(.rowTitle).foregroundStyle(Theme.ink)
        }
      }
      LegBar(legs: trip.legs, lines: lines)
      VStack(alignment: .leading, spacing: 1) {
        if let note = note(trip) { Text(note) }
        Text(summary(trip))
      }
      .font(.rowDetail).foregroundStyle(Theme.muted)
      .multilineTextAlignment(.leading)
      .fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .contentShape(.rect)
  }

  /// When to leave for a trip, or how soon it goes for a rider who is already at its first stop.
  private func headline(_ trip: CityPlanner.Trip) -> (String, TripStage.Tone) {
    guard let ride = trip.rides.first else { return (plural(trip.minutes, "min", "min") + " walk", .plain) }
    if let at = trip.planned { return ("\(trip.legs.first?.walking == true ? "Leave" : "Leaves") at \(clockTime(at))", .plain) }
    guard ride.tracked, let stage = TripStage.of(trip, TripProgress(), now: now, badge: lines.name) else {
      return ("About \(trip.minutes) min", .plain)
    }
    // Green is for live times.
    let old = journey.updating(at: now)
    if trip.legs.first?.walking == true { return (stage.kicker, old ? .plain : stage.tone) }
    return (stage.number == "Now" ? "Leaving now" : "Leaves in \(stage.number)", old || !ride.live ? .plain : .good)
  }

  /// "Be at Church by 8:37, K leaves 8:38, 8:48".
  private func note(_ trip: CityPlanner.Trip) -> String? {
    guard let ride = trip.rides.first, ride.tracked || trip.planned != nil, let at = ride.startAt, let there = ride.beThereAt else { return nil }
    return "Be at \(ride.from) by \(clockTime(there)), \(lines.name(ride)) leaves \(times(ride, at))"
  }

  private func summary(_ trip: CityPlanner.Trip) -> String {
    let rides = trip.rides.count
    if rides == 0 { return "Walking only" }
    return "\(TripStage.certainty(trip, fresh: !journey.updating(at: now))) · \(trip.minutes) min, \(trip.walking) walking" + (rides == 1 ? "" : " · " + plural(rides - 1, "transfer"))
  }

  private func spoken(_ trip: CityPlanner.Trip) -> String {
    let legs = trip.legs.map { leg in
      leg.walking ? "walk \(plural(leg.minutes, "minute"))" : "\(CityRail.serviceName(leg.mode)) \(lines.name(leg)) toward \(leg.destination)"
    }
    return ([TripStage.spoken(headline(trip).0), arrival(trip, journey)] + legs + [note(trip), summary(trip)].compactMap { $0 }).joined(separator: ", ")
  }

  /// "9:40, 10:00", with its line on one that differs: "9:40, K 9:41".
  private func times(_ ride: CityPlanner.Leg, _ at: Double) -> String {
    ([clockTime(at)] + (ride.later ?? []).map { next in
      var leg = ride
      (leg.line, leg.vehicleId) = (next.line ?? ride.line, next.vehicleId)
      return (leg.line == ride.line ? "" : "\(lines.name(leg)) ") + clockTime(next.startAt)
    }).joined(separator: ", ")
  }
}

/// A trip's walks and rides to scale, none narrower than its label.
private struct LegBar: View {
  let legs: [CityPlanner.Leg]
  let lines: CityLines

  var body: some View {
    ProportionalRow(weights: legs.map { Double(max(1, $0.minutes)) }, spacing: 3) {
      ForEach(legs.indices, id: \.self) { i in
        let leg = legs[i]
        let style = lines.style(leg)
        HStack(spacing: 3) {
          if leg.walking {
            Image(systemName: "figure.walk").font(.system(size: 13, weight: .bold))
            Text("\(leg.minutes)")
          } else {
            Text("\(style.text)  \(leg.shownMinutes)")
          }
        }
        .font(.system(size: 14, weight: .bold))
        .foregroundStyle(leg.walking ? Theme.text : Color(hex: style.textColor, fallback: .white))
        .fixedSize()
        .padding(.horizontal, 7)
        .frame(maxWidth: .infinity, minHeight: 30)
        .background(leg.walking ? Theme.sunken : Color(hex: style.color), in: RoundedRectangle(cornerRadius: 8))
      }
    }
    .accessibilityHidden(true)
  }
}

/// Views side by side as wide as their weights, but none narrower than it needs.
private struct ProportionalRow: Layout {
  let weights: [Double]
  let spacing: Double

  private func widths(_ subviews: Subviews, total: Double) -> [Double] {
    let least: [Double] = subviews.map { Double($0.sizeThatFits(ProposedViewSize(width: 0, height: nil)).width) }
    let room = total - spacing * Double(max(0, subviews.count - 1))
    guard least.reduce(0, +) < room else { return least }
    var widths = least
    // Those that their share is too small for keep their least; the rest divide what is left.
    var free = Set(subviews.indices)
    while true {
      let left = room - subviews.indices.filter { !free.contains($0) }.reduce(0) { $0 + least[$1] }
      let sum = free.reduce(0) { $0 + weights[$1] }
      let tight = free.filter { left * weights[$0] / max(sum, 0.001) < least[$0] }
      if tight.isEmpty {
        for i in free { widths[i] = left * weights[i] / max(sum, 0.001) }
        return widths
      }
      free.subtract(tight)
    }
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let height = subviews.map { $0.sizeThatFits(ProposedViewSize(width: 0, height: nil)).height }.max() ?? 0
    return CGSize(width: proposal.width ?? 300, height: height)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    var x = bounds.minX
    for (view, width) in zip(subviews, widths(subviews, total: bounds.width)) {
      view.place(at: CGPoint(x: x, y: bounds.minY), proposal: ProposedViewSize(width: width, height: bounds.height))
      x += width + spacing
    }
  }
}

/// A trip under way on All SF: the one number that matters now, where the train is, and the button that moves on.
struct CityActiveTrip: View {
  let journey: CityJourney
  let lines: CityLines
  let now: Double
  let tracking: Bool
  let part: SheetPart
  let toggleTracking: () -> Void
  let close: () -> Void
  @ScaledMetric(relativeTo: .largeTitle) private var scale: CGFloat = 1

  private var stage: TripStage? { journey.stage(at: now, badge: lines.name) }
  private var step: Int { journey.step }
  private var aboard: Bool { journey.progress.aboard }

  var body: some View {
    if let trip = journey.selected {
      switch part {
      case .header: header(trip)
      case .footer: next
      default: details(trip)
      }
    }
  }

  // MARK: - The number the rider needs now

  private func header(_ trip: CityPlanner.Trip) -> some View {
    HStack(alignment: .top, spacing: 12) {
      if let stage { heading(stage, trip) }
      RoundButton(systemImage: "xmark", label: "End trip", action: close)
        .accessibilityIdentifier("city-end")
    }
  }

  private func heading(_ stage: TripStage, _ trip: CityPlanner.Trip) -> some View {
    let time = BigTime(stage.number)
    return VStack(alignment: .leading, spacing: 3) {
      if !stage.kicker.isEmpty { Text(stage.kicker).font(.rowTitle).foregroundStyle(color(stage.tone)).accessibilityLabel(TripStage.spoken(stage.kicker)) }
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Text(time.number).font(.system(size: min(84, (time.unit.isEmpty ? 38 : 60) * scale), weight: .bold).width(.expanded)).monospacedDigit()
          .contentTransition(.numericText(countsDown: true))
          .accessibilityLabel(TripStage.spoken(time.number))
        if !time.unit.isEmpty { Text(time.unit).font(.sheetTitle) }
      }
      .lineLimit(1).minimumScaleFactor(0.5)
      Text(stage.title).font(.system(.title3, weight: .semibold))
      Text([stage.detail, stage.kind == .arrived ? "" : arrival(trip, journey)].filter { !$0.isEmpty }.joined(separator: " · "))
        .font(.rowDetail).foregroundStyle(Theme.muted)
    }
    .foregroundStyle(Theme.ink)
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
    .takesFocus(journey.id)
    .accessibilityIdentifier("city-stage")
  }

  private var next: some View {
    HStack(spacing: 10) {
      // For a rider who pressed the main button too early, or who wants another option.
      Button("Back") { journey.stepBack() }.buttonStyle(.quiet).fixedSize()
      Button(stage?.done ?? "Finish") {
        if stage?.done ?? "Finish" == "Finish" { close() } else { journey.stepDone(at: now) }
      }
      .buttonStyle(.action)
      .accessibilityIdentifier("city-next")
    }
    // The buttons stay on screen, so past this size they would push the trip itself off it.
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
  }

  // MARK: - The rest

  private func details(_ trip: CityPlanner.Trip) -> some View {
    VStack(alignment: .leading, spacing: 14) {
      if stage?.kind != .arrived {
        train(trip)
        if let notice = journey.progress.notice {
          Text(notice).font(.rowDetail).foregroundStyle(Theme.text)
            .onAppear { AccessibilityNotification.Announcement(notice).post() }
        }
        if let fallback = stage?.fallback { Text(fallback).font(.rowDetail).foregroundStyle(Theme.muted) }
        VStack(spacing: 0) {
          ForEach(ahead(trip), id: \.self) { i in leg(trip.legs[i], aboard: i == step && aboard) }
        }
        track
      }
      if journey.canMiss(at: now) { Button("I missed it") { journey.missedIt(at: now) }.buttonStyle(.quiet) }
    }
  }

  /// Where the next train is, or the one that the rider is on.
  @ViewBuilder private func train(_ trip: CityPlanner.Trip) -> some View {
    let ride = trip.legs.dropFirst(step).first { !$0.walking }
    if let ride, let seen = ride.trainNow(aboard: aboard, now: now, badge: lines.name(ride)) {
      VStack(alignment: .leading, spacing: 10) {
        HStack(spacing: 10) {
          lines.badge(ride.line, id: ride.vehicleId)
          VStack(alignment: .leading, spacing: 1) {
            Text(seen.title).font(.rowTitle).foregroundStyle(Theme.ink)
            Text(seen.detail).font(.rowDetail).foregroundStyle(Theme.muted)
          }
          .fixedSize(horizontal: false, vertical: true)
        }
        if !aboard, let away = ride.train?.away, away > 0, ride.train?.waiting != true {
          StopStrip(away: away, tint: Color(hex: lines.style(ride).color))
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(14)
      .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 20))
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("city-train")
    }
  }

  /// The legs to list: not those behind the rider, nor a walk that the heading is about already.
  private func ahead(_ trip: CityPlanner.Trip) -> [Int] {
    trip.legs.indices.filter { $0 > step || ($0 == step && (!trip.legs[$0].walking || $0 + 1 == trip.legs.count)) }
  }

  /// One leg of the trip; on board, the stops still ahead.
  @ViewBuilder private func leg(_ leg: CityPlanner.Leg, aboard: Bool) -> some View {
    if leg.walking {
      row("Walk to \(leg.to)", "\(leg.minutes) min · \(TripStage.miles(leg.metres))", at: leg.startAt, symbol: "figure.walk")
    } else if aboard {
      let ahead = (leg.calls ?? []).filter { $0.passed > now }
      ForEach(ahead.indices, id: \.self) { i in
        let last = i == ahead.count - 1
        row(ahead[i].name, last ? "Get off here" : i == 0 ? "Next stop" : "", at: ahead[i].at > now ? ahead[i].at : nil, of: leg)
      }
    } else {
      let estimate = leg.tracked ? TripStage.certainty(leg, fresh: !journey.updating(at: now)) : "Estimated"
      let kind = lines.service(leg.line, id: leg.vehicleId)?.name ?? CityRail.serviceName(leg.mode)
      row("Toward \(leg.destination)", "Board at \(leg.from) · \(estimate)", at: leg.startAt, of: leg)
      row("Get off at \(leg.to)", "\(kind) · \(leg.shownMinutes) min · \(plural(leg.stops, "stop"))", at: leg.endAt, symbol: "mappin.and.ellipse")
    }
  }

  private func row(_ title: String, _ detail: String, at time: Double?, symbol: String = "", of ride: CityPlanner.Leg? = nil) -> some View {
    VStack(spacing: 0) {
      HStack(spacing: 12) {
        Group {
          if let ride { lines.badge(ride.line, id: ride.vehicleId, size: 15) } else {
            Image(systemName: symbol).font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.ink)
          }
        }
        .frame(minWidth: 34)
        SideBySide(spacing: 12) {
          VStack(alignment: .leading, spacing: 1) {
            Text(title).font(.rowTitle).foregroundStyle(Theme.ink)
            if !detail.isEmpty { Text(detail).font(.rowDetail).foregroundStyle(Theme.muted) }
          }
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
          if let time { Text(clockTime(time)).font(.system(.subheadline, weight: .semibold)).foregroundStyle(Theme.text).monospacedDigit() }
        }
      }
      .padding(.vertical, 8)
      .frame(minHeight: 56)
      Hairline()
    }
    .accessibilityElement(children: .combine)
  }

  private var track: some View {
    Button(action: toggleTracking) {
      HStack(spacing: 12) {
        Image(systemName: tracking ? "lock.slash" : "lock.iphone").font(.system(size: 18, weight: .semibold)).frame(width: 34)
        Text(tracking ? "Stop tracking" : "Track on Lock Screen").font(.rowTitle)
        Spacer(minLength: 0)
      }
      .foregroundStyle(Theme.ink)
      .frame(minHeight: 44).contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .accessibilityIdentifier("city-track")
    .accessibilityHint(tracking ? "Ends this Live Activity" : "Counts down on the Lock Screen")
  }
}

/// How many stops the train has to go, up to the rider's.
private struct StopStrip: View {
  let away: Int
  let tint: Color

  var body: some View {
    let shown = min(away, 7)
    HStack(spacing: 0) {
      Circle().fill(tint).frame(width: 16, height: 16)
      ForEach(1...shown, id: \.self) { i in
        Rectangle().fill(tint).frame(height: 4)
        Circle().fill(Theme.surface).overlay(Circle().strokeBorder(i == shown ? Theme.ink : tint, lineWidth: i == shown ? 4 : 3))
          .frame(width: i == shown ? 18 : 11, height: i == shown ? 18 : 11)
      }
    }
    .accessibilityHidden(true)
  }
}
