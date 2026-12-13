import SwiftUI

/// The ride you picked: where to be and by when, a countdown, and your stops with the vehicle
/// riding above them. The Live Activity is a tap away. Port of web/src/ui/follow-panel.ts.
/// In the sheet the headline stays put, the stops scroll, and the buttons are pinned under them.
struct FollowView: View {
  let model: AppModel
  let follow: FollowModel
  var part = SheetPart.all

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if part.has(.header) { headline }
      if part.has(.body) {
        status.padding(.top, part == .all ? 12 : 0)
        FollowStops(follow: follow).padding(.top, 14)
      }
      if part.has(.footer) { actions.padding(.top, part == .all ? 16 : 0) }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(accessibilityName)
  }

  /// The sheet splits the view in three; each part is its own VoiceOver container.
  private var accessibilityName: String {
    switch part {
    case .all, .header: "Your ride"
    case .body: "Your stops"
    case .footer: "Ride actions"
    }
  }

  private var headline: some View {
    HStack(alignment: .top, spacing: 14) {
      BadgeTile(text: follow.badge, color: follow.color, textColor: follow.textColor, size: 52, tilt: -4)
        .padding(.top, 2)
      VStack(alignment: .leading, spacing: 3) {
        Text(follow.kicker).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(Theme.subtle).lineLimit(1)
        // 20 points keeps it to two lines on a phone; it wraps rather than lose the time.
        Text(follow.headline).font(.system(size: 20, weight: .heavy)).foregroundStyle(Theme.ink)
          .fixedSize(horizontal: false, vertical: true)
          .contentTransition(.opacity)
          .accessibilityAddTraits(.isHeader)
      }
      Spacer(minLength: 4)
      if !follow.count.isEmpty {
        VStack(alignment: .trailing, spacing: -4) {
          Text(follow.count).font(.system(size: follow.count == "Now" ? 28 : 42, weight: .heavy, design: .rounded))
            .foregroundStyle(Theme.ink).monospacedDigit()
            .contentTransition(.numericText(countsDown: true))
          if !follow.unit.isEmpty { Text(follow.unit).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.muted) }
        }
        .fixedSize()
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(follow.label)
  }

  private var status: some View {
    HStack(spacing: 7) {
      ToneDot(tone: .init(follow.status.tone), size: 8)
      Text(follow.status.text).foregroundStyle(Theme.subtle)
      if let label = follow.at?.label, !label.isEmpty {
        Text("· \(label)").fontWeight(.bold).foregroundStyle(Theme.ink)
      }
    }
    .font(.system(size: 14))
    .lineLimit(1)
  }

  @ViewBuilder private var actions: some View {
    let tracking = model.trackingTripId == model.followed?.option.tripId
    HStack(spacing: 10) {
      if !model.following && model.canRecentre {
        Button(action: model.recentre) {
          Label("Show on map", systemImage: "scope").font(.system(size: 15, weight: .bold)).frame(maxWidth: .infinity).frame(minHeight: 30)
        }
        .buttonStyle(.glass)
        .tint(Theme.ink)
        .transition(.opacity.combined(with: .scale(scale: 0.9)))
      }
      if follow.phase != .arrived {
        Button(action: model.toggleTracking) {
          Label(tracking ? "Stop tracking" : "Track on Lock Screen", systemImage: tracking ? "xmark.circle.fill" : "lock.iphone")
            .font(.system(size: 15, weight: .bold))
            .foregroundStyle(tracking ? Theme.text : Theme.onBlue)
            .frame(maxWidth: .infinity)
            .frame(minHeight: 30)
        }
        .buttonStyle(.glassProminent)
        .tint(tracking ? Theme.ink.opacity(0.12) : Theme.blue)
        .accessibilityIdentifier("track")
      }
    }
    .animation(.snappy, value: model.following)
  }
}

/// Your stops from where you board to where you get off, the vehicle riding above them; while it
/// is still on its way, it waits on a dashed approach to the left.
struct FollowStops: View {
  let follow: FollowModel
  /// The stops fill lead..1 of the width; the approach sits left of them.
  private let lead = 0.14

  private func stopX(_ pos: Double, _ count: Int) -> Double {
    if pos < 0 { return max(0.02, lead * (1 + pos)) }
    return lead + (count > 1 ? min(pos, Double(count - 1)) / Double(count - 1) * (1 - lead) : 0)
  }

  var body: some View {
    let n = follow.stops.count
    let line = Color(hex: follow.color)
    let labelMids = n - 2 <= 3
    GeometryReader { geo in
      let w = geo.size.width - 24
      let px = { (f: Double) in 12 + CGFloat(f) * w }
      let railY: CGFloat = 40
      ZStack(alignment: .topLeading) {
        // The approach, then the ride.
        Path { p in
          p.move(to: CGPoint(x: px(0.02), y: railY))
          p.addLine(to: CGPoint(x: px(lead), y: railY))
        }
        .stroke(Theme.muted.opacity(0.6), style: StrokeStyle(lineWidth: 3, lineCap: .round, dash: [4, 5]))
        Capsule().fill(Theme.ink.opacity(0.12)).frame(width: px(1) - px(lead), height: 5).position(x: (px(lead) + px(1)) / 2, y: railY)
        if let at = follow.at, at.pos >= 0 {
          let end = px(stopX(at.pos, n))
          Capsule().fill(line).frame(width: max(5, end - px(lead)), height: 5).position(x: (px(lead) + end) / 2, y: railY)
        }
        ForEach(Array(follow.stops.enumerated()), id: \.element.id) { i, s in
          let cx = px(stopX(Double(i), n))
          pip(s, line: line).position(x: cx, y: railY)
          if s.role != .mid || labelMids {
            VStack(spacing: 1) {
              Text(s.role == .mid ? s.short : s.name)
                .font(.system(size: 12.5, weight: s.role == .mid ? .semibold : .bold))
                .foregroundStyle(s.role == .mid ? Theme.muted : Theme.ink)
              if let t = s.time { Text(t).font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.muted).monospacedDigit() }
            }
            .lineLimit(1)
            .fixedSize()
            .position(x: labelX(cx, i: i, n: n, name: s.role == .mid ? s.short : s.name, width: geo.size.width), y: railY + 28)
          }
        }
        if let at = follow.at {
          token(line: line).position(x: px(stopX(at.pos, n)), y: railY - 22)
            .animation(.spring(response: 0.6, dampingFraction: 0.85), value: at.pos)
        }
      }
    }
    .frame(height: 84)
    .accessibilityHidden(true)
  }

  /// Ends are kept inside the view.
  private func labelX(_ cx: CGFloat, i: Int, n: Int, name: String, width: CGFloat) -> CGFloat {
    let w = textWidth(name, size: 12.5, weight: .bold)
    return min(max(cx, w / 2), width - w / 2)
  }

  @ViewBuilder private func pip(_ s: FollowStop, line: Color) -> some View {
    let big = s.role != .mid
    Circle()
      .fill(Theme.surface)
      .overlay(Circle().strokeBorder(s.passed ? line : big ? Theme.ink : Theme.muted.opacity(0.55), lineWidth: big ? 4 : 3))
      .frame(width: big ? 20 : 14, height: big ? 20 : 14)
  }

  private func token(line: Color) -> some View {
    VStack(spacing: 0) {
      BadgeChip(text: follow.badge, color: follow.color, textColor: follow.textColor, size: 14)
        .shadow(color: line.opacity(0.45), radius: 5, y: 2)
      Triangle().fill(Color(hex: follow.color)).frame(width: 10, height: 6)
    }
  }
}

private struct Triangle: SwiftUI.Shape {
  func path(in r: CGRect) -> Path {
    Path { p in
      p.move(to: CGPoint(x: r.minX, y: r.minY))
      p.addLine(to: CGPoint(x: r.maxX, y: r.minY))
      p.addLine(to: CGPoint(x: r.midX, y: r.maxY))
      p.closeSubpath()
    }
  }
}
