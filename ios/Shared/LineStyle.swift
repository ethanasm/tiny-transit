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

/// The rounded line badge used in the sheet and the Live Activity.
struct LineBadge: View {
  var text: String
  var background: RGB
  var foreground: RGB
  var size: CGFloat = 15

  var body: some View {
    Text(text)
      .font(.system(size: size, weight: .heavy))
      .lineLimit(1)
      .minimumScaleFactor(0.6)
      .foregroundStyle(foreground.color)
      .padding(.horizontal, size * 0.5)
      .frame(minWidth: size * 2.2, minHeight: size * 1.75)
      .background(background.color, in: Capsule())
      .overlay(Capsule().strokeBorder(Color(red: 0.06, green: 0.07, blue: 0.1), lineWidth: 1.5))
  }
}
