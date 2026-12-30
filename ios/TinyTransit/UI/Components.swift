import SwiftUI

extension Color {
  /// A "#rrggbb" colour from the data, or `fallback`.
  init(hex: String, fallback: Color = Theme.muted) {
    self = RGB(hex: hex)?.color ?? fallback
  }
}

/// A line's badge as the map draws it: a circle for rail, a rounded square for buses.
struct BadgeTile: View {
  let text: String
  let color: String
  let textColor: String
  var size: CGFloat = 44

  var body: some View {
    let fill = Color(hex: color)
    let radius = BadgeShape(text).radius(size, wide: size * 0.3)
    Text(text)
      .font(.system(size: text.count > 2 ? size * 0.3 : size * 0.42, weight: .heavy, design: .rounded))
      .foregroundStyle(Color(hex: textColor, fallback: .white))
      .lineLimit(1)
      .minimumScaleFactor(0.6)
      .padding(.horizontal, 5)
      .frame(minWidth: size, minHeight: size)
      .frame(height: size)
      .background {
        RoundedRectangle(cornerRadius: radius)
          .fill(fill)
      }
      .accessibilityHidden(true)
  }
}

/// A small line badge, for the strip, the rail and the search.
struct BadgeChip: View {
  let text: String
  let color: String
  let textColor: String
  var size: CGFloat = 12

  var body: some View {
    let kind = BadgeShape(text)
    let height = size * 1.6
    Text(text)
      .font(.system(size: size, weight: .heavy, design: .rounded))
      .foregroundStyle(Color(hex: textColor, fallback: .white))
      .lineLimit(1)
      .fixedSize()
      .padding(.horizontal, kind == .wide ? size * 0.45 : 0)
      .frame(minWidth: kind == .wide ? size * 1.75 : height, minHeight: height)
      .background(Color(hex: color), in: RoundedRectangle(cornerRadius: kind.radius(height, wide: size * 0.4)))
  }
}

/// Live pulses, estimated is a dashed ring, faded and scheduled are grey.
struct ToneDot: View {
  enum Tone: Equatable { case live, estimated, faded, scheduled }
  let tone: Tone
  var size: CGFloat = 8
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var ping = false

  var body: some View {
    ZStack {
      switch tone {
      case .live:
        if !reduceMotion {
          Circle().stroke(Theme.live, lineWidth: 1.5)
            .frame(width: size * 2, height: size * 2)
            .scaleEffect(ping ? 1 : 0.4)
            .opacity(ping ? 0 : 0.8)
        }
        Circle().fill(Theme.live).frame(width: size, height: size)
      case .estimated:
        Circle().strokeBorder(Theme.estimated, style: StrokeStyle(lineWidth: 1.8, dash: [2.2, 1.8])).frame(width: size + 2, height: size + 2)
      case .faded:
        Circle().fill(Theme.muted.opacity(0.7)).frame(width: size, height: size)
      case .scheduled:
        Circle().strokeBorder(Theme.muted, lineWidth: 1.5).frame(width: size, height: size)
      }
    }
    .frame(width: size, height: size)
    // Also when a row turns live in place, not only when it first appears.
    .onChange(of: tone, initial: true) { _, t in
      guard t == .live, !reduceMotion else { return }
      ping = false
      withAnimation(.easeOut(duration: 1.8).repeatForever(autoreverses: false)) { ping = true }
    }
    .accessibilityHidden(true)
  }
}

extension ToneDot.Tone {
  init(_ t: RowTone) {
    switch t {
    case .live: self = .live
    case .estimated: self = .estimated
    case .faded: self = .faded
    case .scheduled: self = .scheduled
    }
  }

  init(_ t: FollowTone) {
    switch t {
    case .live: self = .live
    case .estimated: self = .estimated
    case .faded: self = .faded
    case .scheduled: self = .scheduled
    }
  }

  var color: Color {
    switch self {
    case .live: Theme.live
    case .estimated: Theme.estimated
    case .faded, .scheduled: Theme.muted
    }
  }
}

/// Buttons that shrink a touch when pressed.
struct PressScale: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .scaleEffect(configuration.isPressed ? 0.97 : 1)
      .opacity(configuration.isPressed ? 0.85 : 1)
      .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
  }
}

/// The text width the system font gives, for laying out strip labels and tokens without overlap.
@MainActor
func textWidth(_ s: String, size: CGFloat, weight: UIFont.Weight, rounded: Bool = false) -> CGFloat {
  var font = UIFont.systemFont(ofSize: size, weight: weight)
  if rounded, let d = font.fontDescriptor.withDesign(.rounded) { font = UIFont(descriptor: d, size: size) }
  return ceil((s as NSString).size(withAttributes: [.font: font]).width)
}
