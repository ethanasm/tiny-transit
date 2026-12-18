import SwiftUI

/// A draft stays in the sheet. Dismissing an edit leaves the current route intact.
struct CityTripPicker: View {
  typealias Place = CityPlanner.Place
  typealias Side = CityJourney.Side

  let journey: CityJourney
  let submit: (CityJourney.Pair) -> Void
  @Environment(\.dismiss) private var dismiss
  @AppStorage("cityRecentPlaces") private var recentData = Data()
  @State private var from: Place?
  @State private var to: Place?
  @State private var side: Side
  @State private var query = ""
  @State private var results: [Place] = []
  @State private var error: String?
  @State private var waitingForLocation: Side?
  @FocusState private var focus: Side?

  init(journey: CityJourney, side: Side, submit: @escaping (CityJourney.Pair) -> Void) {
    self.journey = journey
    self.submit = submit
    _from = State(initialValue: journey.pair?.from ?? journey.location.place)
    _to = State(initialValue: journey.pair?.to)
    _side = State(initialValue: side)
    if journey.pair == nil && journey.location.place == nil && journey.location.message == nil {
      _waitingForLocation = State(initialValue: .from)
    }
  }

  private var recents: [Place] {
    let saved = (try? JSONDecoder().decode([Place].self, from: recentData)) ?? []
    // A previous search may have stored agencies that are now hidden.
    return saved.map { place in
      let labels = place.detail.components(separatedBy: " · ")
      guard labels.allSatisfy({ ["Muni", "BART", "Caltrain"].contains($0) }) else { return place }
      return Place(name: place.name, detail: "Station", x: place.x, y: place.y)
    }
  }

  private var suggestions: [Place] {
    guard query.isEmpty else { return results }
    let saved = recents
    return saved + results.filter { result in
      !saved.contains { $0.point == result.point && $0.name == result.name }
    }
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        HStack {
          Text(side == .from ? "Starting point" : "Plan a trip").font(.title2.bold())
          Spacer()
          Button { dismiss() } label: {
            Image(systemName: "xmark.circle.fill").font(.title2).foregroundStyle(Theme.subtle).frame(width: 44, height: 44)
          }
          .accessibilityLabel("Close trip planner")
        }
        if let message = journey.location.message {
          Text(message).font(.subheadline).foregroundStyle(Theme.subtle)
        }
        HStack(spacing: 4) {
          VStack(spacing: 0) {
            field(.from, value: from)
            Divider()
            field(.to, value: to)
          }
          Button {
            let start = from
            from = to
            to = start
            waitingForLocation = nil
            submitOrAdvance()
          } label: {
            Image(systemName: "arrow.up.arrow.down").frame(width: 44, height: 44)
          }
          .disabled(from == nil && to == nil)
          .accessibilityLabel("Swap starting point and destination")
        }
        .padding(.leading, 14).padding(.trailing, 6)
        .background(Theme.muted.opacity(0.12), in: RoundedRectangle(cornerRadius: 20))
        HStack {
          Label("Leave now", systemImage: "clock").fontWeight(.semibold)
          Spacer()
          Label("San Francisco only", systemImage: "mappin.and.ellipse").foregroundStyle(Theme.subtle)
        }.font(.subheadline)
        if let error { Text(error).font(.subheadline).foregroundStyle(.red) }
        Text(query.isEmpty ? (recents.isEmpty ? "Suggested places" : "Recent and suggested places") : "Search results")
          .font(.subheadline.bold()).foregroundStyle(Theme.subtle)
        LazyVStack(spacing: 0) {
          if query.isEmpty {
            result("My location", detail: waitingForLocation == nil ? "Use current location" : "Finding your location…",
                   icon: "location.fill") {
              if let here = journey.location.place {
                choose(here)
              } else {
                waitingForLocation = side
                journey.location.request(center: false)
              }
            }
          }
          ForEach(suggestions, id: \.self) { place in
            result(place.name, detail: place.detail, icon: "mappin.and.ellipse") { choose(place) }
          }
          if !query.isEmpty && results.isEmpty && error == nil {
            Text("No matching places in San Francisco. Try a station, landmark or street.")
              .foregroundStyle(Theme.subtle).frame(maxWidth: .infinity, alignment: .leading)
          }
        }
      }
      .padding(20)
    }
    .scrollDismissesKeyboard(.interactively)
    .foregroundStyle(Theme.ink)
    .onChange(of: focus) { _, value in
      if let value, value != side {
        query = ""
        side = value
      }
    }
    .onChange(of: journey.location.place) { _, value in
      guard let value, let target = waitingForLocation else { return }
      waitingForLocation = nil
      if target == .from { from = value } else { to = value }
      if target == side || (from != nil && to != nil) { submitOrAdvance() }
    }
    .onChange(of: journey.location.message, initial: true) { _, message in
      if message != nil {
        waitingForLocation = nil
        if from == nil { side = .from }
      }
    }
    .task(id: query) {
      do {
        error = nil
        results = []
        if !query.isEmpty { try await Task.sleep(for: .milliseconds(100)) }
        let places = try await journey.planner.search(query, hidden: journey.hiddenAgencies)
        if !Task.isCancelled { results = places }
      } catch {
        if !Task.isCancelled { self.error = "Place search isn’t available." }
      }
    }
  }

  private func field(_ field: Side, value: Place?) -> some View {
    let hint = field == .from ? "Choose starting point" : "Where to?"
    let prompt = value?.name ?? (waitingForLocation == field ? "My location" : hint)
    return HStack(spacing: 12) {
      Image(systemName: field == .from ? "location.fill" : "mappin.and.ellipse")
        .foregroundStyle(field == .from ? Theme.blue : Theme.subtle).frame(width: 18)
      TextField(hint, text: Binding(get: { side == field ? query : "" }, set: { text in
        side = field
        query = text
        if waitingForLocation == field { waitingForLocation = nil }
      }), prompt: Text(prompt).foregroundColor(value == nil ? Theme.subtle : Theme.ink))
      .focused($focus, equals: field)
      .textInputAutocapitalization(.words)
      .autocorrectionDisabled()
      .submitLabel(.search)
      .onSubmit { if let first = results.first { choose(first) } }
      .accessibilityLabel(hint)
      .accessibilityIdentifier(field == .from ? "city-from" : "city-to")
    }
    .frame(minHeight: 50)
  }

  @ViewBuilder private func result(_ title: String, detail: String, icon: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      HStack(spacing: 12) {
        Image(systemName: icon).foregroundStyle(Theme.blue).frame(width: 36, height: 36)
          .background(Theme.blue.opacity(0.12), in: Circle())
        VStack(alignment: .leading, spacing: 3) {
          Text(title).font(.headline)
          Text(detail).font(.subheadline).foregroundStyle(Theme.subtle)
        }
        Spacer()
        Image(systemName: "chevron.right").font(.footnote.bold())
      }
      .frame(minHeight: 60).contentShape(.rect)
    }
    .buttonStyle(.plain)
    Divider()
  }

  private func choose(_ place: Place) {
    if waitingForLocation == side { waitingForLocation = nil }
    if side == .from { from = place } else { to = place }
    submitOrAdvance()
  }

  private func submitOrAdvance() {
    query = ""
    focus = nil
    guard let from, let to else {
      side = from == nil ? .from : .to
      return
    }
    guard from.point != to.point else {
      error = "Choose two different places."
      return
    }
    let used = [to, from].filter { !$0.isLocation }
    let saved = used + recents.filter { !used.contains($0) }
    if let data = try? JSONEncoder().encode(Array(saved.prefix(5))) { recentData = data }
    submit(.init(from: from, to: to))
    dismiss()
  }
}
