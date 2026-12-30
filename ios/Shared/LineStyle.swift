import SwiftUI

/// A #rrggbb colour from the corridor data, in 0...1 components.
struct RGB: Sendable, Hashable, Codable {
  var r: Double
  var g: Double
  var b: Double

  init(r: Double, g: Double, b: Double) {
    self.r = r
    self.g = g
    self.b = b
  }

  init?(hex: String) {
    let s = hex.hasPrefix("#") ? hex.dropFirst() : Substring(hex)
    guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
    r = Double((v >> 16) & 0xff) / 255
    g = Double((v >> 8) & 0xff) / 255
    b = Double(v & 0xff) / 255
  }

  static let neutral = RGB(r: 0x5b / 255.0, g: 0x62 / 255.0, b: 0x72 / 255.0)
  static let white = RGB(r: 1, g: 1, b: 1)

  var color: Color { Color(red: r, green: g, blue: b) }
}

/// The BART initials and single-letter Muni rail routes are disjoint in this corridor.
/// The map, planner, picker and widget all use the same symbols.
enum BadgeShape {
  /// BART, Metro, the F, Caltrain, and then buses and cable cars.
  case square, circle, soft, pill, wide

  static let bartLines = ["Yellow", "Blue", "Red", "Green"]
  static let bartLabels = Dictionary(uniqueKeysWithValues: bartLines.map { ($0, String($0.prefix(1))) })

  init(_ text: String) {
    if Self.bartLabels.values.contains(text) { self = .square }
    else if ["J", "K", "L", "M", "N", "T"].contains(text) { self = .circle }
    else if text == "F" { self = .soft }
    else if text.hasPrefix("CT") { self = .pill }
    else { self = .wide }
  }

  /// Whether it is longer than it is tall.
  var long: Bool { self == .wide || self == .pill }

  func radius(_ height: CGFloat, wide: CGFloat) -> CGFloat {
    switch self {
    case .square: height * 0.1
    case .circle, .pill: height / 2
    case .soft: height * 0.36
    case .wide: wide
    }
  }
}

/// A route badge on the Lock Screen or Dynamic Island.
struct LineBadge: View {
  var text: String
  var name: String
  var background: RGB
  var foreground: RGB
  var size: CGFloat = 15

  var body: some View {
    let kind = BadgeShape(text)
    let height = size * 1.75
    let shape = RoundedRectangle(cornerRadius: kind.radius(height, wide: height * 0.3))
    Text(text)
      .font(.system(size: size, weight: .heavy))
      .lineLimit(1)
      .minimumScaleFactor(0.6)
      .foregroundStyle(foreground.color)
      .padding(.horizontal, kind.long ? size * 0.5 : 0)
      .frame(minWidth: kind.long ? size * 2.2 : height, minHeight: height)
      .background(background.color, in: shape)
      .overlay(shape.strokeBorder(Color(red: 0.06, green: 0.07, blue: 0.1), lineWidth: 1.5))
      .accessibilityLabel(name)
  }
}
