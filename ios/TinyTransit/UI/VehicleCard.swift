import SwiftUI

/// Tap any vehicle: what it is, how sure we are of where it is, where it stops next. Both maps use it.
/// In the sheet its title row stays put, the status and stops scroll, and Follow is pinned under them.
struct VehicleCard: View {
  let card: VehicleCardModel
  let close: () -> Void
  let follow: () -> Void
  let tapStop: (String) -> Void
  let yours: (String) -> Void
  let part: SheetPart

  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var line: Color { card.color.color }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if part == .header { header }
      if part == .body {
        if let y = card.yours { yoursBox(y).padding(.bottom, 14) }
        status
        if !card.stops.isEmpty {
          stopList.padding(.top, 12)
        } else if !card.noStops.isEmpty {
          Text(card.noStops).font(.rowDetail).foregroundStyle(Theme.muted).padding(.top, 12)
        }
      }
      if part == .footer, card.status != .gone { followButton }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier(part == .header ? "vehicle-card" : "vehicle-card-\(part)")
  }

  // MARK: - Parts

  private var header: some View {
    HStack(alignment: .top, spacing: 12) {
      badge
      VStack(alignment: .leading, spacing: 1) {
        Text(card.title).font(.sheetTitle).foregroundStyle(Theme.ink).minimumScaleFactor(0.8)
          .accessibilityAddTraits(.isHeader)
          .takesFocus(card.vehicleId)
        Text(card.subtitle).font(.rowDetail).foregroundStyle(Theme.muted)
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
      RoundButton(systemImage: "xmark", label: "Close", action: close)
        .accessibilityIdentifier("vehicle-card-close")
    }
  }

  private var badge: some View {
    let kind = BadgeShape(card.badge)
    let height = kind.long ? 38.0 : 46.0
    return HStack(spacing: 4) {
      if let icon = card.regionalIcon { Image(icon).resizable().frame(width: 20, height: 20) }
      Text(card.badge)
    }
    .font(.system(size: card.badge.count > 2 ? 14 : 20, weight: .heavy))
    .foregroundStyle(card.textColor.color)
    .lineLimit(1)
    .minimumScaleFactor(0.6)
    .padding(.horizontal, 8)
    .frame(minWidth: kind.long ? 54 : 46, minHeight: height)
    .background(line, in: RoundedRectangle(cornerRadius: kind.radius(height, wide: height * 0.3)))
    .fixedSize()
    .accessibilityHidden(true)
  }

  private func yoursBox(_ y: CardYours) -> some View {
    Button { yours(y.tripId) } label: {
      HStack(spacing: 10) {
        VStack(alignment: .leading, spacing: 1) {
          Text("Your ride").font(.rowTitle).foregroundStyle(Theme.ink)
          Text(y.text).font(.rowDetail).foregroundStyle(Theme.muted)
        }
        .multilineTextAlignment(.leading)
        Spacer(minLength: 4)
        Image(systemName: "chevron.right").font(.system(size: 14, weight: .bold)).foregroundStyle(Theme.ink)
      }
      .padding(14)
      .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 20))
    }
    .buttonStyle(PressScale())
  }

  private var status: some View {
    VStack(alignment: .leading, spacing: 3) {
      HStack(spacing: 8) {
        StatusDot(status: card.status, animate: !reduceMotion)
        Text(card.statusText).font(.system(.subheadline, weight: .semibold))
          .foregroundStyle(card.status == .live ? Theme.live : Theme.text)
      }
      Group {
        if !card.whereText.isEmpty { Text(card.whereText).foregroundStyle(Theme.text) }
        if !card.statusNote.isEmpty { Text(card.statusNote).foregroundStyle(Theme.muted) }
      }
      .font(.rowDetail)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.leading, 17)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }

  private var stopList: some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack(alignment: .firstTextBaseline) {
        Text(card.stopsTitle).font(.system(.subheadline, weight: .bold)).foregroundStyle(Theme.ink)
          .accessibilityAddTraits(.isHeader)
        Spacer()
        if card.findsStops || card.stops.contains(where: \.rideable) {
          Text(card.findsStops ? "Tap one to find it" : "Tap one to ride there").font(.footnote).foregroundStyle(Theme.muted)
        }
      }
      VStack(spacing: 0) {
        ForEach(Array(card.stops.enumerated()), id: \.element.id) { i, stop in
          stopRow(stop, first: i == 0)
        }
      }
      // The line's own colour runs down the stops, pip to pip.
      .background(alignment: .leading) {
        RoundedRectangle(cornerRadius: 2).fill(line).frame(width: 4).padding(.vertical, 24).padding(.leading, 7)
      }
      if !card.footer.isEmpty { Text(card.footer).font(.footnote).foregroundStyle(Theme.muted).padding(.leading, 32) }
    }
  }

  @ViewBuilder private func stopRow(_ s: CardStop, first: Bool) -> some View {
    let row = HStack(spacing: 14) {
      Circle()
        .fill(first ? line : Theme.surface)
        .overlay(Circle().strokeBorder(line, lineWidth: 3.5))
        .frame(width: 18, height: 18)
      Text(s.name).font(.system(.body, weight: first ? .semibold : .regular)).foregroundStyle(Theme.ink).multilineTextAlignment(.leading)
      Spacer(minLength: 4)
      VStack(alignment: .trailing, spacing: 0) {
        Text(s.minutes == "now" ? "Now" : s.minutes).font(.rowTitle).foregroundStyle(s.minutes == "now" ? Theme.now : Theme.ink)
        Text(s.clock).font(.footnote).foregroundStyle(Theme.muted)
      }
      .monospacedDigit()
      .fixedSize()
    }
    .padding(.vertical, 4)
    .frame(minHeight: 50)
    .contentShape(Rectangle())
    let when = s.minutes == "now" ? "now" : "in " + s.minutes.replacingOccurrences(of: "~", with: "about ")
    if s.rideable || card.findsStops {
      Button { tapStop(s.placeId) } label: { row }
        .buttonStyle(PressScale())
        .accessibilityLabel((card.findsStops ? "Find \(s.name) on the map, " : "Ride to \(s.name), ") + when)
        .accessibilityIdentifier("ride-\(s.placeId)")
    } else {
      row.accessibilityElement(children: .ignore)
        .accessibilityLabel("\(s.name), \(when)")
    }
  }

  private var followButton: some View {
    Button(card.following ? "Stop following" : "Follow on the map", action: follow)
      .buttonStyle(ActionStyle(quiet: card.following))
      .accessibilityIdentifier("vehicle-card-follow")
  }
}

/// Live pulses; estimated is a dashed ring; faded is grey; gone is an empty ring.
private struct StatusDot: View {
  let status: CardStatus
  let animate: Bool
  @State private var ping = false

  var body: some View {
    ZStack {
      switch status {
      case .live:
        if animate {
          Circle().strokeBorder(Theme.live, lineWidth: 2)
            .frame(width: 17, height: 17)
            .scaleEffect(ping ? 1.1 : 0.4)
            .opacity(ping ? 0 : 0.9)
        }
        Circle().fill(Theme.live).frame(width: 9, height: 9)
      case .estimated:
        Circle().strokeBorder(Theme.estimated, style: StrokeStyle(lineWidth: 2, dash: [2.5, 2])).frame(width: 11, height: 11)
      case .faded:
        Circle().fill(Theme.handle).frame(width: 9, height: 9)
      case .gone:
        Circle().strokeBorder(Theme.handle, lineWidth: 2).frame(width: 10, height: 10)
      }
    }
    .frame(width: 9, height: 9)
    .onAppear {
      guard animate else { return }
      withAnimation(.easeOut(duration: 1.8).repeatForever(autoreverses: false)) { ping = true }
    }
  }
}
