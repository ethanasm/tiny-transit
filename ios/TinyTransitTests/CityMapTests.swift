import Foundation
import Testing
import UIKit
@testable import TinyTransit

struct CityMapTests {
  @Test func zoomAnchorsThePinchAndFitCoversTheNetwork() {
    var camera = CityCamera()
    camera.resize(CGSize(width: 390, height: 844))
    let start = camera.screen(900, 624)
    camera.zoom(3, at: start)
    let end = camera.screen(900, 624)
    #expect(abs(start.x - end.x) < 0.001)
    #expect(abs(start.y - end.y) < 0.001)
    camera.pan(CGPoint(x: 24, y: -30))
    #expect(abs(camera.screen(900, 624).x - end.x - 24) < 0.001)
    camera.fit()
    for size in [CGSize(width: 390, height: 844), CGSize(width: 844, height: 390), CGSize(width: 1024, height: 1366)] {
      camera.resize(size)
      #expect(camera.scale == camera.fitScale)
      #expect(camera.centre == CGPoint(x: 750, y: 516))
      #expect(camera.screen(0, 0).x >= -0.001 && camera.screen(0, 0).y >= -0.001)
      #expect(camera.screen(1500, 1032).x <= size.width + 0.001)
      #expect(camera.screen(1500, 1032).y <= size.height + 0.001)
    }
  }

  @Test func marinAndTheBayShareAStraightNorthEdgeAndBayshoreKeepsItsSouthernMargin() {
    for x in [25.0, 269, 270, 373, 414, 415, 750, 1490] {
      #expect(CityCamera.contains(x, 0))
      #expect(!CityCamera.contains(x, -1))
      #expect(drawnDepth(CityCamera.artwork, Pt(x: x, y: 10)) == 10)
    }
    #expect(CityCamera.contains(372.58, 71.69)) // Golden Gate north landing
    #expect(CityCamera.contains(380, 170)) // Golden Gate
    #expect(CityCamera.contains(1190, 75)) // Treasure Island
    #expect(CityCamera.contains(1002.7, 1012.92)) // Bayshore
    var camera = CityCamera()
    camera.resize(CGSize(width: 390, height: 844))
    camera.zoom(500)
    camera.pan(CGPoint(x: 1e6, y: 1e6))
    #expect(camera.screen(0, 0) == .zero)
    #expect(camera.containsOnMap(CGPoint(x: 12, y: 12)))
    camera.pan(CGPoint(x: -1e6, y: -1e6))
    #expect(abs(camera.screen(1500, 1016).y - (844 - 16)) < 0.001)
    #expect(camera.vehicleAlpha(CityPose(x: 1002, y: 1017, angle: 180)) == 0)
    #expect(camera.vehicleAlpha(CityPose(x: 1002, y: 1013, angle: 180)) == 1)
    #expect(!camera.containsOnMap(CGPoint(x: 210, y: 838)))
  }

  @MainActor @Test func fitFogCoversLetterboxingAndLeavesTheCityClearInBothThemes() throws {
    let ctx = try #require(CGContext(data: nil, width: 300, height: 300, bitsPerComponent: 8,
                                    bytesPerRow: 300 * 4, space: CGColorSpaceCreateDeviceRGB(),
                                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    let pixels = try #require(ctx.data).assumingMemoryBound(to: UInt8.self)
    var camera = CityCamera()
    camera.resize(CGSize(width: 300, height: 300))
    camera.fit()
    let fog = CityFog()
    UIGraphicsPushContext(ctx)
    defer { UIGraphicsPopContext() }
    for night in [false, true] {
      let bounds = CGRect(origin: .zero, size: camera.size)
      ctx.clear(bounds)
      fog.draw(camera: camera, bounds: bounds, night: night)
      for y in [10, 290] {
        let pixel = (300 * y + 150) * 4
        #expect(pixels[pixel + 3] == 255)
        #expect((pixels[pixel] < 100) == night)
      }
      #expect(pixels[(300 * 150 + 150) * 4 + 3] == 0)
      // The north edge is 47 points down at Fit. With no cloud texture,
      // the same feathering must cross Marin and open water at this depth.
      func alpha(_ x: Int) -> UInt8 { pixels[((299 - 54) * 300 + x) * 4 + 3] }
      #expect(alpha(150) > 0 && alpha(150) < 255)
      #expect(alpha(45) == alpha(150) && alpha(75) == alpha(150))
    }
  }

  @Test func tilesClampAtTheEdgeAndUseTheFullOverviewWhenZoomedOut() {
    var camera = CityCamera()
    camera.resize(CGSize(width: 390, height: 844))
    camera.fit()
    #expect(camera.tiles(pixelRatio: 3).isEmpty)
    camera.zoom(100)
    camera.pan(CGPoint(x: -1e5, y: -1e5))
    let visible = camera.tiles(pixelRatio: 3)
    let corner = CityCamera.Tile(level: 3, col: 23, row: 15)
    #expect(visible.contains(corner))
    #expect(corner.path == "sf/z3/23_15.jpg")
    #expect(corner.rect == CGRect(x: 1472, y: 960, width: 28, height: 64))
    #expect(visible.allSatisfy { $0.level == 3 && $0.col <= 23 && $0.row <= 15 })
  }

  @Test func sparseDetailUsesAvailableParentsAndKeepsBundledFallback() throws {
    let json = #"{"levels":[{"z":4,"tiles":["23_16"]},{"z":5,"tiles":["46_33"]},{"z":6,"tiles":["93_67","93_63"]}]}"#
    let index = try JSONDecoder().decode(CityDetail.self, from: Data(json.utf8))
    let edge = CityCamera.Tile(level: 6, col: 93, row: 67)
    #expect(edge.path == "sf/z6/93_67.webp")
    #expect(edge.rect == CGRect(x: 1488, y: 1072, width: 12, height: 8))
    #expect(index.available(edge) == edge)
    #expect(index.available(.init(level: 6, col: 92, row: 67))?.level == 5)
    #expect(index.available(.init(level: 6, col: 92, row: 65))?.level == 4)
    #expect(index.available(.init(level: 6, col: 0, row: 0)) == nil)
    var camera = CityCamera()
    camera.resize(CGSize(width: 390, height: 844))
    camera.zoom(500)
    #expect(camera.scale == 64)
    camera.pan(CGPoint(x: -1e6, y: -1e6))
    let visible = camera.tiles(pixelRatio: 3, detail: index)
    #expect(!visible.contains(edge))
    #expect(visible.contains(.init(level: 6, col: 93, row: 63)))
    #expect(visible.contains(.init(level: 3, col: 23, row: 15)))
    #expect(visible.allSatisfy { !$0.detail || index.available($0) == $0 })
  }

  @Test func offlineTilesAreLocalAndReuseDecodedImages() async throws {
    #expect(CityTiles.host(fixture: .recorded) == nil)
    #expect(CityTiles.host(fixture: nil) == AppConfig.defaultBaseURL)
    let index = try BundleData.decode(CityDetail.self, "sf/detail.json")
    #expect(Set(index.levels.map(\.z)) == [4, 5, 6])
    for level in index.levels {
      #expect((try? BundleData.url("sf/z\(level.z)")) == nil)
    }
    let loader = CityTiles(base: nil)
    let edge = CityCamera.Tile(level: 3, col: 23, row: 16)
    let first = await loader.image(for: edge)
    let second = await loader.image(for: edge)
    #expect(first != nil && first === second)
    let missing = await loader.image(for: .init(level: 4, col: 10, row: 7))
    #expect(missing == nil)
  }

  @Test func stopTapUsesTheCurrentProjectionAndPicksNearest() {
    let stop = CityRail.Stop(name: "4th & King", x: 1057, y: 487, lines: ["Caltrain"])
    let next = CityRail.Stop(name: "King", x: 1060, y: 489, lines: ["N"])
    let rail = CityRail(routes: [], stops: [next, stop], labels: [])
    var camera = CityCamera()
    camera.resize(CGSize(width: 390, height: 844))
    let point = camera.screen(stop.x, stop.y)
    camera.zoom(2, at: point)
    #expect(rail.closest(to: point, camera: camera) == stop)
    #expect(rail.closest(to: .zero, camera: camera) == nil)
  }

  @MainActor @Test func voiceOverOpensOneBoardPerStationAndFollowsMapChanges() throws {
    let rail = try BundleData.decode(CityRail.self, "sf/rail.json")
    let state = CityMapState()
    let view = CityCanvas(rail: rail, bus: CityBus(routes: []), styles: [:], state: state, tileHost: nil)
    defer { view.cancelTiles() }
    view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
    view.layoutIfNeeded()
    state.camera.resize(view.bounds.size)
    state.camera.fit()
    func stations(browsing: Bool = true, hidden: HiddenAgencies = []) -> [UIAccessibilityElement] {
      view.update(camera: state.camera, selected: state.selected, night: false, safe: .init(), vehicles: [],
                  selectedID: state.vehicleID, now: 100, modeFilter: state.modeFilter, stationBrowsing: browsing, hidden: hidden)
      return view.accessibilityElements as? [UIAccessibilityElement] ?? []
    }
    let all = stations()
    let church = try #require(all.first { $0.accessibilityLabel == "Church station" })
    #expect(all.filter { $0.accessibilityLabel == "Church station" }.count == 1)
    #expect(church.accessibilityTraits.contains(.button))
    #expect(church.accessibilityValue?.contains("Muni Metro") == true)
    #expect(church.accessibilityFrameInContainerSpace.contains(state.camera.screen(780, 553)))
    #expect(stations().contains { $0 === church })
    #expect(stations(hidden: [.streetcars]).contains { $0 === church })
    #expect(church.accessibilityValue == "Muni Metro")
    #expect(stations(hidden: .all).contains { $0 === church })
    #expect(church.accessibilityValue?.isEmpty != false)
    #expect(stations().contains { $0 === church })
    #expect(church.accessibilityValue?.contains("Streetcar") == true)

    state.modeFilter = "bart"
    let bart = stations()
    let powell = try #require(bart.first { $0.accessibilityLabel == "Powell station" })
    #expect(powell.accessibilityValue?.contains("BART") == true)
    #expect(powell.accessibilityValue?.contains("Muni Metro") == true)
    #expect(!bart.contains { $0.accessibilityLabel == "Church station" })
    #expect(!church.accessibilityActivate())
    state.vehicleID = "previous"
    #expect(powell.accessibilityActivate())
    #expect(state.selected?.name == "Powell")
    #expect(state.modeFilter == nil && state.vehicleID == nil)
    #expect(stations().isEmpty)
    #expect(!powell.accessibilityActivate())

    state.clearSelection()
    #expect(stations(browsing: false).isEmpty)
    #expect(!view.accessibilityScroll(.right))
    state.camera.zoom(2 / state.camera.scale)
    #expect(stations().contains { $0.accessibilityLabel == "Church station" })
    #expect(view.accessibilityScroll(.right))
    #expect(!stations().contains { $0.accessibilityLabel == "Church station" })
  }

  @MainActor @Test func landscapeVoiceOverReachesStationsInTheOpenMap() throws {
    let rail = try BundleData.decode(CityRail.self, "sf/rail.json")
    let state = CityMapState()
    let view = CityCanvas(rail: rail, bus: CityBus(routes: []), styles: [:], state: state, tileHost: nil)
    defer { view.cancelTiles() }
    view.frame = CGRect(x: 0, y: 0, width: 844, height: 390)
    view.openMap = CGRect(x: 47, y: 14, width: 750, height: 259)
    view.layoutIfNeeded()
    state.camera.resize(view.bounds.size)
    view.update(camera: state.camera, selected: nil, night: false,
                safe: .init(top: 0, leading: 47, bottom: 21, trailing: 47),
                vehicles: [], selectedID: nil, now: 100)
    let buttons = try #require(view.accessibilityElements as? [UIAccessibilityElement])
    let station = try #require(buttons.first { $0.accessibilityLabel == "Embarcadero station" })
    let frame = station.accessibilityFrameInContainerSpace
    #expect(frame.midY >= 14 && frame.midY < 273)
    #expect(station.accessibilityActivate())
    #expect(state.selected?.name == "Embarcadero")
  }

  @MainActor @Test func voiceOverReachesWhatShowsButNotWhatIsUnderTheButtons() throws {
    let far = CityRail.Stop(name: "Corner", x: 700, y: 300, lines: ["J"], major: true)
    let low = CityRail.Stop(name: "Low", x: 750, y: 600, lines: ["J"], major: true)
    let rail = CityRail(routes: [.init(line: "J", mode: "metro", color: "#007568", paths: [[[700, 300], [750, 600]]])], stops: [far, low], labels: [])
    let view = CityCanvas(rail: rail, bus: CityBus(routes: []), styles: [:], state: CityMapState(), tileHost: nil)
    defer { view.cancelTiles() }
    view.frame = CGRect(x: 0, y: 0, width: 400, height: 800)
    view.layoutIfNeeded()
    var camera = CityCamera()
    camera.resize(view.bounds.size)
    camera.focus([.init(x: 700, y: 300), .init(x: 750, y: 600)], in: view.bounds, maxScale: 3)
    func names() -> Set<String> {
      view.update(camera: camera, selected: nil, night: false, safe: .init(), vehicles: [], selectedID: nil, now: 100)
      return Set((view.accessibilityElements as? [UIAccessibilityElement] ?? []).compactMap(\.accessibilityLabel))
    }
    // The list aims at the upper half, whatever the height of the sheet.
    view.openMap = CGRect(x: 0, y: 0, width: 400, height: 400)
    #expect(names() == ["Corner station"])
    view.uncovered = view.bounds
    #expect(names() == ["Corner station", "Low station"])
    view.controls = CGRect(origin: camera.screen(700, 300), size: .zero).insetBy(dx: -30, dy: -30)
    #expect(names() == ["Low station"])
  }

  @MainActor @Test func stationNamesClearVisibleRoutesAndFollowSelection() throws {
    let station = CityRail.Stop(name: "Powell", x: 750, y: 455, lines: ["J"], major: true)
    let rail = CityRail(routes: [.init(line: "J", mode: "metro", color: "#007568",
                                        paths: [[[750, 330], [750, 560]]])], stops: [station], labels: [])
    // A selected bus and an unrelated mode both hide this metro station.
    let bus = CityBus(routes: [.init(line: "9", name: "San Bruno", paths: [[[600, 434], [900, 434]]])])
    let view = CityCanvas(rail: rail, bus: bus, styles: [:], state: CityMapState(), tileHost: nil)
    defer { view.cancelTiles() }
    view.frame = CGRect(x: 0, y: 0, width: 420, height: 560)
    view.layoutIfNeeded()
    var camera = CityCamera()
    camera.resize(view.bounds.size)
    camera.fit()
    camera.zoom(1 / camera.scale)
    let vehicle = CitySnapshot.Vehicle(id: "bus", destination: nil, mode: "bus", line: "9",
                                       x: 630, y: 434, angle: 90, time: 100)
    func label(_ selectedID: String?, mode: String? = nil) -> CGRect? {
      view.update(camera: camera, selected: nil, night: false, safe: .init(), vehicles: [vehicle],
                  selectedID: selectedID, now: 100, modeFilter: mode)
      _ = UIGraphicsImageRenderer(size: view.bounds.size).image { _ in view.draw(view.bounds) }
      return view.hitLabels.first { $0.stop == station }?.rect
    }
    let point = camera.screen(station.x, station.y)
    let normal = try #require(label(nil))
    #expect(!normal.insetBy(dx: -4, dy: 0).contains(CGPoint(x: point.x, y: normal.midY)))
    #expect(label(vehicle.key) == nil)
    #expect(label(nil, mode: "bart") == nil)
    #expect(label(nil, mode: "metro") == normal)
    #expect(label(nil) == normal)
    camera.zoom(2.8, at: point)
    let zoomed = try #require(label(nil))
    #expect(zoomed.maxX < point.x - 5 || zoomed.minX > point.x + 5)
  }

  @MainActor @Test func solidBartTrackFadesUniformlyThroughTheFerryBuildingAndBay() throws {
    let ctx = try #require(CGContext(data: nil, width: 480, height: 16, bitsPerComponent: 8,
                                    bytesPerRow: 480 * 4, space: CGColorSpaceCreateDeviceRGB(),
                                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    ctx.translateBy(x: -1020, y: 0)
    let path = CGMutablePath()
    path.move(to: CGPoint(x: 1020, y: 8))
    path.addLine(to: CGPoint(x: 1500, y: 8))
    CityCanvas.drawRoute(ctx, path: path, mode: "bart", scale: 1, stroke: .blue, halo: .white)
    let pixels = try #require(ctx.data).assumingMemoryBound(to: UInt8.self)
    func alpha(_ x: Int) -> Int { Int(pixels[(8 * 480 + x - 1020) * 4 + 3]) }
    #expect(alpha(1040) == 255)
    #expect(alpha(1059) == 255)
    #expect((80...84).contains(alpha(1064)))
    #expect((1060..<1500).allSatisfy { alpha($0) == alpha(1064) })
    #expect(alpha(1496) == alpha(1064))
    ctx.clear(CGRect(x: 1020, y: 0, width: 480, height: 16))
    CityCanvas.drawRoute(ctx, path: path, mode: "bart", scale: 1, stroke: .blue, halo: .white, selected: true)
    #expect(alpha(1059) == 255)
    #expect((80...84).contains(alpha(1064)))
    #expect(alpha(1064) == alpha(1069))
    ctx.clear(CGRect(x: 1020, y: 0, width: 480, height: 16))
    CityCanvas.drawRoute(ctx, path: path, mode: "f", scale: 1, stroke: .yellow, halo: .white)
    #expect(alpha(1069) == 255)
  }

  @MainActor @Test(arguments: ["Blue", "Green"])
  func shorterBartSelectionIsolatesItsTrackAndFadesBayOnlyOnce(line: String) throws {
    // The through service enters at the southern edge, where neither
    // selected service runs.
    let rail = CityRail(routes: [
      .init(line: line, mode: "bart", color: "#0000ff", paths: [[[1048, 8], [1100, 8]]]),
      .init(line: "Red", mode: "bart", color: "#0000ff", paths: [[[1020, 1080], [1020, 8], [1100, 8]]]),
    ], stops: [], labels: [])
    let style = LineInfo(agency: .bart, line: line, name: line, mode: .bart,
                         color: line == "Green" ? "#00ff00" : "#0000ff", textColor: "#ffffff", cars: 5)
    let view = CityCanvas(rail: rail, bus: CityBus(routes: []), styles: [line: style], state: CityMapState(), tileHost: nil)
    defer { view.cancelTiles() }
    let fix = CitySnapshot.Vehicle(id: "train", destination: nil, mode: nil, line: line, x: 1054, y: 8, angle: 90, time: 100)
    view.update(camera: CityCamera(), selected: nil, night: false, safe: .init(),
                vehicles: [fix], selectedID: fix.key, now: 100)
    let ctx = try #require(CGContext(data: nil, width: 80, height: 16, bitsPerComponent: 8,
                                    bytesPerRow: 80 * 4, space: CGColorSpaceCreateDeviceRGB(),
                                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    ctx.translateBy(x: -1020, y: 0)
    view.drawRoutes(ctx, scale: 1)
    let pixels = try #require(ctx.data).assumingMemoryBound(to: UInt8.self)
    func pixel(_ x: Int) -> UnsafeMutablePointer<UInt8> { pixels + (8 * 80 + x - 1020) * 4 }
    #expect(pixel(1032)[3] == 0 && pixel(1040)[3] == 0) // No unselected through service
    #expect(pixel(1059)[line == "Green" ? 1 : 2] == 255 && pixel(1059)[0] == 0) // Solid selection
    #expect((80...84).contains(pixel(1064)[3]))
    #expect(pixel(1069)[3] == pixel(1064)[3])

    ctx.clear(CGRect(x: 1020, y: 0, width: 80, height: 16))
    view.update(camera: CityCamera(), selected: nil, night: false, safe: .init(),
                vehicles: [fix], selectedID: nil, now: 100)
    view.drawRoutes(ctx, scale: 1)
    // The through track returns with a continuous white centre stripe and dark rails.
    #expect((1022..<1048).allSatisfy { pixel($0)[2] == 255 && pixel($0)[0] == 255 && pixel($0)[3] == 255 })
    #expect(pixels[(10 * 80 + 12) * 4] < 100)
  }

  @Test func caltrainShieldsUseOnlyRecognizedServiceReports() throws {
    for (value, text, color) in [
      ("Local", "CT•", "#C82032"), ("Limited", "CT›", "#B23C18"),
      ("Express", "CT»", "#A00F43"), ("Special", "CT", "#c21e2d")
    ] {
      let json = #"{"line":"Caltrain","service":"\#(value)","x":100,"y":200,"angle":30,"time":1000}"#
      let fix = try JSONDecoder().decode(CitySnapshot.Vehicle.self, from: Data(json.utf8))
      let badge = CityBadge(line: fix.line, styles: [:], service: fix.caltrainService)
      #expect(badge.text == text)
      #expect(badge.color == color)
      #expect(badge.textColor == "#ffffff")
    }
    let bus = CitySnapshot.Vehicle(id: "1", destination: nil, mode: "bus", line: "14",
                                   x: 100, y: 200, angle: 30, time: 1000, service: "Express")
    #expect(bus.caltrainService == nil)
  }

  @Test func cityVehiclesAreNotRetainedIndefinitelyDuringOutages() throws {
    let row = #"{"vehicles":[{"line":"Caltrain","x":123,"y":222,"angle":-120,"time":1000}]}"#
    let feed = try JSONDecoder().decode(CitySnapshot.self, from: Data(row.utf8))
    let car = try #require(feed.vehicles.first)
    #expect(car.opacity(at: 1299) == 1)
    #expect(car.opacity(at: 1300) == 0.45)
    // The agencies fetched every three minutes stay clear for five, as on the boards.
    for (line, fades) in [("N", 1180.0), ("Blue", 1180), ("GG:130", 1300), ("SM:292", 1300)] {
      let other = CitySnapshot.Vehicle(id: line, destination: nil, mode: nil, line: line, x: 100, y: 200, angle: 30, time: 1000)
      #expect(other.opacity(at: fades - 1) == 1 && other.opacity(at: fades) == 0.45)
    }
    #expect(car.opacity(at: 1600) == 0)
    #expect(LiveSource(baseURL: AppConfig.defaultBaseURL).url("sf-vehicles").path == "/api/sf-vehicles")
  }

  @Test func showingHiddenServicesFindsTheirSwitches() {
    for mode in HiddenAgencies.railModes {
      let flag = HiddenAgencies.flag(mode: mode)
      #expect(flag?.hidesRailMode(mode) == true)
    }
    #expect(HiddenAgencies.flag(mode: "bus") == nil)
  }

  @Test func theOpeningViewIsDowntownInTheOpenPartAndOnlyOnce() {
    var camera = CityCamera()
    camera.resize(CGSize(width: 402, height: 874))
    let area = CGRect(x: 0, y: 62, width: 402, height: 304)
    camera.open(in: area)
    #expect(area.contains(camera.screen(880, 520)))
    camera.focus([.init(x: 500, y: 700)], in: area, maxScale: 6)
    let moved = camera
    camera.open(in: area)
    #expect(camera == moved)
  }

  @Test func platformDotsSnapOnlyToNearbyServingTracks() {
    let metro = CityRail.Stop(name: "Shared", x: 910, y: 461, lines: ["J"], major: true)
    let bart = CityRail.Stop(name: "Shared", x: 910, y: 460, lines: ["Blue"], major: true)
    let remote = CityRail.Stop(name: "Other", x: 910, y: 480, lines: ["J"])
    let rail = CityRail(routes: [
      .init(line: "J", mode: "metro", color: "#fff", paths: [[[900, 460], [920, 460]]]),
      .init(line: "Blue", mode: "bart", color: "#fff", paths: [[[900, 460], [920, 460]]]),
      .init(line: "Red", mode: "bart", color: "#fff", paths: [[[900, 1080], [900, 461], [920, 461]]]),
    ], stops: [metro, bart, remote], labels: [])
    let display = rail.aligningStops()
    #expect(display.stops[0].y == 460)
    #expect(display.stops[1].y == 461)
    #expect(display.stops[2] == remote)
    #expect(rail.stops[0] == metro && rail.stops[1] == bart)
  }

  @Test func overviewSeparatesSharedTracksAndStreetScaleRestoresTheAlignment() {
    var camera = CityCamera()
    camera.resize(CGSize(width: 390, height: 844))
    let centre = camera.screen(955, 425)
    #expect(camera.trackPoint(955, 425, mode: "metro") == centre)
    #expect(camera.trackPoint(955, 425, mode: "f").x < centre.x)
    #expect(camera.trackPoint(955, 425, mode: "bart").x > centre.x)
    #expect(camera.trackPoint(955, 250, mode: "f") == camera.screen(955, 250))
    camera.zoom(8 / camera.scale)
    for mode in ["f", "bart"] {
      #expect(camera.trackPoint(955, 425, mode: mode) == camera.screen(955, 425))
    }
  }

  @MainActor @Test func bundledCityMapHasAllFiveModesAndStopsOnTheMap() throws {
    let network = try BundleData.decode(CityRail.self, "sf/rail.json")
    let lines = Set(network.routes.map(\.line))
    #expect(Set(network.routes.map(\.mode)) == ["metro", "f", "cable", "train", "bart"])
    #expect(network.stops.count > 200)
    #expect(network.stops.allSatisfy { stop in
      !stop.name.isEmpty && !stop.lines.isEmpty && lines.isSuperset(of: stop.lines)
        && (0...1500).contains(stop.x) && (0...1080).contains(stop.y)
    })
    #expect(network.routes.allSatisfy { !$0.paths.isEmpty && $0.paths.allSatisfy { $0.count >= 2 } })
    #expect(UIImage(named: "caltrain") != nil)
    #expect(UIImage(named: "caltrain_mid") != nil)
    let overview = try #require(UIImage(contentsOfFile: BundleData.url("sf/overview.jpg").path))
    #expect(overview.size == CityCamera.extent)
    for level in 0...3 {
      let key = CityCamera.Tile(level: level, col: (1500 << level) / 512, row: (1080 << level) / 512)
      let edge = try #require(UIImage(contentsOfFile: BundleData.url(key.path).path))
      // Built first: in Xcode 26, `#expect` calls an equal CGFloat and Double different.
      let expected = CGSize(width: key.rect.width * Double(1 << level), height: key.rect.height * Double(1 << level))
      #expect(edge.size == expected)
    }
  }
}

struct CityServiceTests {
  @Test func cityQueryOptsIntoBusServiceAndKeepsDirection() throws {
    let url = LiveSource(baseURL: AppConfig.defaultBaseURL).url("sf-vehicles")
    #expect(url.query == "buses=1")
    let row = #"{"vehicles":[{"id":"muni:23","mode":"bus","line":"5R","x":900,"y":440,"angle":358,"time":800,"destination":"Ocean Beach","previous":{"x":901,"y":450,"angle":351,"time":650}}]}"#
    let fix = try #require(JSONDecoder().decode(CitySnapshot.self, from: Data(row.utf8)).vehicles.first)
    #expect(fix.isBus && fix.key == "muni:23")
    #expect(fix.destination == "Ocean Beach")
    #expect(fix.heading == "Northbound")
    #expect(fix.previous?.time == 650)
  }

  @MainActor @Test func stationAndRouteDensityFollowTheCamera() throws {
    let bus = try BundleData.decode(CityBus.self, "sf/bus.json")
    #expect(bus.routes.contains { $0.line == "38" && !$0.paths.isEmpty })
    #expect(UIImage(named: "cable") != nil)
    let rail = try BundleData.decode(CityRail.self, "sf/rail.json")
    let modes = Dictionary(uniqueKeysWithValues: rail.routes.map { ($0.line, $0.mode) })
    let powell = try #require(rail.stops.first { $0.name == "Powell" })
    #expect(Set(rail.lines(at: powell)).isSuperset(of: ["J", "N", "Red", "Green"]))
    #expect(powell.labelScale(modes: modes) == 0)
    #expect(CityRail.Stop(name: "Local", x: 1, y: 2, lines: ["J"]).labelScale(modes: modes) == 6)
    #expect(CityRail.Stop(name: "Local", x: 1, y: 2, lines: ["F"]).labelScale(modes: modes) == 12)
    var camera = CityCamera()
    camera.resize(CityCamera.extent)
    camera.fit()
    #expect(!camera.showBuses && !camera.showStreetRail)
    camera.zoom(1.35)
    #expect(!camera.showBuses && camera.showStreetRail)
    camera.zoom(2.5 / camera.scale)
    #expect(camera.showBuses && !camera.showBusRoutes)
    camera.zoom(4)
    #expect(camera.showBusRoutes)
  }

  @Test func longIntervalsAnimateOnceAndStopAtTheLastReport() throws {
    let track = CityMotion.lines([[[0, 10], [350, 10]]])
    let start = CitySnapshot.Vehicle(id: "ct", destination: nil, mode: nil, line: "Caltrain", x: 10, y: 10, angle: 90, time: 100)
    let end = CitySnapshot.Vehicle(id: "ct", destination: nil, mode: nil, line: "Caltrain", x: 210, y: 10, angle: 90, time: 280,
                                   previous: .init(x: 10, y: 10, angle: 90, time: 100))
    let last = CityMotion(fix: start, last: nil, tracks: track, clock: 0, now: 100)
    let motion = CityMotion(fix: end, last: last, tracks: track, clock: 180, now: 286)
    let repeated = CityMotion(fix: end, last: motion, tracks: track, clock: 195, now: 301)
    #expect(repeated.duration == 90)
    #expect(repeated.pose(at: 225)?.x == 110)
    #expect(repeated.pose(at: 350)?.x == 210)
    let cold = CityMotion(fix: end, last: nil, tracks: track, clock: 200, now: 286)
    #expect(cold.pose(at: 200)?.x == 200)
    let still = CityMotion(fix: end, last: last, tracks: track, clock: 200, now: 286, reduceMotion: true)
    #expect(still.pose(at: 200)?.x == 210)
    let stale = CityMotion(fix: end, last: last, tracks: track, clock: 200, now: 580)
    #expect(stale.duration == 0)
  }

  @MainActor @Test func allSevenCaltrainCarsBendReserveLabelsAndSelectTheSameTrain() throws {
    let route = CityRail.Route(line: "Caltrain", mode: "train", color: "#d33332",
                               paths: [[[730, 540], [750, 540], [750, 560]]])
    let rail = CityRail(routes: [route], stops: [], labels: [])
    let layer = CityVehicles(rail: rail, bus: CityBus(routes: []), styles: [:])
    let train = CitySnapshot.Vehicle(id: "ct", destination: nil, mode: nil, line: "Caltrain",
                                     x: 750, y: 544, angle: 180, time: 100)
    var camera = CityCamera()
    camera.resize(CGSize(width: 450, height: 700))
    camera.fit()
    layer.frame = CGRect(origin: .zero, size: camera.size)
    layer.update(camera: camera, selected: nil, vehicles: [train], now: 100)
    #expect(layer.labelObstacles().count == 1)
    camera.zoom(10 / camera.scale)
    layer.update(camera: camera, selected: nil, vehicles: [train], now: 100)
    let cars = layer.labelObstacles()
    try #require(cars.count == 7)
    #expect(cars[0].height > cars[0].width && cars[6].width > cars[6].height)
    // Six 19-point cars plus 1.5-point gaps follow the bend 123 points back.
    #expect(abs(cars[6].midX - camera.screen(741.7, 540).x) < 2)
    _ = UIGraphicsImageRenderer(size: camera.size).image { _ in layer.draw(layer.bounds) }
    for car in cars {
      #expect(layer.hit(at: CGPoint(x: car.midX, y: car.midY)) == train.key)
    }
  }

  @Test func bartCarsFollowBendsAndAllowSameTimestampUpdates() {
    let track = CityMotion.lines([[[0, 10], [10, 10], [10, 20]]])
    let first = CitySnapshot.Vehicle(id: "b", destination: nil, mode: nil, line: "Blue", x: 1, y: 10, angle: 90, time: 100)
    let next = CitySnapshot.Vehicle(id: "b", destination: nil, mode: nil, line: "Blue", x: 10, y: 14, angle: 180, time: 100)
    let prev = CityMotion(fix: first, last: nil, tracks: track, clock: 0, now: 100)
    let motion = CityMotion(fix: next, last: prev, tracks: track, clock: 15, now: 115)
    #expect(motion.duration == 15)
    #expect(motion.pose(at: 30)?.y == 14)
    #expect(motion.pose(at: 30, behind: 6)?.x == 8)
    #expect(motion.pose(at: 30, behind: 6)?.angle == 90)
    #expect(motion.pose(at: 30, behind: 26) == nil)
  }

  @Test func aTurnbackOrBackwardFixDoesNotTowTheNoseBackwards() {
    let lines = CityMotion.lines([[[0, 0], [100, 0]]])
    let first = CitySnapshot.Vehicle(id: "t", destination: "East", mode: nil, line: "Blue",
                                     x: 40, y: 0, angle: 90, time: 100)
    let last = CityMotion(fix: first, last: nil, tracks: lines, clock: 0, now: 100)
    for tracks in [lines, []] {
      for (x, bearing, destination) in [(38.0, 90.0, "East"), (44, 270, "East"), (31, 270, "West"), (42, 90, "West")] {
        let report = CitySnapshot.Vehicle(id: "t", destination: destination, mode: nil, line: "Blue",
                                          x: x, y: 0, angle: bearing, time: 115)
        let motion = CityMotion(fix: report, last: last, tracks: tracks, clock: 15, now: 115)
        #expect(motion.duration == 0)
        #expect(motion.pose(at: 15)?.x == x)
        #expect(motion.pose(at: 15, behind: 3)?.x == x + (bearing == 90 ? -3 : 3))
      }
    }
  }

  @Test func aColdBackwardReportSnapsButWestboundTravelOnAnEastboundPathAnimates() {
    let tracks = CityMotion.lines([[[0, 0], [100, 0]]])
    let previous = CitySnapshot.Vehicle.Previous(x: 55, y: 0, angle: 270, time: 100)
    for x in [50.0, 60.0] {
      let report = CitySnapshot.Vehicle(id: "t", destination: nil, mode: nil, line: "Blue",
                                        x: x, y: 0, angle: 270, time: 115, previous: previous)
      let motion = CityMotion(fix: report, last: nil, tracks: tracks, clock: 15, now: 115)
      #expect(motion.duration == (x == 50 ? 15 : 0))
      #expect(motion.direction == -1)
      #expect(motion.pose(at: 30, behind: 3)?.x == x + 3)
    }
  }
}

@MainActor
struct CitySelectionTests {
  @Test func aFollowedVehicleStaysInTheMiddleOfTheOpenMapUntilTheMapIsMoved() throws {
    let rail = CityRail(routes: [.init(line: "J", mode: "metro", color: "#a96614", paths: [[[818, 700], [818, 800]]])],
                        stops: [], labels: [])
    let state = CityMapState()
    let canvas = CityCanvas(rail: rail, bus: CityBus(routes: []), styles: [:], state: state, tileHost: nil)
    defer { canvas.cancelTiles() }
    canvas.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
    canvas.layoutIfNeeded()
    state.camera.resize(canvas.bounds.size)
    let fleet = try #require(canvas.subviews.compactMap { $0 as? CityVehicles }.first)
    let scale = state.camera.scale
    let openMap = CGRect(x: 0, y: 185, width: 390, height: 200)
    func draw(y: Double, time: Double) -> CGPoint {
      canvas.openMap = openMap
      let train = CitySnapshot.Vehicle(id: "j", destination: nil, mode: nil, line: "J", x: 818, y: y, angle: 180, time: time)
      canvas.update(camera: state.camera, selected: nil, night: false, safe: .init(), vehicles: [train],
                    selectedID: state.vehicleID, now: time)
      _ = UIGraphicsImageRenderer(size: canvas.bounds.size).image { _ in fleet.draw(fleet.bounds) }
      return state.camera.screen(818, y)
    }
    let before = state.camera
    _ = draw(y: 744, time: 1000)
    #expect(state.camera == before)

    // Under the card at first, then brought above it without a change of zoom.
    state.openCard("j")
    let held = draw(y: 744, time: 1000)
    #expect(hypot(held.x - openMap.midX, held.y - openMap.midY) < 1.5)
    #expect(state.camera.scale == scale)

    state.following = false
    let camera = state.camera
    _ = draw(y: 790, time: 1900)
    #expect(state.camera == camera)
  }

  @Test func aCardClosesToTheBoardItWasOpenedFrom() {
    let powell = CityRail.Stop(name: "Powell", x: 750, y: 455, lines: ["J"])
    let state = CityMapState()
    state.selected = powell
    state.openCard("a", from: .init(stop: powell, direction: "Outbound"))
    #expect(state.selected == nil && state.vehicleID == "a" && state.following)
    // A vehicle chosen on the card keeps the way back.
    state.openCard("b", from: state.board, stepping: true)
    #expect(state.openedID == "a")
    state.openCard("b2", from: state.board, stepping: true)
    #expect(state.openedID == "a")
    state.closeCard()
    #expect(state.selected == powell && state.vehicleID == nil && !state.following)
    #expect(state.returningDirection(at: powell) == "Outbound")
    #expect(state.returningDirection(at: powell) == nil)

    #expect(state.openedID == nil)

    state.openCard("c")
    #expect(state.openedID == "c")
    state.closeCard()
    #expect(state.selected == nil && state.vehicleID == nil)
  }

  @Test func ringsFollowFixesAndStopAtTheDetailThresholdOrStaleDeadline() throws {
    var camera = CityCamera()
    camera.resize(CityCamera.extent)
    camera.fit()
    #expect(camera.pulseOpacity == 1)
    camera.zoom(5.85)
    #expect(abs(camera.pulseOpacity - 0.5) < 0.001)
    camera.zoom(6 / camera.scale)
    #expect(camera.showBuses && camera.pulseOpacity == 0)

    let pulses = CityPulses()
    let clock = CACurrentMediaTime()
    let mark = CityPulses.Mark(id: "muni:12", centre: CGPoint(x: 72, y: 100), opacity: 0.6, reported: 100)
    pulses.update([mark], clock: clock, now: 150, reduced: false)
    let anchor = try #require(pulses.layer.sublayers?.first)
    #expect(anchor.position == mark.centre && anchor.opacity == 0.6)
    let ring = try #require(anchor.sublayers?.first as? CAShapeLayer)
    #expect(ring.path?.boundingBox.width == 52)
    let pulse = try #require(CityPulses.animation(id: mark.id, clock: clock, life: 130, reduced: false) as? CAAnimationGroup)
    #expect(pulse.duration == 2.4)
    #expect(abs(pulse.beginTime + pulse.repeatDuration - clock - 130) < 0.01)
    #expect(CityPulses.phase(mark.id) != CityPulses.phase("muni:13"))
    // A repeated poll or a pan must not restart the expansion.
    pulses.update([mark], clock: clock + 15, now: 165, reduced: false)
    #expect(pulses.layer.sublayers?.first === anchor)
    pulses.update([mark], clock: clock + 16, now: 166, reduced: true)
    let steady = try #require(pulses.layer.sublayers?.first?.sublayers?.first as? CAShapeLayer)
    #expect(steady.path?.boundingBox.width == 38)
    let opacity = try #require(CityPulses.animation(id: mark.id, clock: clock + 16, life: 114, reduced: true) as? CABasicAnimation)
    #expect(opacity.fromValue as? Double == 0.35 && opacity.toValue as? Double == 0.35)
    pulses.update([mark], clock: clock + 130, now: 280, reduced: true)
    #expect(pulses.layer.sublayers?.isEmpty != false)
    pulses.update([mark], clock: clock, now: 150, reduced: false)
    pulses.update([], clock: clock + 1, now: 151, reduced: false)
    #expect(pulses.layer.sublayers?.isEmpty != false)
  }

  @Test func selectedRingChangesSizeAndHonorsReducedMotionAndAge() throws {
    let pulses = CityPulses()
    let clock = CACurrentMediaTime()
    var mark = CityPulses.Mark(id: "bus", centre: .zero, opacity: 1, reported: 100)
    func diameter(_ now: Double, reduced: Bool = false) -> CGFloat? {
      pulses.update([mark], clock: clock, now: now, reduced: reduced)
      return (pulses.layer.sublayers?.first?.sublayers?.last as? CAShapeLayer)?.path?.boundingBox.width
    }
    #expect(diameter(100) == 52)
    mark.selectedRadius = 9
    #expect(diameter(100) == 48)
    #expect(diameter(100, reduced: true) == 28)
    mark.selectedRadius = 35
    #expect(diameter(100) == 100)
    #expect(diameter(280) == nil)
    mark.live = 300
    #expect(diameter(280) != nil)
    #expect(diameter(400) == nil)
  }

  @Test func muniVehicleTypesMatchBothMapsAndRetainOtherAgencies() {
    let vehicles = ["J", "K", "L", "M", "N", "T", "KLM", "NBUS", "22", "PH", "PM", "CA",
                    "F", "Blue", "Caltrain", "GG:120", "SM:120"].map { line in
      let isBus = ["22", "KLM", "NBUS", "GG:120", "SM:120"].contains(line)
      return CitySnapshot.Vehicle(id: line, destination: nil, mode: isBus ? "bus" : nil, line: line,
                                  x: 750, y: 516, angle: 0, time: 100)
    }
    var hidden: HiddenAgencies = [.bart, .caltrain, .samTrans]
    #expect(hidden.visibleMuniCount == 4)
    hidden.insert(.buses)
    #expect(hidden.visibleMuniCount == 3)
    #expect(hidden.hides(.muni, line: "KLM", mode: .bus))
    #expect(hidden.hides(.muni, line: "NBUS"))
    #expect(!hidden.hides(.muni, line: "N", mode: .metro))
    #expect(hidden.visible(vehicles).map(\.line) == ["J", "K", "L", "M", "N", "T", "PH", "PM", "CA", "F", "GG:120"])
    hidden.formUnion([.metro, .cableCars])
    #expect(hidden.visible(vehicles).map(\.line) == ["F", "GG:120"])
    #expect(!hidden.onlyRegionalBuses)
    hidden.toggleMuni()
    #expect(hidden == [.bart, .caltrain, .samTrans])
    hidden.toggleMuni()
    #expect(hidden.visibleMuniCount == 0)
    #expect(hidden.onlyRegionalBuses)
    #expect(hidden.visible(vehicles).map(\.line) == ["GG:120"])
    hidden.remove(.streetcars)
    #expect(hidden.visibleMuniCount == 1)
    #expect(!hidden.onlyRegionalBuses)
  }

  @Test func mapAgenciesKeepRegionalRoutesDistinctWithoutAffectingOtherServices() {
    let vehicles = ["N", "F", "PH", "Blue", "Caltrain", "120", "GG:120", "SM:120"].map { line in
      CitySnapshot.Vehicle(id: line, destination: nil, mode: line.hasSuffix("120") ? "bus" : nil, line: line,
                           x: 750, y: 516, angle: 0, time: 100)
    }
    let filter: HiddenAgencies = [.muni, .goldenGate]
    #expect(filter.visible(vehicles).map(\.line) == ["Blue", "Caltrain", "SM:120"])
    #expect(HiddenAgencies.all.visible(vehicles).isEmpty)
    #expect(!HiddenAgencies.all.onlyRegionalBuses)
    let buses: HiddenAgencies = [.muni, .bart, .caltrain]
    #expect(buses.onlyRegionalBuses)
    #expect(buses.visible(vehicles).map(\.line) == ["GG:120", "SM:120"])
    let gg = CityBadge(line: "GG:120", styles: [:])
    let sm = CityBadge(line: "SM:120", styles: [:])
    #expect(gg.text == "120" && sm.text == "120")
    #expect(gg.regional?.sprite == "gg" && sm.regional?.sprite == "sm")
    #expect(gg.regional?.icon == "gg_icon" && sm.regional?.icon == "sm_icon")
    #expect(gg.color == "#165c43" && sm.color == "#114d91")
    #expect(CityBadge(line: "120", styles: [:]).regional == nil)
  }

  @Test(arguments: ["GG:101", "SM:292"])
  func regionalBusesRespectZoomAgencyAndModeSelection(_ line: String) throws {
    let fleet = CityVehicles(rail: CityRail(routes: [], stops: [], labels: []), bus: CityBus(routes: []), styles: [:])
    var camera = CityCamera()
    camera.resize(CGSize(width: 300, height: 200))
    camera.fit()
    fleet.frame = CGRect(origin: .zero, size: camera.size)
    let centre = camera.screen(750, 516)
    let bus = CitySnapshot.Vehicle(id: line, destination: nil, mode: "bus", line: line,
                                   x: 750, y: 516, angle: 90, time: 100)
    func draw() {
      fleet.update(camera: camera, selected: nil, vehicles: [bus], now: 100)
      _ = UIGraphicsImageRenderer(size: camera.size).image { _ in fleet.draw(fleet.bounds) }
    }
    draw()
    #expect(fleet.hit(at: centre) == nil)
    fleet.onlyRegionalBuses = true
    draw()
    #expect(fleet.hit(at: centre) == bus.key)
    fleet.modeFilter = "metro"
    draw()
    #expect(fleet.hit(at: centre) == nil)
    fleet.modeFilter = nil
    fleet.onlyRegionalBuses = false
    camera.zoom(8 / camera.scale)
    draw()
    #expect(fleet.hit(at: centre) == bus.key)
    fleet.update(camera: camera, selected: nil, vehicles: [], now: 100)
    #expect(fleet.hit(at: centre) == nil)
  }

  @Test(arguments: ["F": "f", "PH": "cable"])
  func streetcarsAndCableCarsWaitForACloserZoom(_ line: String, _ mode: String) {
    let route = CityRail.Route(line: line, mode: mode, color: "#000000", paths: [])
    let fleet = CityVehicles(rail: CityRail(routes: [route], stops: [], labels: []), bus: CityBus(routes: []), styles: [:])
    var camera = CityCamera()
    camera.resize(CGSize(width: 390, height: 844))
    fleet.frame = CGRect(origin: .zero, size: camera.size)
    let car = CitySnapshot.Vehicle(id: "1", destination: nil, mode: nil, line: line, x: 750, y: 516, angle: 0, time: 100)
    func shown(_ selected: String? = nil) -> Bool {
      fleet.update(camera: camera, selected: selected, vehicles: [car], now: 100)
      return !fleet.labelObstacles().isEmpty
    }
    #expect(!shown() && shown(car.key))
    fleet.modeFilter = mode
    #expect(shown())
    fleet.modeFilter = nil
    fleet.alwaysStreetRail = true
    #expect(shown())
    fleet.alwaysStreetRail = false
    // One press of the zoom button from the opening view.
    camera.zoom(1.65)
    #expect(!camera.showBuses && shown())
    let trains: HiddenAgencies = [.metro, .bart, .caltrain]
    #expect(trains.hidesTrains && !HiddenAgencies([.metro, .bart]).hidesTrains)
  }

  @Test func serviceColorsAndAbbreviationsMatchTheSelectedRoute() throws {
    let styles = Dictionary(try BundleData.staticData().lines.map { ($0.line, $0) }, uniquingKeysWith: { a, _ in a })
    for line in ["J", "F", "Blue", "Yellow", "9"] {
      let badge = CityBadge(line: line, styles: styles)
      #expect(badge.color == styles[line]?.color)
      #expect(badge.textColor == styles[line]?.textColor)
    }
    #expect(CityBadge(line: "Yellow", styles: styles).text == "Y")
    #expect(CityBadge(line: "Caltrain", styles: styles).text == "CT")
    for line in ["PH", "PM", "CA"] {
      let cable = CityBadge(line: line, styles: styles)
      #expect(cable.text == line && cable.color == "#794796" && cable.textColor == "#ffffff")
      #expect(cable.color != CityBadge(line: "F", styles: styles).color)
    }
  }

  @Test(arguments: ["J", "F", "PH", "Yellow", "Caltrain", "24"])
  func compactShieldsStayOnTheVehicleAtFitAndMediumZoom(_ line: String) throws {
    let bus = line == "24"
    let mode = switch line {
    case "PH": "cable"
    case "F": "f"
    case "Yellow": "bart"
    case "Caltrain": "train"
    default: "metro"
    }
    let route = CityRail.Route(line: line, mode: mode, color: "#000000", paths: [])
    let rail = CityRail(routes: bus ? [] : [route], stops: [], labels: [])
    let fleet = CityVehicles(rail: rail, bus: CityBus(routes: []), styles: [:])
    fleet.alwaysStreetRail = true
    var camera = CityCamera()
    camera.resize(CGSize(width: 300, height: 200))
    camera.fit()
    fleet.frame = CGRect(origin: .zero, size: camera.size)
    for scale in [camera.fitScale, 2.49, 2.5, 5.99] {
      camera.zoom(scale / camera.scale)
      for angle in [0.0, 90.0] {
        let fix = CitySnapshot.Vehicle(id: "1", destination: nil, mode: bus ? "bus" : nil,
                                       line: line, x: 750, y: 516, angle: angle, time: 100)
        fleet.update(camera: camera, selected: bus && !camera.showBuses ? fix.key : nil, vehicles: [fix], now: 100)
        _ = UIGraphicsImageRenderer(size: camera.size).image { _ in fleet.draw(fleet.bounds) }
        let boxes = fleet.labelObstacles()
        try #require(boxes.count == 1)
        let box = boxes[0]
        #expect(box.width < 53 && box.height < 50)
        #expect(fleet.hit(at: CGPoint(x: 150, y: 100)) == fix.key)
        if angle == 0 {
          #expect(abs(box.midX - 150) < 0.01 && box.midY < 100)
          #expect(fleet.hit(at: CGPoint(x: 150, y: box.minY + 2)) == fix.key)
        } else {
          #expect(abs(box.midY - 100) < 0.01 && box.midX > 150)
          #expect(fleet.hit(at: CGPoint(x: box.maxX - 2, y: 100)) == fix.key)
        }
      }
    }
  }

  @Test func shieldsRespectCollisionsFiltersAndSelectionWithoutANewSnapshot() {
    let fleet = CityVehicles(rail: CityRail(routes: [], stops: [], labels: []), bus: CityBus(routes: []), styles: [:])
    let j = CitySnapshot.Vehicle(id: "j", destination: nil, mode: nil, line: "J", x: 750, y: 516, angle: 0, time: 300)
    let bus = CitySnapshot.Vehicle(id: "b", destination: nil, mode: "bus", line: "9", x: 749, y: 516, angle: 0, time: 300)
    let stale = CitySnapshot.Vehicle(id: "n", destination: nil, mode: nil, line: "N", x: 751, y: 516, angle: 0, time: 100)
    let other = CitySnapshot.Vehicle(id: "b2", destination: nil, mode: "bus", line: "5", x: 774, y: 516, angle: 0, time: 300)
    var camera = CityCamera()
    camera.resize(CGSize(width: 300, height: 200))
    camera.fit()
    camera.zoom(3 / camera.scale)
    fleet.frame = CGRect(origin: .zero, size: camera.size)
    let left = camera.screen(j.x, j.y), right = camera.screen(other.x, other.y)
    func draw(_ selected: String? = nil) {
      fleet.update(camera: camera, selected: selected, vehicles: [bus, stale, j, other], now: 300)
      _ = UIGraphicsImageRenderer(size: camera.size).image { _ in fleet.draw(fleet.bounds) }
    }
    draw()
    // Three on one spot all get small markers, and the J keeps its place.
    #expect(fleet.labelObstacles().count == 4)
    #expect(fleet.hit(at: left) == j.key && fleet.hit(at: right) == other.key)
    fleet.modeFilter = "metro"
    draw()
    #expect(fleet.hit(at: left) == j.key && fleet.hit(at: right) == nil)
    fleet.modeFilter = nil
    // A station name on its spot moves the train aside but never hides it.
    fleet.reserved = [CGRect(x: left.x - 15, y: left.y - 15, width: 30, height: 30)]
    draw()
    let near = stride(from: -36.0, through: 36, by: 4)
    let found = near.flatMap { dx in near.map { fleet.hit(at: CGPoint(x: left.x + dx, y: left.y + $0)) } }
    #expect(found.contains(j.key) && fleet.hit(at: right) == other.key)
    draw(bus.key)
    #expect(fleet.hit(at: left) == bus.key && fleet.hit(at: right) == nil)
    fleet.reserved = []
    draw()
    #expect(fleet.hit(at: left) == j.key && fleet.hit(at: right) == other.key)
  }

  @Test func aClippedShieldBecomesADotAndOffscreenNosesLeaveNoBadge() {
    let fleet = CityVehicles(rail: CityRail(routes: [], stops: [], labels: []), bus: CityBus(routes: []), styles: [:])
    var camera = CityCamera()
    camera.resize(CGSize(width: 300, height: 200))
    camera.fit()
    fleet.frame = CGRect(origin: .zero, size: camera.size)
    let cases: [(Double, Double, String?)] = [(1, 8, "j"), (1, -1, nil), (8, -16, nil)]
    for (scale, x, key) in cases {
      camera.zoom(scale / camera.scale)
      let fix = CitySnapshot.Vehicle(id: "j", destination: nil, mode: nil, line: "J",
                                     x: camera.centre.x + (x - 150) / scale, y: camera.centre.y, angle: 90, time: 100)
      fleet.update(camera: camera, selected: nil, vehicles: [fix], now: 100)
      _ = UIGraphicsImageRenderer(size: camera.size).image { _ in fleet.draw(fleet.bounds) }
      #expect(fleet.hit(at: CGPoint(x: 14, y: 100)) == key)
    }
  }

  @Test func selectedBusRemainsVisibleAndTappableAtOverviewUntilItExpires() throws {
    let fleet = CityVehicles(rail: CityRail(routes: [], stops: [], labels: []), bus: CityBus(routes: []), styles: [:])
    let bus = CitySnapshot.Vehicle(id: "bus", destination: nil, mode: "bus", line: "9", x: 750, y: 516, angle: 0, time: 100)
    var camera = CityCamera()
    camera.resize(CGSize(width: 300, height: 200))
    camera.fit()
    fleet.frame = CGRect(origin: .zero, size: camera.size)
    let point = camera.screen(bus.x, bus.y)
    let ctx = try #require(CGContext(data: nil, width: 300, height: 200, bitsPerComponent: 8, bytesPerRow: 1200,
                                    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    let pixels = try #require(ctx.data).assumingMemoryBound(to: UInt8.self)
    func draw(selected: String?, now: Double = 100) -> String? {
      fleet.update(camera: camera, selected: selected, vehicles: [bus], now: now)
      ctx.clear(fleet.bounds)
      UIGraphicsPushContext(ctx)
      fleet.draw(fleet.bounds)
      UIGraphicsPopContext()
      return fleet.hit(at: point)
    }
    func pixel(_ x: Int) -> UnsafePointer<UInt8> { UnsafePointer(pixels + (100 * 300 + x) * 4) }
    #expect(draw(selected: nil) == nil)
    fleet.reserved = [fleet.bounds]
    #expect(draw(selected: bus.key) == bus.key)
    #expect(pixel(150)[3] == 255)
    #expect(pixel(158)[2] > pixel(158)[0]) // The selected bus retains its service blue.
    #expect(draw(selected: bus.key, now: 290) == bus.key)
    #expect(pixel(150)[3] > 0 && pixel(150)[3] < 255)
    #expect(draw(selected: bus.key, now: 701) == nil)
    #expect(draw(selected: nil) == nil)
    camera.zoom(4 / camera.scale)
    fleet.reserved = []
    #expect(draw(selected: nil) == bus.key)
    #expect(pixel(157)[2] > pixel(157)[0])
  }

  @Test func aSelectionHidesAllOtherRailAndBusPathsUntilCleared() throws {
    let rail = CityRail(routes: [
      .init(line: "N", mode: "metro", color: "#00ff00", paths: [[[0, 8], [50, 8]]]),
      .init(line: "Blue", mode: "bart", color: "#0000ff", paths: [[[0, 16], [50, 16]]]),
    ], stops: [], labels: [])
    let bus = CityBus(routes: [
      .init(line: "9", name: "San Bruno", paths: [[[0, 24], [50, 24]]]),
      .init(line: "9R", name: "Rapid", paths: [[[0, 32], [50, 32]]]),
    ])
    let view = CityCanvas(rail: rail, bus: bus, styles: [:], state: CityMapState(), tileHost: nil)
    defer { view.cancelTiles() }
    var camera = CityCamera()
    camera.resize(CGSize(width: 500, height: 400))
    camera.zoom(10 / camera.scale)
    let vehicles = [
      CitySnapshot.Vehicle(id: "n", destination: nil, mode: nil, line: "N", x: 5, y: 8, angle: 90, time: 100),
      CitySnapshot.Vehicle(id: "bus", destination: nil, mode: "bus", line: "9", x: 5, y: 24, angle: 90, time: 100),
    ]
    let ctx = try #require(CGContext(data: nil, width: 500, height: 400, bitsPerComponent: 8, bytesPerRow: 2000,
                                    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    let pixels = try #require(ctx.data).assumingMemoryBound(to: UInt8.self)
    ctx.translateBy(x: 0, y: 400)
    ctx.scaleBy(x: 10, y: -10)
    func visible(_ id: String?, mode: String? = nil) -> [Int] {
      view.update(camera: camera, selected: nil, night: false, safe: .init(), vehicles: vehicles, selectedID: id,
                  now: 100, modeFilter: mode)
      ctx.clear(CGRect(x: 0, y: 0, width: 50, height: 40))
      view.drawRoutes(ctx, scale: camera.scale)
      return [8, 16, 24, 32].filter { pixels[($0 * 10 * 500 + 250) * 4 + 3] > 0 }
    }
    #expect(visible(nil, mode: "metro") == [8])
    #expect(visible(nil, mode: "bart") == [16])
    #expect(visible("n") == [8])
    #expect(visible("bus") == [24])
    #expect(visible(nil) == [8, 16, 24, 32])
  }

  @Test func streetcarAndCableCarTracksComeAndGoWithTheirVehicles() throws {
    let rail = CityRail(routes: [
      .init(line: "N", mode: "metro", color: "#00ff00", paths: [[[0, 40], [200, 40]]]),
      .init(line: "F", mode: "f", color: "#ffff00", paths: [[[0, 80], [200, 80]]]),
      .init(line: "PH", mode: "cable", color: "#0000ff", paths: [[[0, 120], [200, 120]]]),
    ], stops: [], labels: [])
    let view = CityCanvas(rail: rail, bus: CityBus(routes: []), styles: [:], state: CityMapState(), tileHost: nil)
    defer { view.cancelTiles() }
    let ctx = try #require(CGContext(data: nil, width: 200, height: 160, bitsPerComponent: 8, bytesPerRow: 800,
                                    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    let pixels = try #require(ctx.data).assumingMemoryBound(to: UInt8.self)
    ctx.translateBy(x: 0, y: 160)
    ctx.scaleBy(x: 1, y: -1)
    // The opening view and one press of the zoom button, in portrait and landscape.
    for size in [CGSize(width: 393, height: 776), CGSize(width: 852, height: 393)] {
      var camera = CityCamera()
      camera.resize(size)
      func tracks(selected: CityRail.Stop? = nil, mode: String? = nil, hidden: HiddenAgencies = []) -> [Int] {
        view.update(camera: camera, selected: selected, night: false, safe: .init(), vehicles: [], selectedID: nil,
                    now: 100, modeFilter: mode, hidden: hidden)
        ctx.clear(CGRect(x: 0, y: 0, width: 200, height: 160))
        view.drawRoutes(ctx, scale: 1)
        return [40, 80, 120].filter { pixels[($0 * 200 + 100) * 4 + 3] > 0 }
      }
      #expect(tracks() == [40])
      #expect(tracks(selected: .init(name: "Stop", x: 1, y: 2, lines: ["F"])) == [40, 80, 120])
      #expect(tracks(mode: "cable") == [120])
      #expect(tracks(hidden: [.metro, .bart, .caltrain]) == [40, 80, 120])
      camera.zoom(1.65)
      #expect(!camera.showBuses && tracks() == [40, 80, 120])
    }
  }

  /// The new home and today's map, at the same scale.
  @Test(arguments: [CGSize(width: 390, height: 844), CGSize(width: 834, height: 1194), CGSize(width: 1194, height: 834), CGSize(width: 1366, height: 1024)])
  func theNewHomeShowsTheVehiclesAndTracksOfTheMapAtEveryZoom(_ size: CGSize) throws {
    let modes = ["N": "metro", "Yellow": "bart", "Caltrain": "train", "F": "f", "PH": "cable"]
    let lines = modes.keys.sorted()
    let rail = CityRail(routes: lines.enumerated().map { i, line in
      .init(line: line, mode: modes[line] ?? "", color: "#00ff00", paths: [[[0, 40.0 + 40 * Double(i)], [200, 40.0 + 40 * Double(i)]]])
    }, stops: [], labels: [])
    let vehicles = (lines + ["24", "SM:292"]).enumerated().map { i, line in
      CitySnapshot.Vehicle(id: line, destination: nil, mode: modes[line] == nil ? "bus" : nil, line: line, x: 740 + Double(i), y: 540, angle: 0, time: 100)
    }
    let ctx = try #require(CGContext(data: nil, width: 200, height: 240, bitsPerComponent: 8, bytesPerRow: 800,
                                    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    let pixels = try #require(ctx.data).assumingMemoryBound(to: UInt8.self)
    ctx.translateBy(x: 0, y: 240)
    ctx.scaleBy(x: 1, y: -1)
    let layout = PhoneLayout(screen: size, safeTop: 59)
    var now = CityCamera(), home = CityCamera()
    now.resize(size)
    // Beside a page the new home's map is narrower.
    home.resize(CGSize(width: layout.map.area.width, height: size.height))
    home.cover(layout.map)
    func shown(_ camera: CityCamera, _ phone: PhoneMap?, _ mode: String?, _ hidden: HiddenAgencies) -> (kinds: [String], markers: [CGSize]) {
      let view = CityCanvas(rail: rail, bus: CityBus(routes: []), styles: [:], state: CityMapState(), tileHost: nil)
      defer { view.cancelTiles() }
      view.frame = CGRect(origin: .zero, size: camera.size)
      view.layoutIfNeeded()
      view.phone = phone
      view.update(camera: camera, selected: nil, night: false, safe: .init(), vehicles: vehicles, selectedID: nil, now: 100,
                  modeFilter: mode, onlyRegionalBuses: hidden.onlyRegionalBuses, hidden: hidden)
      ctx.clear(CGRect(x: 0, y: 0, width: 200, height: 240))
      view.drawRoutes(ctx, scale: 1)
      let tracks = lines.indices.filter { pixels[((40 + 40 * $0) * 200 + 100) * 4 + 3] > 0 }.map { "track " + lines[$0] }
      let fleet = view.subviews.compactMap { $0 as? CityVehicles }.first
      #expect(fleet?.isHidden == false)
      let kinds = vehicles.filter { fleet?.shows($0) == true }.map(\.key)
      // Where it's crowded some are small, and from scale 6 they are full drawings, with a box for each car.
      let markers = (fleet?.labelObstacles() ?? []).map { CGSize(width: ($0.width * 10).rounded() / 10, height: ($0.height * 10).rounded() / 10) }.sorted { ($0.width, $0.height) < ($1.width, $1.height) }
      #expect(camera.scale >= 6 ? markers.count >= kinds.count : markers.count == kinds.count)
      return (tracks + kinds, markers)
    }
    var seen = Set<[String]>()
    // On its side an iPad's map of today doesn't go out as far.
    let least = max(home.least, now.least)
    for scale in [least, 0.45, 0.47, 0.8, 1, 1.05, 1.5, 2.49, 2.5, 5.99, 6, 9] where scale >= least {
      now.focus([.init(x: 743, y: 540)], in: CGRect(origin: .zero, size: size), maxScale: scale)
      home.focus([.init(x: 743, y: 540)], in: CGRect(origin: .zero, size: home.size), maxScale: scale)
      #expect(now.scale == scale && home.scale == scale)
      for (mode, hidden) in [(nil, []), ("f", []), (nil, [.metro, .bart, .caltrain])] as [(String?, HiddenAgencies)] {
        let today = shown(now, nil, mode, hidden)
        let new = shown(home, PhoneMap(), mode, hidden)
        #expect(new.kinds == today.kinds, "scale \(scale)")
        #expect(new.markers.count == today.markers.count, "scale \(scale)")
        for (a, b) in zip(new.markers, today.markers) { #expect(abs(a.width - b.width) < 0.11 && abs(a.height - b.height) < 0.11, "scale \(scale)") }
        if mode == nil, hidden == [] { seen.insert(today.kinds) }
      }
    }
    // The trains alone, then the streetcars and cable cars, then the buses.
    #expect(seen.count == 3)
  }

  @Test func aGlideHasFewerFramesFurtherOut() {
    #expect(CityVehicles.glide(at: 6) == 40)
    #expect(CityVehicles.glide(at: 0.8) == 40)
    #expect(CityVehicles.glide(at: 0.4) == 80)
    #expect(CityVehicles.glide(at: 0.284) == 112)
    #expect(CityVehicles.glide(at: 0.1) == 160)
  }

  /// The home's station names fade in as it zooms, but never those of an open vehicle.
  @Test func anOpenVehiclesStopsShowOverTheWholeCity() {
    let size = CGSize(width: 390, height: 844)
    let view = CityCanvas(rail: CityRail(routes: [], stops: [], labels: []), bus: CityBus(routes: []), styles: [:], state: CityMapState(), tileHost: nil)
    defer { view.cancelTiles() }
    var camera = CityCamera()
    camera.resize(size)
    camera.cover(PhoneLayout(screen: size, safeTop: 59).map)
    let train = CitySnapshot.Vehicle(id: "1", destination: nil, mode: nil, line: "N", x: 750, y: 516, angle: 0, time: 100)
    func opacity(_ selected: String?) -> Double {
      view.phone = PhoneMap()
      view.update(camera: camera, selected: nil, night: false, safe: .init(), vehicles: [train], selectedID: selected, now: 100)
      return view.stationOpacity
    }
    #expect(opacity(nil) == 0 && opacity("1") == 1)
    camera.zoom(2)
    #expect(opacity(nil) == 1 && opacity("1") == 1)
  }

  @Test func highlightedLineIncludesAllBranchesAndStaysVisibleBelowBusZoom() throws {
    let rail = CityRail(routes: [
      .init(line: "N", mode: "metro", color: "#00ff00",
            paths: [[[1, 2], [8, 2]], [[8, 3], [1, 3]], [[4, 2], [4, 9]]]),
      .init(line: "J", mode: "metro", color: "#00ff00", paths: [[[1, 2], [40, 50]]]),
    ], stops: [], labels: [])
    let bus = CityBus(routes: [
      .init(line: "9", name: "San Bruno", paths: [[[1, 2], [16, 12]], [[16, 12], [2, 3]]]),
      .init(line: "9R", name: "Rapid", paths: [[[1, 2], [30, 20]]]),
    ])
    let view = CityCanvas(rail: rail, bus: bus, styles: [:], state: CityMapState(), tileHost: nil)
    let vehicles = [
      CitySnapshot.Vehicle(id: "n", destination: nil, mode: nil, line: "N", x: 1, y: 2, angle: 0, time: 100),
      CitySnapshot.Vehicle(id: "bus", destination: nil, mode: "bus", line: "9", x: 1, y: 2, angle: 0, time: 100),
    ]
    var camera = CityCamera()
    camera.resize(CGSize(width: 440, height: 858))
    camera.fit()
    func select(_ id: String?, now: Double = 150) {
      view.update(camera: camera, selected: nil, night: false, safe: .init(), vehicles: vehicles, selectedID: id, now: now)
    }
    select("n")
    #expect(view.highlight?.path.boundingBox == CGRect(x: 1, y: 2, width: 7, height: 7))
    select("bus")
    #expect(!camera.showBuses && view.highlight?.line == "9")
    let path = try #require(view.highlight?.path)
    #expect(path.boundingBox == CGRect(x: 1, y: 2, width: 15, height: 10))
    camera.zoom(10)
    select("bus")
    #expect(view.highlight?.path === path)
    select(nil)
    #expect(view.highlight == nil)
    select("n")
    select("missing")
    #expect(view.highlight == nil)
    select("bus", now: 700)
    #expect(view.highlight == nil)
    view.cancelTiles()
  }
}
