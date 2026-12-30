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
  func textReadsOnSheetsAndFields(_ style: UIUserInterfaceStyle) {
    // The place list in dark mode once drew fixed dark text on a dark sheet.
    for ground in [Theme.surface, Theme.sunken, Theme.selected] {
      for c in [Theme.ink, Theme.text] { #expect(contrast(c, on: ground, style) >= 7) }
      for c in [Theme.muted, Theme.live, Theme.now, Theme.estimated, Theme.link, Theme.danger] {
        #expect(contrast(c, on: ground, style) >= 4.5, "\(c)")
      }
    }
  }

  @Test(arguments: [UIUserInterfaceStyle.light, .dark])
  func labelsReadOnTheMainButtonAndTheFirstScreen(_ style: UIUserInterfaceStyle) {
    #expect(contrast(Theme.onAction, on: Theme.action, style) >= 7)
    #expect(contrast(Theme.onNavy, on: Theme.navy, style) >= 7)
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

  /// The map art's extremes: white roofs and the dark tunnel band.
  private static let backdrops = [(1.0, 1.0, 1.0), (0x2a / 255.0, 0x2e / 255.0, 0x36 / 255.0)]

  @Test(arguments: [UIUserInterfaceStyle.light, .dark])
  func textReadsOnPillsOverTheMap(_ style: UIUserInterfaceStyle) {
    for backdrop in Self.backdrops {
      for c in [Theme.ink, Theme.text, Theme.muted, Theme.link] {
        #expect(contrast(c, onWash: Theme.float, over: backdrop, style) >= 4.5, "\(backdrop)")
      }
    }
  }

  @Test(arguments: [UIUserInterfaceStyle.light, .dark])
  func sliderStandsOutFromTheMap(_ style: UIUserInterfaceStyle) {
    // The slider's track and thumb nearly disappeared over dark parts of the map in dark mode.
    // Their edge needs 3:1 against the map's brightest and darkest art (non-text contrast), and
    // the grip and station ticks 3:1 against what they sit on.
    for backdrop in Self.backdrops {
      let edge = luminance(rgb(Theme.sliderEdge, style))
      let back = luminance(backdrop)
      #expect((max(edge, back) + 0.05) / (min(edge, back) + 0.05) >= 3, "edge over \(backdrop)")
      #expect(contrast(Theme.sliderMark, onWash: Theme.float, over: backdrop, style) >= 3, "marks over \(backdrop)")
    }
  }

  @Test func surfaceFollowsTheSystemAppearance() {
    #expect(luminance(rgb(Theme.surface, .light)) > 0.8)
    #expect(luminance(rgb(Theme.surface, .dark)) < 0.05)
  }
}
