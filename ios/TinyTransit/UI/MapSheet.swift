import SwiftUI

/// Where the sheet goes: the bottom edge of the window, or a panel beside the map.
struct SheetFrame: Equatable {
  let screen: CGSize
  let safe: EdgeInsets
  let layout: ChromeLayout
  /// The height of the notes at the top of the map, which the sheet and the credit stay clear of.
  var notes = 0.0

  /// The top of the sheet at the height it settled at, or where the open map ends beside a panel.
  func top(of height: Double) -> Double { layout.docked ? screen.height : screen.height - height }
}

/// The one sheet over the map. It sits on the bottom edge at one of three heights, and its header
/// drags it between them while the body scrolls under it. Its main action is a footer pinned under
/// the body, so it shows at any height. On a wide window the same content fills a panel beside the
/// map. It lives in the view rather than being presented, so the map stays in use around it.
struct MapSheet<Header: View, Content: View, Footer: View>: View {
  let kind: SheetKind
  let frame: SheetFrame
  /// Another one starts at the top of its body.
  var contentID: String = ""
  /// Held by the caller, so a rotation keeps it.
  @Binding var snap: Snap
  /// Told each height the sheet settles at, not the ones on the way.
  let settled: (Double) -> Void
  let credits: () -> Void
  @ViewBuilder let header: () -> Header
  @ViewBuilder let content: () -> Content
  @ViewBuilder let footer: () -> Footer

  @State private var headerHeight = 0.0
  @State private var bodyHeight = 0.0
  @State private var footerHeight = 0.0
  /// Drops back to nil by itself, also when the system cancels the drag.
  @GestureState private var dragHeight: Double?
  /// A finger is on the list, rather than the list running on after it.
  @State private var held = false
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @Environment(\.accessibilitySwitchControlEnabled) private var switchControl

  private var docked: Bool { frame.layout.docked }
  /// At the largest text sizes, or in a low window, the header scrolls with the body rather than fill the sheet.
  private var pinned: Bool { !typeSize.isAccessibilitySize && frame.screen.height >= 500 }
  private var metrics: SheetMetrics {
    SheetMetrics(kind: kind, header: pinned ? headerHeight : 0, body: bodyHeight, footer: footerHeight, safeBottom: frame.safe.bottom)
  }

  var body: some View {
    if docked { panel } else { sheet }
  }

  // MARK: - On the bottom edge

  private var sheet: some View {
    let m = metrics
    let snaps = m.snaps(window: frame.screen.height, topLimit: frame.safe.top, notes: frame.notes)
    let height = dragHeight ?? snaps.height(snap)
    let shape = UnevenRoundedRectangle(topLeadingRadius: 30, topTrailingRadius: 30, style: .continuous)
    return VStack(spacing: 0) {
      VStack(spacing: 0) {
        handle(snaps)
        if pinned { top.padding(.bottom, m.headerGap) }
      }
      .contentShape(.rect)
      .gesture(drag(snaps))
      scroll(m, snaps: snaps)
      bottom(m)
    }
    .frame(height: height, alignment: .top)
    .padding(.leading, frame.safe.leading)
    .padding(.trailing, frame.layout.sheetWidth == nil ? frame.safe.trailing : 0)
    .frame(maxWidth: frame.layout.sheetWidth ?? .infinity)
    .background(Theme.surface)
    .clipShape(shape)
    .background { shape.fill(Theme.surface).shadow(color: shadow, radius: 15, y: -6) }
    .animation(dragHeight != nil || reduceMotion ? nil : .spring(response: 0.38, dampingFraction: 0.88), value: height)
    .frame(width: frame.screen.width, height: frame.screen.height, alignment: .bottomLeading)
    .onChange(of: snaps.height(snap), initial: true) { _, height in settled(height) }
  }

  private var shadow: Color { Color(red: 8 / 255, green: 16 / 255, blue: 36 / 255).opacity(0.26) }

  /// A button as well as a handle: a press goes to the next height, and from the tallest to the lowest.
  private func handle(_ snaps: SheetSnaps) -> some View {
    let tallest = snaps.height(snap) >= snaps.full
    return Button {
      snap = tallest ? .peek : snap.next(in: snaps)
    } label: {
      Capsule().fill(Theme.handle).frame(width: 36, height: 5)
        .frame(maxWidth: .infinity, minHeight: SheetMetrics.grabber)
        .contentShape(Rectangle().inset(by: -8))
    }
    .buttonStyle(.plain)
    .accessibilityLabel(tallest ? "Make the panel smaller" : "Make the panel taller")
    .accessibilityAdjustableAction { snap = $0 == .increment ? snap.next(in: snaps) : snap.previous(in: snaps) }
    .accessibilityIdentifier("sheet-grabber")
  }

  private func drag(_ snaps: SheetSnaps) -> some Gesture {
    DragGesture(minimumDistance: 8, coordinateSpace: .global)
      .updating($dragHeight) { g, height, _ in
        // A sideways swipe isn't for the sheet.
        guard height != nil || abs(g.translation.height) > abs(g.translation.width) else { return }
        height = dragged(g.translation.height, snaps)
      }
      .onEnded { g in
        guard abs(g.translation.height) > abs(g.translation.width) else { return }
        snap = settle(dragged(g.translation.height, snaps), velocity: -g.velocity.height / 1000, snaps)
      }
  }

  private func dragged(_ by: Double, _ snaps: SheetSnaps) -> Double {
    min(snaps.full + 12, max(snaps.peek - 24, snaps.height(snap) - by))
  }

  // MARK: - Beside the map

  private var panel: some View {
    let m = metrics
    let layout = frame.layout
    let shape = RoundedRectangle(cornerRadius: layout.corner, style: .continuous)
    return VStack(spacing: 0) {
      if pinned { top.padding(.top, 18).padding(.bottom, m.headerGap) }
      scroll(m, snaps: nil)
      bottom(m)
    }
    .frame(width: layout.panelWidth, height: layout.panelHeight(frame.screen, safe: frame.safe), alignment: .top)
    .background(Theme.surface)
    .clipShape(shape)
    .background { shape.fill(Theme.surface).shadow(color: shadow, radius: layout.corner == 0 ? 0 : 12, y: 2) }
    .offset(x: layout.panelLeft, y: layout.panelTop(frame.safe))
    .frame(width: frame.screen.width, height: frame.screen.height, alignment: .topLeading)
    .onAppear { settled(0) }
  }

  // MARK: - Parts

  private var top: some View {
    header()
      .frame(maxWidth: .infinity, alignment: .leading)
      // Its parts move with the sheet, not each on its own.
      .geometryGroup()
      .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { headerHeight = $0 }
      .padding(.horizontal, SheetMetrics.edge)
  }

  /// The main action, pinned under the body. A stack even when empty, so its height drops back to 0
  /// when the footer goes.
  private func bottom(_ m: SheetMetrics) -> some View {
    VStack(spacing: 0) { footer() }
      .frame(maxWidth: .infinity)
      .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { footerHeight = $0 }
      .padding(.horizontal, SheetMetrics.edge)
      .padding(.top, m.footerTop)
      .padding(.bottom, m.footer > 0 ? (docked && frame.layout.corner > 0 ? 18 : m.under) : 0)
      .fixedSize(horizontal: false, vertical: true)
  }

  private func scroll(_ m: SheetMetrics, snaps: SheetSnaps?) -> some View {
    // A drag on the list first makes the sheet as tall as it goes; then the list scrolls. VoiceOver
    // and Switch Control scroll it at any height.
    let grows = snaps.map { $0.height(snap) < $0.full - 1 } == true && !voiceOver && !switchControl
    return ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if !pinned { top.padding(.horizontal, -SheetMetrics.edge).padding(.top, docked ? 18 : 0).padding(.bottom, SheetMetrics.headerGap) }
        content()
        // The sheet can cover the map and its credit, but for a ride on Market Street, which is only as tall as its contents.
        if !docked, kind != .follow { CreditsLine(floats: false, showAll: credits).padding(.top, 8) }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .onGeometryChange(for: Double.self) { $0.size.height.rounded() } action: { bodyHeight = $0 }
      .padding(.horizontal, SheetMetrics.edge)
      .padding(.top, SheetMetrics.bodyTop)
      .padding(.bottom, m.footer > 0 ? SheetMetrics.bodyBottomOverFooter : m.under)
    }
    .id(contentID)
    .scrollDisabled(grows)
    .scrollBounceBehavior(snaps.map { $0.half < $0.full - 1 } == true ? .always : .basedOnSize)
    .scrollIndicators(.hidden)
    .onScrollPhaseChange { _, phase in held = phase == .interacting }
    // Pulled down from its top, the list hands the drag back to the sheet.
    .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top < -56 } action: { _, pulled in
      if pulled, held, let snaps, snaps.half < snaps.full - 1 { snap = .half }
    }
    .highPriorityGesture(drag(snaps ?? SheetSnaps(peek: 0, half: 0, full: 0)), including: grows ? .all : .subviews)
  }
}

extension ChromeLayout {
  func panelTop(_ safe: EdgeInsets) -> Double { max(safe.top, margin) }
  func panelHeight(_ screen: CGSize, safe: EdgeInsets) -> Double {
    screen.height - panelTop(safe) - (corner == 0 ? 0 : max(safe.bottom, margin))
  }
}
