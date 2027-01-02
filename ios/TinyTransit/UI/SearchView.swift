import SwiftUI

/// "Where to?" from either map: From and To fields with a swap, recent places, then every place in
/// the city. From Market Street the corridor's places come first, as they run along it: stations with
/// the lines they serve and the ride from your start, street stops folded away. Two ends on the
/// corridor plan there; any other pair opens All SF. Dismissing it leaves the trip in hand alone.
struct SearchView: View {
  let model: AppModel
  let journey: CityJourney
  /// The map it was opened from, which stays the one behind it while it closes over the other.
  @State private var onMarket: Bool
  let plan: (CityJourney.Pair) -> Void
  let board: (CityPlanner.Place) -> Void
  @State private var from: SearchPlace?
  @State private var to: SearchPlace?
  @State private var active: PickerStep
  @State private var query = ""
  /// The city's places for `searched`, the last query it answered.
  @State private var cityPlaces: [CityPlanner.Place] = []
  @State private var searched: String?
  @State private var cityFailed = false
  @State private var error: String?
  @State private var streetStops: Bool
  @State private var waitingForLocation: PickerStep?
  /// Market Street says nothing about location until it is asked for.
  @State private var usesLocation: Bool
  @State private var spin = 0.0
  @FocusState private var focused: PickerStep?
  @Environment(\.dismiss) private var dismiss
  @Environment(\.dynamicTypeSize) private var typeSize

  init(model: AppModel, journey: CityJourney, step: PickerStep, onMarket: Bool, plan: @escaping (CityJourney.Pair) -> Void,
       board: @escaping (CityPlanner.Place) -> Void) {
    self.model = model
    self.journey = journey
    self.plan = plan
    self.board = board
    let start: SearchPlace?
    let end: SearchPlace?
    var street = false
    if onMarket {
      // With a trip, edit it; before one, the start is the place in view.
      let origin = model.dest != nil ? model.origin : model.here
      start = origin.map { SearchPlace($0) }
      end = model.dest.map { SearchPlace($0) }
      street = [origin, model.dest].contains { $0.map { !$0.station } ?? false }
    } else {
      let planned = journey.planning.choosing ? journey.planning.ask : nil
      start = (planned.map(\.from) ?? journey.shownPair?.from ?? journey.location.place).map { SearchPlace($0) }
      end = (planned.map(\.to) ?? journey.shownPair?.to).map { SearchPlace($0) } ?? (planned == nil ? journey.wanted : nil)
    }
    let waits = !onMarket && start == nil && journey.location.place == nil && journey.location.message == nil
    _onMarket = State(initialValue: onMarket)
    _from = State(initialValue: start)
    _to = State(initialValue: end)
    _active = State(initialValue: step == .to && (start != nil || waits) ? .to : .from)
    _streetStops = State(initialValue: street)
    _waitingForLocation = State(initialValue: waits ? .from : nil)
    _usesLocation = State(initialValue: !onMarket)
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 22) {
          fields
          if let note { message(note) }
          if typed.isEmpty { browse } else { results }
        }
        .padding(.horizontal, 18)
        .padding(.bottom, 30)
      }
      .scrollDismissesKeyboard(.immediately)
      .background(Theme.surface)
      .navigationTitle("Where to?")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { dismiss() }.tint(Theme.ink)
        }
      }
    }
    .presentationCornerRadius(30)
    // Ready to type, but for VoiceOver, which reads the fields first.
    .onAppear { if !UIAccessibility.isVoiceOverRunning { focused = active } }
    .onChange(of: focused) { _, step in
      if let step { activate(step) }
    }
    .onChange(of: journey.location.place) { _, place in
      guard place != nil, let place = here, let step = waitingForLocation else { return }
      waitingForLocation = nil
      if step == .from { from = place } else { to = place }
      // Leave the other end alone while it is being typed.
      if step == active || (from != nil && to != nil) { advance() }
    }
    .onChange(of: journey.location.message, initial: true) { _, message in
      guard message != nil, usesLocation else { return }
      waitingForLocation = nil
      if from == nil { active = .from }
    }
    .task(id: journey.location.fix) {
      // All SF follows the phone itself.
      if onMarket { _ = await journey.locate() }
    }
    .task(id: model.places.count) {
      await journey.locateCorridor(model.places)
      from = from.map(known)
      to = to.map(known)
    }
    .task(id: typed) { await searchCity() }
  }

  private var typed: String { query.trimmingCharacters(in: .whitespaces) }
  /// Where the phone is, as an end of the trip.
  private var here: SearchPlace? {
    placeHere(journey.location.fix, city: journey.location.place, on: onMarket ? model.store.staticData : nil)
  }
  private var note: String? { error ?? (usesLocation ? journey.location.message : nil) }

  /// A city place under its corridor id too, if it has one.
  private func known(_ place: SearchPlace) -> SearchPlace {
    guard place.corridor == nil, let city = place.city else { return place }
    return SearchPlace(city, corridor: city.corridorTwin(in: model.places, at: journey.corridor)?.id)
  }

  private func searchCity() async {
    let query = typed
    if query != searched { cityPlaces = [] }
    if !query.isEmpty { try? await Task.sleep(for: .milliseconds(100)) }
    guard !Task.isCancelled else { return }
    let found = try? await journey.planner.search(query, hidden: model.hiddenAgencies)
    guard !Task.isCancelled else { return }
    cityPlaces = found ?? []
    cityFailed = found == nil
    searched = query
  }

  // MARK: - Fields

  private var fields: some View {
    HStack(spacing: 12) {
      VStack(spacing: 0) {
        field(.from, place: from) {
          Circle().strokeBorder(Theme.muted, lineWidth: 2.5).frame(width: 13, height: 13)
        }
        Hairline().padding(.leading, 44)
        field(.to, place: to) {
          RoundedRectangle(cornerRadius: 3).fill(Theme.ink).frame(width: 12, height: 12)
        }
      }
      .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 20, style: .continuous))

      Button {
        withAnimation(.spring(response: 0.4, dampingFraction: 0.7)) { spin += 180 }
        swapEnds()
      } label: {
        Image(systemName: "arrow.up.arrow.down").font(.system(size: 18, weight: .bold)).foregroundStyle(Theme.ink)
          .rotationEffect(.degrees(spin))
          .frame(width: 50, height: 50)
      }
      .background(Theme.sunken, in: Circle())
      .buttonStyle(PressScale())
      .accessibilityLabel("Swap from and to")
    }
    .padding(.top, 6)
  }

  private func field(_ step: PickerStep, place: SearchPlace?, @ViewBuilder icon: () -> some View) -> some View {
    let on = active == step
    let name = place?.name ?? (waitingForLocation == step ? "My location" : nil)
    return HStack(spacing: 12) {
      icon().frame(width: 20)
      SideBySide(spacing: 12, stackedSpacing: 0) {
        Text(step == .from ? "From" : "To").font(.system(.subheadline, weight: .semibold)).foregroundStyle(Theme.muted).frame(minWidth: 40, alignment: .leading)
        TextField(
          "", text: on ? $query : .constant(name ?? ""),
          prompt: Text(on && name != nil ? name! : "Station, address or landmark").foregroundStyle(Theme.muted)
        )
        .font(.rowTitle)
        .foregroundStyle(Theme.ink)
        .textInputAutocapitalization(.words)
        .autocorrectionDisabled()
        .submitLabel(.search)
        .onSubmit { if let first = found.first { choose(first) } }
        .focused($focused, equals: step)
        .onTapGesture { focused = step }
        .accessibilityLabel(step == .from ? "From" : "To")
        .accessibilityValue(name ?? "")
        .accessibilityIdentifier("field-\(step.rawValue)")
      }
    }
    .padding(.horizontal, 14)
    .frame(minHeight: 56)
    .background {
      if on {
        RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Theme.ink, lineWidth: 2)
      }
    }
    .contentShape(.rect)
    .onTapGesture { focused = step }
  }

  private func activate(_ step: PickerStep) {
    guard active != step else { return }
    active = step
    query = ""
  }

  // MARK: - Before typing

  @ViewBuilder private var browse: some View {
    myLocation
    let shown = recents
    if !shown.isEmpty { recentChips(shown) }
    if onMarket {
      corridorList
    } else if !cityPlaces.isEmpty {
      section("Suggested places") {
        ForEach(cityPlaces, id: \.self) { row(known(SearchPlace($0))) }
      }
    } else if cityFailed {
      message("Place search isn’t available.")
    }
  }

  private var myLocation: some View {
    Button {
      error = nil
      usesLocation = true
      if let here {
        choose(here)
      } else {
        waitingForLocation = active
        journey.location.message = nil
        journey.location.request(center: false)
        if journey.location.message != nil { waitingForLocation = nil }
        // A fix outside the city has to say so again.
        else if journey.location.fix != nil { Task { _ = await journey.locate() } }
      }
    } label: {
      HStack(spacing: 14) {
        Image(systemName: "location.fill").font(.system(size: 17, weight: .semibold)).frame(width: 26)
        Text(waitingForLocation == nil ? "My location" : "Finding your location…").font(.rowTitle)
        Spacer(minLength: 0)
      }
      .foregroundStyle(Theme.link)
      .frame(minHeight: 48)
      .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .accessibilityIdentifier("my-location")
  }

  /// The ones not already an end of the trip. A place kept by either map before they shared the
  /// list can be on it twice.
  private var recents: [SearchPlace] {
    var shown: [SearchPlace] = []
    for place in model.recents.map(known) {
      if place.id != from?.id, place.id != to?.id, !shown.contains(where: { $0.id == place.id }) { shown.append(place) }
    }
    return shown
  }

  private func recentChips(_ places: [SearchPlace]) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      header("Recent")
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          ForEach(places) { place in
            Button { choose(place) } label: {
              ChipLabel(text: place.name, systemImage: "clock")
            }
            .buttonStyle(PressScale())
            .accessibilityLabel("Recent: \(place.name)")
          }
        }
      }
      .scrollClipDisabled()
    }
  }

  @ViewBuilder private var corridorList: some View {
    let market = model.placeList.market.filter { streetStops || $0.place.station }
    let hidden = model.placeList.market.filter { !$0.place.station }.count
    let rides = self.rides
    section("Along Market Street", side: rides != nil ? "ride from \(from?.name ?? "")" : nil) {
      ForEach(Array(market.enumerated()), id: \.element.id) { i, x in
        row(SearchPlace(x.place), rides: rides, track: .init(first: i == 0, last: i == market.count - 1))
      }
      if hidden > 0 {
        Button {
          withAnimation(.snappy) { streetStops.toggle() }
        } label: {
          HStack(spacing: 14) {
            Image(systemName: streetStops ? "minus" : "plus").font(.system(size: 15, weight: .bold)).frame(width: 26)
            Text(streetStops ? "Hide street stops" : "Show \(hidden) street stops between stations").font(.rowTitle)
          }
          .foregroundStyle(Theme.ink)
          .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
          .contentShape(.rect)
        }
        .buttonStyle(PressScale())
        .accessibilityValue(streetStops ? "Shown" : "Hidden")
      }
    }
    if !model.placeList.off.isEmpty {
      section("Off Market Street") {
        ForEach(model.placeList.off) { row(SearchPlace($0.place), rides: rides) }
      }
    }
  }

  // MARK: - After typing

  private var found: [SearchPlace] {
    typed.isEmpty ? [] : searchResults(typed, places: model.places, city: cityPlaces, at: journey.corridor, onMarket: onMarket)
  }

  @ViewBuilder private var results: some View {
    let found = self.found
    if !found.isEmpty {
      let rides = self.rides
      section("Matches") { ForEach(found) { row($0, rides: rides) } }
    }
    if searched == typed {
      if cityFailed {
        message(onMarket ? "Couldn’t load the rest of San Francisco." : "Place search isn’t available.")
      } else if found.isEmpty {
        message("No match. Try a station, address or landmark.")
      }
    }
  }

  private func message(_ text: String) -> some View {
    Text(text).font(.body).foregroundStyle(Theme.muted)
  }

  private func header(_ title: String, side: String? = nil) -> some View {
    HStack(alignment: .firstTextBaseline) {
      Text(title).font(.system(.subheadline, weight: .bold)).foregroundStyle(Theme.ink).accessibilityAddTraits(.isHeader)
      Spacer()
      if let side { Text(side).font(.footnote).foregroundStyle(Theme.muted) }
    }
  }

  private func section(_ title: String, side: String? = nil, @ViewBuilder content: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      header(title, side: side)
      VStack(spacing: 0) { content() }
    }
  }

  // MARK: - Rows

  /// Where a row is on the line down the corridor's list.
  private struct Track {
    let first, last: Bool
  }

  /// Minutes from the start to each place, while choosing where to go on Market Street.
  private var rides: [String: Int]? {
    guard onMarket, active == .to, let id = from?.corridor else { return nil }
    return rideMinutes(model.menuSnapshot, originId: id, now: model.store.serverNow)
  }

  private func place(_ place: SearchPlace) -> Place? { place.corridor.flatMap { model.place($0) } }

  /// A row holds a name, its badges, the distance and "Departures", so it fills up early.
  private static let stacksFrom = DynamicTypeSize.xxLarge

  private func row(_ place: SearchPlace, rides: [String: Int]? = nil, track: Track? = nil) -> some View {
    let onCorridor = self.place(place)
    return SideBySide(spacing: 4, stackedSpacing: 0, from: Self.stacksFrom) {
      placeButton(place, onCorridor, rides: rides, track: track)
      if onCorridor?.station ?? place.city?.station ?? false {
        Button { departures(place) } label: {
          Text("Departures").font(.system(.subheadline, weight: .semibold)).foregroundStyle(Theme.muted).fixedSize()
            .padding(.horizontal, 6)
            // Under the name, it lines up with it.
            .padding(.leading, typeSize >= Self.stacksFrom ? 34 : 0)
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(PressScale())
        .accessibilityLabel("Departures from \(place.name)")
        .accessibilityIdentifier("departures-\(place.id)")
      }
    }
  }

  /// How far it is from the rider. All SF's map has 12 metres to a unit.
  private func distance(_ place: SearchPlace) -> String? {
    guard usesLocation, let here = journey.location.place, !place.isLocation,
          let at = place.city?.point ?? place.corridor.flatMap({ journey.corridor[$0] }) else { return nil }
    return String(format: "%.1f mi", hypot(at.x - here.x, at.y - here.y) * 12 / 1609.344)
  }

  private func placeButton(_ place: SearchPlace, _ onCorridor: Place?, rides: [String: Int]?, track: Track?) -> some View {
    let other = active == .from ? to : from
    let current = active == .from ? from : to
    let isFrom = from?.id == place.id
    let isTo = to?.id == place.id
    let small = track != nil && onCorridor?.station == false
    let badges = small ? [] : onCorridor.map { placeBadges($0, lines: model.store.staticData?.lines ?? [], hidden: model.hiddenAgencies) } ?? []
    let detail = badges.isEmpty ? place.city?.detail : nil
    let side: String? = isFrom ? "Start" : isTo ? "End" : place.corridor.flatMap { rides?[$0] }.map { "\($0) min" } ?? distance(place)
    return Button {
      // Choosing the other end would make a trip to nowhere: it swaps instead.
      if other?.id == place.id { swapEnds() } else { choose(place) }
    } label: {
      HStack(spacing: 14) {
        marker(track, highlight: isFrom || isTo, small: small)
        SideBySide(spacing: 18) {
          VStack(alignment: .leading, spacing: 5) {
            Text(place.name)
              .font(.system(small ? .subheadline : .body, weight: small ? .medium : .semibold))
              .foregroundStyle(current?.id == place.id ? Theme.ink : small ? Theme.muted : Theme.ink)
              .multilineTextAlignment(.leading)
            if !badges.isEmpty {
              badgeRows(badges)
            } else if let detail {
              Text(detail).font(.rowDetail).foregroundStyle(Theme.muted).multilineTextAlignment(.leading)
            }
          }
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
          if let side { sideText(side, highlight: isFrom || isTo) }
        }
        .padding(.vertical, small ? 9 : 12)
      }
      .frame(minHeight: small ? 44 : 64)
      .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .accessibilityLabel(other?.id == place.id ? "\(place.name), \(active == .from ? "your destination" : "your start")" : place.name)
    .accessibilityValue(detail ?? badges.map(\.name).joined(separator: ", "))
    .accessibilityAddTraits(current?.id == place.id ? .isSelected : [])
    .accessibilityIdentifier("place-\(place.id)")
  }

  private func marker(_ track: Track?, highlight: Bool, small: Bool) -> some View {
    ZStack {
      if let track {
        VStack(spacing: 0) {
          Rectangle().fill(track.first ? .clear : Theme.ink.opacity(0.8)).frame(width: 4)
          Rectangle().fill(track.last ? .clear : Theme.ink.opacity(0.8)).frame(width: 4)
        }
      }
      Circle()
        .fill(highlight ? Theme.ink : Theme.surface)
        .overlay(Circle().strokeBorder(highlight ? Theme.ink : Theme.ink, lineWidth: small ? 2.5 : 3.5))
        .overlay { if highlight { Circle().fill(Theme.onAction).frame(width: 7, height: 7) } }
        .frame(width: small ? 14 : 22, height: small ? 14 : 22)
    }
    .frame(width: 26)
    .frame(maxHeight: .infinity)
  }

  private func badgeRows(_ badges: [PlaceBadge]) -> some View {
    ViewThatFits(in: .horizontal) {
      badgeRow(badges[...])
      VStack(alignment: .leading, spacing: 3) {
        badgeRow(badges.prefix(6))
        badgeRow(badges.dropFirst(6))
      }
    }
  }

  private func badgeRow(_ badges: ArraySlice<PlaceBadge>) -> some View {
    HStack(spacing: 3) {
      ForEach(Array(badges.enumerated()), id: \.offset) { _, b in
        BadgeChip(text: b.text, color: b.color, textColor: b.textColor, size: 11.5)
      }
    }
    .fixedSize()
  }

  private func sideText(_ text: String, highlight: Bool) -> some View {
    Text(text)
      .font(.system(.subheadline, weight: highlight ? .bold : .medium))
      .foregroundStyle(highlight ? Theme.ink : Theme.muted)
      .fixedSize()
      .padding(.horizontal, highlight ? 10 : 0)
      .padding(.vertical, highlight ? 4 : 0)
      .background(highlight ? Theme.sunken : .clear, in: Capsule())
  }

  // MARK: - Choosing

  private func choose(_ place: SearchPlace) {
    if waitingForLocation == active { waitingForLocation = nil }
    set(place, at: active)
  }

  private func set(_ place: SearchPlace, at step: PickerStep) {
    error = nil
    // The same place at both ends is no trip: the other end is asked for again.
    if step == .from {
      from = place
      if to?.id == place.id { to = nil }
    } else {
      to = place
      if from?.id == place.id { from = nil }
    }
    advance()
  }

  private func swapEnds() {
    error = nil
    waitingForLocation = nil
    Swift.swap(&from, &to)
    advance()
  }

  /// On to the end still missing, or away with the trip.
  private func advance() {
    query = ""
    if from != nil && to != nil { return finish() }
    if from == nil && waitingForLocation != .from { active = .from }
    else { active = .to }
    if focused != nil { focused = active }
  }

  private func finish() {
    guard let from, let to else { return }
    if onMarket, let start = place(from), let end = place(to) {
      model.setTrip(from: start, to: end)
      dismiss()
      return
    }
    Task {
      guard let start = await journey.cityPlace(from, among: model.places),
            let end = await journey.cityPlace(to, among: model.places) else {
        error = "Place search isn’t available."
        return
      }
      guard start.point != end.point else {
        error = "Choose two different places."
        return
      }
      model.remember([to, from])
      plan(.init(from: start, to: end))
      dismiss()
    }
  }

  private func departures(_ station: SearchPlace) {
    if onMarket, let here = place(station) {
      model.showDepartures(at: here)
      dismiss()
    } else if let found = station.city {
      board(found)
      dismiss()
    }
  }
}
