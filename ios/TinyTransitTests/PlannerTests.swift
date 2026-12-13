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

  @Test func departuresGroupByDirectionWithThreeTimes() throws {
    let f = try Repo.fixture("recorded")
    let now = f.snapshot.generatedAt
    let groups = departures(snapshot: f.snapshot, staticData: f.staticData, placeId: "embarcadero", now: now)
    #expect(!groups.isEmpty)
    for g in groups {
      #expect(g.title.hasPrefix("Toward ") || ["Inbound", "Outbound", "Other departures"].contains(g.title))
      for r in g.rows {
        #expect(r.times.count <= 3 && !r.times.isEmpty)
        #expect(r.times == r.times.sorted { $0.at < $1.at })
      }
    }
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
  @Test func theCardFitsItsContentUpToNearlyFull() {
    // The card opened at half with its Follow button below the fold.
    let short = SheetKind.card.snaps(screen: 866, topLimit: 120, header: 24, natural: 600)
    #expect(short.height(.full) == 600 && short.height(.half) == 600)
    let tall = SheetKind.card.snaps(screen: 866, topLimit: 120, header: 24, natural: 1200)
    #expect(tall.height(.full) == 866 - 120 - 10)
    #expect(SheetKind.card.fixed && SheetKind.follow.fixed && !SheetKind.trip.fixed)
  }

  @Test func thePeekShowsTheHeaderAndTheFirstRow() {
    let s = SheetKind.trip.snaps(screen: 866, topLimit: 120, header: 200, natural: 1400)
    #expect(s.peek == 282 && s.half == 433 && s.full == 736)
  }
}
