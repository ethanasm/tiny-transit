import SwiftUI
import UIKit

/// The look shared with the website, whose copy of these values is web/public/design.css. Colour is
/// for transit lines and live status: controls are ink on paper by day, and near-white at night.
enum Theme {
  /// Sheets and everything that floats on the map.
  static let surface = adaptive(0xffffff, dark: 0x101b33)
  /// Quiet buttons and fields, a step down from the surface.
  static let sunken = adaptive(0xf0f2f6, dark: 0x1e2c4c)
  /// Behind the option that is open.
  static let selected = adaptive(0xf5f7fa, dark: 0x17243f)
  static let ink = adaptive(0x0d1422, dark: 0xf4f7ff)
  static let text = adaptive(0x1c2433, dark: 0xe3e9f7)
  static let muted = adaptive(0x566074, dark: 0xa9b6d2)
  static let divider = adaptive(0xe3e6ec, dark: 0x2a3a5e)
  static let handle = adaptive(0xaab2c0, dark: 0x6f80a6)
  static let live = adaptive(0x0a7a3b, dark: 0x5fe09c)
  static let estimated = adaptive(0x8a5f00, dark: 0xf0b443)
  /// Leaving within a minute.
  static let now = adaptive(0xc2410c, dark: 0xffb27a)
  /// Links in text, and where the rider is.
  static let link = adaptive(0x1463d8, dark: 0x8fc2ff)
  static let danger = adaptive(0xb3261e, dark: 0xff9d94)
  /// The main button and its label.
  static let action = adaptive(0x0d1422, dark: 0xf4f7ff)
  static let onAction = adaptive(0xffffff, dark: 0x0d1422)
  /// The night map's blue, behind the first screen by day too.
  static let navy = Color(red: 0x14 / 255, green: 0x25 / 255, blue: 0x48 / 255)
  static let onNavy = Color(red: 0xcb / 255, green: 0xd7 / 255, blue: 0xf2 / 255)
  /// Controls and pills over the map: nearly solid, so they read over any part of it.
  static let float = adaptive(0xffffff, dark: 0x101b33, opacity: (0.97, 0.96))
  /// The outline of the slider's track and thumb: a mid tone that stands out from both the
  /// brightest and the darkest map art, in either appearance.
  static let sliderEdge = adaptive(0x7d8390, dark: 0x7d8390)
  /// The slider's grip and station ticks.
  static let sliderMark = adaptive(0x3b404f, dark: 0xc3c9d4)

  static func status(_ s: TripStatus) -> Color {
    switch s {
    case .live: live
    case .estimated: estimated
    case .assigned: muted
    }
  }

  private static func adaptive(_ light: UInt32, dark: UInt32, opacity: (CGFloat, CGFloat) = (1, 1)) -> Color {
    Color(UIColor { $0.userInterfaceStyle == .dark ? uiColor(dark, opacity.1) : uiColor(light, opacity.0) })
  }

  private static func uiColor(_ hex: UInt32, _ alpha: CGFloat) -> UIColor {
    UIColor(
      red: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255,
      alpha: alpha)
  }
}

/// Every size follows the rider's text size.
extension Font {
  static let sheetTitle = Font.system(.title2, weight: .bold).width(.expanded)
  static let rowTitle = Font.system(.body, weight: .semibold)
  static let rowDetail = Font.subheadline
  static let action = Font.system(.body, weight: .semibold)
}
