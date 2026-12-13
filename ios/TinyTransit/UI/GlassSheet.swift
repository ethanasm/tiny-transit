import SwiftUI

/// The planner's bottom sheet: Liquid Glass floating over the bottom of the map. As on the page,
/// the header (strip, heading, chips) stays put and drags the sheet between a peek, half and
/// nearly full height, and the body scrolls under it at every height. The following view and a
/// vehicle's card are one height, their content's, up to nearly full. It lives in the view rather
/// than being presented, so the app can rotate and an iPhone Duo can fold and unfold with it up.
struct GlassSheet<Header: View, Content: View>: View {
  let kind: SheetKind
  let screen: CGSize
  let topLimit: Double
  /// Held by the caller, so a rotation keeps it.
  @Binding var snap: Snap
  @ViewBuilder let header: () -> Header
  @ViewBuilder let content: () -> Content

  @State private var headerHeight = 0.0
  @State private var bodyHeight = 0.0
  @State private var dragHeight: Double?
  @State private var dragStart = 0.0

  private let band = 24.0
  private let inset = 8.0
  private let shape = UnevenRoundedRectangle(topLeadingRadius: 32, bottomLeadingRadius: 44, bottomTrailingRadius: 44, topTrailingRadius: 32, style: .continuous)

  var body: some View {
    let snaps = kind.snaps(
      screen: screen.height - inset, topLimit: topLimit, header: band + headerHeight, natural: band + headerHeight + bodyHeight)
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
          .padding(.bottom, 22)
          .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { bodyHeight = $0 }
      }
      .scrollBounceBehavior(.basedOnSize)
      .scrollIndicators(.hidden)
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

  /// The following view and the card are one height, their content's, up to nearly full.
  var fixed: Bool { self == .follow || self == .card }

  /// `header` is the grabber and the header; the peek adds the first row under it (departures
  /// also show the first group's heading).
  func snaps(screen: Double, topLimit: Double, header: Double, natural: Double) -> SheetSnaps {
    switch self {
    case .ask: SheetSnaps(peek: header + 110, screen: screen, topLimit: topLimit, natural: natural)
    case .trip: SheetSnaps(peek: header + 82, screen: screen, topLimit: topLimit, natural: natural)
    case .follow, .card:
      SheetSnaps(peek: natural, half: natural, full: min(natural, max(header, screen - topLimit - 10)))
    }
  }
}
