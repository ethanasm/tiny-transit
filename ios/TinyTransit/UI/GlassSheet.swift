import SwiftUI

/// The planner's bottom sheet: Liquid Glass floating over the bottom of the map. As on the page,
/// the header (strip, heading, chips) stays put and drags the sheet between a peek, half and
/// nearly full height, and the body scrolls under it at every height. The following view and a
/// vehicle's card are one height, their content's, up to a cap that keeps the map open above
/// them; their main action is a footer pinned under the body, so it shows at any height. It lives
/// in the view rather than being presented, so the app can rotate and an iPhone Duo can fold and
/// unfold with it up.
struct GlassSheet<Header: View, Content: View, Footer: View>: View {
  let kind: SheetKind
  let screen: CGSize
  let topLimit: Double
  /// Held by the caller, so a rotation keeps it.
  @Binding var snap: Snap
  @ViewBuilder let header: () -> Header
  @ViewBuilder let content: () -> Content
  @ViewBuilder let footer: () -> Footer

  @State private var headerHeight = 0.0
  @State private var bodyHeight = 0.0
  @State private var footerHeight = 0.0
  @State private var edges = ScrollEdges()
  @State private var dragHeight: Double?
  @State private var dragStart = 0.0

  private let band = 24.0
  private let inset = 8.0
  private let footTop = 10.0
  private let footBottom = 22.0
  private let shape = UnevenRoundedRectangle(topLeadingRadius: 32, bottomLeadingRadius: 44, bottomTrailingRadius: 44, topTrailingRadius: 32, style: .continuous)

  var body: some View {
    let foot = footerHeight > 0 ? footerHeight + footTop + footBottom : 0
    let snaps = kind.snaps(
      screen: screen.height - inset, topLimit: topLimit, header: band + headerHeight, footer: foot, natural: band + headerHeight + bodyHeight + foot)
    let height = dragHeight ?? snaps.height(kind.fixed ? .full : snap)
    VStack(spacing: 0) {
      VStack(spacing: 0) {
        grabber
        header()
          .padding(.horizontal, 14)
          .padding(.bottom, headerHeight > 0 ? 12 : 0)
          .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { headerHeight = $0 }
      }
      .contentShape(.rect)
      .gesture(drag(snaps), including: kind.fixed ? .subviews : .all)
      ScrollView {
        content()
          .padding(.horizontal, 14)
          .padding(.top, 2)
          .padding(.bottom, footerHeight > 0 ? 14 - footTop : 22)
          .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { bodyHeight = $0 }
      }
      .scrollBounceBehavior(.basedOnSize)
      .scrollIndicators(.hidden)
      .onScrollGeometryChange(for: ScrollEdges.self) { g in
        ScrollEdges(
          above: g.contentOffset.y + g.contentInsets.top > 1,
          below: g.contentOffset.y + g.containerSize.height < g.contentSize.height + g.contentInsets.bottom - 1)
      } action: { _, e in edges = e }
      // A capped card or following view fades its body out where more of it scrolls on.
      .mask {
        let fade = kind.fixed ? edges : ScrollEdges()
        VStack(spacing: 0) {
          LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: fade.above ? 14 : 0)
          Color.black
          LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: fade.below ? 30 : 0)
        }
      }
      // The main action, pinned under the body. A stack even when empty, so its height drops back
      // to 0 when the footer goes.
      VStack(spacing: 0) { footer() }
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { footerHeight = $0 }
        .padding(.horizontal, 14)
        .padding(.top, footerHeight > 0 ? footTop : 0)
        .padding(.bottom, footerHeight > 0 ? footBottom : 0)
        .fixedSize(horizontal: false, vertical: true)
    }
    .frame(height: max(band, height), alignment: .top)
    .frame(maxWidth: .infinity)
    .background(Theme.sheetWash, in: shape)
    .clipShape(shape)
    .glassEffect(.regular, in: shape)
    .shadow(color: .black.opacity(0.18), radius: 16, y: 4)
    .animation(dragHeight == nil ? .spring(response: 0.38, dampingFraction: 0.86) : nil, value: height)
  }

  /// A button as well as a handle: a tap, or VoiceOver, shows more or less, as the page's grab does.
  @ViewBuilder private var grabber: some View {
    if kind.fixed {
      Color.clear.frame(height: band - 6)
    } else {
      Button {
        snap = snap == .full ? .half : .full
      } label: {
        Capsule().fill(Theme.grabber).frame(width: 38, height: 5)
          .frame(maxWidth: .infinity, minHeight: band)
          .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(snap == .full ? "Show less" : "Show more")
      .accessibilityValue(snap == .full ? "Expanded" : "Collapsed")
      .accessibilityIdentifier("sheet-grabber")
    }
  }

  private func drag(_ snaps: SheetSnaps) -> some Gesture {
    DragGesture(minimumDistance: 6, coordinateSpace: .global)
      .onChanged { g in
        if dragHeight == nil { dragStart = snaps.height(snap) }
        dragHeight = min(snaps.full + 12, max(snaps.peek - 24, dragStart - g.translation.height))
      }
      .onEnded { g in
        let h = dragHeight ?? snaps.height(snap)
        snap = settle(h, velocity: -g.velocity.height / 1000, snaps)
        dragHeight = nil
      }
  }
}

/// Whether a scroll view has more content above and below what it shows.
struct ScrollEdges: Equatable {
  var above = false
  var below = false
}

/// What floats in the open map between the top bar and the bottom sheet on the narrow layout.
struct StripChrome: Equatable {
  /// The open map must be this tall for the slider, or the rail while following: its track runs
  /// from 44 under the top bar to 14 over the sheet, so it gets at least 162 points to drag.
  static let edgeControlStrip = 220.0
  /// The open map must be this tall for the credits line over the departures or the results.
  static let creditsStrip = 90.0

  /// The slider, or the rail while following. Never beside a card: the card is about one vehicle,
  /// which the camera holds in the strip, and the slider would drag the map away from it.
  let edgeControl: Bool
  /// The credits line, along the bottom of the strip. Never beside a card, and beside the
  /// following view only when the strip is as tall as the slider needs: the camera holds the
  /// vehicle in the middle of the strip, and in a shorter one the 34-point line runs into it.
  let credits: Bool

  /// `open` is the height of map between the top bar and the sheet.
  init(kind: SheetKind, open: Double) {
    edgeControl = kind != .card && open >= Self.edgeControlStrip
    credits = kind != .card && open >= (kind == .follow ? Self.edgeControlStrip : Self.creditsStrip)
  }
}

/// What the sheet holds, which decides its heights.
enum SheetKind: Equatable {
  case ask, trip, follow, card

  @MainActor init(_ model: AppModel) {
    if model.card != nil {
      self = .card
    } else if model.follow != nil {
      self = .follow
    } else {
      self = model.mode == .trip ? .trip : .ask
    }
  }

  /// The following view and the card are one height, their content's, up to the height that
  /// leaves `mapKeep` of map open under the top bar.
  var fixed: Bool { self == .follow || self == .card }

  /// The map a card or the following view leaves open between the top bar and the sheet: a
  /// quarter of the screen, never under 200 points. 200 points shows the vehicle the card
  /// describes, its label and a block of street around it on the folded iPhone Duo (678 tall),
  /// where the card would otherwise cover the map; on taller phones a quarter keeps the map
  /// reading as a map rather than a strip.
  static func mapKeep(screen: Double) -> Double { max(200, screen * 0.25) }

  /// What a capped card or following view always shows of its scrolling body.
  static let bodyGlimpse = 96.0

  /// `header` is the grabber and the header and `footer` the pinned action; the peek adds the
  /// first row under the header (departures also show the first group's heading). `screen` is
  /// the height the sheet stands in.
  func snaps(screen: Double, topLimit: Double, header: Double, footer: Double = 0, natural: Double) -> SheetSnaps {
    switch self {
    case .ask: return SheetSnaps(peek: header + 110, screen: screen, topLimit: topLimit, natural: natural)
    case .trip: return SheetSnaps(peek: header + 82, screen: screen, topLimit: topLimit, natural: natural)
    case .follow, .card:
      // The map gives way before the header and the main action do.
      let cap = max(header + footer + Self.bodyGlimpse, screen - topLimit - Self.mapKeep(screen: screen))
      let h = min(natural, cap)
      return SheetSnaps(peek: h, half: h, full: h)
    }
  }
}
