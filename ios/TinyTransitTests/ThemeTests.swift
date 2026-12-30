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
  func labelsReadOnTheBlueAndRedButtons(_ style: UIUserInterfaceStyle) {
    // The dark blue lightens for text on the dark surface, so the label on it turns dark.
    #expect(contrast(Theme.onBlue, on: Theme.blue, style) >= 4.5)
    #expect(contrast(.white, on: Theme.end, style) >= 4.5)
  }

  @Test(arguments: [UIUserInterfaceStyle.light, .dark])
  func aSelectedRowStaysReadable(_ style: UIUserInterfaceStyle) {
    // The picked option and the card's "your ride" box sit on the blue wash.
    #expect(contrast(Theme.text, on: Theme.blueWash, style) >= 7)
    for c in [Theme.muted, Theme.blue, Theme.live, Theme.estimated] {
      #expect(contrast(c, on: Theme.blueWash, style) >= 4.5)
    }
  }

  /// The colour a translucent wash gives over a backdrop, as straight alpha blending.
  private func over(_ wash: Color, _ backdrop: (Double, Double, Double), _ style: UIUserInterfaceStyle) -> (Double, Double, Double) {
    let ui = UIColor(wash).resolvedColor(with: UITraitCollection(userInterfaceStyle: style))
    var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
    ui.getRed(&r, green: &g, blue: &b, alpha: &a)
    return (r * a + backdrop.0 * (1 - a), g * a + backdrop.1 * (1 - a), b * a + backdrop.2 * (1 - a))
  }

  private func contrast(_ c: Color, onWash wash: Color, over backdrop: (Double, Double, Double), _ style: UIUserInterfaceStyle) -> Double {
    let la = luminance(rgb(c, style)), lb = luminance(over(wash, backdrop, style))
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)
  }

  /// The map art's extremes: white roofs and the dark tunnel band. The glass frosts on top of
  /// this, so reading the wash over the bare backdrop is the worst case.
  private static let backdrops = [(1.0, 1.0, 1.0), (0x2a / 255.0, 0x2e / 255.0, 0x36 / 255.0)]

  @Test(arguments: [UIUserInterfaceStyle.light, .dark])
  func textReadsOnGlassOverTheMap(_ style: UIUserInterfaceStyle) {
    // In dark mode the glass over a bright stretch of map stayed light, and the light text on it
    // washed out. The washes under the glass keep it readable over any part of the map.
    for backdrop in Self.backdrops {
      for wash in [Theme.chromeWash, Theme.sheetWash] {
        for c in [Theme.ink, Theme.text, Theme.subtle] {
          #expect(contrast(c, onWash: wash, over: backdrop, style) >= 4.5, "\(backdrop)")
        }
      }
      for c in [Theme.muted, Theme.blue, Theme.live, Theme.estimated] {
        #expect(contrast(c, onWash: Theme.sheetWash, over: backdrop, style) >= 3, "\(backdrop)")
      }
    }
  }

  @Test(arguments: [UIUserInterfaceStyle.light, .dark])
  func sliderStandsOutFromTheMap(_ style: UIUserInterfaceStyle) {
    // The slider's track and thumb nearly disappeared over dark parts of the map in dark mode.
    // Their edge needs 3:1 against the map's brightest and darkest art (non-text contrast), and
    // the grip and station ticks 3:1 against the glass they sit on.
    for backdrop in Self.backdrops {
      let edge = luminance(rgb(Theme.sliderEdge, style))
      let back = luminance(backdrop)
      #expect((max(edge, back) + 0.05) / (min(edge, back) + 0.05) >= 3, "edge over \(backdrop)")
      #expect(contrast(Theme.sliderMark, onWash: Theme.chromeWash, over: backdrop, style) >= 3, "marks over \(backdrop)")
    }
  }

  @Test func surfaceFollowsTheSystemAppearance() {
    #expect(luminance(rgb(Theme.surface, .light)) > 0.8)
    #expect(luminance(rgb(Theme.surface, .dark)) < 0.05)
  }
}
