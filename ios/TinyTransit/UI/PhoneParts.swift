import SwiftUI

/// The phone design's colours. Its night ones are the app's own, as the design has only day.
enum PhoneTheme {
  static let paper = Theme.adaptive(0xfffefa, dark: 0x101b33)
  static let ink = Theme.adaptive(0x101e30, dark: 0xf4f7ff)
  static let sub = Theme.adaptive(0x546275, dark: 0xa9b6d2)
  static let stop = Theme.adaptive(0x485c70, dark: 0xcbd7f2)
  static let live = Theme.adaptive(0x007362, dark: 0x5fe09c)
  static let rule = Theme.adaptive(0xdfe4e5, dark: 0x2a3a5e)
  static let card = Theme.adaptive(0xf0f4f5, dark: 0x1e2c4c)
  static let round = Theme.adaptive(0xedf0f1, dark: 0x1e2c4c)
  static let grabber = Theme.adaptive(0xcbd0d2, dark: 0x6f80a6)
  static let chevron = Theme.adaptive(0x657180, dark: 0xa9b6d2)
  static let locate = Theme.adaptive(0x1066cf, dark: 0x8fc2ff)
  // A trip under way, whose design has a night too. Its boxes are light in both.
  static let action = Theme.adaptive(0x005b95, dark: 0x94d0ff)
  static let onAction = Theme.adaptive(0xffffff, dark: 0x0d182d)
  static let danger = Theme.adaptive(0x992d32, dark: 0xffaaa4)
  static let well = Theme.adaptive(0xeef2f5, dark: 0x1e3048)
  static let spine = Theme.adaptive(0x193659, dark: 0x94d0ff)
  static let good = Color(hex: "#e1f5ee"), goodInk = Color(hex: "#005b4d")
  static let warn = Color(hex: "#fff0d8"), warnInk = Color(hex: "#813c00")
  static let unsure = Color(hex: "#eaf0f6"), unsureInk = Color(hex: "#384e62")
  static let boxInk = Color(hex: "#101e30"), boxSub = Color(hex: "#4b5a6c")
}

/// The design's sizes, which grow with the rider's text size.
private struct PhoneType: ViewModifier {
  @ScaledMetric private var size: CGFloat
  private let weight: Font.Weight
  private let tight: CGFloat

  init(_ size: CGFloat, _ weight: Font.Weight, tight: CGFloat, as style: Font.TextStyle) {
    _size = ScaledMetric(wrappedValue: size, relativeTo: style)
    self.weight = weight
    self.tight = tight
  }

  func body(content: Content) -> some View { content.font(.system(size: size, weight: weight)).tracking(-size * tight) }
}

extension View {
  func phoneType(_ size: CGFloat, _ weight: Font.Weight = .medium, tight: CGFloat = 0.01, as style: Font.TextStyle = .body) -> some View {
    modifier(PhoneType(size, weight, tight: tight, as: style))
  }

  /// A button, pill or group that floats over the phone's map.
  func phoneFloating(_ shape: some SwiftUI.Shape) -> some View {
    background {
      shape.fill(PhoneTheme.paper).shadow(color: Color(red: 24 / 255, green: 54 / 255, blue: 74 / 255).opacity(0.22), radius: 8, y: 4)
    }
  }
}

/// A line's badge at the design's size, in the outline that the app gives its service.
struct PhoneBadge: View {
  let badge: CityBadge
  let text: CGFloat
  let width: CGFloat
  let height: CGFloat
  @ScaledMetric(relativeTo: .body) private var unit: CGFloat = 1

  /// Past this the words beside it need the room more.
  private var scale: CGFloat { min(unit, 1.5) }

  var body: some View {
    let kind = BadgeShape(badge.text), tall = kind.long ? height : width * 0.96
    Text(badge.text)
      .font(.system(size: (badge.text.count > 2 ? text * 0.78 : text) * scale, weight: .heavy))
      .foregroundStyle(Color(hex: badge.textColor, fallback: .white))
      .lineLimit(1)
      .minimumScaleFactor(0.6)
      .padding(.horizontal, 4)
      .frame(minWidth: (kind.long ? width : tall) * scale)
      .frame(height: tall * scale)
      .background(Color(hex: badge.color), in: BadgeOutline(badge.text, wide: 10 * scale))
      // One width for all of them, so that the words beside them line up.
      .frame(minWidth: width * scale)
      .accessibilityHidden(true)
  }
}

/// "7 min", or a timetable's "10:15 AM".
struct PhoneTime: View {
  let time: PhoneRow.Time
  let size: CGFloat
  let clock: CGFloat
  let unit: CGFloat

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 4) {
      Text(time.number).phoneType(time.clock ? clock : size, .bold, tight: 0.03).monospacedDigit()
      if !time.unit.isEmpty { Text(time.unit).phoneType(unit, .semibold, tight: 0.02) }
    }
    .foregroundStyle(PhoneTheme.ink)
    .lineLimit(1)
    .fixedSize()
  }
}

/// How old the times under a title are, or why there are none.
struct PhoneStatus: View {
  let status: PhoneFresh.Status
  /// What a trip under way says around it.
  var before: String? = nil
  var after: String? = nil

  var body: some View {
    HStack(spacing: 5) {
      if case .live = status {
        Image(systemName: "dot.radiowaves.left.and.right").phoneType(13.8, .bold).accessibilityHidden(true)
          .foregroundStyle(PhoneTheme.live)
      }
      Text(around).phoneType(13.8).fixedSize(horizontal: false, vertical: true)
    }
    .foregroundStyle(PhoneTheme.sub)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("phone-status")
  }

  private var around: AttributedString {
    (before.map { AttributedString($0 + " · ") } ?? "") + text + (after.map { AttributedString(" · " + $0) } ?? "")
  }

  private var text: AttributedString {
    switch status {
    case .live(let age):
      var live = AttributedString("Live")
      live.foregroundColor = PhoneTheme.live
      live.inlinePresentationIntent = .stronglyEmphasized
      return live + AttributedString(" · \(agoText(age))")
    case .estimated(let age): return AttributedString("Estimated · \(agoText(age))")
    case .quiet(let checked): return AttributedString("No live predictions · Checked \(agoText(checked))")
    case .old(let last):
      return AttributedString("Live times unavailable" + (last.map { " · Last update \(clockAndHalf($0))" } ?? ""))
    }
  }
}

/// "Service & accessibility", with a check only when every agency has said that there is nothing.
struct PhoneNotice: View {
  let summary: ServiceSummary
  /// On a card of its own, as a stop has it.
  let card: Bool
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      HStack(spacing: 9) {
        Image(systemName: summary.clear ? "checkmark.circle" : "info.circle").phoneType(19, .semibold)
          .foregroundStyle(summary.clear ? PhoneTheme.live : PhoneTheme.sub)
        VStack(alignment: .leading, spacing: 2) {
          Text("Service & accessibility").phoneType(card ? 15.7 : 15, .semibold, tight: 0.015).foregroundStyle(PhoneTheme.ink)
          if card || !summary.clear { Text(summary.text).phoneType(14.5).foregroundStyle(PhoneTheme.sub) }
        }
        .multilineTextAlignment(.leading)
        Spacer(minLength: 4)
        Image(systemName: "chevron.right").font(.system(size: 14, weight: .bold)).foregroundStyle(PhoneTheme.chevron)
      }
      .padding(card ? 14 : 0)
      .frame(maxWidth: .infinity, minHeight: card ? 64 : 44)
      .background { if card { RoundedRectangle(cornerRadius: 18).fill(PhoneTheme.card) } }
      .contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Service and accessibility")
    .accessibilityValue(summary.text)
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("phone-notices")
  }
}

/// The credits that the sources want beside the map.
struct PhoneCredits: View {
  let all: () -> Void
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    SideBySide(spacing: 4, stackedSpacing: 0) {
      Link(destination: Credits.cornerURL) { Text(Credits.cornerText).frame(minHeight: 44).contentShape(.rect) }
      if !typeSize.isAccessibilitySize { Text("·").accessibilityHidden(true) }
      Link(destination: Credits.mapURL) { Text(Credits.mapText).frame(minHeight: 44).contentShape(.rect) }
        .padding(.trailing, 4).frame(maxWidth: .infinity, alignment: .leading)
      Button(action: all) { Text("Credits").fontWeight(.bold).underline().frame(minWidth: 44, minHeight: 44, alignment: .trailing).contentShape(.rect) }
    }
    .phoneType(12.4, .medium, as: .caption)
    .foregroundStyle(PhoneTheme.sub)
    .buttonStyle(.plain)
  }
}

/// The search and the account over the map.
struct PhoneSearchBar: View {
  let edge: Double
  let billing: Bool
  let search: () -> Void
  let account: () -> Void
  /// Back from the account.
  let onAccount: AccessibilityFocusState<Bool>.Binding

  var body: some View {
    HStack(spacing: 10) {
      Button(action: search) {
        HStack(spacing: 11) {
          Image(systemName: "magnifyingglass").font(.system(size: 19, weight: .semibold)).foregroundStyle(PhoneTheme.ink)
          Text("Search stops or lines").phoneType(17, tight: 0.02).foregroundStyle(PhoneTheme.sub).lineLimit(1).minimumScaleFactor(0.7)
          Spacer(minLength: 0)
        }
        .padding(.horizontal, 17)
        .frame(height: PhoneLayout.search)
        .contentShape(.capsule)
      }
      .phoneFloating(Capsule())
      .accessibilityLabel("Search stops or lines")
      .accessibilityIdentifier("phone-search")
      Button(action: account) {
        Image(systemName: billing ? "person" : "gearshape").font(.system(size: 20, weight: .semibold)).foregroundStyle(PhoneTheme.ink)
          .frame(width: PhoneLayout.search, height: PhoneLayout.search).contentShape(.circle)
      }
      .phoneFloating(Circle())
      .accessibilityLabel(billing ? "Account" : "Settings")
      .accessibilityIdentifier("account")
      .accessibilityFocused(onAccount)
    }
    .buttonStyle(PressScale())
    .padding(.horizontal, edge)
  }
}

/// The map's layers, the way to where the rider is, and zoom for those who can't pinch.
struct PhoneControls: View {
  let size: Double
  let hidden: HiddenAgencies
  let menu: () -> Void
  let locate: () -> Void
  let zoom: MapControls.Zoom?
  let whole: Bool

  var body: some View {
    VStack(spacing: 8) {
      PhoneButtons {
        PhoneButton(symbol: "square.3.layers.3d", label: "Map menu", size: size, action: menu)
          .overlay(alignment: .topTrailing) {
            if !hidden.isEmpty { Circle().fill(Theme.now).frame(width: 9, height: 9).padding(9).allowsHitTesting(false) }
          }
          .accessibilityValue(hidden.isEmpty ? "" : "Some services are hidden")
          .accessibilityIdentifier("map-menu")
        PhoneButtonRule(size: size)
        PhoneButton(symbol: "location.fill", label: "Show where I am", tint: PhoneTheme.locate, size: size, action: locate)
          .accessibilityIdentifier("locate")
      }
      if let zoom { PhoneZoom(size: size, zoom: zoom, whole: whole) }
    }
  }
}

struct PhoneZoom: View {
  let size: Double
  let zoom: MapControls.Zoom
  /// With a button for the whole city.
  var whole = false

  var body: some View {
    PhoneButtons {
      PhoneButton(symbol: "plus", label: "Zoom in", size: size, action: zoom.zoomIn).disabled(!zoom.canZoomIn)
      PhoneButtonRule(size: size)
      PhoneButton(symbol: "minus", label: "Zoom out", size: size, action: zoom.zoomOut).disabled(!zoom.canZoomOut)
      if whole {
        PhoneButtonRule(size: size)
        PhoneButton(symbol: "arrow.up.left.and.arrow.down.right", label: "Fit San Francisco", size: size, action: zoom.fit)
      }
    }
  }
}

private struct PhoneButtons<Content: View>: View {
  @ViewBuilder let content: () -> Content

  var body: some View { VStack(spacing: 0, content: content).phoneFloating(RoundedRectangle(cornerRadius: 24)) }
}

private struct PhoneButtonRule: View {
  let size: Double

  var body: some View { PhoneTheme.rule.frame(width: size - 20, height: 1).padding(.vertical, -0.5) }
}

private struct PhoneButton: View {
  let symbol, label: String
  var tint = PhoneTheme.ink
  let size: Double
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Image(systemName: symbol).font(.system(size: 19, weight: .semibold)).foregroundStyle(tint).frame(width: size, height: size).contentShape(.rect)
    }
    .buttonStyle(PressScale())
    .accessibilityLabel(label)
  }
}
