import SwiftUI

/// The full-width button: ink for the one thing to do, quiet for the rest.
struct ActionStyle: ButtonStyle {
  var quiet = false
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.action)
      .multilineTextAlignment(.center)
      .foregroundStyle(quiet ? Theme.ink : Theme.onAction)
      .padding(.horizontal, 18)
      .padding(.vertical, 8)
      .frame(maxWidth: .infinity, minHeight: 54)
      .background(quiet ? Theme.sunken : Theme.action, in: RoundedRectangle(cornerRadius: 27))
      .contentShape(RoundedRectangle(cornerRadius: 27))
      .opacity(!enabled ? 0.45 : configuration.isPressed ? 0.85 : 1)
      .scaleEffect(configuration.isPressed ? 0.98 : 1)
      .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
  }
}

extension ButtonStyle where Self == ActionStyle {
  static var action: ActionStyle { ActionStyle() }
  static var quiet: ActionStyle { ActionStyle(quiet: true) }
}

/// A round button inside a sheet, such as the one that closes it.
struct RoundButton: View {
  let systemImage: String
  let label: String
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Image(systemName: systemImage)
        .font(.system(size: 16, weight: .bold))
        .foregroundStyle(Theme.ink)
        .frame(width: 44, height: 44)
        .background(Theme.sunken, in: Circle())
        .contentShape(.circle)
    }
    .buttonStyle(PressScale())
    .accessibilityLabel(label)
  }
}

/// The top of a sheet: its title, a line under it, and the button that closes it.
struct SheetHeader<Under: View>: View {
  let title: String
  var closeLabel = "Close"
  var closeID = ""
  let close: () -> Void
  @ViewBuilder let under: () -> Under

  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      VStack(alignment: .leading, spacing: 2) {
        Text(title).font(.sheetTitle).foregroundStyle(Theme.ink).lineLimit(3).minimumScaleFactor(0.8)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityAddTraits(.isHeader)
          .takesFocus(title)
        under()
      }
      .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
      RoundButton(systemImage: "xmark", label: closeLabel, action: close)
        .accessibilityIdentifier(closeID)
    }
  }
}

/// "Where to?" with the account beside it, and up to three recent places. The top of the first sheet
/// on both maps.
struct WhereBar: View {
  let id: String
  /// The place a trip starts from, when it is already known.
  var from: String?
  let recents: [SearchPlace]
  /// Whether there is an account to show, or only settings.
  let billing: Bool
  let search: () -> Void
  let go: (SearchPlace) -> Void
  let account: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 10) {
        Button(action: search) {
          HStack(spacing: 12) {
            Image(systemName: "magnifyingglass").font(.system(size: 18, weight: .bold))
            Text("Where to?").font(.system(.title3, weight: .semibold))
            Spacer(minLength: 0)
          }
          .foregroundStyle(Theme.ink)
          .padding(.horizontal, 18)
          .frame(minHeight: 52)
          .background(Theme.sunken, in: RoundedRectangle(cornerRadius: 26))
          .contentShape(RoundedRectangle(cornerRadius: 26))
        }
        .buttonStyle(PressScale())
        .accessibilityLabel(from.map { "Where to? Leaving from \($0)" } ?? "Where to?")
        .accessibilityIdentifier(id)
        Button(action: account) {
          Image(systemName: billing ? "person.fill" : "gearshape.fill")
            .font(.system(size: 19, weight: .semibold))
            .foregroundStyle(Theme.ink)
            .frame(width: 52, height: 52)
            .background(Theme.sunken, in: Circle())
            .contentShape(.circle)
        }
        .buttonStyle(PressScale())
        .accessibilityLabel(billing ? "Account" : "Settings")
        .accessibilityIdentifier("account")
      }
      if !recents.isEmpty {
        ChipRow {
          ForEach(recents.prefix(3)) { place in
            Button { go(place) } label: { ChipLabel(text: place.name, systemImage: "clock") }
              .buttonStyle(PressScale())
              .accessibilityLabel("Go to \(place.name)")
          }
        }
      }
    }
  }
}

/// Chips on one line that scrolls sideways, or at the largest text sizes, on as many as they need.
struct ChipRow<Chips: View>: View {
  @ViewBuilder let chips: () -> Chips
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    if typeSize.isAccessibilitySize {
      FlowRow(spacing: 8) { chips() }
    } else {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) { chips() }
      }
      .scrollClipDisabled()
    }
  }
}

/// Moves VoiceOver to a sheet's title when the sheet is about something new. Updates leave it in place.
private struct TakesFocus: ViewModifier {
  let id: String
  @AccessibilityFocusState(for: .voiceOver) private var focused: Bool

  func body(content: Content) -> some View {
    content.accessibilityFocused($focused).onChange(of: id, initial: true) { _, _ in focused = true }
  }
}

extension View {
  func takesFocus(_ id: String) -> some View { modifier(TakesFocus(id: id)) }
}

/// An outlined chip, filled with ink when it is the one chosen.
struct ChipLabel: View {
  let text: String
  var systemImage: String?
  var on = false

  var body: some View {
    HStack(spacing: 7) {
      if let systemImage { Image(systemName: systemImage).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.muted) }
      Text(text).font(.system(.subheadline, weight: .semibold)).lineLimit(1)
    }
    .foregroundStyle(on ? Theme.onAction : Theme.text)
    .padding(.horizontal, 14)
    .frame(minHeight: 44)
    .background(on ? Theme.action : .clear, in: Capsule())
    .overlay { if !on { Capsule().strokeBorder(Theme.divider, lineWidth: 1) } }
    .contentShape(.capsule)
  }
}

/// The one control over the map: what it shows, then where the rider is, and zoom for those who want buttons.
struct MapControls: View {
  struct Zoom {
    let canZoomIn, canZoomOut: Bool
    let zoomIn, zoomOut, fit: () -> Void
  }

  let hidden: HiddenAgencies
  let menu: () -> Void
  /// Nil on Market Street, which doesn't follow the rider.
  var locate: (() -> Void)?
  /// The map is on the rider.
  var located = false
  var zoom: Zoom?
  var fit = ControlsFit(room: .infinity, locate: true, zoom: true)

  static let size = ControlsFit.button
  static let margin = 14.0

  var body: some View {
    VStack(spacing: 10) {
      VStack(spacing: 0) {
        button("square.3.layers.3d", "Map menu", action: menu)
          .overlay(alignment: .topTrailing) {
            if !hidden.isEmpty {
              Circle().fill(Theme.now).frame(width: 9, height: 9).padding(11).allowsHitTesting(false)
            }
          }
          .accessibilityValue(hidden.isEmpty ? "" : "Some services are hidden")
          .accessibilityIdentifier("map-menu")
        if let locate, fit.locate {
          line
          button(located ? "location.fill" : "location", located ? "Center on my location" : "Back to my location", tint: Theme.link, action: locate)
            .accessibilityIdentifier("locate")
        }
      }
      .floating(RoundedRectangle(cornerRadius: 26))
      if let zoom, fit.zoom {
        VStack(spacing: 0) {
          button("plus", "Zoom in", action: zoom.zoomIn).disabled(!zoom.canZoomIn)
          line
          button("minus", "Zoom out", action: zoom.zoomOut).disabled(!zoom.canZoomOut)
          if fit.whole {
            line
            button("arrow.up.left.and.arrow.down.right", "Fit San Francisco", action: zoom.fit)
          }
        }
        .floating(RoundedRectangle(cornerRadius: 26))
      }
    }
  }

  private var line: some View {
    Rectangle().fill(Theme.divider).frame(width: Self.size, height: 1)
  }

  private func button(_ symbol: String, _ label: String, tint: Color = Theme.ink, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.system(size: 19, weight: .semibold))
        .foregroundStyle(tint)
        .frame(width: Self.size, height: Self.size)
        .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .accessibilityLabel(label)
  }
}

extension View {
  /// Chrome floating over the map: nearly solid, so it reads over any part of it, with a shadow to lift it.
  func floating(_ shape: some SwiftUI.Shape) -> some View {
    background { shape.fill(Theme.float).shadow(color: Color(red: 8 / 255, green: 16 / 255, blue: 36 / 255).opacity(0.28), radius: 6, y: 2) }
  }
}

/// "Reconnecting…", "Recorded data": the one pill at the top of the map.
struct StatusPill: View {
  let text: String

  var body: some View {
    Text(text)
      .font(.system(.footnote, weight: .bold))
      .foregroundStyle(Theme.text)
      .multilineTextAlignment(.center)
      .padding(.horizontal, 14)
      .padding(.vertical, 8)
      .floating(RoundedRectangle(cornerRadius: 18))
      .accessibilityAddTraits(.updatesFrequently)
  }

  @MainActor
  static func text(_ model: AppModel) -> String? {
    let store = model.store
    if store.status == .reconnecting { return "Reconnecting…" }
    if let note = model.hiddenAgencies.behindNote(store.snapshot.stale) { return note }
    if let f = model.fixture { return f == .recorded ? "Recorded data" : "Sample data" }
    return nil
  }
}

/// Words and a button where a list would be.
struct EmptyState: View {
  let text: String
  var busy = false
  var action: String?
  var perform: () -> Void = {}

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack(spacing: 10) {
        if busy { ProgressView() }
        Text(text).font(.body).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
      }
      if let action { Button(action, action: perform).buttonStyle(.action) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.vertical, 10)
  }
}

/// Views in a row, or one under the other from the text size at which a row is too narrow for its words.
struct SideBySide<Content: View>: View {
  var spacing: CGFloat = 8
  var stackedSpacing: CGFloat = 4
  var alignment = VerticalAlignment.center
  var from = DynamicTypeSize.accessibility1
  @ViewBuilder let content: () -> Content
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let layout = typeSize >= from
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: stackedSpacing))
      : AnyLayout(HStackLayout(alignment: alignment, spacing: spacing))
    layout { content() }
  }
}

struct Hairline: View {
  var body: some View { Rectangle().fill(Theme.divider).frame(height: 1).accessibilityHidden(true) }
}
