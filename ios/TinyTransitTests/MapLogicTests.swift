import Foundation
import Testing
@testable import TinyTransit

private func near(_ a: Double, _ b: Double, _ eps: Double = 1e-6) -> Bool { abs(a - b) <= eps }

// Ports of web/src/map/view.test.ts and tiles.test.ts: the same clamping and level choice.
@Suite("Map camera")
struct CameraTests {
  // The placeholder map is 1536 x 2176 image px; the phone screen is 390 x 844 points.
  func cam() -> MapCamera { MapCamera(imageWidth: 1536, imageHeight: 2176, width: 390, height: 844) }

  @Test func keepsThePointUnderTheFingerFixedWhenZooming() {
    var c = cam()
    c.zoom(by: 1.6, at: Pt(x: 1, y: 1))
    c.pan(by: -300, -400)
    let finger = Pt(x: 200, y: 300)
    let before = c.toImage(finger)
    c.zoom(by: 1.5, at: finger)
    let after = c.toScreen(before)
    #expect(near(after.x, finger.x) && near(after.y, finger.y))
  }

  @Test func doesNotLetAPanPullTheImageEdgeInsideTheScreen() {
    var c = cam()
    c.zoom(by: 2, at: Pt(x: 0, y: 0))
    c.pan(by: 5000, 5000)
    #expect(c.toScreen(Pt(x: 0, y: 0)) == Pt(x: 0, y: 0))
    c.pan(by: -99999, -99999)
    let br = c.toScreen(Pt(x: 1536, y: 2176))
    #expect(near(br.x, 390) && near(br.y, 844))
  }

  @Test func neverZoomsOutPastTheImageFillingTheScreen() {
    var c = cam()
    c.zoom(by: 0.001, at: Pt(x: 100, y: 100))
    #expect(near(c.scale, 844.0 / 2176, 1e-9))
    #expect(1536 * c.scale >= 390)
  }

  /// The made-up manifest covering the whole recorded corridor, from the golden files.
  static var corridorManifest: MapManifest? {
    struct M: Decodable { var manifests: [String: MapManifest] }
    return (try? Repo.decode(M.self, "shared/fixtures/golden/projection.json"))?.manifests["corridor"]
  }

  @Test func neverZoomsInPastTheMaximum() {
    var c = cam()
    c.zoom(by: 1000, at: Pt(x: 100, y: 100))
    #expect(c.scale == MapCamera.maxScale)
  }

  @Test func centresInThePartOfTheScreenTheSheetLeavesOpen() {
    var c = cam()
    c.zoom(by: 2, at: Pt(x: 0, y: 0))
    c.insets = .init(top: 0, bottom: 300)
    c.centre(on: Pt(x: 700, y: 1000))
    let s = c.toScreen(Pt(x: 700, y: 1000))
    #expect(near(s.x, 195) && near(s.y, (844 - 300) / 2))
  }

  @Test func keepsTheMiddleAsTheSheetSettles() {
    var c = cam()
    c.zoom(by: 2, at: Pt(x: 0, y: 0))
    c.centre(on: Pt(x: 700, y: 1000))
    c.setInsets(.init(top: 120, bottom: 400), keepMiddle: true)
    let s = c.toScreen(Pt(x: 700, y: 1000))
    #expect(near(s.x, 195) && near(s.y, (120 + 844 - 400) / 2))
    // Once moved by hand, the map stays where it was put.
    c.setInsets(.init(top: 120, bottom: 200), keepMiddle: false)
    #expect(near(c.toScreen(Pt(x: 700, y: 1000)).y, s.y))
  }

  @Test func centresBesideADockedPanel() {
    var c = MapCamera(imageWidth: 3000, imageHeight: 3000, width: 1000, height: 700)
    c.zoom(by: 2, at: Pt(x: 0, y: 0))
    c.insets = .init(top: 0, bottom: 0, left: 420)
    c.centre(on: Pt(x: 1500, y: 1500))
    let s = c.toScreen(Pt(x: 1500, y: 1500))
    #expect(near(s.x, (420 + 1000) / 2) && near(s.y, 350))
  }

  @Test func centresClearOfATrailingInset() {
    // The folded iPhone Duo's sensor bar, or the Dynamic Island in landscape, on the right.
    var c = cam()
    c.zoom(by: 2, at: Pt(x: 0, y: 0))
    c.insets = .init(top: 0, bottom: 300, right: 60)
    c.centre(on: Pt(x: 700, y: 1000))
    #expect(near(c.toScreen(Pt(x: 700, y: 1000)).x, (390 - 60) / 2))
  }

  @Test func sliderRangeStopsWhereAPanelHoldsTheCameraOffASlantedStreet() throws {
    // A street that leans across the map, and a docked panel that pushes the open middle right of
    // where the camera can put the street's upper end.
    let k = Corridor(track: Track([Pt(x: 400, y: 0), Pt(x: 600, y: 2000)]), stations: [])
    var c = MapCamera(imageWidth: 1000, imageHeight: 2000, width: 500, height: 400)
    c.zoom(by: 1.3, at: Pt(x: 250, y: 200))
    let open = try #require(reachableRange(k, c))
    c.insets = .init(top: 0, bottom: 0, left: 200)
    let docked = try #require(reachableRange(k, c))
    #expect(docked.lo > open.lo + 500 && near(docked.hi, open.hi))
    // At both ends of the range the camera, asked to centre on the street, is on it to within a screen px.
    for s in [docked.lo, docked.hi] {
      c.centre(on: k.track.pointAt(s))
      #expect(abs(cameraS(k, c, docked) - s) * c.scale <= 1 + 1e-6)
    }
  }

  @Test func sliderRangeFollowsTheOpenMiddleBesideAPanel() throws {
    let f = try Repo.fixture("recorded")
    let m = try #require(CameraTests.corridorManifest)
    let k = try #require(buildCorridor(f.staticData, m))
    var c = MapCamera(imageWidth: m.width, imageHeight: m.height, width: 1000, height: 700)
    c.zoom(by: 4, at: Pt(x: 0, y: 0))
    let open = centrableRect(c)
    // Only the map's top and bottom limit this: sideways the camera's own limits hold it.
    #expect(open.x0 == -.infinity && open.x1 == .infinity)
    #expect(near(open.y0, 350 / c.scale) && near(open.y1, m.height - 350 / c.scale))
    c.insets = .init(top: 0, bottom: 300, left: 420, right: 60)
    let docked = centrableRect(c)
    // A sheet over the bottom lifts the open middle: points further up and further down the map can be brought to it.
    #expect(near(docked.y0, open.y0 - 150 / c.scale) && near(docked.y1, open.y1 + 150 / c.scale))
    c.insets = .init(top: 0, bottom: 0, left: 420, right: 60)
    let range = try #require(reachableRange(k, c))
    #expect(range.lo >= 0 && range.hi <= k.track.length && range.hi > range.lo)
    // Centring at a point of the range puts it in the open middle.
    c.centre(on: k.track.pointAt((range.lo + range.hi) / 2))
    #expect(near(cameraS(k, c, range), (range.lo + range.hi) / 2))
  }

  @Test func coversTheScreenUnderTheTopBar() {
    var c = cam()
    c.zoom(by: 2, at: Pt(x: 0, y: 0))
    c.insets = .init(top: 120, bottom: 300)
    c.centre(on: Pt(x: 700, y: 0))  // a point on the map's top edge
    #expect(c.toScreen(Pt(x: 0, y: 0)).y <= 0)
  }

  @Test func keepsTheCentreWhenTheScreenResizes() {
    var c = cam()
    c.zoom(by: 2, at: Pt(x: 0, y: 0))
    c.centre(on: Pt(x: 700, y: 1000))
    let mid = c.toImage(Pt(x: 195, y: 422))
    c.resize(width: 390, height: 700)
    let after = c.toImage(Pt(x: 195, y: 350))
    #expect(near(after.x, mid.x) && near(after.y, mid.y))
  }
}

@Suite("Map tiles")
struct TileTests {
  @Test func takesFullSizeTilesOnADenseScreen() throws {
    #expect(chooseLevel(try Repo.placeholderManifest.levels, devicePxPerImagePx: 0.8 * 3) == 0)
  }

  @Test func takesHalfSizeTilesFarOut() throws {
    #expect(chooseLevel(try Repo.placeholderManifest.levels, devicePxPerImagePx: 0.39) == 1)
  }

  @Test func listsOnlyTheTilesOnScreen() throws {
    let t = visibleTiles(try Repo.placeholderManifest, level: 0, rect: ImageRect(x0: 0, y0: 0, x1: 511, y1: 600))
    #expect(t.map { "\($0.col)_\($0.row)" }.sorted() == ["0_0", "0_1"])
    #expect(t[0].path == "lidar/z0/0_0.jpg")
  }

  @Test func givesALevelOneTileItsFullResolutionFootprint() throws {
    let t = try #require(visibleTiles(try Repo.placeholderManifest, level: 1, rect: ImageRect(x0: 0, y0: 0, x1: 10, y1: 10)).first)
    #expect(t.col == 0 && t.row == 0 && t.x == 0 && t.y == 0 && t.size == 1024)
  }
}

// Port of the cases trainLook must get right (web/src/vehicles/sprites.ts).
@Suite("Train look")
struct TrainLookTests {
  @Test func bartShowsTheCabOnTheCarNearestTheCamera() {
    let down = trainLook(mode: .bart, cars: 3, view: .front, screenAngle: 180)
    #expect(down.cars == [.bartLead, .bartMid, .bartMid])
    let up = trainLook(mode: .bart, cars: 3, view: .tail, screenAngle: 0)
    #expect(up.cars == [.bartMid, .bartMid, .bartLead])
  }

  @Test func metroUsesTailSpritesGoingUpTheScreen() {
    let up = trainLook(mode: .metro, cars: 2, view: .tail, screenAngle: 10)
    #expect(up.cars == [.lrvTail, .lrvTail])
    #expect(up.rotate == 10 && up.overlap == 41)
    let down = trainLook(mode: .metro, cars: 2, view: .front, screenAngle: 190)
    #expect(down.cars == [.lrv, .lrv] && down.rotate == 10)
  }

  @Test func busesOnCrossStreetsUseTheSideSprite() {
    let left = trainLook(mode: .bus, cars: 1, view: .sideLeft, screenAngle: 260)
    #expect(left.cars == [.busSide] && left.mirror && left.side && left.rotate == -10)
    let right = trainLook(mode: .bus, cars: 1, view: .sideRight, screenAngle: 95)
    #expect(right.cars == [.busSide] && !right.mirror && right.rotate == 5)
  }

  @Test func streetcarsUsePCCSprites() {
    #expect(trainLook(mode: .streetcar, cars: 1, view: .front, screenAngle: 180).cars == [.pcc])
    let cable = trainLook(mode: .cablecar, cars: 1, view: .tail, screenAngle: 0)
    #expect(cable.cars == [.cable])
    #expect(cable.rotate == -180)
    #expect(trainLook(mode: .cablecar, cars: 1, view: .front, screenAngle: 180).rotate == 0)
  }
}

@Suite("Sheet text")
struct DescribeTests {
  func option(_ status: TripStatus, agency: Agency = .muni, label: String = "2112", vehicleId: String? = "muni:2112") -> TripOption {
    TripOption(
      tripId: "t", agency: agency, line: agency == .bart ? "Yellow" : "N", headsign: "Ocean Beach", vehicleId: vehicleId,
      vehicleLabel: label, boardStopId: "s", boardStopName: "Powell", boardAt: 1000, alightStopId: "a", arriveAt: 1600,
      status: status)
  }

  @Test func roundsMinutesDownAndNeverBelowZero() {
    #expect(minutesUntil(1000 + 59, now: 1000) == 0)
    #expect(minutesUntil(1000 + 61, now: 1000) == 1)
    #expect(minutesUntil(900, now: 1000) == 0)
  }

  @Test func titlesRowsLikeTheWebSheet() {
    let n = LineInfo(agency: .muni, line: "N", name: "N Judah", mode: .metro, color: "#1f5fb8", textColor: "#ffffff", cars: 2)
    #expect(rowTitle(option(.live), n) == "N Judah · train 2112")
    #expect(rowTitle(option(.assigned, label: ""), n) == "N Judah to Ocean Beach")
    let y = LineInfo(agency: .bart, line: "Yellow", name: "Yellow Line", mode: .bart, color: "#ffd800", textColor: "#1a1a1a", cars: 8)
    #expect(rowTitle(option(.estimated, agency: .bart), y) == "Yellow to Ocean Beach")
    #expect(badgeLabel(agency: .bart, line: "Yellow") == "Y")
    #expect(badgeLabel(agency: .muni, line: "5R") == "5R")
  }

  @Test func routeSymbolsMatchTheMap() {
    for (line, letter) in [("Yellow", "Y"), ("Blue", "B"), ("Red", "R"), ("Green", "G")] {
      #expect(badgeLabel(agency: .bart, line: line) == letter)
      #expect(BadgeShape(letter) == .square)
    }
    for letter in ["J", "K", "L", "M", "N", "T"] {
      #expect(BadgeShape(badgeLabel(agency: .muni, line: letter)) == .circle)
    }
    #expect(BadgeShape("F") == .diamond)
    for text in ["PM", "PH", "CA"] { #expect(BadgeShape(text) == .dome) }
    for text in ["CT", "CT»"] { #expect(BadgeShape(text) == .pill) }
    #expect(BadgeShape("38R") == .wide)
    #expect(BadgeShape("NBUS") == .wide)
  }

  @Test func formatsDistances() {
    #expect(formatDistance(234) == "230 m")
    #expect(formatDistance(1260) == "1.3 km")
  }

  @Test func saysWhyThereIsNoVehicleToShow() throws {
    let s = try Repo.sampleStatic
    let geo = MapGeometry(manifest: try Repo.placeholderManifest, staticData: s)
    #expect(describeWhere(option(.live, vehicleId: nil), vehicle: nil, geometry: geo) == "No vehicle assigned yet")
    #expect(describeWhere(option(.assigned), vehicle: nil, geometry: geo) == "Finishing another run first")
    #expect(describeWhere(option(.live), vehicle: nil, geometry: geo) == "Not reporting a position")
  }

  /// The Transbay Tube is a stretch of its own in the data: a train in it still has Embarcadero ahead.
  @Test func hasEmbarcaderoAheadOfABartTrainInTheTube() throws {
    let s = try Repo.recordedStatic
    let geo = MapGeometry(manifest: try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json"), staticData: s)
    let tube = try #require(s.shapes.first { $0.id == "bart:Yellow:outbound:tube" })
    let far = try #require(tube.points.first)
    let land = try #require(tube.points.last)
    // From Oakland the tube runs toward the city: 57, 229 and 343 m short of its land end, as in the
    // page's test (web/src/ui/describe.test.ts). The stretch is straight, so along its chord.
    let length = metresBetween(far, land)
    for short in [57.0, 229, 343] {
      let f = 1 - short / length
      let v = Vehicle(
        id: "bart:1", agency: .bart, line: "Yellow", headsign: "", label: "", direction: .outbound, bearing: nil, cars: 10,
        source: .estimated, fixTime: 0, tripId: "t", lat: far.lat + (land.lat - far.lat) * f, lon: far.lon + (land.lon - far.lon) * f)
      #expect(describeWhere(option(.estimated, agency: .bart), vehicle: v, geometry: geo) == "On the way to Embarcadero")
    }
  }

  /// The page once drew a train heading for Oakland up to 413 m from its report over the tube's
  /// first 570 m: it joined a line's stretches into one track and changed from one to the next
  /// halfway along the tube's first segment (PR 56). The app snaps a vehicle to the one shape it
  /// is on and joins nothing, so it has no such rule. This holds the choice of shape there, for a
  /// train reported on the tube; where on the map it is then drawn is `placeVehicle`'s, not tested here.
  @Test func matchesABartTrainInTheTubeToTheTubeShapeWhereItIsReported() throws {
    let s = try Repo.recordedStatic
    let manifest = try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json")
    let geo = MapGeometry(manifest: manifest, staticData: s)
    for id in ["bart:Yellow:inbound:tube", "bart:Yellow:outbound:tube", "bart:Blue:inbound:tube"] {
      let tube = try #require(s.shapes.first { $0.id == id })
      let line = try #require(geo.line(of: tube))
      // Metres into the tube from its land end: the inbound stretch starts there, the outbound one ends there.
      for into in [5.0, 50, 100, 140, 300, 500, 571, 800] {
        let at = pointAt(line, tube.direction == .inbound ? into : line.length - into).p
        let ll = fromMetres(manifest.origin, at.e, at.n)
        let v = Vehicle(
          id: "bart:1", agency: .bart, line: tube.line, headsign: "", label: "", direction: tube.direction, bearing: nil, cars: 10,
          source: .estimated, fixTime: 0, tripId: "t", lat: ll.lat, lon: ll.lon)
        let match = try #require(geo.matchShape(v), "\(id), \(into) m in")
        #expect(match.shape.id == id, "\(id), \(into) m in")
        #expect(hypot(match.on.e - at.e, match.on.n - at.n) < 1, "\(id), \(into) m in")
      }
    }
  }

  @Test func colourHexParses() throws {
    let c = try #require(RGB(hex: "#1f5fb8"))
    #expect(near(c.r, 31.0 / 255) && near(c.g, 95.0 / 255) && near(c.b, 184.0 / 255))
    #expect(RGB(hex: "nope") == nil)
  }
}

@Suite("Train layout")
struct TrainLayoutTests {
  @Test func trailingCarsSitBehindTheLead() {
    // A two-car Metro train travelling up the screen: the second car is lower down (larger y).
    let p = Placement(x: 500, y: 1000, screenAngle: 0, view: .tail, level: .metro, lane: 7.5)
    let t = trainLayout(p, mode: .metro, cars: 2, pxPerMetre: 20)  // 1 image px per sprite unit
    #expect(t.cars.count == 2)
    #expect(t.cars[0].centre == Pt(x: 500, y: 1000))
    #expect(near(t.cars[1].centre.x, 500) && near(t.cars[1].centre.y, 1000 + 382 - 41))
    #expect(near(t.length, 382 * 2 - 41) && t.width == 60)
  }

  /// A track up the screen from (500, 2000) to (500, 1000), then right to (1500, 1000), 1 px a metre.
  private var bend: Track {
    Track([Pt(x: 500, y: 2000), Pt(x: 500, y: 1000), Pt(x: 1500, y: 1000)])
  }

  @Test func onAStraightTrackTheCarsSitWhereTheyDoWithNoTrack() {
    // Two Metro cars 500 px up the first leg: the same as laid straight back from the lead.
    let p = Placement(x: 500, y: 1500, screenAngle: 0, view: .tail, level: .metro, lane: 7.5)
    let straight = trainLayout(p, mode: .metro, cars: 2, pxPerMetre: 20)
    let onTrack = trainLayout(p, mode: .metro, cars: 2, pxPerMetre: 20, track: bend, s: 500)
    #expect(onTrack.cars.count == 2)
    for (a, b) in zip(straight.cars, onTrack.cars) {
      #expect(near(a.centre.x, b.centre.x) && near(a.centre.y, b.centre.y))
      #expect(near(b.turn, 0))
    }
    #expect(near(straight.length, onTrack.length) && near(straight.middle.y, onTrack.middle.y) && near(straight.tail.y, onTrack.tail.y))
    #expect(near(straight.tail.y, 1500 + 382 - 41 + 191))
  }

  @Test func roundABendEachCarIsOnTheTrackAndTurnedItsOwnWay() {
    // Three cars, the lead 400 px along the second leg and heading right. Each is 341 px behind
    // the one ahead along the track: the second straddles the bend, the third is on the first leg.
    let p = Placement(x: 900, y: 1000, screenAngle: 90, view: .sideRight, level: .metro, lane: 7.5)
    let t = trainLayout(p, mode: .metro, cars: 3, pxPerMetre: 20, track: bend, s: 1400)
    #expect(near(t.cars[0].centre.x, 900) && near(t.cars[0].centre.y, 1000))
    #expect(near(t.cars[2].centre.x, 500) && near(t.cars[2].centre.y, 2000 - (1400 - 682)))
    #expect(near(t.cars[0].turn, 0))
    #expect(t.cars[1].turn < -1 && t.cars[1].turn > -89)
    #expect(near(t.cars[2].turn, -90))
    #expect(near(t.tail.x, 500) && near(t.tail.y, 2000 - (1400 - 682) + 191))
    // Laid straight back the third car would be at (900 - 682, 1000), off the track.
    let straight = trainLayout(p, mode: .metro, cars: 3, pxPerMetre: 20)
    #expect(near(straight.cars[2].centre.x, 900 - 682) && near(straight.cars[2].centre.y, 1000))
    // A tap on the last car's rear finds the train; one where the straight layout had it does not.
    let toScreen: (Pt) -> Pt = { $0 }
    #expect(tapDistance(t, lead: p.point, scale: 1, toScreen: toScreen, tap: Pt(x: 500, y: 1400)) != nil)
    #expect(tapDistance(t, lead: p.point, scale: 1, toScreen: toScreen, tap: straight.cars[2].centre) == nil)
  }

  @Test func sideBusesAreAsLongAsTheirWidth() {
    let p = Placement(x: 0, y: 0, screenAngle: 90, view: .sideRight, level: .street, lane: 0)
    let t = trainLayout(p, mode: .bus, cars: 1, pxPerMetre: 20)
    #expect(t.length == 250 && t.width == 92)
    #expect(near(t.forward.x, 1) && near(t.forward.y, 0))
  }
}

@Suite("Station platforms")
struct StationPlatformTests {
  /// Union Square is 148 m from the Market St subway: its platforms go on the T's own tunnel.
  @Test func hangEachStationOnALineThatCallsThere() throws {
    let geo = MapGeometry(manifest: try Repo.placeholderManifest, staticData: try Repo.recordedStatic)
    #expect(geo.staticData.places.contains { $0.id == "union-square" })
    for place in geo.staticData.places where place.station {
      for level in [Level.bart, .metro] {
        let stops = place.stops.filter { $0.level == level }
        guard let stop = stops.first else { continue }
        let near = try #require(geo.nearestOutbound(level, geo.toEN(stop)), "\(place.id)")
        #expect(stops.contains { $0.lines.contains(near.shape.line) }, "\(place.id) hangs on \(near.shape.id)")
        #expect(near.on.dist < 30, "\(place.id)")
      }
    }
  }
}
