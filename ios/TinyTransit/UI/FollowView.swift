import SwiftUI

/// The ride you picked: where to be and by when, a countdown, and your stops with the vehicle
/// riding above them. The Live Activity is a tap away. Port of web/src/ui/follow-panel.ts.
/// In the sheet the headline stays put, the stops scroll, and the buttons are pinned under them.
struct FollowView: View {
  let model: AppModel
  let follow: FollowModel
  let part: SheetPart
  @ScaledMetric(relativeTo: .largeTitle) private var scale: CGFloat = 1

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if part == .header { top }
      if part == .body {
        status
        FollowStops(follow: follow).padding(.top, 14)
        options.padding(.top, 10)
      }
      if part == .footer { track }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(part == .header ? "Your ride" : part == .body ? "Your stops" : "Ride actions")
  }

  private var top: some View {
    HStack(alignment: .top, spacing: 12) {
      headline
      RoundButton(systemImage: "xmark", label: "End ride", action: model.endRide)
        .accessibilityIdentifier("end-ride")
    }
  }

  private var headline: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 8) {
        BadgeChip(text: follow.badge, color: follow.color, textColor: follow.textColor, size: 15)
        Text(follow.kicker).font(.rowTitle).foregroundStyle(Theme.muted)
      }
      if !follow.count.isEmpty {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          Text(follow.count).font(.system(size: min(84, (follow.count == "Now" ? 38 : 60) * scale), weight: .bold).width(.expanded))
            .monospacedDigit()
            .contentTransition(.numericText(countsDown: true))
          if !follow.unit.isEmpty { Text(follow.unit).font(.sheetTitle) }
        }
        .lineLimit(1).minimumScaleFactor(0.5)
      }
      Text(follow.headline).font(.system(.title3, weight: .semibold))
        .fixedSize(horizontal: false, vertical: true)
        .contentTransition(.opacity)
        .accessibilityAddTraits(.isHeader)
        .takesFocus("ride")
    }
    .foregroundStyle(Theme.ink)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(follow.label)
  }

  private var status: some View {
    FlowRow(spacing: 7) {
      ToneDot(tone: .init(follow.status.tone), size: 8)
      Text(follow.status.text).foregroundStyle(Theme.muted)
      if let label = follow.at?.label, !label.isEmpty { Text(label).fontWeight(.semibold).foregroundStyle(Theme.ink) }
    }
    .font(.rowDetail)
  }

  private var options: some View {
    HStack(spacing: 10) {
      Button("All options", action: model.leaveFollow).buttonStyle(.quiet)
        .accessibilityIdentifier("all-options")
      if !model.following && model.canRecentre { Button("Show on map", action: model.recentre).buttonStyle(.quiet) }
    }
  }

  @ViewBuilder private var track: some View {
    let tracking = model.trackingTripId == model.followed?.option.tripId
    if follow.phase != .arrived {
      Button(tracking ? "Stop tracking" : "Track on Lock Screen", action: model.toggleTracking)
        .buttonStyle(ActionStyle(quiet: tracking))
        .accessibilityIdentifier("track")
    }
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
