import SwiftUI
import Testing
import UIKit
@testable import TinyTransit

@Suite("Theme")
struct ThemeTests {
  private func rgb(_ c: Color, _ style: UIUserInterfaceStyle) -> (Double, Double, Double) {
    let ui = UIColor(c).resolvedColor(with: UITraitCollection(userInterfaceStyle: style))
    var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
    ui.getRed(&r, green: &g, blue: &b, alpha: &a)
    return (r, g, b)
  }

  private func luminance(_ c: (Double, Double, Double)) -> Double {
    func lin(_ v: Double) -> Double { v <= 0.03928 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
    return 0.2126 * lin(c.0) + 0.7152 * lin(c.1) + 0.0722 * lin(c.2)
  }

  private func contrast(_ a: Color, on b: Color, _ style: UIUserInterfaceStyle) -> Double {
    let la = luminance(rgb(a, style)), lb = luminance(rgb(b, style))
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)
  }

  @Test(arguments: [UIUserInterfaceStyle.light, .dark])
  func textReadsOnTheSurface(_ style: UIUserInterfaceStyle) {
    // The place list in dark mode drew fixed dark text on a dark sheet.
    for c in [Theme.ink, Theme.text, Theme.subtle] {
      #expect(contrast(c, on: Theme.surface, style) >= 7)
    }
    for c in [Theme.muted, Theme.blue, Theme.live, Theme.estimated] {
      #expect(contrast(c, on: Theme.surface, style) >= 4.5)
    }
  }

  @Test(arguments: [UIUserInterfaceStyle.light, .dark])
  func labelsReadOnTheBlueButtons(_ style: UIUserInterfaceStyle) {
    // The dark blue lightens for text on the dark surface, so the label on it turns dark.
    #expect(contrast(Theme.onBlue, on: Theme.blue, style) >= 4.5)
  }

  @Test(arguments: [UIUserInterfaceStyle.light, .dark])
  func aSelectedRowStaysReadable(_ style: UIUserInterfaceStyle) {
    // The picked option and the card's "your ride" box sit on the blue wash.
    #expect(contrast(Theme.text, on: Theme.blueWash, style) >= 7)
    for c in [Theme.muted, Theme.blue, Theme.live, Theme.estimated] {
      #expect(contrast(c, on: Theme.blueWash, style) >= 4.5)
    }
  }

  @Test func surfaceFollowsTheSystemAppearance() {
    #expect(luminance(rgb(Theme.surface, .light)) > 0.8)
    #expect(luminance(rgb(Theme.surface, .dark)) < 0.05)
  }
}
