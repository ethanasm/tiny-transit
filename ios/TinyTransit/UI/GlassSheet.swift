import SwiftUI

/// The planner's bottom sheet: Liquid Glass floating over the bottom of the map, snapping to a peek,
/// half and nearly full height. Below full, a drag anywhere on it resizes it; at full its content
/// scrolls and the grabber drags it down. It lives in the view rather than being presented, so the
/// app can rotate and an iPhone Duo can fold and unfold with it on screen.
struct GlassSheet<Content: View>: View {
  /// Each kind of content opens at its own snap; a change of kind resets it.
  let kind: SheetKind
  let screen: CGSize
  let topLimit: Double
  @ViewBuilder let content: () -> Content

  @State private var snap = Snap.half
  @State private var natural = 0.0
  @State private var dragHeight: Double?
  @State private var dragStart = 0.0

  private let band = 22.0
  private let inset = 8.0
  private let shape = UnevenRoundedRectangle(topLeadingRadius: 32, bottomLeadingRadius: 44, bottomTrailingRadius: 44, topTrailingRadius: 32, style: .continuous)

  var body: some View {
    let snaps = kind.snaps(screen: screen.height - inset, topLimit: topLimit, natural: natural + band)
    let height = dragHeight ?? snaps.height(kind.fixed ? .half : snap)
    VStack(spacing: 0) {
      grabber(snaps)
      ScrollView {
        content()
          .padding(.horizontal, 14)
          .padding(.top, 4)
          .padding(.bottom, 22)
          .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { natural = $0 }
      }
      .scrollBounceBehavior(.basedOnSize)
      .scrollIndicators(.hidden)
      .scrollDisabled(snap != .full && !kind.fixed && snaps.full > snaps.half + 2)
    }
    .frame(height: max(band, height), alignment: .top)
    .frame(maxWidth: .infinity)
    .background(Theme.sheetWash, in: shape)
    .clipShape(shape)
    .glassEffect(.regular, in: shape)
    .shadow(color: .black.opacity(0.18), radius: 16, y: 4)
    .gesture(drag(snaps), including: snap == .full || kind.fixed ? .subviews : .all)
    .animation(dragHeight == nil ? .spring(response: 0.38, dampingFraction: 0.86) : nil, value: height)
    .onChange(of: kind, initial: true) { _, k in snap = k.opening }
    .accessibilityElement(children: .contain)
    .accessibilityAction(named: snap == .full ? "Show less" : "Show more") { snap = snap == .full ? .half : .full }
  }

  private func grabber(_ snaps: SheetSnaps) -> some View {
    Capsule().fill(Theme.grabber).frame(width: 38, height: 5)
      .frame(maxWidth: .infinity, minHeight: band)
      .contentShape(.rect)
      .gesture(drag(snaps), including: kind.fixed ? .none : .all)
      .onTapGesture { if !kind.fixed { snap = snap == .full ? .half : .full } }
      .accessibilityHidden(true)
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

/// What the sheet holds, which decides its snaps.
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

  /// The following view is one height, its content's.
  var fixed: Bool { self == .follow }

  var opening: Snap { .half }

  /// The peek shows the heading and the first row.
  func snaps(screen: Double, topLimit: Double, natural: Double) -> SheetSnaps {
    switch self {
    case .ask: SheetSnaps(peek: 196, screen: screen, topLimit: topLimit, natural: natural)
    case .trip: SheetSnaps(peek: 300, screen: screen, topLimit: topLimit, natural: natural)
    case .card: SheetSnaps(peek: 220, screen: screen, topLimit: topLimit, natural: natural)
    case .follow:
      SheetSnaps(peek: natural, half: min(natural, screen - topLimit - 10), full: min(natural, screen - topLimit - 10))
    }
  }
}
