import SwiftUI

/// The Market Street slider: a slim glass track down the right edge of the map. The thumb sits
/// where along Market the camera is; dragging it, or touching anywhere on the track, moves the
/// camera along the street at the current zoom. Station labels appear while it is in use and glide
/// there when tapped. Port of web/src/ui/scrubber.ts.
struct MarketSlider: View {
  let corridor: Corridor
  let scene: MapScene

  @State private var active = false
  @State private var shown = false
  @State private var grab: CGFloat?
  @State private var linger: Task<Void, Never>?

  /// The rail starts this far inside each end, so the thumb fits at the ends.
  private let pad: CGFloat = 22
  private let labelGap: CGFloat = 26

  var body: some View {
    GeometryReader { geo in
      let cam = scene.feed.cam
      let range = reachableRange(corridor, cam)
      let worth = range.map { $0.hi - $0.lo > 1 && sliderWorthShowing(corridor, cam, shownNow: shown) } ?? false
      let visible = worth && geo.size.height > 150
      let len = max(1, geo.size.height - pad * 2)
      ZStack(alignment: .topTrailing) {
        if visible, let range {
          let s = cameraS(corridor, cam, range)
          let thumbY = pad + CGFloat(fractionOf(range, s)) * len
          track(range: range, len: len, height: geo.size.height)
          thumb.position(x: geo.size.width - 22, y: thumbY)
            .allowsHitTesting(false)
          if active {
            labels(range: range, len: len, width: geo.size.width)
              .transition(.opacity.combined(with: .move(edge: .trailing)))
          }
        }
      }
      .frame(width: geo.size.width, height: geo.size.height)
      .onChange(of: worth) { _, now in shown = now }
      .accessibilityElement(children: .ignore)
      .accessibilityHidden(!visible)
      .accessibilityLabel("Position along Market Street")
      .accessibilityValue(range.map { sliderValueText(corridor.stations, cameraS(corridor, cam, $0)) } ?? "")
      .accessibilityAdjustableAction { dir in
        guard let range else { return }
        let here = cameraS(corridor, cam, range)
        // Up the screen is up the slider.
        let to = stepStation(corridor.stations, range, here, dir == .increment ? -1 : 1)
        scene.glide(to: corridor.track.pointAt(to))
      }
    }
    .animation(.easeOut(duration: 0.2), value: active)
  }

  private func track(range: CorridorRange, len: CGFloat, height: CGFloat) -> some View {
    ZStack(alignment: .top) {
      Capsule()
        .fill(.clear)
        .frame(width: 10, height: height)
        .chromeGlass(.capsule)
        .overlay(Capsule().strokeBorder(Theme.sliderEdge, lineWidth: 1.5))
      ForEach(corridor.stations) { st in
        Capsule().fill(Theme.sliderMark).frame(width: 6, height: 2)
          .offset(y: pad + CGFloat(fractionOf(range, st.s)) * len - 1)
      }
    }
    .frame(width: 44, height: height)
    .contentShape(Rectangle())
    .gesture(
      DragGesture(minimumDistance: 0)
        .onChanged { g in
          let thumbY = pad + CGFloat(fractionOf(range, cameraS(corridor, scene.feed.cam, range))) * len
          if grab == nil {
            // Grabbing the thumb keeps it where the finger took it; anywhere else, it comes to the finger.
            grab = abs(g.startLocation.y - thumbY) <= 26 ? g.startLocation.y - thumbY : 0
            wake()
          }
          let s = sAtFraction(range, Double((g.location.y - (grab ?? 0) - pad) / len))
          scene.centreAlong(corridor.track.pointAt(s))
        }
        .onEnded { _ in
          grab = nil
          rest()
        }
    )
    .frame(maxWidth: .infinity, alignment: .trailing)
  }

  private var thumb: some View {
    VStack(spacing: 3) {
      Capsule().fill(Theme.sliderMark).frame(width: 12, height: 2)
      Capsule().fill(Theme.sliderMark).frame(width: 12, height: 2)
    }
    .frame(width: 30, height: 42)
    .chromeGlass(.capsule, interactive: true)
    .overlay(Capsule().strokeBorder(Theme.sliderEdge, lineWidth: 1.5))
    .shadow(color: .black.opacity(0.18), radius: 4, y: 2)
    .scaleEffect(active ? 1.08 : 1)
  }

  private func labels(range: CorridorRange, len: CGFloat, width: CGFloat) -> some View {
    let ys = corridor.stations.map { (id: $0.id, y: Double(pad + CGFloat(fractionOf(range, $0.s)) * len)) }
    let fit = fitLabels(ys, minGap: Double(labelGap))
    return ForEach(Array(zip(corridor.stations, ys)), id: \.0.id) { st, y in
      if fit.contains(st.id) {
        Button {
          wake()
          scene.glide(to: corridor.track.pointAt(min(max(st.s, range.lo), range.hi)))
          rest()
        } label: {
          Text(st.name).font(.system(size: 13, weight: .bold)).foregroundStyle(Theme.ink)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .chromeGlass(.capsule, interactive: true)
            .fixedSize()
        }
        .buttonStyle(PressScale())
        .frame(width: width - 50, alignment: .trailing)
        .position(x: (width - 50) / 2, y: CGFloat(y.y))
        .accessibilityHidden(true)
      }
    }
  }

  private func wake() {
    linger?.cancel()
    active = true
  }

  private func rest() {
    linger?.cancel()
    linger = Task {
      try? await Task.sleep(for: .seconds(1.6))
      if !Task.isCancelled, grab == nil { active = false }
    }
  }
}

/// While following, a slim rail replaces the slider: your line's stops, the ridden stretch in the
/// line's colour, and your vehicle riding it. Port of the rail in web/src/ui/follow-panel.ts.
struct CorridorRail: View {
  let rail: RailModel
  let follow: FollowModel

  var body: some View {
    GeometryReader { geo in
      let h = min(geo.size.height, 460)
      let pad: CGFloat = 20
      let len = h - pad * 2
      let y = { (f: Double) in pad + CGFloat(f) * len }
      let line = Color(hex: follow.color)
      ZStack(alignment: .top) {
        Capsule().fill(Theme.ink.opacity(0.14)).frame(width: 4, height: len).offset(y: pad)
        if rail.span.count == 2 {
          Capsule().fill(line).frame(width: 6, height: max(6, y(rail.span[1]) - y(rail.span[0]))).offset(y: y(rail.span[0]))
        }
        ForEach(rail.stops) { s in
          dot(s, line: line).position(x: 22, y: y(s.x))
        }
        if let t = rail.token {
          BadgeChip(text: follow.badge, color: follow.color, textColor: follow.textColor, size: 13)
            .overlay(alignment: t.x <= 0.01 ? .top : .bottom) {
              if t.beyond {
                Image(systemName: t.x <= 0.01 ? "chevron.up" : "chevron.down").font(.system(size: 8, weight: .black))
                  .foregroundStyle(Theme.ink).offset(y: t.x <= 0.01 ? -9 : 9)
              }
            }
            .shadow(color: line.opacity(0.5), radius: 4, y: 2)
            .position(x: 22, y: y(t.x))
            .animation(.spring(response: 0.6, dampingFraction: 0.85), value: t.x)
        }
      }
      .frame(width: 44, height: h)
      .chromeGlass(.capsule)
      .frame(maxWidth: .infinity, alignment: .trailing)
    }
    .accessibilityHidden(true)
  }

  @ViewBuilder private func dot(_ s: StripStop, line: Color) -> some View {
    switch s.role {
    case .origin, .dest:
      Circle().fill(Theme.surface).overlay(Circle().strokeBorder(Theme.ink, lineWidth: 3.5)).frame(width: 16, height: 16)
    case .inside:
      Circle().fill(Theme.surface).overlay(Circle().strokeBorder(line, lineWidth: 2.5)).frame(width: 11, height: 11)
    case .outside:
      Circle().fill(Theme.surface).overlay(Circle().strokeBorder(Theme.muted.opacity(0.6), lineWidth: 2)).frame(width: 10, height: 10)
    }
  }
}
