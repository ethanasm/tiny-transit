import SwiftUI

/// Shared arrival and route sheet. The map and the list read the same
/// selected trip, direction and live vehicle identifiers.
struct CityTripSheet: View {
  let journey: CityJourney
  let stop: CityRail.Stop?
  let rail: CityRail
  let styles: [String: LineInfo]
  let vehicles: [CitySnapshot.Vehicle]
  /// Which feeds are behind, if any.
  var behind: String? = nil
  @Environment(\.dynamicTypeSize) private var typeSize
  let tracking: Bool
  let toggleTracking: () -> Void
  let compact: Bool
  let now: Double
  let show: (CitySnapshot.Vehicle) -> Void
  let close: () -> Void
  @AccessibilityFocusState(for: .voiceOver) private var stationFocused: Bool

  @ViewBuilder private var sheet: some View {
    if let stop {
      VStack(spacing: 10) { station(stop) }
        .accessibilityElement(children: .contain)
        .accessibilityAction(.escape) { close() }
    } else {
      VStack(spacing: 10) {
        if journey.phase == .choices {
          options
        } else if let trip = journey.selected {
          preview(trip)
        }
      }
      .accessibilityElement(children: .contain)
      .accessibilityAction(.escape) { close() }
    }
  }

  var body: some View {
    sheet
      .padding(16)
      .foregroundStyle(Theme.ink)
      .background(Theme.sheetWash, in: RoundedRectangle(cornerRadius: 30))
      .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 30))
      .accessibilityIdentifier("city-sheet")
  }

  private func caltrain(_ line: String, id: String) -> CaltrainService? {
    guard line == "Caltrain", !id.isEmpty else { return nil }
    return vehicles.first { $0.key == id }?.caltrainService
  }

  private func badge(_ line: String, service: CaltrainService? = nil) -> some View {
    let style = CityBadge(line: line, styles: styles, service: service)
    return BadgeChip(text: style.text, color: style.color, textColor: style.textColor, size: 17)
      .accessibilityLabel(service?.name ?? styles[line]?.name ?? line)
  }

  private func button(_ title: String, primary: Bool = false, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title).font(.headline).lineLimit(1).minimumScaleFactor(0.7)
        .foregroundStyle(primary ? Theme.onBlue : Theme.ink)
        .frame(maxWidth: .infinity, minHeight: 46)
        .background(primary ? Theme.blue : Theme.muted.opacity(0.14), in: Capsule())
    }.buttonStyle(PressScale())
  }

  @ViewBuilder private func station(_ stop: CityRail.Stop) -> some View {
    let directions = journey.board?.directions ?? []
    let services = rail.services(at: stop, hidden: journey.hiddenAgencies)
    let buses = rail.isBusStop(stop) && !journey.hiddenAgencies.contains(.buses) ? stop.lines : []
    let lines = services.map(\.line) + buses
    HStack {
      VStack(alignment: .leading, spacing: 3) {
        if !lines.isEmpty {
          let title = Set(services.map(\.mode) + (buses.isEmpty ? [] : ["bus"])).sorted().map(CityRail.serviceName).joined(separator: " · ")
          let state = journey.feed == .lost ? " · Reconnecting…" : journey.feed == .waiting ? "" : " · Live estimates"
          Text(directions.isEmpty && buses.isEmpty ? title : title + state)
            .font(.caption.bold()).foregroundStyle(Theme.subtle)
        }
        Text("Leaving \(stop.name)").font(.title2.bold()).lineLimit(2).minimumScaleFactor(0.7)
      }
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(.isHeader)
      .accessibilityFocused($stationFocused)
      // Focus the new board once. Polls and filter changes must leave the rider in place.
      .onChange(of: stop, initial: true) { _, _ in stationFocused = true }
      Spacer()
      Button(action: close) {
        Image(systemName: "xmark.circle.fill").font(.title2).foregroundStyle(Theme.subtle).frame(width: 44, height: 44)
      }.accessibilityLabel("Close stop")
    }
    if !directions.isEmpty {
      DirectionPicker<Int>(
        choices: directions.indices.map { i in
          DirectionPicker<Int>.Choice(
            value: i, name: directions[i].name, angle: directions[i].angle, count: journey.board?.arrivals(toward: i).count ?? 0)
        },
        total: journey.board?.arrivals.count ?? 0, selected: journey.direction
      ) { journey.direction = $0 }
    }
    ScrollView {
      if journey.loading || (journey.feed == .waiting && journey.arrivals.isEmpty && !lines.isEmpty) {
        ProgressView().accessibilityLabel("Loading arrivals")
      } else if journey.arrivals.isEmpty {
        VStack(spacing: 12) {
          if directions.isEmpty, !lines.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
              HStack { ForEach(lines.sorted(), id: \.self) { line in badge(line) } }
            }
          }
          let message = lines.isEmpty ? "All services here are hidden. Change vehicles and services in Settings."
            : journey.feed == .lost ? "Can’t reach live arrivals. Trying again…"
            : journey.failed || (directions.isEmpty && buses.isEmpty) ? "Arrival estimates unavailable." : behind.map { $0 + "." } ?? "No approaching \(buses.isEmpty ? "vehicles" : "buses") reported."
          Text(message)
            .foregroundStyle(Theme.subtle).font(.subheadline)
        }.padding(.top, 10)
      } else {
        let rows = cityBoardRows(journey.arrivals, service: { caltrain($0.line, id: $0.id) })
        LazyVStack(spacing: 8) {
          ForEach(rows) { row in
            let line = row.arrival.line
            let style = CityBadge(line: line, styles: styles, service: row.service)
            let service = row.service?.name ?? CityRail.serviceName(row.arrival.mode)
            let toward = directions.indices.contains(row.arrival.direction) ? directions[row.arrival.direction].name : ""
            let content = StationRow(
              badge: style.text, color: style.color, textColor: style.textColor, title: row.title,
              sub: [service, toward].filter { !$0.isEmpty }.joined(separator: " · "),
              first: row.first, next: row.next, tone: row.tone
            )
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(row.spoken(service: service, lineName: styles[line]?.name, directions: directions))
            // As on Market Street, a row opens its soonest vehicle.
            if let vehicle = vehicles.first(where: { $0.key == row.arrival.id }) {
              Button { show(vehicle) } label: { content }.buttonStyle(PressScale())
                .accessibilityHint("Shows this vehicle on the map")
            } else {
              content
            }
          }
        }
      }
    }
  }

  private var options: some View {
    VStack(spacing: 10) {
      HStack {
        Text(journey.pair.map { "To \($0.to.name)" } ?? "Trip options").font(.title2.bold()).lineLimit(1).minimumScaleFactor(0.7)
        Spacer()
        if let selected = journey.selected {
          let old = journey.updating(at: now)
          Text(!selected.live ? "Estimated" : old ? "Updating…" : "Live estimates")
            .font(.caption.bold()).foregroundStyle(selected.live && !old ? Theme.live : Theme.subtle)
        }
      }
      if let notice = journey.notice {
        Text(notice).font(.subheadline).foregroundStyle(Theme.subtle)
          .frame(maxWidth: .infinity, alignment: .leading)
          .onAppear { AccessibilityNotification.Announcement(notice).post() }
      }
      ScrollView {
        VStack(spacing: 10) {
          if journey.loading {
            ProgressView("Looking for trips…")
          } else if journey.trips.isEmpty {
            let empty = journey.closed ? "No trains are reporting on this route right now. They may have stopped for the night."
              : journey.hiddenAgencies.excludedModes.isEmpty ? "No route found. Try another starting point or destination."
              : "No route found with these filters. Change vehicles and services in Settings."
            Text(journey.failed ? "Trip planning isn’t available." : empty)
          }
          // Each row holds its own trip. One that looked its trip up by index would read past the
          // end when the list empties under it, as it does on leaving the trip.
          ForEach(Array(journey.trips.enumerated()), id: \.offset) { _, trip in
            option(trip)
          }
        }.padding(1)
      }
      if journey.selected != nil {
        HStack {
          button("Details") { journey.phase = .preview }
          button("Start", primary: true) { journey.phase = .active }
        }
      } else if !journey.loading {
        button("Edit trip", primary: true) { journey.picker = .to }
      }
    }
  }

  private func summary(_ trip: CityPlanner.Trip) -> String {
    let rides = trip.rides.count
    if rides == 0 { return "Walking only" }
    return "\(trip.minutes) min · \(trip.walking) min walking · " + (rides == 1 ? "No transfers" : plural(rides - 1, "transfer"))
  }

  /// A ride's line as its badge has it.
  private func name(_ leg: CityPlanner.Leg) -> String {
    CityBadge(line: leg.line, styles: styles, service: caltrain(leg.line, id: leg.vehicleId)).text
  }

  private func color(_ tone: TripStage.Tone) -> Color {
    switch tone {
    case .plain: Theme.subtle
    case .good: Theme.live
    case .hurry: Theme.estimated
    }
  }

  private func arrival(_ trip: CityPlanner.Trip) -> String {
    "Arrive \(clockTime(trip.arriveAt ?? journey.estimatedAt + Double(trip.minutes * 60)))"
  }

  /// When to leave for a trip, or how soon it goes for a rider who is already at its first stop.
  private func headline(_ trip: CityPlanner.Trip) -> (String, TripStage.Tone) {
    guard let ride = trip.rides.first else { return (plural(trip.minutes, "min", "min") + " walk", .plain) }
    guard ride.tracked, let stage = TripStage.of(trip, TripProgress(), now: now, badge: name) else {
      return ("About \(trip.minutes) min", .plain)
    }
    // Green is for live times.
    let old = journey.updating(at: now)
    if trip.legs.first?.walking == true { return (stage.kicker, old ? .plain : stage.tone) }
    return (stage.number == "Now" ? "Leaving now" : "Leaves in \(stage.number)", old ? .plain : .good)
  }

  private func option(_ trip: CityPlanner.Trip) -> some View {
    let selected = journey.selected == trip
    let (title, tone) = headline(trip)
    return Button {
      journey.selected = trip
    } label: {
      VStack(alignment: .leading, spacing: 8) {
        HStack(alignment: .firstTextBaseline) {
          Text(title).font(.headline).foregroundStyle(tone == .plain ? Theme.ink : color(tone))
          Spacer()
          Text(arrival(trip)).font(.subheadline.bold())
        }
        HStack(spacing: 6) {
          ForEach(trip.legs.indices, id: \.self) { i in
            let leg = trip.legs[i]
            if i > 0 { Image(systemName: "chevron.right").font(.caption2) }
            if leg.walking {
              Image(systemName: "figure.walk")
              Text("\(leg.minutes)").font(.subheadline)
            } else {
              badge(leg.line, service: caltrain(leg.line, id: leg.vehicleId))
              if trip.rides.count == 1 { Text(leg.destination).font(.subheadline.bold()).lineLimit(1) }
            }
          }
        }
        VStack(alignment: .leading, spacing: 2) {
          if let ride = trip.rides.first, ride.tracked, let at = ride.startAt, let there = ride.beThereAt {
            Text("Be at \(ride.from) by \(clockTime(there)) · \(name(ride)) at \(times(ride, at))")
          }
          Text(summary(trip))
        }
        .font(.caption).foregroundStyle(Theme.subtle)
      }
      .padding(12)
      .background((selected ? Theme.blue : Theme.muted).opacity(0.12), in: RoundedRectangle(cornerRadius: 18))
      .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(selected ? Theme.blue : .clear, lineWidth: 1.5))
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  /// "9:40, 10:00", with its line on one that differs: "9:40, K 9:41".
  private func times(_ ride: CityPlanner.Leg, _ at: Double) -> String {
    ([clockTime(at)] + (ride.later ?? []).map { next in
      var leg = ride
      (leg.line, leg.vehicleId) = (next.line ?? ride.line, next.vehicleId)
      return (leg.line == ride.line ? "" : "\(name(leg)) ") + clockTime(next.startAt)
    }).joined(separator: ", ")
  }

  /// The number the rider needs now, and what it counts to.
  private func heading(_ stage: TripStage, _ trip: CityPlanner.Trip) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      if !stage.kicker.isEmpty {
        Text(stage.kicker).font(.subheadline.bold()).foregroundStyle(color(stage.tone))
      }
      HStack(alignment: .firstTextBaseline) {
        Text(stage.number).font(.system(size: 38, weight: .heavy, design: .rounded)).monospacedDigit()
          .contentTransition(.numericText(countsDown: true))
        Spacer()
        if stage.kind != .arrived { Text(arrival(trip)).font(.subheadline.bold()) }
      }
      .lineLimit(1).minimumScaleFactor(0.6)
      Text(stage.title).font(.headline)
      if !stage.detail.isEmpty { Text(stage.detail).font(.subheadline).foregroundStyle(Theme.subtle) }
      if let fallback = stage.fallback { Text(fallback).font(.subheadline).foregroundStyle(Theme.subtle) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("city-stage")
  }

  /// Where the next train is, or the one that the rider is on.
  @ViewBuilder private func train(_ trip: CityPlanner.Trip, active: Bool) -> some View {
    let step = active ? journey.step : 0
    let ride = trip.legs.dropFirst(step).first { !$0.walking }
    let aboard = active && journey.progress.aboard
    if let ride, let seen = ride.trainNow(aboard: aboard, now: now, badge: name(ride)) {
      HStack(spacing: 10) {
        badge(ride.line, service: caltrain(ride.line, id: ride.vehicleId))
        VStack(alignment: .leading, spacing: 1) {
          Text(seen.title).font(.subheadline.bold()).lineLimit(2).minimumScaleFactor(0.8)
          Text(seen.detail).font(.caption).foregroundStyle(Theme.subtle)
        }
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 10).padding(.vertical, 7)
      .background(Theme.muted.opacity(0.14), in: RoundedRectangle(cornerRadius: 14))
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("city-train")
    }
  }

  /// The trip's legs to scale, filled as far as the rider has come.
  private func bar(_ trip: CityPlanner.Trip) -> some View {
    GeometryReader { geo in
      let legs = trip.legs.map { Double(max(1, $0.minutes)) }
      let room = geo.size.width - Double(legs.count - 1) * 3
      HStack(spacing: 3) {
        ForEach(trip.legs.indices, id: \.self) { i in
          let leg = trip.legs[i]
          let tint = leg.walking ? Theme.muted : Color(hex: CityBadge(line: leg.line, styles: styles).color)
          let width = max(0, room * legs[i] / legs.reduce(0, +))
          Capsule().fill(Theme.muted.opacity(0.25))
            .overlay(alignment: .leading) { Capsule().fill(tint).frame(width: width * done(i, leg)) }
            .frame(width: width)
        }
      }
    }
    .frame(height: 6)
    .accessibilityHidden(true)
  }

  private func done(_ i: Int, _ leg: CityPlanner.Leg) -> Double {
    guard journey.phase == .active, i <= journey.step else { return 0 }
    if i < journey.step { return 1 }
    guard leg.walking || journey.progress.aboard, let from = leg.startAt, let to = leg.endAt, to > from else { return 0 }
    return min(1, max(0, (now - from) / (to - from)))
  }

  @ViewBuilder private func preview(_ trip: CityPlanner.Trip) -> some View {
    let active = journey.phase == .active
    let stage = active ? journey.stage(at: now, badge: name)
      : TripStage.of(trip, TripProgress(), now: now, fresh: !journey.updating(at: now), badge: name)
    // In landscape and at larger text sizes, keep only navigation pinned.
    let short = compact || typeSize.isAccessibilitySize
    let canMiss = active && journey.canMiss(at: now)
    // Stopping is rarely wanted, and the steps need the room.
    let stop = active && tracking
    let missed = button("I missed it") { journey.missedIt(at: now) }
    let top = VStack(spacing: 10) {
      if let stage { heading(stage, trip) }
      if stage?.kind != .arrived {
        train(trip, active: active)
        bar(trip)
      }
    }
    if !short { top }
    ScrollView {
      VStack(spacing: 0) {
        if short { top.padding(.bottom, 10) }
        if let notice = journey.progress.notice, active {
          note(notice).onAppear { AccessibilityNotification.Announcement(notice).post() }
        }
        if stage?.kind != .arrived {
          ForEach(ahead(trip), id: \.self) { i in
            leg(trip.legs[i], aboard: active && i == journey.step && journey.progress.aboard)
          }
        }
        // Three buttons in a row don't fit larger text.
        if canMiss, typeSize >= .xxLarge { missed.padding(.top, 6) }
        if short || stop { trackButton }
      }
    }
    .id(active ? journey.step : -1)
    if !short, !stop { trackButton }
    HStack {
      if active {
        button("Back") { journey.stepBack() }
        if canMiss, typeSize < .xxLarge { missed }
        button(stage?.done ?? "Finish", primary: true) {
          if stage?.done ?? "Finish" == "Finish" { close() } else { journey.stepDone(at: now) }
        }
      } else {
        button("Other trips") { journey.showOptions() }
        button("Start", primary: true) { journey.phase = .active }
      }
    }
  }

  /// The legs to list: not those behind the rider, nor a walk that the heading is about already.
  private func ahead(_ trip: CityPlanner.Trip) -> [Int] {
    let step = journey.phase == .active ? journey.step : 0
    return trip.legs.indices.filter { $0 > step || ($0 == step && (!trip.legs[$0].walking || $0 + 1 == trip.legs.count)) }
  }

  private func note(_ text: String) -> some View {
    Text(text).font(.subheadline)
      .padding(.horizontal, 12).padding(.vertical, 9)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Theme.muted.opacity(0.14), in: RoundedRectangle(cornerRadius: 14))
  }

  /// One leg of the trip; on board, the stops still ahead.
  @ViewBuilder private func leg(_ leg: CityPlanner.Leg, aboard: Bool) -> some View {
    if leg.walking {
      step("Walk to \(leg.to)", "\(leg.minutes) min · \(TripStage.miles(leg.metres))", at: leg.startAt, symbol: "figure.walk")
    } else {
      let kind = caltrain(leg.line, id: leg.vehicleId)
      if aboard {
        let ahead = (leg.calls ?? []).filter { $0.passed > now }
        ForEach(ahead.indices, id: \.self) { i in
          let last = i == ahead.count - 1
          step(ahead[i].name, last ? "Get off here" : i == 0 ? "Next stop" : "", at: ahead[i].at > now ? ahead[i].at : nil, line: leg.line, service: kind)
        }
      } else {
        let estimate = leg.tracked ? TripStage.certainty(leg, fresh: !journey.updating(at: now)) : "Estimate"
        step("Toward \(leg.destination)", "Board at \(leg.from) · \(estimate)", at: leg.startAt, line: leg.line, service: kind)
        step("Get off at \(leg.to)", "\(kind?.name ?? CityRail.serviceName(leg.mode)) · \(leg.shownMinutes) min · \(plural(leg.stops, "stop"))",
             at: leg.endAt, symbol: "tram")
      }
    }
  }

  private var trackButton: some View {
    Button(action: toggleTracking) {
      Label(tracking ? "Stop tracking" : "Track on Lock Screen",
            systemImage: tracking ? "xmark.circle" : "lock.iphone")
        .font(.subheadline.bold()).foregroundStyle(Theme.blue)
        .frame(maxWidth: .infinity, minHeight: 44).contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("city-track")
    .accessibilityHint(tracking ? "Ends this Live Activity" : "Starts this trip and counts down on the Lock Screen")
  }

  private func step(_ title: String, _ detail: String, at time: Double?, symbol: String = "",
                    line: String? = nil, service: CaltrainService? = nil) -> some View {
    HStack(spacing: 10) {
      if let line { badge(line, service: service) } else {
        Image(systemName: symbol).frame(width: 32, height: 32).background(Theme.muted.opacity(0.16), in: Circle())
      }
      VStack(alignment: .leading, spacing: 2) {
        Text(title).font(.subheadline.bold())
        if !detail.isEmpty { Text(detail).font(.caption).foregroundStyle(Theme.subtle) }
      }
      Spacer()
      if let time { Text(clockTime(time)).font(.caption.bold()) }
    }.padding(.vertical, 6).frame(minHeight: 54)
  }
}

extension CityPlanner.Arrival {
  /// One swipe per arrival, including the route even when its badge is a single letter.
  func spokenArrival(service: String, lineName: String?, directions: [CityPlanner.Direction]) -> String {
    let route = mode == "train" ? service : service + " " + (lineName ?? line)
    let heading = directions.indices.contains(direction) ? directions[direction].name : ""
    let when = minutes == 0 ? "now" : "in \(minutes) \(minutes == 1 ? "minute" : "minutes")"
    return [route, destination.isEmpty ? "" : "to " + destination, heading, when]
      .filter { !$0.isEmpty }.joined(separator: ", ")
  }
}
