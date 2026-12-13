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
    // One bad rectangle spoils the file, even beside one of real size that would stand alone.
    let whole = "[0, 0, 10752, 25600]"
    #expect(parse(#"{"rects": [\#(whole)]}"#)?.count == 1)
    for bad in [#"[0, 0, 10]"#, #"[0, 0, "10", 10]"#, "[0, 0, true, 10]", "[0, 0, null, 10]", "7", #"{"x0": 0}"#] {
      #expect(parse(#"{"rects": [\#(whole), \#(bad)]}"#) == nil, "\(bad)")
    }
  }

  @Test func theArtsOwnExtentIsUsableWhenItShipsOne() throws {
    // A file the app can't read means the whole rectangle, silently: on a T-shaped map that is the
    // camera out over the fog. So when the repo's map has an extent, it must parse against its manifest.
    guard let data = try? Repo.data("web/public/map/extent.json") else { return }
    let m = try Repo.decode(MapManifest.self, "web/public/map/manifest.json")
    let rects = try #require(parseExtent(data, width: m.width, height: m.height))
    #expect(narrowestWidth(bandsOf(rects, width: m.width, height: m.height)) >= 390)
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
    // Where the first and last bands differ in width, so "nearest" can't be mistaken for either end.
    let spine = Wide.bands(Wide.spineExtent)
    #expect(xLimits(spine, Wide.bay.y1 + 50, Wide.bay.y1 + 300) == (Wide.bay.x0, Wide.bay.x1))
    #expect(xLimits(spine, -400, -100) == (Wide.spine.x0, Wide.spine.x1))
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

  @Test func theMapUnderTheSheetDoesNotWidenTheSidewaysLimits() {
    // The open map, above the sheet, ends exactly where the strip begins: the strip is only under
    // the sheet, so the body's edge still stops a pan.
    var c = phone()
    c.zoom(by: 0.5 / c.scale, at: Pt(x: 0, y: 0))
    c.insets = .init(top: 0, bottom: 300)
    let open = (844.0 - 300) / c.scale
    c.centre(on: Pt(x: Wide.marketX, y: Wide.strip.y0 - open / 2))
    c.pan(by: 99999, 0)
    #expect(near(c.toImage(Pt(x: 0, y: 0)).x, Wide.body.x0))
    // With the sheet down the strip is on screen, and the same pan goes further left.
    c.insets = .init(top: 0, bottom: 0)
    c.pan(by: 99999, 0)
    #expect(c.toImage(Pt(x: 0, y: 0)).x < Wide.body.x0 - 1000)
  }

  @Test func theSliderFollowsASlantedStreetOnlyWhereTheCameraCanBesideASheet() throws {
    // A street that leans along the body's left edge down to the strip. Up the street the body's
    // edge holds the camera off it; near the strip the limits widen and the camera can follow.
    let k = Corridor(track: Track([Pt(x: Wide.body.x0 + 100, y: 18000), Pt(x: Wide.body.x0 + 500, y: 23600)]), stations: [])
    var c = phone()
    c.zoom(by: 0.5 / c.scale, at: Pt(x: 0, y: 0))
    c.insets = .init(top: 100, bottom: 300)
    let range = try #require(reachableRange(k, c))
    #expect(range.lo > 1000 && range.hi > range.lo + 500)
    // Inside the range the camera, asked to centre on the street, is on it to within a screen px.
    for u in [0.0, 0.25, 0.5, 0.75, 1.0] {
      let s = range.lo + (range.hi - range.lo) * u
      c.centre(on: k.track.pointAt(s))
      #expect(abs(cameraS(k, c, range) - s) * c.scale <= 1 + 1e-6, "at \(u)")
    }
    // Just before it the camera is held off the street: the range is no shorter than it has to be.
    let before = range.lo - 40 / c.scale
    c.centre(on: k.track.pointAt(before))
    let whole = CorridorRange(lo: 0, hi: k.track.length)
    #expect(abs(cameraS(k, c, whole) - before) * c.scale > 1)
  }

  @Test func zoomingOutStopsAtTheDrawnHeightOnAShortWideMap() {
    // Drawn 4000 wide and 2000 tall inside a 4000 x 4000 rectangle: the height stops the zoom first.
    let c = MapCamera(imageWidth: 4000, imageHeight: 4000, width: 390, height: 844, extent: [ImageRect(x0: 0, y0: 1000, x1: 4000, y1: 3000)])
    #expect(near(c.minScale, 844.0 / 2000, 1e-12))
  }

  @Test func rectanglesWithNoHeightCountAsNoExtent() {
    let c = MapCamera(imageWidth: 2000, imageHeight: 6000, width: 390, height: 844, extent: [ImageRect(x0: 0, y0: 500, x1: 2000, y1: 500)])
    #expect(c == MapCamera(imageWidth: 2000, imageHeight: 6000, width: 390, height: 844))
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
