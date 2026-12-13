// Port of the Camera in web/src/map/view.ts: screen = image * scale + offset, in points.
// The image always covers the whole screen, under the status bar and top bar too, and the scale
// stays between "image fills the screen" and maxScale points per image px. Unlike the web page,
// which lets the map's top edge come down to the top bar and hides it in edge fog, the app has no
// fog, so a map edge on screen would be a bare band of background.
import Foundation

struct MapCamera: Sendable, Hashable {
  static let maxScale = 2.0

  struct Insets: Sendable, Hashable {
    var top: Double
    var bottom: Double
    /// A panel docked on the leading side, on wide screens. The map runs under it.
    var left: Double = 0
    /// The trailing safe area: the folded iPhone Duo's sensor bar, or the Dynamic Island in landscape.
    var right: Double = 0
  }

  let imageWidth: Double
  let imageHeight: Double
  private(set) var width: Double
  private(set) var height: Double
  private(set) var scale = 1.0
  private(set) var ox = 0.0
  private(set) var oy = 0.0
  /// Screen strips covered by UI. `centre(on:)` centres in the space between them; the map's
  /// bottom edge may rise as far as the sheet, which hides what lies below it. The map runs under
  /// a docked panel on the left, so that edge does not move.
  var insets = Insets(top: 0, bottom: 0) {
    didSet { clamp() }
  }

  init(imageWidth: Double, imageHeight: Double, width: Double, height: Double) {
    self.imageWidth = imageWidth
    self.imageHeight = imageHeight
    self.width = width
    self.height = height
    scale = minScale
    clamp()
  }

  var minScale: Double {
    min(Self.maxScale, max(width / imageWidth, height / imageHeight))
  }

  mutating func resize(width: Double, height: Double) {
    let centre = toImage(Pt(x: self.width / 2, y: self.height / 2))
    self.width = width
    self.height = height
    scale = min(Self.maxScale, max(minScale, scale))
    ox = width / 2 - centre.x * scale
    oy = height / 2 - centre.y * scale
    clamp()
  }

  func toScreen(_ p: Pt) -> Pt { Pt(x: p.x * scale + ox, y: p.y * scale + oy) }

  func toImage(_ s: Pt) -> Pt { Pt(x: (s.x - ox) / scale, y: (s.y - oy) / scale) }

  mutating func pan(by dx: Double, _ dy: Double) {
    ox += dx
    oy += dy
    clamp()
  }

  mutating func zoom(by factor: Double, at s: Pt) {
    let anchor = toImage(s)
    scale = min(Self.maxScale, max(minScale, scale * factor))
    ox = s.x - anchor.x * scale
    oy = s.y - anchor.y * scale
    clamp()
  }

  /// New insets. With `keepMiddle`, whatever was in the middle of the open part of the screen stays
  /// there, so the place opened on isn't left under the sheet as it settles.
  mutating func setInsets(_ next: Insets, keepMiddle: Bool) {
    let middle = toImage(openMiddle)
    insets = next
    if keepMiddle { centre(on: middle) }
  }

  /// Put an image point in the middle of the open part of the screen.
  mutating func centre(on p: Pt) {
    let mid = openMiddle
    ox = mid.x - p.x * scale
    oy = mid.y - p.y * scale
    clamp()
  }

  var openMiddle: Pt { Pt(x: (insets.left + width - insets.right) / 2, y: (insets.top + height - insets.bottom) / 2) }

  /// The image rectangle on screen, in full-resolution px.
  var visibleRect: ImageRect {
    let a = toImage(Pt(x: 0, y: 0))
    let b = toImage(Pt(x: width, y: height))
    return ImageRect(x0: a.x, y0: a.y, x1: b.x, y1: b.y)
  }

  private mutating func clamp() {
    let w = imageWidth * scale
    let h = imageHeight * scale
    ox = clampRange(ox, width - w, 0)
    oy = clampRange(oy, height - insets.bottom - h, 0)
  }
}

private func clampRange(_ v: Double, _ lo: Double, _ hi: Double) -> Double {
  if lo > hi { return (lo + hi) / 2 }  // image narrower than the space: centre it
  return min(hi, max(lo, v))
}
