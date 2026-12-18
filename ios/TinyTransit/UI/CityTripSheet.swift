import SwiftUI

/// Shared arrival and route sheet. The map and the list read the same
/// selected trip, direction and live vehicle identifiers.
struct CityTripSheet: View {
  let journey: CityJourney
  let stop: CityRail.Stop?
  let rail: CityRail
  let styles: [String: LineInfo]
  let vehicles: [CitySnapshot.Vehicle]
  @Environment(\.dynamicTypeSize) private var typeSize
  let tracking: Bool
  let toggleTracking: () -> Void
  let compact: Bool
  let now: Double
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
    HStack {
      VStack(alignment: .leading, spacing: 3) {
        if !services.isEmpty {
          let title = Set(services.map(\.mode)).sorted().map(CityRail.serviceName).joined(separator: " · ")
          Text(directions.isEmpty ? title : title + " · Live estimates")
            .font(.caption.bold()).foregroundStyle(Theme.subtle)
        }
        Text(stop.name).font(.title2.bold()).lineLimit(2).minimumScaleFactor(0.7)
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
      HStack(spacing: 3) {
        segment("Both", id: nil)
        ForEach(directions.indices, id: \.self) { i in
          segment(directions[i].name, id: i, angle: directions[i].angle)
        }
      }
      .padding(4)
      .background(Theme.muted.opacity(0.15), in: Capsule())
    }
    ScrollView {
      if journey.loading {
        ProgressView().accessibilityLabel("Loading arrivals")
      } else if journey.arrivals.isEmpty {
        VStack(spacing: 12) {
          if directions.isEmpty, !services.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
              HStack { ForEach(services.map(\.line).sorted(), id: \.self) { line in badge(line) } }
            }
          }
          let message = services.isEmpty ? "All services here are hidden. Change vehicles and services in Settings."
            : journey.failed || directions.isEmpty ? "Arrival estimates unavailable." : "No approaching trains reported."
          Text(message)
            .foregroundStyle(Theme.subtle).font(.subheadline)
        }.padding(.top, 10)
      } else {
        LazyVStack(spacing: 0) {
          ForEach(journey.arrivals) { row in
            let kind = caltrain(row.line, id: row.id)
            let title = kind?.name ?? CityRail.serviceName(row.mode)
            HStack(spacing: 12) {
              badge(row.line, service: kind)
              VStack(alignment: .leading, spacing: 3) {
                Text(row.destination).font(.headline).lineLimit(2)
                if directions.indices.contains(row.direction) {
                  Text(title + " · " + directions[row.direction].name)
                    .font(.caption).foregroundStyle(Theme.subtle)
                }
              }
              Spacer()
              Text(row.minutes == 0 ? "now" : "\(row.minutes) min")
                .font(.headline).foregroundStyle(Theme.live).fixedSize()
            }
            .frame(minHeight: 58)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(row.spokenArrival(service: title, lineName: styles[row.line]?.name, directions: directions))
            Divider()
          }
        }
      }
    }
    if journey.direction != nil {
      button("Show both directions") { journey.direction = nil }
    }
  }

  private func segment(_ label: String, id: Int?, angle: Double = 0) -> some View {
    let selected = journey.direction == id
    let count = journey.board?.arrivals(toward: id).count ?? 0
    return Button {
      journey.direction = selected ? nil : id
    } label: {
      HStack(spacing: 3) {
        if id != nil {
          Image(systemName: "arrow.up").rotationEffect(.degrees(angle)).accessibilityHidden(true)
        }
        Text(label).lineLimit(2).minimumScaleFactor(0.75).multilineTextAlignment(.center)
      }
      .font(.system(size: 13, weight: .bold))
      .foregroundStyle(selected ? Theme.onBlue : Theme.ink)
      .frame(minWidth: 50, maxWidth: id == nil ? 62 : .infinity, minHeight: 44)
      .background(selected ? Theme.blue : Color.clear, in: Capsule())
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(id == nil ? "Both directions" : label)
    .accessibilityValue(count == 1 ? "1 arrival" : "\(count) arrivals")
    .accessibilityHint(id == nil || selected ? "Shows both directions" : "Shows only arrivals in this direction")
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private var options: some View {
    VStack(spacing: 10) {
      HStack {
        Text("Trip options").font(.title2.bold())
        Spacer()
        if let selected = journey.selected {
          Text(selected.live ? "Live estimates" : "Estimated")
            .font(.caption.bold()).foregroundStyle(selected.live ? Theme.live : Theme.subtle)
        }
      }
      ScrollView {
        VStack(spacing: 10) {
          if journey.loading {
            ProgressView("Looking for trips…")
          } else if journey.trips.isEmpty {
            let empty = journey.hiddenAgencies.excludedModes.isEmpty ? "No route found. Try another starting point or destination."
              : "No route found with these filters. Change vehicles and services in Settings."
            Text(journey.failed ? "Trip planning isn’t available." : empty)
          }
          ForEach(journey.trips.indices, id: \.self) { i in
            option(journey.trips[i])
          }
        }.padding(1)
      }
      if journey.selected != nil {
        button("Preview trip →", primary: true) { journey.phase = .preview }
      } else if !journey.loading {
        button("Edit trip", primary: true) { journey.picker = .to }
      }
    }
  }

  private func time(_ minutes: Int) -> String {
    clockTime(journey.estimatedAt + Double(minutes * 60))
  }

  private func summary(_ trip: CityPlanner.Trip) -> String {
    let rides = trip.rides.count
    if rides == 0 { return "Walking only" }
    return "\(trip.walking) min walking · " + (rides == 1 ? "No transfers" : "\(rides - 1) transfer")
  }

  private func option(_ trip: CityPlanner.Trip) -> some View {
    let selected = journey.selected == trip
    return Button {
      journey.selected = trip
    } label: {
      VStack(alignment: .leading, spacing: 8) {
        HStack {
          Text("\(trip.minutes) min").font(.headline)
          Text(time(0) + " – " + time(trip.minutes)).font(.caption).foregroundStyle(Theme.subtle)
          Spacer()
          if let board = trip.boardAfter {
            Text(trip.firstBoardIsLive ? "Board in \(board) min" : "Est. board in \(board) min")
              .font(.caption.bold()).foregroundStyle(trip.firstBoardIsLive ? Theme.live : Theme.subtle)
          }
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
        Text(summary(trip)).font(.caption).foregroundStyle(Theme.subtle)
      }
      .padding(12)
      .background((selected ? Theme.blue : Theme.muted).opacity(0.12), in: RoundedRectangle(cornerRadius: 18))
      .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(selected ? Theme.blue : .clear, lineWidth: 1.5))
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  @ViewBuilder private func preview(_ trip: CityPlanner.Trip) -> some View {
    let active = journey.phase == .active
    let elapsed = max(0, Int((now - journey.estimatedAt) / 60))
    // In landscape and at larger text sizes, keep only navigation pinned.
    let short = compact || typeSize.isAccessibilitySize
    let heading = VStack(spacing: 10) {
      HStack {
        Text(active ? "Step \(journey.step + 1) of \(trip.legs.count)" : "\(trip.minutes) min").font(.title2.bold())
        Spacer()
        if active {
          Text("\(max(0, trip.minutes - elapsed)) min left").font(.subheadline.bold())
        } else if let board = trip.boardAfter {
          Text(trip.firstBoardIsLive ? "Live · \(board) min to board" : "Est. \(board) min to board")
            .foregroundStyle(trip.firstBoardIsLive ? Theme.live : Theme.subtle).font(.subheadline.bold())
        }
      }
      Text("Est. arrival \(time(trip.minutes)) · \(summary(trip))")
        .font(.caption).foregroundStyle(Theme.subtle).frame(maxWidth: .infinity, alignment: .leading)
    }
    if !short { heading }
    ScrollView {
      VStack(spacing: 0) {
        if short { heading.padding(.bottom, 10) }
        ForEach(trip.legs.indices.filter { !active || $0 == journey.step }, id: \.self) { i in
          let leg = trip.legs[i]
          let start = trip.legs.prefix(i).reduce(0) { $0 + $1.wait + $1.minutes }
          let board = start + leg.wait
          let end = board + leg.minutes
          VStack(spacing: 0) {
            if leg.walking {
              let miles = String(format: "%.2f mi", leg.metres / 1609.344)
              step("Walk to \(leg.to)", "\(leg.minutes) min · \(miles)", at: start, symbol: "figure.walk")
            } else {
              let kind = caltrain(leg.line, id: leg.vehicleId)
              let estimate = leg.vehicleId.isEmpty ? "Estimate" : "Live estimate"
              step("Toward \(leg.destination)", "Board at \(leg.from) · \(estimate)", at: board, line: leg.line, service: kind)
              let stops = leg.stops == 1 ? "1 stop" : "\(leg.stops) stops"
              step("Get off at \(leg.to)", "\(kind?.name ?? CityRail.serviceName(leg.mode)) · \(leg.minutes) min · \(stops)", at: end, symbol: "tram")
            }
          }
          .background(active && journey.step == i ? Theme.blue.opacity(0.14) : .clear, in: RoundedRectangle(cornerRadius: 16))
        }
        if short { trackButton }
      }
    }
    .id(active ? journey.step : -1)
    if !short { trackButton }
    if active {
      HStack {
        button("Back") {
          if journey.step > 0 { journey.step -= 1 } else { journey.phase = .preview }
        }
        let last = journey.step + 1 == trip.legs.count
        button(last ? "Finish" : "Next step", primary: true) {
          if last { close() } else { journey.step += 1 }
        }
      }
    } else {
      HStack {
        button("Other trips") { journey.phase = .choices }
        button("Start", primary: true) { journey.phase = .active }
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
    .accessibilityHint(tracking ? "Ends this Live Activity" : "Starts this trip with an estimated arrival countdown")
  }

  private func step(_ title: String, _ detail: String, at minute: Int, symbol: String = "",
                    line: String? = nil, service: CaltrainService? = nil) -> some View {
    HStack(spacing: 10) {
      if let line { badge(line, service: service) } else {
        Image(systemName: symbol).frame(width: 32, height: 32).background(Theme.muted.opacity(0.16), in: Circle())
      }
      VStack(alignment: .leading, spacing: 2) {
        Text(title).font(.subheadline.bold())
        Text(detail).font(.caption).foregroundStyle(Theme.subtle)
      }
      Spacer()
      Text(time(minute)).font(.caption.bold())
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
