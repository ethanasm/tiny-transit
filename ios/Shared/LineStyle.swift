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
  /// BART, Metro, the F, cable cars, Caltrain, and then buses.
  case square, circle, diamond, dome, pill, wide

  static let bartLines = ["Yellow", "Blue", "Red", "Green"]
  static let bartLabels = Dictionary(uniqueKeysWithValues: bartLines.map { ($0, String($0.prefix(1))) })

  init(_ text: String) {
    if Self.bartLabels.values.contains(text) { self = .square }
    else if ["J", "K", "L", "M", "N", "T"].contains(text) { self = .circle }
    else if text == "F" { self = .diamond }
    else if ["PM", "PH", "CA"].contains(text) { self = .dome }
    else if text.hasPrefix("CT") { self = .pill }
    else { self = .wide }
  }

  /// Whether it is longer than it is tall.
  var long: Bool { self == .wide || self == .pill || self == .dome }

  /// A square on its corner. `reach` is from the middle to a tip.
  static func diamond(_ centre: CGPoint, reach d: CGFloat, radius: CGFloat) -> CGPath {
    let tips = [(0, -d), (d, 0), (0, d), (-d, 0)].map { CGPoint(x: centre.x + $0.0, y: centre.y + $0.1) }
    let path = CGMutablePath()
    path.move(to: CGPoint(x: centre.x - d / 2, y: centre.y - d / 2))
    for i in tips.indices { path.addArc(tangent1End: tips[i], tangent2End: tips[(i + 1) % 4], radius: radius) }
    path.closeSubpath()
    return path
  }

  /// Round above and nearly square below.
  static func dome(_ rect: CGRect, top: CGFloat, bottom: CGFloat) -> CGPath {
    let corners = [(rect.minX, rect.minY, top), (rect.maxX, rect.minY, top), (rect.maxX, rect.maxY, bottom), (rect.minX, rect.maxY, bottom)]
    let path = CGMutablePath()
    path.move(to: CGPoint(x: rect.minX, y: rect.midY))
    for i in corners.indices {
      let (x, y, radius) = corners[i], next = corners[(i + 1) % 4]
      path.addArc(tangent1End: CGPoint(x: x, y: y), tangent2End: CGPoint(x: next.0, y: next.1), radius: radius)
    }
    path.closeSubpath()
    return path
  }
}

/// A route badge's outline in lists, cards and on the Lock Screen.
struct BadgeOutline: InsettableShape {
  let kind: BadgeShape
  /// The corners of a bus badge.
  var wide: CGFloat
  private var inward: CGFloat = 0

  init(_ text: String, wide: CGFloat) {
    kind = BadgeShape(text)
    self.wide = wide
  }

  func inset(by amount: CGFloat) -> BadgeOutline {
    var shape = self
    shape.inward += amount
    return shape
  }

  func path(in rect: CGRect) -> Path {
    let h = rect.height, box = rect.insetBy(dx: inward, dy: inward)
    func corner(_ radius: CGFloat) -> CGFloat { min(max(0, radius - inward), box.width / 2, box.height / 2) }
    switch kind {
    case .diamond:
      // A diamond looks smaller than the others, so it stands out of its box a little.
      let reach = min(rect.width, h) / 2 * 1.16
      return Path(BadgeShape.diamond(CGPoint(x: rect.midX, y: rect.midY), reach: reach - inward * 2.squareRoot(),
                                     radius: max(0, reach * 0.28 - inward)))
    case .dome: return Path(BadgeShape.dome(box, top: corner(h * 0.5), bottom: corner(h * 0.12)))
    case .square: return Path(roundedRect: box, cornerRadius: corner(h * 0.1))
    case .circle, .pill: return Path(roundedRect: box, cornerRadius: corner(h / 2))
    case .wide: return Path(roundedRect: box, cornerRadius: corner(wide))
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
    let shape = BadgeOutline(text, wide: height * 0.3)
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
