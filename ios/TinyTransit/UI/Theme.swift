import SwiftUI

enum Theme {
  static let ink = Color(red: 0x10 / 255, green: 0x13 / 255, blue: 0x1b / 255)
  static let text = Color(red: 0x1b / 255, green: 0x1f / 255, blue: 0x2a / 255)
  static let muted = Color(red: 0x5b / 255, green: 0x62 / 255, blue: 0x72 / 255)
  static let blue = Color(red: 0x14 / 255, green: 0x63 / 255, blue: 0xd8 / 255)
  static let blueWash = Color(red: 0xea / 255, green: 0xf2 / 255, blue: 1)
  static let live = Color(red: 0x0a / 255, green: 0x8a / 255, blue: 0x3c / 255)
  static let estimated = Color(red: 0x9a / 255, green: 0x6a / 255, blue: 0)

  static func status(_ s: TripStatus) -> Color {
    switch s {
    case .live: live
    case .estimated: estimated
    case .assigned: muted
    }
  }
}
