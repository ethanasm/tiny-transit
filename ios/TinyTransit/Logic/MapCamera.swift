// Port of the Camera in web/src/map/view.ts: screen = image * scale + offset, in points.
// The scale stays between "the drawn part fills the screen" and maxScale points per image px. Unlike
// the web page's, the band limit below allows no margin past the image's edge.
// On a T-shaped map (lidar/extent.json) the drawn part is a stack of bands, see Extent.swift, and
// the camera is held to them as the page's is: up and down to the drawn part's top and bottom,
// sideways to the bands on screen, weighted by how much of the view each fills, and the middle of
// the open screen stays over the drawn rectangles, which wins where the two disagree. Where bands of
// different widths share the screen, or a band spans a gap between rectangles, undrawn ground can be
// in view: FogLayer covers it with cloud.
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
  /// The drawn part of the image, top to bottom. With no extent: one band, all of it.
  let bands: [Band]
  /// The drawn part as its rectangles: the middle of the open screen stays over them.
  let drawn: [ImageRect]
  private(set) var width: Double
  private(set) var height: Double
  private(set) var scale = 1.0
  private(set) var ox = 0.0
  private(set) var oy = 0.0

  /// The point requested by the slider and the zoom before making room for it.
  private struct SliderAim: Sendable, Hashable {
    var point: Pt
    var scale: Double
  }
  private var sliderAim: SliderAim?
  var sliderScale: Double { max(minScale, sliderAim?.scale ?? scale) }

  /// Screen strips covered by UI. `centre(on:)` centres in the space between them; the map's
  /// bottom edge may rise as far as the sheet, which hides what lies below it. The map runs under
  /// a docked panel on the left, so that edge does not move.
  var insets = Insets(top: 0, bottom: 0) {
    didSet { clamp(gesture: true) }
  }

  init(imageWidth: Double, imageHeight: Double, width: Double, height: Double, extent: [ImageRect]? = nil) {
    self.imageWidth = imageWidth
    self.imageHeight = imageHeight
    let given = bandsOf(extent, width: imageWidth, height: imageHeight)
    // Rectangles with no height make no bands: take the whole image, as with no extent.
    bands = given.isEmpty ? bandsOf(nil, width: imageWidth, height: imageHeight) : given
    self.drawn = given.isEmpty ? drawnRects(nil, width: imageWidth, height: imageHeight) : drawnRects(extent, width: imageWidth, height: imageHeight)
    self.width = width
    self.height = height
    scale = minScale
    clamp()
  }

  /// Zooming out stops when the narrowest band of the drawn part fills the screen's width, or the
  /// drawn part's height fills the screen's, whichever comes first.
  var minScale: Double {
    let drawnHeight = bands[bands.count - 1].y1 - bands[0].y0
    return min(Self.maxScale, max(width / narrowestWidth(bands), height / drawnHeight))
  }

  mutating func resize(width: Double, height: Double) {
    let centre = toImage(Pt(x: self.width / 2, y: self.height / 2))
    self.width = width
    self.height = height
    if let sliderAim { return centreAlong(sliderAim.point) }
    scale = min(Self.maxScale, max(minScale, scale))
    ox = width / 2 - centre.x * scale
    oy = height / 2 - centre.y * scale
    clamp()
  }

  func toScreen(_ p: Pt) -> Pt { Pt(x: p.x * scale + ox, y: p.y * scale + oy) }

  func toImage(_ s: Pt) -> Pt { Pt(x: (s.x - ox) / scale, y: (s.y - oy) / scale) }

  mutating func pan(by dx: Double, _ dy: Double) {
    sliderAim = nil
    let start = ox
    var dy = dy
    // Keep some art above the centre at inside corners so stops stay clear of the sheet.
    if dy > 0 && bands.count > 1 {
      let mid = openMiddle
      let probe = toImage(Pt(x: mid.x, y: mid.y - (mid.y - insets.top) / 3 - dy))
      let edge = nearestDrawn(drawn, probe)
      dy = max(0, dy - (edge.y - probe.y) * scale)
    }
    ox += dx
    oy += dy
    clamp(gesture: true, startX: start)
  }

  mutating func zoom(by factor: Double, at s: Pt) {
    sliderAim = nil
    let anchor = toImage(s)
    let next = min(Self.maxScale, max(minScale, scale * factor))
    guard next != scale else { return }
    scale = next
    ox = s.x - anchor.x * scale
    oy = s.y - anchor.y * scale
    clamp(gesture: true)
  }

  /// New insets. With `keepMiddle`, whatever was in the middle of the open part of the screen stays
  /// there, so the place opened on isn't left under the sheet as it settles.
  mutating func setInsets(_ next: Insets, keepMiddle: Bool) {
    let middle = toImage(openMiddle)
    insets = next
    if let sliderAim { return centreAlong(sliderAim.point) }
    if keepMiddle { centre(on: middle) }
  }

  /// Zoom in only as far as the edge of the Market map requires. At the opening zoom
  /// the art above Castro (sometimes even Church) is too short to fill the top half.
  /// A docked panel can also put the open middle too far from the left edge.
  mutating func centreAlong(_ p: Pt) {
    let base = sliderAim?.scale ?? scale
    let mid = openMiddle
    let b = bands[0]
    guard bands.count == 1, p.y > b.y0, p.x > b.x0, p.x < b.x1 else { return centre(on: p) }
    let top = mid.y / (p.y - b.y0)
    let left = insets.left > 0 ? mid.x / (p.x - b.x0) : 0
    let right = insets.right > 0 ? (width - mid.x) / (b.x1 - p.x) : 0
    scale = min(Self.maxScale, max(minScale, base, top, left, right))
    centre(on: p)
    sliderAim = SliderAim(point: p, scale: base)
  }

  /// Put an image point in the middle of the open part of the screen.
  mutating func centre(on p: Pt) {
    sliderAim = nil
    let mid = openMiddle
    ox = mid.x - p.x * scale
    oy = mid.y - p.y * scale
    clamp()
  }

  /// Put an image point as near the middle of the open part of the screen as the map's limits
  /// allow (centreNear in view.ts). `centre(on:)` settles up and down first and sideways after. On
  /// a T-shaped map that can leave the point far off: how far the view goes sideways depends on
  /// which bands are on screen, so a view a little higher or lower may reach much further across.
  /// This tries those too and keeps the nearest, staying level with the point when nothing is nearer.
  /// Meant for a point on or near the drawn area: the search looks as far up and down as the point
  /// is off the middle.
  mutating func centre(near p: Pt) {
    sliderAim = nil
    let level = openMiddle.y - p.y * scale
    var best = settle(p, oy: level)
    var bestOy = oy
    // A view more than `best` points higher or lower is already further off than the best so far.
    var k = Self.nearStep
    while k < best {
      for y in [level - k, level + k] {
        let d = settle(p, oy: y)
        if d < best - 1e-6 {
          best = d
          bestOy = oy
        }
      }
      k += Self.nearStep
    }
    // Close in on the low point either side of the best step. The distance is continuous almost
    // everywhere (the sideways limits are weighted by how much of each band is on screen), so the
    // answer mostly moves smoothly as the sheet changes height, where the steps alone would make the
    // map saw sideways: they are counted from `level`, which moves with the sheet. Where the middle
    // is held to the art it can step, where two pieces of art are about equally near.
    if best > 1e-6 {
      var lo = bestOy - Self.nearStep
      var hi = bestOy + Self.nearStep
      for _ in 0..<30 {
        let a = lo + (hi - lo) / 3
        let b = hi - (hi - lo) / 3
        if settle(p, oy: a) <= settle(p, oy: b) { hi = b } else { lo = a }
      }
      let d = settle(p, oy: (lo + hi) / 2)
      if d < best - 1e-6 { bestOy = oy }
    }
    _ = settle(p, oy: bestOy)
  }

  /// The view with `p` under the middle sideways and the map at `oy`, held to the limits. Returns
  /// how far `p` is left from the middle of the open part of the screen, in points.
  private mutating func settle(_ p: Pt, oy y: Double) -> Double {
    let mid = openMiddle
    ox = mid.x - p.x * scale
    oy = y
    clamp()
    return hypot(p.x * scale + ox - mid.x, p.y * scale + oy - mid.y)
  }

  /// Screen points between the views `centre(near:)` tries.
  private static let nearStep = 2.0

  var openMiddle: Pt { Pt(x: (insets.left + width - insets.right) / 2, y: (insets.top + height - insets.bottom) / 2) }

  /// The image rectangle on screen, in full-resolution px.
  var visibleRect: ImageRect {
    let a = toImage(Pt(x: 0, y: 0))
    let b = toImage(Pt(x: width, y: height))
    return ImageRect(x0: a.x, y0: a.y, x1: b.x, y1: b.y)
  }

  private mutating func clamp(gesture: Bool = false, startX: Double? = nil) {
    // The view as the caller left it, before any limit: where the finger, the zoom or centre(on:) put it.
    let asked = toImage(openMiddle)
    let targetX = ox
    clampToBands(gesture: gesture)
    // At the inside corner of SoMa, slide along the edge without reversing a diagonal drag.
    if let startX { ox = clampRange(ox, min(startX, targetX), max(startX, targetX)) }
    // A band reaches from its leftmost drawn rectangle to its rightmost, across any undrawn ground
    // between them, so on its own it lets the view sit on a screen of fog. The middle of the open
    // screen stays over the drawn part, and where the two limits disagree the art wins: beside a
    // detached piece such as 2nd & King's, the band limit pushes the view sideways off the piece
    // as the column comes on screen, and the fog covers all undrawn ground anyway.
    let here = toImage(openMiddle)
    if isDrawn(drawn, here) { return }
    // The band limit carried the middle off the art: take back only as much of that push as it takes
    // to stay on it, along the push. Otherwise the caller asked for a view off the art: take the art
    // nearest the limited view or the art nearest the asked one, whichever is the smaller correction
    // from where it starts. After a small drag off the edge that is the asked view, a drag's length
    // from the art, where the limited one can be pushed a screen away (at the corner of 2nd & King's
    // piece the art nearest it was the step 1300 px below); for a far point (centre(on:) a stop off
    // the art) it is the limited view, which keeps the band limit's choice of where to look.
    let to: Pt
    if startX != nil {
      to = nearestDrawn(drawn, here)
    } else if isDrawn(drawn, asked) {
      to = lastDrawn(drawn, from: asked, to: here)
    } else {
      let a = nearestDrawn(drawn, here)
      let b = nearestDrawn(drawn, asked)
      to = hypot(b.x - asked.x, b.y - asked.y) < hypot(a.x - here.x, a.y - here.y) ? b : a
    }
    ox -= (to.x - here.x) * scale
    oy -= (to.y - here.y) * scale
  }

  private mutating func clampToBands(gesture: Bool) {
    let s = scale
    let bottom = height - insets.bottom
    oy = clampRange(oy, bottom - bands[bands.count - 1].y1 * s, -bands[0].y0 * s)
    // Sideways: the drawn width of the stretch now on screen, from the screen's top to the sheet.
    var x = xLimits(bands, -oy / s, (bottom - oy) / s)
    // Let a gesture reach the full width at the open middle, even with Market above SoMa.
    var leftMargin = 0.0
    if gesture {
      let y = (openMiddle.y - oy) / s
      for band in bands where y >= band.y0 && y <= band.y1 {
        x.x0 = min(x.x0, band.x0)
        x.x1 = max(x.x1, band.x1)
        // Make the outermost stop on the branch reachable beside a docked panel.
        if band.x1 - band.x0 > 1.5 * narrowestWidth(bands) {
          let space = insets.left + (width - insets.left - insets.right) * 0.25
          leftMargin = max(0, space * (2 - s / minScale))
        }
      }
    }
    ox = clampRange(ox, width - x.x1 * s, leftMargin - x.x0 * s)
  }
}

/// The point nearest `to` on the segment from `from` (drawn) toward `to` (not) that is still drawn.
private func lastDrawn(_ rects: [ImageRect], from: Pt, to: Pt) -> Pt {
  var lo = 0.0
  var hi = 1.0
  for _ in 0..<40 {
    let t = (lo + hi) / 2
    if isDrawn(rects, Pt(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t)) { lo = t } else { hi = t }
  }
  return Pt(x: from.x + (to.x - from.x) * lo, y: from.y + (to.y - from.y) * lo)
}

private func clampRange(_ v: Double, _ lo: Double, _ hi: Double) -> Double {
  if lo > hi { return (lo + hi) / 2 }  // image narrower than the space: centre it
  return min(hi, max(lo, v))
}
