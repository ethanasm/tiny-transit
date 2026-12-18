import SwiftUI

enum PickerStep: String, Identifiable {
  case from, to
  var id: String { rawValue }
}

/// Plan a trip: From and To fields with a swap, recent places, and every place as the corridor runs,
/// stations with the lines they serve and the ride from your start. Street stops fold away. Typing
/// searches every place by word prefix. Port of web/src/ui/picker.ts.
struct PickerView: View {
  let model: AppModel
  @State private var from: Place?
  @State private var to: Place?
  @State private var active: PickerStep
  @State private var query = ""
  @State private var streetStops: Bool
  @State private var spin = 0.0
  @FocusState private var focused: PickerStep?
  @Environment(\.dismiss) private var dismiss

  init(model: AppModel, step: PickerStep) {
    self.model = model
    // With a trip, edit it; before one, the start is the place in view.
    let from = model.dest != nil ? model.origin : model.here
    _from = State(initialValue: from)
    _to = State(initialValue: model.dest)
    _active = State(initialValue: step == .to && from != nil ? .to : .from)
    _streetStops = State(initialValue: [from, model.dest].contains { $0.map { !$0.station } ?? false })
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 22) {
          fields
          list
        }
        .padding(.horizontal, 18)
        .padding(.bottom, 30)
      }
      .scrollDismissesKeyboard(.immediately)
      .navigationTitle("Plan a trip")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel", systemImage: "xmark") { dismiss() }
        }
      }
    }
  }

  // MARK: - Fields

  private var fields: some View {
    HStack(spacing: 12) {
      VStack(spacing: 0) {
        field(.from, place: from) {
          Circle().strokeBorder(Theme.muted, lineWidth: 2.5).frame(width: 13, height: 13)
        }
        Rectangle().fill(Theme.ink.opacity(0.08)).frame(height: 1).padding(.leading, 44)
        field(.to, place: to) {
          RoundedRectangle(cornerRadius: 3).fill(Theme.blue).frame(width: 12, height: 12)
        }
      }
      .background(Theme.ink.opacity(0.055), in: RoundedRectangle(cornerRadius: 20, style: .continuous))

      Button {
        withAnimation(.spring(response: 0.4, dampingFraction: 0.7)) { spin += 180 }
        Swift.swap(&from, &to)
        query = ""
        if from != nil && to != nil { return finish() }
        active = from == nil ? .from : .to
      } label: {
        Image(systemName: "arrow.up.arrow.down").font(.system(size: 18, weight: .bold)).foregroundStyle(Theme.ink)
          .rotationEffect(.degrees(spin))
          .frame(width: 50, height: 50)
      }
      .buttonStyle(PressScale())
      .glassEffect(.regular.interactive(), in: .circle)
      .accessibilityLabel("Swap from and to")
    }
    .padding(.top, 6)
  }

  private func field(_ step: PickerStep, place: Place?, @ViewBuilder icon: () -> some View) -> some View {
    let on = active == step
    return HStack(spacing: 12) {
      icon().frame(width: 20)
      Text(step == .from ? "From" : "To").font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.muted).frame(width: 40, alignment: .leading)
      TextField(
        "", text: on ? $query : .constant(place?.name ?? ""),
        prompt: Text(on && place != nil ? place!.name : "Station or Market St stop").foregroundStyle(Theme.muted)
      )
      .font(.system(size: 17, weight: .semibold))
      .foregroundStyle(Theme.ink)
      .textInputAutocapitalization(.words)
      .autocorrectionDisabled()
      .submitLabel(.search)
      .focused($focused, equals: step)
      .onTapGesture { activate(step) }
      .accessibilityLabel(step == .from ? "From" : "To")
      .accessibilityValue(place?.name ?? "")
      .accessibilityIdentifier("field-\(step.rawValue)")
    }
    .padding(.horizontal, 14)
    .frame(minHeight: 56)
    .background {
      if on {
        RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Theme.blue, lineWidth: 2).padding(2)
      }
    }
    .contentShape(.rect)
    .onTapGesture { activate(step) }
  }

  private func activate(_ step: PickerStep) {
    if active != step {
      active = step
      query = ""
    }
    focused = step
  }

  // MARK: - The list

  @ViewBuilder private var list: some View {
    let rides = active == .to ? from.map { rideMinutes(model.menuSnapshot, originId: $0.id, now: model.store.serverNow) } : nil
    let q = query.trimmingCharacters(in: .whitespaces)
    if !q.isEmpty {
      let found = searchPlaces(q, model.places)
      if found.isEmpty {
        Text("No station or stop called \u{201C}\(q)\u{201D} on this map.").font(.system(size: 15)).foregroundStyle(Theme.subtle)
      } else {
        section("Matches") { ForEach(found) { placeRow($0, rides: rides, small: false, line: false) } }
      }
    } else {
      let shown = model.recents.compactMap { model.place($0) }.filter { $0.id != from?.id && $0.id != to?.id }.prefix(4)
      if !shown.isEmpty {
        VStack(alignment: .leading, spacing: 10) {
          header("Recent")
          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
              ForEach(Array(shown)) { p in
                Button { choose(p) } label: {
                  Label(p.name, systemImage: "clock.arrow.circlepath").font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.text)
                }
                .buttonStyle(.glass)
                .accessibilityLabel("Recent: \(p.name)")
              }
            }
          }
          .scrollClipDisabled()
        }
      }

      let market = model.placeList.market.filter { streetStops || $0.place.station }
      let hidden = model.placeList.market.filter { !$0.place.station }.count
      section("Along Market Street", side: rides != nil ? "ride from \(from?.name ?? "")" : nil) {
        ForEach(Array(market.enumerated()), id: \.element.id) { i, x in
          placeRow(x.place, rides: rides, small: !x.place.station, line: true, first: i == 0, last: i == market.count - 1)
        }
        if hidden > 0 {
          Button {
            withAnimation(.snappy) { streetStops.toggle() }
          } label: {
            HStack(spacing: 14) {
              Image(systemName: streetStops ? "minus" : "plus").font(.system(size: 15, weight: .bold)).frame(width: 26)
              Text(streetStops ? "Hide street stops" : "Show \(hidden) street stops between stations").font(.system(size: 16, weight: .semibold))
            }
            .foregroundStyle(Theme.blue)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .contentShape(.rect)
          }
          .buttonStyle(PressScale())
          .accessibilityValue(streetStops ? "Shown" : "Hidden")
        }
      }
      if !model.placeList.off.isEmpty {
        section("Off Market Street") {
          ForEach(model.placeList.off) { placeRow($0.place, rides: rides, small: false, line: false) }
        }
      }
    }
  }

  private func header(_ title: String, side: String? = nil) -> some View {
    HStack(alignment: .firstTextBaseline) {
      Text(title).font(.system(size: 15, weight: .bold)).foregroundStyle(Theme.subtle).accessibilityAddTraits(.isHeader)
      Spacer()
      if let side { Text(side).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.muted) }
    }
  }

  private func section(_ title: String, side: String? = nil, @ViewBuilder content: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      header(title, side: side)
      VStack(spacing: 0) { content() }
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

  private func placeRow(_ place: Place, rides: [String: Int]?, small: Bool, line: Bool, first: Bool = false, last: Bool = false) -> some View {
    let other = active == .from ? to : from
    let current = active == .from ? from : to
    let isFrom = from?.id == place.id
    let isTo = to?.id == place.id
    let badges = small ? [] : placeBadges(place, lines: model.store.staticData?.lines ?? [], hidden: model.hiddenAgencies)
    let side: String? = isFrom ? "Start" : isTo ? "End" : rides?[place.id].map { "\($0) min" }
    let highlight = isFrom || isTo
    return Button {
      if other?.id == place.id {
        // Choosing the other end would make a trip to nowhere: it swaps instead.
        Swift.swap(&from, &to)
        if from != nil && to != nil { finish() }
        return
      }
      choose(place)
    } label: {
      HStack(spacing: 14) {
        ZStack {
          if line {
            VStack(spacing: 0) {
              Rectangle().fill(first ? .clear : Theme.ink.opacity(0.8)).frame(width: 4)
              Rectangle().fill(last ? .clear : Theme.ink.opacity(0.8)).frame(width: 4)
            }
          }
          Circle()
            .fill(highlight ? Theme.blue : Theme.surface)
            .overlay(Circle().strokeBorder(highlight ? Theme.blue : Theme.ink, lineWidth: small ? 2.5 : 3.5))
            .overlay { if highlight { Circle().fill(Theme.onBlue).frame(width: 7, height: 7) } }
            .frame(width: small ? 14 : 22, height: small ? 14 : 22)
        }
        .frame(width: 26)
        .frame(maxHeight: .infinity)
        VStack(alignment: .leading, spacing: 5) {
          Text(place.name)
            .font(.system(size: small ? 15 : 18, weight: small ? .medium : .semibold))
            .foregroundStyle(current?.id == place.id ? Theme.blue : small ? Theme.subtle : Theme.ink)
          if !badges.isEmpty {
            ViewThatFits(in: .horizontal) {
              badgeRow(badges[...])
              VStack(alignment: .leading, spacing: 3) {
                badgeRow(badges.prefix(6))
                badgeRow(badges.dropFirst(6))
              }
            }
          }
        }
        .padding(.vertical, small ? 9 : 12)
        Spacer(minLength: 4)
        if let side {
          Text(side)
            .font(.system(size: 14, weight: highlight ? .bold : .medium))
            .foregroundStyle(highlight ? Theme.blue : Theme.muted)
            .padding(.horizontal, highlight ? 10 : 0)
            .padding(.vertical, highlight ? 4 : 0)
            .background(highlight ? Theme.blueWash : .clear, in: Capsule())
        }
      }
      .frame(minHeight: small ? 44 : 64)
      .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .accessibilityLabel(other?.id == place.id ? "\(place.name), \(active == .from ? "your destination" : "your start")" : place.name)
    .accessibilityValue(badges.map(\.name).joined(separator: ", "))
    .accessibilityAddTraits(current?.id == place.id ? .isSelected : [])
    .accessibilityIdentifier("place-\(place.id)")
  }

  // MARK: - Choosing

  private func choose(_ place: Place) {
    query = ""
    if active == .from {
      from = place
      if to?.id == place.id { to = nil }
      if to != nil { return finish() }
      active = .to
    } else {
      to = place
      if from?.id == place.id { from = nil }
      if from != nil { return finish() }
      active = .from
    }
    if focused != nil { focused = active }
  }

  private func finish() {
    guard let from, let to else { return }
    model.setTrip(from: from, to: to)
    dismiss()
  }
}
