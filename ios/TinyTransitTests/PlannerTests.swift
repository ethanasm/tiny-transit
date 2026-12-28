import Foundation
import Testing
@testable import TinyTransit

/// A dictionary standing in for UserDefaults.
private final class MemoryStore: KeyValueStore {
  var values: [String: Any] = [:]
  func string(forKey key: String) -> String? { values[key] as? String }
  func set(_ value: Any?, forKey key: String) { values[key] = value }
}

@Suite("Planner")
struct PlannerTests {
  @Test func recentsKeepFiveNewestFirstWithoutRepeats() {
    let store = MemoryStore()
    var r = Recents.save(store, recents: [], used: ["castro", "powell"])
    #expect(r == ["castro", "powell"])
    r = Recents.save(store, recents: r, used: ["church", "powell"])
    #expect(r == ["church", "powell", "castro"])
    r = Recents.save(store, recents: r, used: ["a", "b", "c"])
    #expect(r == ["a", "b", "c", "church", "powell"])
    let known: Set = ["a", "c", "church", "powell", "castro"]
    #expect(Recents.load(store, known: known) == ["a", "c", "church", "powell"])
  }

  @Test func recentsSurviveJunk() {
    let store = MemoryStore()
    store.values[Recents.key] = "not json"
    #expect(Recents.load(store, known: ["powell"]).isEmpty)
    store.values[Recents.key] = "[1, \"powell\", null]"
    #expect(Recents.load(store, known: ["powell"]) == ["powell"])
    #expect(Recents.load(nil, known: ["powell"]).isEmpty)
  }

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

  @Test func snapsFitShortContent() {
    // Content shorter than half: half and full are its natural height.
    let s = SheetSnaps(peek: 200, screen: 874, topLimit: 120, natural: 320)
    #expect(s.peek == 200 && s.half == 320 && s.full == 320)
    let tall = SheetSnaps(peek: 200, screen: 874, topLimit: 120, natural: 2000)
    #expect(tall.half == 437 && tall.full == 874 - 120 - 10)
  }
}

@Suite("Sheet heights")
struct SheetKindTests {
  // `screen` is the height the sheet stands in: the window less the 8 points under it.

  @Test func theCardKeepsTheMapOpenOnTheFoldedDuo() {
    // 678 tall, the top bar ends at 54. Uncapped, this card left no map at all.
    let s = SheetKind.card.snaps(screen: 670, topLimit: 54, header: 96, footer: 80, natural: 700)
    #expect(SheetKind.mapKeep(screen: 670) == 200)
    #expect(s.height(.full) == 670 - 54 - 200)
    #expect(s.peek == s.full && s.half == s.full)
  }

  @Test func theCardKeepsAQuarterOfAPhoneForTheMap() {
    // iPhone 18 Pro: 874 tall, the top bar ends at 120 under the Dynamic Island.
    let s = SheetKind.card.snaps(screen: 866, topLimit: 120, header: 96, footer: 80, natural: 760)
    #expect(SheetKind.mapKeep(screen: 866) == 216.5)
    #expect(s.height(.full) == 866 - 120 - 216.5)
  }

  @Test func theFollowingViewKeepsAQuarterOfATallPhoneForTheMap() {
    // A 956-point phone, the top bar ending at 124.
    let s = SheetKind.follow.snaps(screen: 948, topLimit: 124, header: 120, footer: 72, natural: 900)
    #expect(SheetKind.mapKeep(screen: 948) == 237)
    #expect(s.height(.full) == 948 - 124 - 237)
  }

  @Test func shortContentSizesToContent() {
    // The card opened at half with its Follow button below the fold (#49): it is one height, its content's.
    for screen in [670.0, 866, 948] {
      let s = SheetKind.card.snaps(screen: screen, topLimit: 60, header: 96, footer: 80, natural: 330)
      #expect(s.peek == 330 && s.half == 330 && s.full == 330)
    }
    #expect(SheetKind.card.fixed && SheetKind.follow.fixed && !SheetKind.trip.fixed)
  }

  @Test func theHeaderAndTheMainActionAlwaysFit() {
    // So short that keeping the map would squeeze them: the map gives way, with a glimpse of the body.
    let s = SheetKind.card.snaps(screen: 420, topLimit: 54, header: 96, footer: 80, natural: 700)
    #expect(s.height(.full) == 96 + 80 + 96)
  }

  @Test func aCardBesideTheMapTakesTheHeightThereIs() {
    let s = SheetKind.side.snaps(screen: 360, topLimit: 60, header: 78, footer: 80, natural: 700)
    #expect(s.height(.full) == 300 && s.peek == s.full)
    #expect(SheetKind.side.snaps(screen: 860, topLimit: 60, header: 78, footer: 80, natural: 500).full == 500)
    #expect(SheetKind.side.fixed)
  }

  @Test func thePeekShowsTheHeaderAndTheFirstRow() {
    let s = SheetKind.trip.snaps(screen: 866, topLimit: 120, header: 200, natural: 1400)
    #expect(s.peek == 282 && s.half == 433 && s.full == 736)
    #expect(SheetKind.ask.snaps(screen: 866, topLimit: 120, header: 200, natural: 1400).peek == s.peek)
  }
}

@Suite("Sheet metrics")
struct SheetMetricsTests {
  @Test func theNaturalHeightAddsTheSheetsSpacing() {
    // A card: an 18-point plain band, the title row and 12, the body with 2 over and 4 under,
    // then Follow with 10 over and 22 under.
    let card = SheetMetrics(kind: .card, header: 60, body: 600, footer: 48)
    #expect(card.top == 90 && card.bottom == 80)
    #expect(card.natural == 90 + 2 + 600 + 4 + 80)
    // Results: the 24-point grabber, the header and 12, the body with 2 over and 22 under.
    let trip = SheetMetrics(kind: .trip, header: 150, body: 900)
    #expect(trip.top == 186 && trip.bottom == 0 && trip.natural == 186 + 2 + 900 + 22)
    // A card for a vehicle that has gone has no Follow.
    #expect(SheetMetrics(kind: .card, header: 60, body: 200).natural == 90 + 2 + 200 + 22)
  }

  /// Where the sheet's pinned footer lies in a window `window` tall, from its top.
  private func footer(_ m: SheetMetrics, window: Double, topLimit: Double) -> (sheetTop: Double, top: Double, bottom: Double) {
    let h = m.snaps(window: window, topLimit: topLimit).full
    let bottom = window - SheetMetrics.inset
    return (bottom - h, bottom - m.bottom, bottom)
  }

  @Test func followStaysOnTheFoldedDuoWithTheMapOpen() {
    // A tall card on the folded Duo, as measured there: the title row 70 tall, Follow 48.
    let m = SheetMetrics(kind: .card, header: 70, body: 520, footer: 48)
    let f = footer(m, window: 678, topLimit: 54)
    #expect(f.sheetTop == 54 + 200)
    #expect(f.top >= f.sheetTop + m.top && f.bottom <= 678)
  }

  @Test func followStaysOnAVeryShortWindow() {
    let m = SheetMetrics(kind: .card, header: 70, body: 520, footer: 48)
    let f = footer(m, window: 480, topLimit: 54)
    // The map gives way: the title, a glimpse of the body and Follow all fit.
    #expect(f.top - f.sheetTop == m.top + SheetKind.bodyGlimpse)
    #expect(f.sheetTop >= 0 && f.bottom <= 480)
  }
}

@Suite("Map strip")
struct StripChromeTests {
  @Test func noSliderBesideACard() {
    // The folded Duo's capped strip, a 956-point phone's, and a short card's roomy one.
    for open in [200.0, 239, 480] { #expect(!StripChrome(kind: .card, open: open).edgeControl) }
  }

  @Test func theSliderOrRailNeedsRoomToDrag() {
    // Results at half on the folded Duo leave 281 points; the following view there 290.
    #expect(StripChrome(kind: .trip, open: 281).edgeControl)
    #expect(StripChrome(kind: .follow, open: 290).edgeControl)
    // A following view at its cap on the folded Duo leaves 200: too short a track.
    #expect(!StripChrome(kind: .follow, open: 200).edgeControl)
    #expect(StripChrome(kind: .ask, open: 220).edgeControl && !StripChrome(kind: .ask, open: 219).edgeControl)
  }

  @Test func theCreditsStayOffTheVehicle() {
    // Over a card's strip they covered the train's tail.
    for open in [200.0, 239, 480] { #expect(!StripChrome(kind: .card, open: open).credits) }
    #expect(!StripChrome(kind: .follow, open: 200).credits)
    #expect(StripChrome(kind: .follow, open: 290).credits)
    // Over the departures and the results they need little room, as before.
    #expect(StripChrome(kind: .trip, open: 120).credits && !StripChrome(kind: .trip, open: 120).edgeControl)
    #expect(!StripChrome(kind: .ask, open: 80).credits)
  }
}
