import Foundation
import Testing
@testable import TinyTransit

private func near(_ a: Double, _ b: Double, _ eps: Double = 1e-6) -> Bool { abs(a - b) <= eps }

/// The stand-in wide map of web/src/test/wide-map.ts: a T inside its bounding rectangle. Market's
/// body runs the height of the map; the bay end carries on past the Ferry Building; a strip follows
/// the Embarcadero to the left. The rest of the rectangle is undrawn.
private enum Wide {
  static let width = 10752.0
  static let height = 25600.0
  static let body = ImageRect(x0: 5390, y0: 0, x1: 10617, y1: 23361)
  /// The narrow body drawn first, before the columns either side of it.
  static let spine = ImageRect(x0: 7168, y0: 0, x1: 8838, y1: 23361)
  static let bay = ImageRect(x0: 5390, y0: 23361, x1: 10617, y1: 25177)
  static let strip = ImageRect(x0: 429, y0: 22455, x1: 5658, y1: 24269)
  static let marketX = 8075.0
  static let extent = [body, bay, strip]
  static let spineExtent = [spine, bay, strip]

  static func file(_ rects: [ImageRect]) -> Data {
    try! JSONSerialization.data(withJSONObject: ["rects": rects.map { [$0.x0, $0.y0, $0.x1, $0.y1] }])
  }
  static func bands(_ rects: [ImageRect] = extent) -> [Band] { bandsOf(rects, width: width, height: height) }
}

private func parse(_ json: String, width: Double = Wide.width, height: Double = Wide.height) -> [ImageRect]? {
  parseExtent(Data(json.utf8), width: width, height: height)
}

// Ports of web/src/map/extent.test.ts: the same cases, for the half of the file the camera uses.
@Suite("Map extent")
struct ExtentTests {
  @Test func readsTheRectanglesClippedToTheMap() {
    #expect(parseExtent(Wide.file(Wide.extent), width: Wide.width, height: Wide.height) == Wide.extent)
    #expect(parse(#"{"rects": [[-50, -50, 99999, 5000]]}"#) == [ImageRect(x0: 0, y0: 0, x1: Wide.width, y1: 5000)])
  }

  @Test func doesNotBelieveAnExtentThatCoversOnlyASliverOfTheMap() {
    #expect(parse(#"{"rects": [[0, 0, 10, 10]]}"#) == nil)
    #expect(parse(#"{"rects": [[0, 0, 10752, 100]]}"#) == nil)  // a strip a few px tall
    #expect(parse(#"{"rects": [[0, 0, 100, 25600]]}"#) == nil)  // or a few px wide
    // Small parts are fine beside a part of real size.
    #expect(parse(#"{"rects": [[0, 0, 10752, 12800], [0, 12800, 200, 12850]]}"#)?.count == 2)
  }

  @Test func isNilForAnythingThatIsNotAnExtent() {
    #expect(parse("null") == nil)
    #expect(parse("<!doctype html>") == nil)
    #expect(parse(#""<!doctype html>""#) == nil)
    #expect(parse("{}") == nil)
    #expect(parse(#"{"rects": []}"#) == nil)
    #expect(parse(#"{"rects": [[0, 0, 10]]}"#) == nil)
    #expect(parse(#"{"rects": [[0, 0, "10", 10]]}"#) == nil)
    #expect(parse(#"{"rects": [[0, 0, true, 10]]}"#) == nil)
    #expect(parse(#"{"rects": [[5, 5, 5, 90]]}"#) == nil)  // no area
  }

  @Test func bandsAreTheWholeMapWhenTheArtGivesNoExtent() {
    #expect(bandsOf(nil, width: 1670, height: 23534) == [Band(x0: 0, y0: 0, x1: 1670, y1: 23534)])
    #expect(bandsOf([], width: 1670, height: 23534) == [Band(x0: 0, y0: 0, x1: 1670, y1: 23534)])
  }

  @Test func slicesATShapedMapTopToBottom() {
    // The body, then the wider stretch where the strip joins, then the bay end.
    let bands = Wide.bands()
    #expect(
      bands == [
        Band(x0: Wide.body.x0, y0: 0, x1: Wide.body.x1, y1: Wide.strip.y0),
        Band(x0: Wide.strip.x0, y0: Wide.strip.y0, x1: Wide.body.x1, y1: Wide.strip.y1),
        Band(x0: Wide.bay.x0, y0: Wide.strip.y1, x1: Wide.bay.x1, y1: Wide.bay.y1),
      ])
    // The undrawn margin under the bay is not part of it.
    #expect(bands[bands.count - 1].y1 < Wide.height)
  }

  @Test func spansAGapBetweenRectanglesSideBySide() {
    // Waterfront first: the strip does not reach the narrow spine, but the bay end joins them.
    let bands = Wide.bands(Wide.spineExtent)
    #expect(bands[0] == Band(x0: Wide.spine.x0, y0: 0, x1: Wide.spine.x1, y1: Wide.strip.y0))
    #expect(bands[1] == Band(x0: Wide.strip.x0, y0: Wide.strip.y0, x1: Wide.spine.x1, y1: Wide.bay.y0))
    #expect(bands[2] == Band(x0: Wide.strip.x0, y0: Wide.bay.y0, x1: Wide.bay.x1, y1: Wide.strip.y1))
  }

  @Test func xLimitsAreTheBandsOwnWidthWhileTheViewIsInsideOneBand() {
    let bands = Wide.bands()
    #expect(xLimits(bands, 4000, 6000) == (Wide.body.x0, Wide.body.x1))
    #expect(xLimits(bands, Wide.strip.y0 + 10, Wide.strip.y1 - 10) == (Wide.strip.x0, Wide.body.x1))
  }

  @Test func xLimitsWidenGraduallyAsAWiderBandFillsMoreOfTheView() {
    let bands = Wide.bands()
    let h = 1000.0
    var prev = Wide.body.x0
    for i in 1...10 {
      let share = Double(i) / 10
      let x = xLimits(bands, Wide.strip.y0 - h * (1 - share), Wide.strip.y0 + h * share)
      #expect(x.x0 < prev)
      #expect(near(x.x0, Wide.body.x0 + (Wide.strip.x0 - Wide.body.x0) * share, 1e-3))
      #expect(near(x.x1, Wide.body.x1))
      prev = x.x0
    }
  }

  @Test func xLimitsTakeTheNearestBandWhenTheViewIsPastTheDrawnPart() {
    let bands = Wide.bands()
    #expect(xLimits(bands, Wide.bay.y1 + 50, Wide.bay.y1 + 300) == (Wide.bay.x0, Wide.bay.x1))
    #expect(xLimits(bands, -400, -100) == (Wide.body.x0, Wide.body.x1))
  }

  @Test func narrowestWidthIsTheBodysOnTheTWhicheverBodyIsDrawn() {
    #expect(narrowestWidth(Wide.bands()) == Wide.body.x1 - Wide.body.x0)
    #expect(narrowestWidth(Wide.bands(Wide.spineExtent)) == Wide.spine.x1 - Wide.spine.x0)
  }

  @Test func narrowestWidthLeavesOutASliverOfABand() {
    let bands = bandsOf([ImageRect(x0: 0, y0: 0, x1: 1000, y1: 5000), ImageRect(x0: 400, y0: 5000, x1: 600, y1: 5040)], width: 1000, height: 5040)
    #expect(narrowestWidth(bands) == 1000)
  }
}

// Ports of "Camera on a T-shaped map" in web/src/map/view.test.ts. The app's camera has no margin:
// it has no edge fog, so the drawn part's edge stops at the screen's edge.
@Suite("Map camera on a T-shaped map")
struct WideCameraTests {
  func phone(_ extent: [ImageRect]? = Wide.extent) -> MapCamera {
    MapCamera(imageWidth: Wide.width, imageHeight: Wide.height, width: 390, height: 844, extent: extent)
  }

  @Test func zoomsOutUntilMarketsDrawnWidthFillsTheScreenNotTheWholeRectangle() {
    var c = phone()
    c.zoom(by: 0.0001, at: Pt(x: 195, y: 400))
    #expect(near(c.scale, 390 / (Wide.body.x1 - Wide.body.x0), 1e-9))
    // The rectangle alone would have let the whole 5 km onto one phone screen.
    #expect(c.scale > 1.8 * phone(nil).minScale)
    // Waterfront first: the narrow spine sets it, as today's art does.
    var s = phone(Wide.spineExtent)
    s.zoom(by: 0.0001, at: Pt(x: 195, y: 400))
    #expect(near(s.scale, 390 / (Wide.spine.x1 - Wide.spine.x0), 1e-9))
    // A new camera opens there too.
    #expect(phone().scale == phone().minScale)
  }

  @Test func upOnMarketAPanSidewaysStopsAtTheBodysEdge() {
    var c = phone()
    c.zoom(by: 0.5 / c.scale, at: Pt(x: 0, y: 0))
    c.centre(on: Pt(x: Wide.marketX, y: 9000))
    c.pan(by: 99999, 0)  // drag right: the view goes left, towards the undrawn corner
    #expect(near(c.toScreen(Pt(x: Wide.body.x0, y: 0)).x, 0))
    c.pan(by: -99999, 0)
    #expect(near(c.toScreen(Pt(x: Wide.body.x1, y: 0)).x, 390))
  }

  @Test func atTheBayEndTheSamePanCarriesOnAlongTheEmbarcaderoStrip() {
    var c = phone()
    c.zoom(by: 0.5 / c.scale, at: Pt(x: 0, y: 0))
    c.centre(on: Pt(x: Wide.marketX, y: (Wide.strip.y0 + Wide.strip.y1) / 2))
    c.pan(by: 99999, 0)
    let left = c.toImage(Pt(x: 0, y: 0)).x
    #expect(left < Wide.body.x0 - 3000)
    #expect(left >= Wide.strip.x0 - 1e-6)
  }

  @Test func goingBackUpMarketFromTheStripBringsTheViewOverSmoothly() {
    var c = phone()
    c.zoom(by: 0.5 / c.scale, at: Pt(x: 0, y: 0))
    c.centre(on: Pt(x: Wide.strip.x0 + 400, y: (Wide.strip.y0 + Wide.strip.y1) / 2))
    var prev = c.ox
    var moved = 0.0
    for _ in 0..<400 {
      c.pan(by: 0, 12)  // the map slides down: the view climbs Market
      let step = abs(c.ox - prev)
      #expect(step < 80)
      moved += step
      prev = c.ox
    }
    // By now the strip is off screen and the view is back within the body.
    #expect(c.toImage(Pt(x: 0, y: 0)).x >= Wide.body.x0 - 1e-6)
    #expect(moved > 1000)
  }

  @Test func stopsAtTheDrawnBaysEndNotTheRectanglesUndrawnBottomMargin() {
    var c = phone()
    c.zoom(by: 0.5 / c.scale, at: Pt(x: 0, y: 0))
    c.insets = .init(top: 100, bottom: 300)
    c.centre(on: Pt(x: Wide.marketX, y: 99999))
    #expect(near(c.toScreen(Pt(x: 0, y: Wide.bay.y1)).y, 844 - 300))
  }

  @Test func startsAtTheDrawnPartsTopWhenTheArtLeavesAMarginAboveIt() {
    // The real waterfront art starts 60 px down its rectangle.
    var c = MapCamera(imageWidth: 2000, imageHeight: 6000, width: 390, height: 844, extent: [ImageRect(x0: 400, y0: 60, x1: 1600, y1: 5900)])
    c.zoom(by: 0.5 / c.scale, at: Pt(x: 0, y: 0))
    c.pan(by: 0, 99999)
    #expect(near(c.toScreen(Pt(x: 0, y: 60)).y, 0))
  }

  @Test func withNoExtentItIsThePlainRectangle() {
    var a = MapCamera(imageWidth: 1670, imageHeight: 23534, width: 390, height: 844)
    var b = MapCamera(imageWidth: 1670, imageHeight: 23534, width: 390, height: 844, extent: nil)
    #expect(a.minScale == max(390.0 / 1670, 844.0 / 23534))
    a.zoom(by: 0.7 / a.scale, at: Pt(x: 10, y: 10))
    a.pan(by: -333, -4444)
    b.zoom(by: 0.7 / b.scale, at: Pt(x: 10, y: 10))
    b.pan(by: -333, -4444)
    #expect(a == b)
    // The same limits as before there was an extent: the image's own edges.
    a.pan(by: 99999, 99999)
    #expect(a.toScreen(Pt(x: 0, y: 0)) == Pt(x: 0, y: 0))
  }

  @Test func theSlidersTravelEndsAtTheDrawnPartNotTheRectangle() {
    var c = phone()
    c.zoom(by: 0.5 / c.scale, at: Pt(x: 0, y: 0))
    c.insets = .init(top: 100, bottom: 300)
    let r = centrableRect(c)
    #expect(near(r.y0, 322 / c.scale) && near(r.y1, Wide.bay.y1 - 222 / c.scale))
    // A street straight down the body: the range runs between those, and the camera follows it there.
    let k = Corridor(track: Track([Pt(x: Wide.marketX, y: 0), Pt(x: Wide.marketX, y: Wide.height)]), stations: [])
    let range = reachableRange(k, c)
    #expect(range.map { near($0.lo, r.y0) && near($0.hi, r.y1) } == true)
  }
}
