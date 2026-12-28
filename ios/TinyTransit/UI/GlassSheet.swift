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

  private let shape = UnevenRoundedRectangle(topLeadingRadius: 32, bottomLeadingRadius: 44, bottomTrailingRadius: 44, topTrailingRadius: 32, style: .continuous)

  var body: some View {
    let m = SheetMetrics(kind: kind, header: headerHeight, body: bodyHeight, footer: footerHeight)
    let snaps = m.snaps(window: screen.height, topLimit: topLimit)
    let height = dragHeight ?? snaps.height(kind.fixed ? .full : snap)
    VStack(spacing: 0) {
      VStack(spacing: 0) {
        grabber
        header()
          .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { headerHeight = $0 }
          .padding(.horizontal, 14)
          .padding(.bottom, m.headerGap)
      }
      .contentShape(.rect)
      .gesture(drag(snaps), including: kind.fixed ? .subviews : .all)
      ScrollView {
        content()
          .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { bodyHeight = $0 }
          .padding(.horizontal, 14)
          .padding(.top, SheetMetrics.bodyTop)
          .padding(.bottom, m.bodyBottom)
      }
      .scrollBounceBehavior(.basedOnSize)
      .scrollIndicators(.hidden)
      .onScrollGeometryChange(for: ScrollEdges.self) { g in
        ScrollEdges(
          above: g.contentOffset.y + g.contentInsets.top > 1,
          below: g.contentOffset.y + g.containerSize.height < g.contentSize.height + g.contentInsets.bottom - 1)
      } action: { _, e in edges = e }
      // A capped card or following view fades its body out where more of it scrolls on.
      .modifier(EdgeFade(edges: edges, on: kind.fixed))
      // The main action, pinned under the body. A stack even when empty, so its height drops back
      // to 0 when the footer goes.
      VStack(spacing: 0) { footer() }
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { footerHeight = $0 }
        .padding(.horizontal, 14)
        .padding(.top, m.footerTop)
        .padding(.bottom, m.footerBottom)
        .fixedSize(horizontal: false, vertical: true)
    }
    .frame(height: max(SheetMetrics.grabber, height), alignment: .top)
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
      Color.clear.frame(height: SheetMetrics.plainGrabber)
    } else {
      Button {
        snap = snap == .full ? .half : .full
      } label: {
        Capsule().fill(Theme.grabber).frame(width: 38, height: 5)
          .frame(maxWidth: .infinity, minHeight: SheetMetrics.grabber)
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

/// How the sheet's measured parts and its spacing add up to the heights `SheetKind.snaps` works
/// from. GlassSheet lays itself out with these same numbers, so the cap that keeps the main action
/// on screen is worked out from the sheet as drawn.
struct SheetMetrics: Equatable {
  /// The grabber's band over the header. A card or the following view does not drag and keeps a
  /// shorter plain band.
  static let grabber = 24.0
  static let plainGrabber = 18.0
  /// Under the header.
  static let headerGap = 12.0
  /// Over and under the body; under it, 4 above a pinned footer's 10 makes the same 14 as in the
  /// docked panel.
  static let bodyTop = 2.0
  static let bodyBottom = 22.0
  static let bodyBottomOverFooter = 4.0
  /// Over and under a pinned footer.
  static let footerTop = 10.0
  static let footerBottom = 22.0
  /// The sheet stands this far off the bottom of the window.
  static let inset = 8.0

  let kind: SheetKind
  /// The header, body and footer as they lay out, without the sheet's spacing; 0 when empty.
  var header = 0.0
  var body = 0.0
  var footer = 0.0

  var headerGap: Double { header > 0 ? Self.headerGap : 0 }
  var bodyBottom: Double { footer > 0 ? Self.bodyBottomOverFooter : Self.bodyBottom }
  var footerTop: Double { footer > 0 ? Self.footerTop : 0 }
  var footerBottom: Double { footer > 0 ? Self.footerBottom : 0 }

  /// What stays put at the top: the grabber's band and the header with its gap.
  var top: Double { (kind.fixed ? Self.plainGrabber : Self.grabber) + header + headerGap }
  /// The pinned footer with its spacing.
  var bottom: Double { footerTop + footer + footerBottom }
  /// The whole sheet at its content's height.
  var natural: Double { top + Self.bodyTop + body + bodyBottom + bottom }

  /// `window` is the window's height and `topLimit` where the top bar ends, from the window's top.
  func snaps(window: Double, topLimit: Double) -> SheetSnaps {
    kind.snaps(screen: window - Self.inset, topLimit: topLimit, header: top, footer: bottom, natural: natural)
  }
}

/// Whether a scroll view has more content above and below what it shows.
struct ScrollEdges: Equatable {
  var above = false
  var below = false
}

/// Fades a scroll view's content out at an edge where more of it continues. Off, there is no mask
/// at all, so the departures and results lists scroll without an offscreen pass.
private struct EdgeFade: ViewModifier {
  let edges: ScrollEdges
  let on: Bool

  func body(content: Content) -> some View {
    if on {
      content.mask {
        VStack(spacing: 0) {
          LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: edges.above ? 14 : 0)
          Color.black
          LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: edges.below ? 30 : 0)
        }
      }
    } else {
      content
    }
  }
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
  /// A card beside the map instead of over it, so it may take all the height there is.
  case side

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
  var fixed: Bool { self == .follow || self == .card || self == .side }

  /// The map a card or the following view leaves open between the top bar and the sheet: a
  /// quarter of the screen, never under 200 points. 200 points shows the vehicle the card
  /// describes, its label and a block of street around it on the folded iPhone Duo (678 tall),
  /// where the card would otherwise cover the map; on taller phones a quarter keeps the map
  /// reading as a map rather than a strip.
  static func mapKeep(screen: Double) -> Double { max(200, screen * 0.25) }

  /// What a capped card or following view always shows of its scrolling body.
  static let bodyGlimpse = 96.0

  /// `header` is the grabber and the header and `footer` the pinned action; the peek adds the
  /// first row under the header. `screen` is the height the sheet stands in.
  func snaps(screen: Double, topLimit: Double, header: Double, footer: Double = 0, natural: Double) -> SheetSnaps {
    switch self {
    case .ask, .trip: return SheetSnaps(peek: header + 82, screen: screen, topLimit: topLimit, natural: natural)
    case .follow, .card, .side:
      // The map gives way before the header and the main action do.
      let keep = self == .side ? 0 : Self.mapKeep(screen: screen)
      let cap = max(header + footer + Self.bodyGlimpse, screen - topLimit - keep)
      let h = min(natural, cap)
      return SheetSnaps(peek: h, half: h, full: h)
    }
  }
}
