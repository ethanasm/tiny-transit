import Foundation
import Testing
@testable import TinyTransit

@Suite("Planner")
struct PlannerTests {
  @Test func searchMatchesWordPrefixesStationsFirst() throws {
    let places = try Repo.recordedStatic.places
    let sixteen = searchPlaces("16", places).map(\.name)
    #expect(sixteen.first == "16th St Mission")
    #expect(sixteen.contains("Church & 16th"))
    #expect(searchPlaces("van", places).map(\.name) == ["Van Ness"])
    #expect(searchPlaces("  ", places).isEmpty)
  }

  @Test func departuresShowAllDirectionsSoonestFirstWithThreeTimes() throws {
    let f = try Repo.fixture("recorded")
    let now = f.snapshot.generatedAt
    let rows = departures(snapshot: f.snapshot, staticData: f.staticData, placeId: "embarcadero", now: now)
    #expect(!rows.isEmpty)
    #expect(rows == rows.sorted { $0.times[0].at < $1.times[0].at })
    for row in rows {
      #expect(row.times.count <= 3 && !row.times.isEmpty)
      #expect(row.times == row.times.sorted { $0.at < $1.at })
    }
  }

  @Test func destinationAndBoardingStopDescribeOnlyTheRunsInThisRow() throws {
    let f = try Repo.fixture("recorded")
    var snapshot = f.snapshot
    let now = snapshot.generatedAt
    func bus(_ minutes: Double, stop: String = "muni:15658", sign: String = "  Ferry   Plaza ", dir: Direction = .inbound) -> TripPrediction {
      let at = now + 60 * minutes
      return TripPrediction(tripId: "\(minutes)", agency: .muni, line: "9", headsign: sign, direction: dir,
                            vehicleId: minutes == 3 ? "muni:9" : nil, vehicleOnTrip: minutes == 3,
                            stops: [TripStop(stopId: stop, placeId: "embarcadero", arrive: at, depart: at)])
    }
    snapshot.trips = [bus(32), bus(4, stop: "muni:15669"), bus(3), bus(16), bus(5, dir: .outbound), bus(6, sign: "")]
    let rows = departures(snapshot: snapshot, staticData: f.staticData, placeId: "embarcadero", now: now)
    try #require(rows.count == 4)
    #expect(Set(rows.map(\.id)).count == rows.count)
    #expect(rows[0].badge == "9" && rows[0].title == "Ferry Plaza")
    #expect(rows[0].sub == "San Bruno · Market & Beale")
    #expect(rows[0].vehicleId == "muni:9" && rows[0].next == "then 16, 32")
    #expect(departureLabel(rows[0], now: now) == "Muni 9, Ferry Plaza, San Bruno · Market & Beale: in 3 minutes, live, then 16, 32 minutes.")
    #expect(rows[1].sub == "San Bruno · Market & Drumm")
    #expect(rows[2].vehicleId == nil && rows[2].next == "scheduled")
    #expect(rows[3].title == "San Bruno" && rows[3].sub == "Market & Beale")
  }

  @Test func throughTripListsEveryBoardingStopOnceAtMontgomery() throws {
    let f = try Repo.fixture("recorded")
    var snapshot = f.snapshot
    let trip = try #require(snapshot.trips.first { $0.tripId == "12105339" })
    snapshot.trips = [trip]
    func board(_ now: Double) -> [DepartureRow] {
      departures(snapshot: snapshot, staticData: f.staticData, placeId: "montgomery", now: now)
    }
    let rows = board(snapshot.generatedAt)
    #expect(rows.map(\.sub) == ["Fulton · Market & Sansome", "Fulton · Market & Montgomery"])
    #expect(rows.flatMap(\.times).map(\.at) == trip.stops.prefix(2).map(\.depart))
    #expect(rows.allSatisfy { $0.vehicleId == trip.vehicleId })
    #expect(board(trip.stops[0].depart + 1).map(\.sub) == ["Fulton · Market & Montgomery"])

    var repeated = trip.stops[0]
    repeated.depart += 30
    snapshot.trips[0].stops.insert(repeated, at: 1)
    #expect(board(snapshot.generatedAt) == rows)
  }

  @Test func directionsAreNamedAsAllSFNamesThem() throws {
    let f = try Repo.fixture("recorded")
    let rows = departures(snapshot: f.snapshot, staticData: f.staticData, placeId: "embarcadero", now: f.snapshot.generatedAt)
    var bart = try #require(rows.first { $0.agency == .bart })
    var t = try #require(rows.first { $0.agency == .muni })
    t.line = "T"
    func names(_ id: String, _ rows: [DepartureRow]) -> [String] { departureDirections(placeId: id, rows: rows).map(\.name) }
    #expect(departureDirections(placeId: "embarcadero", rows: rows).map(\.direction) == [.inbound, .outbound])
    #expect(names("embarcadero", rows) == ["Inbound", "Outbound"])
    #expect(names("16th-st-mission", [bart]) == ["East Bay", "Daly City"])
    #expect(names("powell", [bart, t]) == ["Inbound", "Outbound"])
    #expect(names("church", rows) == ["Downtown", "Outbound"])
    #expect(names("castro", rows) == ["Downtown", "West Portal"])
    #expect(names("union-square", [t]) == ["Chinatown", "Sunnydale"])
    // One directed row is enough for both; with none there is nothing to choose.
    bart.direction = nil
    #expect(names("powell", [bart, t]).count == 2)
    #expect(names("powell", [bart]).isEmpty && names("powell", []).isEmpty)
  }

  @Test func directionArrowsFollowTheTrackOnTheMap() throws {
    let f = try Repo.fixture("recorded")
    let geo = MapGeometry(manifest: try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json"), staticData: f.staticData)
    func arrows(_ id: String) throws -> [Double] {
      let place = try #require(f.staticData.places.first { $0.id == id })
      let rows = departures(snapshot: f.snapshot, staticData: f.staticData, placeId: id, now: f.snapshot.generatedAt)
      return departureDirections(at: place, rows: rows, geometry: geo).compactMap(\.angle)
    }
    // Market Street runs up the image, with the Embarcadero at its foot.
    let powell = try arrows("powell")
    try #require(powell.count == 2)
    #expect(abs(powell[0] - 180) < 5)
    #expect(min(powell[1], 360 - powell[1]) < 5)
    // The T crosses it, bound for Chinatown to the right.
    let square = try arrows("union-square")
    try #require(square.count == 2)
    #expect(abs(square[0] - 117) < 5 && abs(square[1] - 297) < 5)
  }

  @Test func placeInViewHoldsTheCurrentPlaceWithinSlack() throws {
    let places = try Repo.recordedStatic.places
    let powell = try #require(places.first { $0.id == "powell" })
    let market4th = try #require(places.first { $0.id == "market-4th" })
    // Halfway between them, Powell is kept; right at the 4th St stop, it moves.
    let mid = LatLon(lat: (powell.lat + market4th.lat) / 2, lon: (powell.lon + market4th.lon) / 2)
    #expect(placeInView(places, at: mid, current: powell)?.id == "powell")
    #expect(placeInView(places, at: market4th, current: powell)?.id == "market-4th")
  }

  @Test func theSheetFollowsOnlyPlacesOnTheArt() throws {
    let m = try Repo.placeholderManifest
    let powell = try #require(try Repo.recordedStatic.places.first { $0.id == "powell" })
    func at(_ id: String, _ x: Double, _ y: Double) -> Place {
      var p = powell
      let ll = unproject(m, Pt(x: x, y: y))
      (p.id, p.lat, p.lon) = (id, ll.lat, ll.lon)
      return p
    }
    // The bay end today: the map's middle is nearer the stop past the edge than the station on it.
    let station = at("station", m.width / 2, m.height - 300)
    let stop = at("stop", m.width / 2, m.height + 100)
    let middle = unproject(m, Pt(x: m.width / 2, y: m.height - 60))
    #expect(placesOnArt([station, stop, at("left", -50, m.height / 2)], m, nil).map(\.id) == ["station"])
    #expect(placeInView([station, stop], at: middle, current: nil)?.id == "stop")
    #expect(placeInView(placesOnArt([station, stop], m, nil), at: middle, current: nil)?.id == "station")
  }

  @Test func sliderStepsStationToStation() {
    let stations = [CorridorStation(id: "a", name: "A", s: 100), CorridorStation(id: "b", name: "B", s: 300)]
    let range = CorridorRange(lo: 0, hi: 400)
    #expect(stepStation(stations, range, 0, 1) == 100)
    #expect(stepStation(stations, range, 101, 1) == 300)
    #expect(stepStation(stations, range, 300, 1) == 400)
    #expect(stepStation(stations, range, 300, -1) == 100)
    #expect(stepStation(stations, range, 50, -1) == 0)
    #expect(sliderValueText(stations, 260) == "Near B")
    #expect(fractionOf(range, 100) == 0.25 && sAtFraction(range, 0.75) == 300)
  }
}

@Suite("Sheet snaps")
struct SheetSnapTests {
  private let snaps = SheetSnaps(peek: 150, half: 420, full: 720)

  // Same cases as web/src/ui/sheet.test.ts.
  @Test func goesToTheNearestSnapAfterASlowDrag() {
    #expect(settle(200, velocity: 0, snaps) == .peek)
    #expect(settle(500, velocity: 0.1, snaps) == .half)
    #expect(settle(640, velocity: -0.2, snaps) == .full)
  }

  @Test func goesOneSnapFurtherInTheDirectionOfAFlick() {
    #expect(settle(440, velocity: 1.2, snaps) == .full)
    #expect(settle(400, velocity: -1.2, snaps) == .peek)
    #expect(settle(700, velocity: -0.9, snaps) == .half)
  }

  @Test func theHandleSkipsHeightsThatAreTheSame() {
    #expect(Snap.peek.next(in: snaps) == .half && Snap.half.next(in: snaps) == .full && Snap.full.next(in: snaps) == .full)
    #expect(Snap.full.previous(in: snaps) == .half && Snap.peek.previous(in: snaps) == .peek)
    let short = SheetSnaps(peek: 150, half: 320, full: 320)
    #expect(Snap.half.previous(in: short) == .peek && Snap.full.previous(in: short) == .peek)
    #expect(Snap.half.next(in: short) == .full)
  }
}

@Suite("Sheet heights")
struct SheetMetricsTests {
  /// An iPhone 18 Pro: 874 tall, 62 at the top and 34 at the bottom.
  private func snaps(_ kind: SheetKind, header: Double, body: Double, footer: Double = 0) -> SheetSnaps {
    SheetMetrics(kind: kind, header: header, body: body, footer: footer, safeBottom: 34).snaps(window: 874, topLimit: 62)
  }

  @Test func eachKindOpensAtItsOwnHeight() {
    for kind in [SheetKind.home, .station, .vehicle, .results] {
      #expect(abs(snaps(kind, header: 108, body: 2000).half - 874 * 0.54) < 0.001)
    }
    #expect(abs(snaps(.options, header: 60, body: 2000).half - 874 * 0.66) < 0.001)
  }

  @Test func theTallestStopsUnderTheTopOfTheScreen() {
    #expect(snaps(.home, header: 108, body: 2000).full == 874 - 62 - 60)
  }

  @Test func theTallestLeavesRoomForTheNotesAndTheCredit() {
    let sheet = SheetMetrics(kind: .home, header: 108, body: 2000, safeBottom: 34)
    // Nothing, the pill, the Lock Screen button, and both with the space between them.
    for notes in [0.0, 34, 44, 86] {
      let room = 874 - 62 - sheet.snaps(window: 874, topLimit: 62, notes: notes).full
      #expect(room >= SheetMetrics.topGap && room - StripChrome.credit >= notes)
      #expect(StripChrome(kind: .home, open: room - 14).credit)
    }
  }

  @Test func theLowestShowsTheHeaderAndTheMainAction() {
    // The handle's 22, the header and 12, then what is over the home indicator.
    #expect(snaps(.home, header: 108, body: 2000).peek == 22 + 108 + 12 + 34)
    #expect(snaps(.vehicle, header: 48, body: 900, footer: 54).peek == 22 + 48 + 12 + 10 + 54 + 34)
  }

  @Test func aTripLeavesTheTrainInView() {
    let trip = snaps(.trip, header: 165, body: 420, footer: 64)
    #expect(abs(trip.half - 874 * 0.58) < 0.001 && trip.full > trip.half)
  }

  @Test func aRideIsAsTallAsItsContents() {
    let trip = snaps(.follow, header: 150, body: 160, footer: 54)
    #expect(trip.full == 22 + 150 + 12 + 2 + 160 + 4 + 10 + 54 + 34)
    #expect(trip.half == trip.full && trip.peek < trip.half)
  }

  @Test func shortContentSizesToContent() {
    let short = snaps(.station, header: 100, body: 80)
    #expect(short.full == 22 + 100 + 12 + 2 + 80 + 34 && short.half == short.full && short.peek < short.full)
  }

  @Test func aHeaderThatScrollsStillShowsAtTheLowest() {
    #expect(snaps(.home, header: 0, body: 2000).peek == 22 + SheetMetrics.glimpse + 34)
  }

  @Test func aVeryShortWindowKeepsItsHeightsInOrder() {
    let s = SheetMetrics(kind: .vehicle, header: 90, body: 600, footer: 54).snaps(window: 480, topLimit: 54)
    #expect(s.peek <= s.half && s.half <= s.full && s.full <= 480 - 54)
  }
}

@Suite("Map strip")
struct StripChromeTests {
  @Test func noSliderBesideACard() {
    for open in [200.0, 239, 480] { #expect(!StripChrome(kind: .vehicle, open: open).edgeControl) }
  }

  @Test func theSliderOrRailNeedsRoomToDrag() {
    for kind in [SheetKind.home, .results, .follow] {
      #expect(StripChrome(kind: kind, open: 250).edgeControl && !StripChrome(kind: kind, open: 249).edgeControl)
    }
  }

  @Test func theCreditStaysWhileThereIsAnyMap() {
    for kind in [SheetKind.home, .vehicle, .follow, .results] { #expect(StripChrome(kind: kind, open: 60).credit) }
    #expect(!StripChrome(kind: .home, open: 40).credit)
  }

  @Test func theButtonsOverTheMapStayClearOfTheSheetAndTheCredit() {
    func fit(_ room: Double, zoom: Bool = true) -> ControlsFit { ControlsFit(room: room, locate: true, zoom: zoom) }
    for zoom in [false, true] {
      for room in stride(from: SheetMetrics.topGap, through: 500, by: 5) {
        let fit = fit(room, zoom: zoom)
        #expect(fit.height <= room)
        #expect(fit.shortCredit(room: room) || fit.height + StripChrome.credit <= room)
      }
    }
    // Beside the tallest sheet there is only the map menu; at a list's opening height there is all of it.
    let tall = fit(SheetMetrics.topGap)
    #expect(!tall.locate && !tall.zoom && tall.height == ControlsFit.button && tall.shortCredit(room: SheetMetrics.topGap))
    #expect(fit(340).whole && !fit(340).shortCredit(room: 340))
    #expect(fit(235).zoom && !fit(235).whole)
    #expect(!fit(340, zoom: false).zoom && fit(340, zoom: false).height == 105)
  }
}
