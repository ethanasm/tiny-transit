import SwiftUI
import UIKit

enum Theme {
  static let ink = adaptive(0x10131b, dark: 0xf3f5f9)
  static let text = adaptive(0x1b1f2a, dark: 0xe8ebf1)
  /// Secondary text that still needs to read at a glance, such as a card's subtitle.
  static let subtle = adaptive(0x3b404f, dark: 0xc3c9d4)
  static let muted = adaptive(0x5b6272, dark: 0x9ea6b4)
  static let blue = adaptive(0x1463d8, dark: 0x5c9bff)
  /// Labels on a Theme.blue fill.
  static let onBlue = adaptive(0xffffff, dark: 0x0b1220)
  static let blueWash = adaptive(0xeaf2ff, dark: 0x17284a)
  static let live = adaptive(0x077636, dark: 0x3fcf74)
  static let estimated = adaptive(0x8a5f00, dark: 0xf0b443)
  /// The top bar, sheets and cards that sit on the map.
  static let surface = adaptive(0xffffff, dark: 0x1c1f26)
  static let grabber = adaptive(0xcfd4dc, dark: 0x4a505c)

  static func status(_ s: TripStatus) -> Color {
    switch s {
    case .live: live
    case .estimated: estimated
    case .assigned: muted
    }
  }

  private static func adaptive(_ light: UInt32, dark: UInt32) -> Color {
    Color(UIColor { $0.userInterfaceStyle == .dark ? uiColor(dark) : uiColor(light) })
  }

  private static func uiColor(_ hex: UInt32) -> UIColor {
    UIColor(
      red: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255,
      alpha: 1)
  }
}
