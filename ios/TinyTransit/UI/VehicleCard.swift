import SwiftUI

/// Tap any vehicle: what it is, how sure we are of where it is, where it stops next. Fills the
/// bottom sheet while open, or floats over the map when the planner is docked. Both maps use it.
/// Same design as web/src/ui/vehicle-card.ts.
/// In the sheet its title row stays put, the boxes and stops scroll, and Follow is pinned under them.
struct VehicleCard: View {
  let card: VehicleCardModel
  let close: () -> Void
  let follow: () -> Void
  let tapStop: (String) -> Void
  let yours: (String) -> Void
  var part = SheetPart.all

  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var line: Color { card.color.color }

  var body: some View {
    // Under the sheet's still header the body starts flush; the sheet spaces them.
    let lead = part == .all ? 12.0 : 0
    VStack(alignment: .leading, spacing: 0) {
      if part.has(.header) { header }
      if part.has(.body) {
        if let y = card.yours { yoursBox(y).padding(.top, lead) }
        statusBox.padding(.top, card.yours == nil ? lead : 12)
        if !card.stops.isEmpty {
          stopList.padding(.top, 14)
        } else if !card.noStops.isEmpty {
          Text(card.noStops).font(.system(size: 13)).foregroundStyle(Theme.muted).padding(.top, 14).padding(.horizontal, 4)
        }
      }
      if part.has(.footer), card.status != .gone { followButton.padding(.top, part == .all ? 14 : 0) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier(part == .all || part == .header ? "vehicle-card" : "vehicle-card-\(part)")
  }

  // MARK: - Parts

  private var header: some View {
    HStack(alignment: .top, spacing: 12) {
      let radius = BadgeShape(card.badge).radius(48, wide: 15)
      HStack(spacing: 4) {
        if let icon = card.regionalIcon {
          Image(icon).resizable().frame(width: 20, height: 20)
        }
        Text(card.badge)
      }
        .font(.system(size: card.badge.count > 2 ? 14 : 19, weight: .heavy))
        .foregroundStyle(card.textColor.color)
        .lineLimit(1)
        .minimumScaleFactor(0.6)
        .padding(.horizontal, 8)
        .frame(minWidth: 48, minHeight: 48)
        .background {
          RoundedRectangle(cornerRadius: radius)
            .fill(line)
            .overlay(alignment: .bottom) {
              Rectangle().fill(.black.opacity(0.16)).frame(height: 3)
            }
            .clipShape(RoundedRectangle(cornerRadius: radius))
            .shadow(color: line.opacity(0.45), radius: 6, y: 4)
        }
        .rotationEffect(.degrees(-4))
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(card.title).font(.system(size: 19, weight: .heavy)).foregroundStyle(Theme.ink)
          .accessibilityAddTraits(.isHeader)
        Text(card.subtitle).font(.system(size: 13)).foregroundStyle(Theme.subtle)
      }
      .padding(.top, 2)
      Spacer(minLength: 4)
      Button(action: close) {
        Image(systemName: "xmark").font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.ink)
          .frame(width: 36, height: 36)
          .background(Theme.ink.opacity(0.07), in: Circle())
      }
      .buttonStyle(PressScale())
      .accessibilityLabel("Close")
      .accessibilityIdentifier("vehicle-card-close")
    }
  }

  private func yoursBox(_ y: CardYours) -> some View {
    Button { yours(y.tripId) } label: {
      HStack(spacing: 10) {
        VStack(alignment: .leading, spacing: 1) {
          Text("YOUR RIDE").font(.system(size: 11, weight: .bold)).tracking(0.7).foregroundStyle(Theme.blue)
          Text(y.text).font(.system(size: 13)).foregroundStyle(Theme.text)
        }
        Spacer(minLength: 4)
        Image(systemName: "chevron.right").font(.system(size: 14, weight: .bold)).foregroundStyle(Theme.blue)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
      .background(Theme.blueWash, in: RoundedRectangle(cornerRadius: 14))
      .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.blue, lineWidth: 1.5))
    }
    .buttonStyle(PressScale())
  }

  private var statusBox: some View {
    VStack(alignment: .leading, spacing: 3) {
      HStack(spacing: 8) {
        StatusDot(status: card.status, animate: !reduceMotion)
        Text(card.statusText).font(.system(size: 13.5, weight: .bold)).foregroundStyle(Theme.ink)
      }
      Group {
        if !card.whereText.isEmpty {
          Text(card.whereText).font(.system(size: 13)).foregroundStyle(Theme.subtle)
        }
        if !card.statusNote.isEmpty {
          Text(card.statusNote).font(.system(size: 12)).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
        }
      }
      .padding(.leading, 17)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .background(Theme.ink.opacity(0.045), in: RoundedRectangle(cornerRadius: 14))
    .accessibilityElement(children: .combine)
  }

  private var stopList: some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack(alignment: .firstTextBaseline) {
        Text(card.stopsTitle.uppercased()).font(.system(size: 11, weight: .bold)).tracking(0.8).foregroundStyle(Theme.muted)
          .accessibilityAddTraits(.isHeader)
        Spacer()
        if card.findsStops || card.stops.contains(where: \.rideable) {
          Text(card.findsStops ? "Tap one to find it on the map" : "Tap one to ride there")
            .font(.system(size: 11.5)).foregroundStyle(Theme.muted)
        }
      }
      .padding(.horizontal, 2)
      VStack(spacing: 0) {
        ForEach(Array(card.stops.enumerated()), id: \.element.id) { i, stop in
          stopRow(stop, first: i == 0)
        }
      }
      // The line's own colour runs down the stops, pip to pip.
      .background(alignment: .leading) {
        RoundedRectangle(cornerRadius: 2).fill(line).frame(width: 4).padding(.vertical, 22).padding(.leading, 13)
      }
      if !card.footer.isEmpty {
        Text(card.footer).font(.system(size: 12)).foregroundStyle(Theme.muted).padding(.leading, 38).padding(.top, 2)
      }
    }
  }

  @ViewBuilder private func stopRow(_ s: CardStop, first: Bool) -> some View {
    let row = HStack(spacing: 12) {
      Circle()
        .fill(first ? line : Theme.surface)
        .overlay(Circle().strokeBorder(line, lineWidth: 3.5))
        .frame(width: 18, height: 18)
        .background(Circle().fill(line.opacity(first ? 0.25 : 0)).frame(width: 26, height: 26))
      Text(s.name).font(.system(size: 14.5, weight: first ? .bold : .medium)).foregroundStyle(Theme.ink).lineLimit(1)
      Spacer(minLength: 4)
      VStack(alignment: .trailing, spacing: 0) {
        Text(s.minutes).font(.system(size: 14, weight: .heavy)).foregroundStyle(Theme.ink)
        Text(s.clock).font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.muted)
      }
    }
    .padding(.leading, 6)
    .padding(.trailing, 8)
    .frame(minHeight: 44)
    .contentShape(Rectangle())
    let when = s.minutes == "now" ? "now" : "in " + s.minutes.replacingOccurrences(of: "~", with: "about ")
    if s.rideable || card.findsStops {
      Button { tapStop(s.placeId) } label: { row }
        .buttonStyle(StopPress(line: line))
        .accessibilityLabel((card.findsStops ? "Find \(s.name) on the map, " : "Ride to \(s.name), ") + when)
        .accessibilityIdentifier("ride-\(s.placeId)")
    } else {
      row.accessibilityElement(children: .ignore)
        .accessibilityLabel("\(s.name), \(when)")
    }
  }

  private var followButton: some View {
    Button(action: follow) {
      Label(card.following ? "Following" : "Follow", systemImage: "scope")
        .font(.system(size: 15, weight: .bold))
        .frame(maxWidth: .infinity, minHeight: 48)
        .foregroundStyle(card.following ? Theme.surface : Theme.ink)
        .background(card.following ? Theme.ink : Theme.ink.opacity(0.07), in: RoundedRectangle(cornerRadius: 15))
        .animation(.easeOut(duration: 0.2), value: card.following)
    }
    .buttonStyle(PressScale())
    .accessibilityValue(card.following ? "On" : "Off")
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
        Circle().fill(Color(white: 0.62)).frame(width: 9, height: 9)
      case .gone:
        Circle().strokeBorder(Color(white: 0.62), lineWidth: 2).frame(width: 10, height: 10)
      }
    }
    .frame(width: 9, height: 9)
    .onAppear {
      guard animate else { return }
      withAnimation(.easeOut(duration: 1.8).repeatForever(autoreverses: false)) { ping = true }
    }
  }
}

private struct StopPress: ButtonStyle {
  let line: Color
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background(line.opacity(configuration.isPressed ? 0.14 : 0), in: RoundedRectangle(cornerRadius: 12))
      .scaleEffect(configuration.isPressed ? 0.985 : 1)
  }
}
