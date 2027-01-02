import CoreGraphics
import Foundation
import Testing
@testable import TinyTransit

/// A trip under way on the phone's new home: three minutes' walk, a K, and an N after it.
struct PhoneTripTests {
  private let start = 1_798_648_260.0
  private typealias Leg = CityPlanner.Leg
  private typealias Trip = CityPlanner.Trip

  private func walk(_ from: String, _ to: String, _ minutes: Int, at: Double) -> Leg {
    Leg(kind: "walk", from: from, to: to, line: "", mode: "", destination: "", vehicleId: "", path: [], minutes: minutes, stops: 0, wait: 0, metres: Double(minutes) * 78,
        startAt: at, endAt: at + Double(minutes * 60))
  }

  private func ride(_ line: String, _ from: String, _ to: String, id: String, at: Double?, minutes: Int, later: [(String, Double)] = []) -> Leg {
    let end = at.map { $0 + Double(minutes * 60) }
    return Leg(kind: "ride", from: from, to: to, line: line, mode: "metro", destination: line == "K" ? "Embarcadero Station" : "Ocean Beach", vehicleId: id, path: [],
               minutes: minutes, stops: 2, wait: 0, metres: 0, startAt: at, endAt: end,
               calls: at.flatMap { at in end.map { [.init(name: "Halfway", at: (at + $0) / 2), .init(name: to, at: $0)] } },
               later: later.map { .init(vehicleId: $0.0, startAt: $0.1, endAt: $0.1 + Double(minutes * 60)) })
  }

  private var trip: Trip {
    Trip(legs: [walk("My location", "Church", 3, at: start), ride("K", "Church", "Powell", id: "k1", at: start + 300, minutes: 8, later: [("k2", start + 900)]),
                ride("N", "Powell", "Embarcadero", id: "n1", at: start + 900, minutes: 5)], minutes: 20, walking: 3, live: true)
  }

  private func says(_ trip: Trip, _ progress: TripProgress, off: Bool = false, now: Double? = nil) -> PhoneTrip {
    PhoneTrip(trip, progress, off: off, to: "Ferry Building", now: now ?? start)
  }

  // MARK: - Words

  @Test func saysEachPart() {
    let depart = says(trip, TripProgress())
    #expect(depart.title == "Board at Church" && depart.press == "I’m on board" && depart.does == .board && depart.stage == .depart)
    #expect(depart.small.hasPrefix("Depart") && depart.small.hasSuffix("3 min walk") && depart.ride?.line == "K")
    let aboard = says(trip, TripProgress(step: 1, aboard: true, sure: true))
    #expect(aboard.title == "Get off at Powell" && aboard.small == "Then transfer to Ocean Beach" && aboard.does == .exit && aboard.press == "At my stop")
    let transfer = says(trip, TripProgress(step: 2, aboard: false, sure: false))
    #expect(transfer.stage == .transfer && transfer.title == "Transfer at Powell" && transfer.small.hasPrefix("Board at") && transfer.ride?.line == "N")
  }

  @Test func countsTheLastStops() {
    let on = TripProgress(step: 2, aboard: true, sure: true)
    #expect(says(trip, on, now: start + 901).small == "2 stops to go")
    let last = says(trip, on, now: start + 1100)
    #expect(last.stage == .last && last.title == "Next · Embarcadero" && last.press == "Getting off")
    let off = says(trip, on, off: true, now: start + 1200)
    #expect(off.does == .finish && off.title == "Get off at Embarcadero" && off.arrive.isEmpty)
  }

  @Test func neverMakesUpATime() {
    let unseen = Trip(legs: [ride("N", "Powell", "Embarcadero", id: "", at: nil, minutes: 5)], minutes: 5, walking: 0, live: false)
    let it = says(unseen, TripProgress())
    #expect(it.small == "No departure confirmed yet" && it.arrive == "Arrival time not known yet")
  }

  // MARK: - Beside the rest of the home

  @MainActor private func underWay(_ defaults: UserDefaults) -> CityJourney {
    let journey = CityJourney(defaults: defaults)
    journey.asks = true
    journey.take(trip, on: .init(from: place("My location"), to: place("Ferry Building")))
    journey.phase = .active
    return journey
  }
  private func place(_ name: String) -> CityPlanner.Place { .init(name: name, detail: "", x: 700, y: 500) }

  /// A stop that closes, the widget and the search's "Departures" all close what is open.
  @Test @MainActor func aTripThatGoesOnBehindTheMapOutlastsWhatIsClosed() throws {
    let defaults = try #require(UserDefaults(suiteName: "trip \(UUID().uuidString)"))
    let journey = underWay(defaults), id = journey.id
    journey.aside = true
    journey.close()
    #expect(journey.phase == .active && journey.id == id && journey.aside)
    #expect(KeptTrip.read(defaults, now: start) != nil)
    // The app was closed since, and the trip is back before anything else opens.
    let again = CityJourney(defaults: defaults)
    again.asks = true
    again.restore(now: start)
    #expect(again.phase == .active && again.id == id)
    again.close()
    #expect(again.phase == .browse && KeptTrip.read(defaults, now: start) == nil)
  }

  @Test @MainActor func everyOtherTripIsAskedAbout() throws {
    let journey = underWay(try #require(UserDefaults(suiteName: "trip \(UUID().uuidString)"))), id = journey.id
    let castro = place("Castro"), home = place("Home")
    let commute = Commute(id: "1", name: "Home", from: .here, to: .init(name: "Home", detail: "", lat: 37.7, lon: -122.4))
    journey.ask(.init(from: home, to: castro))
    #expect(journey.replacing?.pair.to == castro && journey.replacements == 1 && journey.id == id)
    // The first was never answered, as on the other map.
    journey.replace(by: try #require(journey.selected), .init(from: castro, to: home), for: commute)
    #expect(journey.replacing?.pair.to == home && journey.replacing?.commute == commute && journey.replacements == 2 && journey.id == id)
  }

  /// From a saved commute, whose trips have buses.
  @Test func followsABus() async throws {
    struct Recording: Decodable {
      struct Frame: Decodable { let changed: [CitySnapshot.Vehicle] }
      let recordedAt: Double
      let frames: [Frame]
    }
    struct Recorded: Decodable { let trip: CityPlanner.Trip }
    let planner = CityPlanner()
    try await planner.setBuses(Repo.decode(CityBus.self, "web/public/sf/bus.json"))
    let recording = try Repo.decode(Recording.self, "web/public/demo/sf.json"), vehicles = try #require(recording.frames.first).changed
    var trip = try Repo.decode(Recorded.self, "web/e2e/active-trip.json").trip
    let end = try #require(trip.legs[1].endAt)
    trip.legs[1].endAt = end + 600
    let now = try await planner.follow(trip, step: 1, aboard: true, vehicles: vehicles, now: recording.recordedAt, here: nil)
    #expect(now.legs[1].vehicleId == trip.legs[1].vehicleId && now.legs[1].endAt == end)
  }

  // MARK: - What the rider decides

  @Test func nobodyIsPutOffATrainOrOnTheNextOne() {
    var asked = TripProgress(step: 1, aboard: true, sure: true), old = asked
    _ = asked.advance(trip, now: start + 1000, here: nil, asks: true)
    _ = old.advance(trip, now: start + 1000, here: nil)
    #expect(asked.step == 1 && asked.aboard)
    #expect(old.step == 2)
  }

  @Test func boardsFromTheWalk() {
    var progress = TripProgress()
    let after = progress.board(in: trip, now: start + 320)
    #expect(progress.step == 1 && progress.aboard && progress.sure && after == trip)
  }

  @Test func offersTheNextOneOnlyOnceTheirsWasDue() throws {
    let progress = TripProgress(step: 1, aboard: false, sure: false)
    #expect(!progress.canMiss(in: trip, now: start + 200))
    #expect(progress.canMiss(in: trip, now: start + 310))
    let (next, step) = try #require(progress.afterMissing(trip, now: start + 310))
    #expect(step == 1 && next.legs[1].vehicleId == "k2")
    #expect(!TripProgress(step: 1, aboard: true, sure: true).canMiss(in: trip, now: start + 310))
  }

  /// The K is eleven minutes late, and the planner has gone over to another N.
  @Test func keepsTheAgreedConnectionAndTellsOfTheOther() async throws {
    var latest = trip
    latest.legs[1] = ride("K", "Church", "Powell", id: "k1", at: start + 300, minutes: 19)
    latest.legs[2] = ride("N", "Powell", "Embarcadero", id: "n2", at: start + 1600, minutes: 5)
    let own = trip.legs[2]
    let (kept, change) = await TripChange.keepingOwn(trip, latest: latest, step: 1, now: start + 400, seen: { _ in true }, alone: { _ in own })
    #expect(kept.legs[1].endAt == start + 300 + 19 * 60 && kept.legs[2].vehicleId == "n1")
    let it = try #require(change)
    #expect(it.step == 2 && it.missed && it.trip == latest && it.arrive == start + 300 + 19 * 60)
    // Without a report of its train, nobody knows that it is missed.
    let unsure = await TripChange.keepingOwn(trip, latest: latest, step: 1, now: start + 400, seen: { _ in false }, alone: { _ in nil })
    #expect(unsure.change?.missed == false && unsure.trip.legs[2].vehicleId == "n1")
    // The same vehicles: only their times are new.
    let same = await TripChange.keepingOwn(trip, latest: trip, step: 1, now: start, seen: { _ in true }, alone: { _ in nil })
    #expect(same.trip == trip && same.change == nil)
  }

  /// A bus that is on the timetable only, and the ones after it.
  private func planned(_ at: Double, later: [Double] = []) -> Leg {
    var leg = ride("14", "Mission", "24th", id: "", at: at, minutes: 10, later: later.map { ("", $0) })
    (leg.mode, leg.scheduled) = ("bus", true)
    return leg
  }

  @Test func aBusFromTheTimetableIsTheirsToo() async throws {
    let mine = planned(start + 600, later: [start + 1140])
    var live = mine, next = mine
    (live.vehicleId, live.scheduled, live.startAt) = ("b1", nil, start + 780)
    next.startAt = start + 1140
    next.endAt = start + 1740
    let later = next
    #expect(TripChange.keeps(mine, mine) && TripChange.keeps(mine, live) && !TripChange.keeps(mine, next))
    // Nearer to the one after it, so that is the one it is.
    live.startAt = start + 890
    #expect(!TripChange.keeps(mine, live))

    let before = Trip(legs: [walk("My location", "Mission", 3, at: start), mine], minutes: 20, walking: 3, live: false)
    // Muni doesn't show it, and the planner has gone over to the next.
    let latest = Trip(legs: [before.legs[0], next], minutes: 29, walking: 3, live: false)
    let (kept, change) = await TripChange.keepingOwn(before, latest: latest, step: 0, now: start + 60, seen: { _ in false }, alone: { _ in later })
    #expect(kept.legs[1] == mine)
    let it = try #require(change)
    #expect(it.step == 1 && !it.missed && it.trip == latest)
    // As the connection after a train.
    let after = Trip(legs: [trip.legs[1], mine], minutes: 20, walking: 0, live: true), other = Trip(legs: [trip.legs[1], next], minutes: 29, walking: 0, live: true)
    let connection = await TripChange.keepingOwn(after, latest: other, step: 0, now: start + 60, seen: { _ in false }, alone: { _ in nil })
    #expect(connection.trip.legs[1] == mine && connection.change?.trip == other)
    // It has turned up, a little late.
    live.startAt = start + 700
    let found = await TripChange.keepingOwn(before, latest: Trip(legs: [before.legs[0], live], minutes: 20, walking: 3, live: true), step: 0, now: start + 60, seen: { _ in true }, alone: { _ in nil })
    #expect(found.trip.legs[1].vehicleId == "b1" && found.trip.legs[1].scheduled == nil && found.change == nil)
  }

  /// It goes by the clock, as a live one does, and can have gone without them.
  @Test func leavesWithTheirBusFromTheTimetable() throws {
    let before = Trip(legs: [planned(start, later: [start + 540])], minutes: 10, walking: 0, live: false)
    #expect(says(before, TripProgress()).small == "Depart \(clockAndHalf(start))")
    var progress = TripProgress()
    _ = progress.advance(before, now: start + 120, here: nil, asks: true)
    #expect(progress.aboard && !progress.sure && progress.canMiss(in: before, now: start + 120))
    let (next, _) = try #require(progress.afterMissing(before, now: start + 120))
    #expect(next.legs[0].startAt == start + 540 && next.legs[0].scheduled == true)
    // It turns up late, with the rider at the stop.
    var late = before.legs[0]
    (late.vehicleId, late.scheduled, late.startAt) = ("b1", nil, start + 180)
    #expect(progress.mayWait(in: before) && TripChange.turnedUp(before.legs[0], late, now: start + 120))
    #expect(!TripChange.turnedUp(before.legs[0], before.legs[0], now: start + 120) && !TripChange.turnedUp(before.legs[0], late, now: start + 240))
    var waits = progress
    waits.stillWaits()
    #expect(!waits.aboard)
    _ = progress.board(in: before, now: start + 130)
    #expect(progress.sure && !progress.mayWait(in: before))
  }

  @Test func aChangeIsOnOfferUntilItIsOfNoUse() {
    let change = TripChange(step: 2, missed: true, trip: trip)
    #expect(change.isOpen(TripProgress(step: 1, aboard: true, sure: true), now: start))
    #expect(change.isOpen(TripProgress(step: 2, aboard: false, sure: false), now: start))
    #expect(!change.isOpen(TripProgress(step: 2, aboard: true, sure: true), now: start))
    #expect(!change.isOpen(TripProgress(step: 3, aboard: false, sure: false), now: start))
    #expect(!change.isOpen(TripProgress(step: 1, aboard: true, sure: true), now: start + 900))
  }

  // MARK: - Keeping it

  @Test func comesBackUntilTwoHoursAfterItsEnd() throws {
    let name = "PhoneTripTests.\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let place = CityPlanner.Place(name: "Church", detail: "", x: 1, y: 2)
    let kept = KeptTrip(id: "a", from: place, to: place, trip: trip, step: 1, aboard: true, sure: true, off: false)
    kept.save(defaults)
    #expect(KeptTrip.read(defaults, now: start + 1200) == kept)
    #expect(KeptTrip.read(defaults, now: start + 1200 + KeptTrip.over) == nil)
    #expect(defaults.data(forKey: KeptTrip.key) == nil)
    defaults.set(Data("old".utf8), forKey: KeptTrip.key)
    #expect(KeptTrip.read(defaults, now: start) == nil && defaults.data(forKey: KeptTrip.key) == nil)
  }

  // MARK: - The button

  @Test func aPressMeansWhatTheButtonSaid() {
    var press = PhonePress()
    press.says(.board, at: 0)
    press.says(.exit, at: 10)
    #expect(press.press(.exit, at: 10.5) == .board)
    #expect(press.press(.exit, at: 10.7) == nil)
    press.says(.exit, at: 11)
    #expect(press.press(.exit, at: 12) == .exit)
  }

  // MARK: - The map

  @Test func drawsTheWholeTrip() throws {
    var (first, last) = (ride("K", "Church", "Powell", id: "k1", at: start + 300, minutes: 8), walk("Powell", "Ferry Building", 4, at: start + 800))
    first.path = [.init(x: 0, y: 0), .init(x: 100, y: 0), .init(x: 200, y: 0)]
    last.path = [.init(x: 200, y: 0), .init(x: 200, y: 90)]
    let stop = CityRail.Stop(name: "Van Ness", x: 100, y: 1, lines: ["K"]), off = CityRail.Stop(name: "Elsewhere", x: 100, y: 50, lines: ["K"])
    let rail = CityRail(routes: [], stops: [stop, off], labels: [])
    let (routes, journey) = phoneJourney(Trip(legs: [first, last], minutes: 15, walking: 4, live: true), now: first, rail: rail) { CityBadge(line: $0.line, styles: [:]) }
    #expect(routes.count == 1 && routes[0].stops == [CGPoint(x: 100, y: 1)])
    #expect(journey.vehicle == "k1" && journey.walks.count == 1 && journey.badges.map(\.text) == ["K"])
    #expect(journey.places.map(\.name) == ["Church", "Powell", "Ferry Building", "Van Ness"])
    #expect(journey.places.filter(\.way).map(\.name) == ["Van Ness"])
  }

  /// From Haight & Pierce by way of Civic Center to Balboa Park.
  @Test(arguments: [CGSize(width: 375, height: 667), CGSize(width: 393, height: 852), CGSize(width: 440, height: 956)])
  func aTripToTheSouthIsAllOverItsSheet(_ size: CGSize) {
    let layout = PhoneLayout(screen: size, safeTop: size.height < 700 ? 20 : 59), sheet = layout.trip(content: 2000), top = size.height - sheet
    var camera = CityCamera()
    camera.resize(size)
    camera.cover(layout.map)
    camera.keepCover(layout.tripMap(over: sheet))
    let places = [CityPlanner.Point(x: 700, y: 517), .init(x: 855, y: 461), .init(x: 610, y: 895)]
    camera.focus(places, in: layout.open(over: sheet), maxScale: 12)
    for place in places {
      let at = camera.screen(place.x, place.y)
      #expect(at.x > 20 && at.x < size.width - 20 && at.y > layout.top + PhoneLayout.search && at.y < top - 8)
    }
    #expect(camera.screen(0, 0).x <= 0.5 && camera.screen(1500, 0).x >= size.width - 0.5)
    #expect(camera.screen(0, 0).y <= layout.map.area.minY + 0.5)
  }

  /// "Trip complete" has little in its sheet, so there is more map over it than the whole city fills.
  @Test(arguments: [CGSize(width: 375, height: 667), CGSize(width: 393, height: 852), CGSize(width: 440, height: 956)])
  func noEdgeOfTheMapShowsOverALowSheet(_ size: CGSize) {
    let layout = PhoneLayout(screen: size, safeTop: size.height < 700 ? 20 : 59)
    var camera = CityCamera()
    camera.resize(size)
    camera.cover(layout.map)
    for content in [2000.0, 100, 2000, 100] {
      let sheet = layout.trip(content: content)
      camera.keepCover(layout.tripMap(over: sheet))
      for move in [0.0, -900, 1800] {
        camera.pan(CGPoint(x: move, y: move))
        #expect(camera.screen(0, 1080).y >= size.height - sheet + 29)
        #expect(camera.screen(0, 0).y <= layout.map.area.minY + 0.5)
        #expect(camera.screen(0, 0).x <= 0.5 && camera.screen(1500, 0).x >= size.width - 0.5)
      }
    }
  }

  /// As on an iPhone 16: the line's badge is over the last stop, and the sheet right under it.
  @Test func whereTheTripEndsAlwaysHasItsName() throws {
    let area = CGRect(x: 6, y: 109, width: 381, height: 208), buttons = [CGRect(x: 327, y: 122, width: 58, height: 104)]
    let stops = [(at: CGPoint(x: 195, y: 203), size: CGSize(width: 100, height: 24)), (at: CGPoint(x: 237, y: 185), size: CGSize(width: 97, height: 24)),
                 (at: CGPoint(x: 166, y: 299), size: CGSize(width: 96, height: 24))]
    func square(_ x: Double, _ y: Double, _ side: Double) -> CGRect { CGRect(x: x - side / 2, y: y - side / 2, width: side, height: side) }
    let marks = buttons + stops.map { square($0.at.x, $0.at.y, 20) } + [square(217, 199, 34), square(223, 253, 34), square(143, 212, 30)]
    let boxes = PhoneMarks.tripNames(stops, avoiding: marks, buttons: buttons, in: area).compactMap { $0 }
    try #require(boxes.count == 3)
    for (i, box) in boxes.enumerated() {
      #expect(area.contains(box) && !marks.contains { $0.intersects(box) })
      #expect(!boxes.enumerated().contains { $0.offset != i && $0.element.intersects(box) })
      // No other stop of the trip is closer to it.
      func far(_ p: CGPoint) -> Double { hypot(max(box.minX - p.x, 0, p.x - box.maxX), max(box.minY - p.y, 0, p.y - box.maxY)) }
      #expect(stops.allSatisfy { far($0.at) >= far(stops[i].at) })
    }
    // With no room at all, only the end has one.
    let full = PhoneMarks.tripNames(stops, avoiding: [area], buttons: buttons, in: area)
    #expect(full[0] == nil && full[1] == nil && full[2] != nil)
  }

  /// On an iPad, upright with the sheet under the map and on its side with the page beside it.
  @Test(arguments: [CGSize(width: 834, height: 1194), CGSize(width: 1194, height: 834), CGSize(width: 1024, height: 1366), CGSize(width: 1133, height: 744)])
  func aTripIsWholeOnAnIPadsMap(_ size: CGSize) {
    let layout = PhoneLayout(screen: size, safeTop: 24), sheet = layout.trip(content: 900), open = layout.open(over: sheet)
    #expect(layout.form == (size.width > size.height ? .side : .tall) && (layout.form == .tall ? sheet >= layout.home : sheet == layout.home) && layout.trip(content: 300) == layout.home)
    var camera = CityCamera()
    camera.resize(CGSize(width: size.width - layout.page, height: size.height))
    camera.keepCover(layout.tripMap(over: sheet))
    let stops = [(745.0, 535.0), (901, 463), (633, 897)]
    camera.focus(stops.map { CityPlanner.Point(x: $0.0, y: $0.1) }, in: open, maxScale: 12)
    for (x, y) in stops { #expect(open.insetBy(dx: -1, dy: -1).contains(camera.screen(x, y))) }
    // None of the map's edges shows over the sheet.
    #expect(camera.screen(0, 0).x <= 0.5 && camera.screen(CityCamera.extent.width, 0).x >= size.width - layout.page - 0.5)
    #expect(camera.screen(0, CityCamera.extent.height).y >= size.height - (layout.form == .side ? 0 : sheet) - 0.5)
  }
}
