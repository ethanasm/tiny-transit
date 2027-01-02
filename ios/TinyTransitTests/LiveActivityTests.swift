import Foundation
import Testing
@testable import TinyTransit

@Suite("Live Activity state")
struct LiveActivityTests {
  @Test func turnsServerTimesIntoPhoneDates() {
    // Server clock 1000 s behind the phone: a boarding at server 4060 is phone 5060.
    var clock = ServerClock(monotonic: { 0 }, wall: { 5000 })
    clock.sync(4000)
    let o = TripOption(
      tripId: "t", agency: .muni, line: "N", headsign: "Ocean Beach", vehicleId: "muni:2112", vehicleLabel: "2112", boardStopId: "s",
      boardStopName: "Powell", boardAt: 4060.4, alightStopId: "a", arriveAt: 4500, status: .live)
    let s = activityState(o, clock: clock, whereText: "In the tunnel")
    #expect(s.boardAt == Date(timeIntervalSince1970: 5060))
    #expect(s.arriveAt == Date(timeIntervalSince1970: 5500))
    #expect(s.status == "live" && s.statusLabel == "Live" && s.vehicleText == "#2112")
  }

  @Test func encodesTheContentStateAPushWouldCarry() throws {
    // The APNs payload's content-state must decode as this type; keep the keys stable.
    let s = TripActivityAttributes.ContentState(
      boardAt: Date(timeIntervalSince1970: 0), arriveAt: Date(timeIntervalSince1970: 60), vehicleLabel: "", status: "estimated",
      whereText: "")
    let keys = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(s)) as? [String: Any]).keys
    #expect(Set(keys) == ["boardAt", "arriveAt", "vehicleLabel", "status", "whereText"])
  }

  @Test func resolvesOlderBartActivities() {
    #expect(TripActivityAttributes.resolve("BART", lineName: "Yellow Line") == "Y")
    #expect(TripActivityAttributes.resolve("BART", lineName: "Orange Line") == "BART")
    #expect(TripActivityAttributes.resolve("J", lineName: "Church") == "J")
  }

  @Test func aMarketStreetRideStaysUpOnceItHasLeftTheStop() {
    var clock = ServerClock(monotonic: { 0 }, wall: { 5000 })
    clock.sync(4000)
    func phone(_ server: Double) -> Date { Date(timeIntervalSince1970: server + 1000) }
    let waiting = TripActivityAttributes.ContentState(
      boardAt: phone(4060), arriveAt: phone(4500), vehicleLabel: "2112", status: "live", whereText: "")
    func trip(_ stops: [TripStop]) -> TripPrediction {
      TripPrediction(tripId: "t", agency: .muni, line: "N", headsign: "", direction: .inbound, vehicleId: nil, vehicleOnTrip: true, stops: stops)
    }
    let end = TripStop(stopId: "s", placeId: "embarcadero", arrive: 4560, depart: 4570)
    // Left on time, and running a minute later than it was.
    let aboard = aboardState(waiting, trip: trip([end]), destination: "embarcadero", clock: clock, now: 4061)
    #expect(aboard.arriveAt == phone(4560) && aboard.boardAt == phone(4060))
    #expect(!aboard.boarded(at: phone(4059)) && aboard.boarded(at: phone(4061)))
    // Left early.
    #expect(aboardState(waiting, trip: trip([end]), destination: "embarcadero", clock: clock, now: 4050).boardAt == phone(4050))
    // Missing from one reply, or past the last stop: nothing new to say.
    #expect(aboardState(waiting, trip: nil, destination: "embarcadero", clock: clock, now: 4061) == waiting)
    #expect(aboardState(waiting, trip: trip([]), destination: "embarcadero", clock: clock, now: 4061) == waiting)
  }

  @Test func aLateRideOutlastsPredictionsFromBeforeTheAppWasAway() {
    var clock = ServerClock(monotonic: { 0 }, wall: { 5000 })
    clock.sync(5000)
    let s = TripActivityAttributes.ContentState(
      boardAt: phone(4000), arriveAt: phone(5000), vehicleLabel: "", status: "live", whereText: "")
    #expect(!rideIsOver(s, clock: clock, snapshotAt: 5050, now: 5059) && rideIsOver(s, clock: clock, snapshotAt: 5050, now: 5061))
    #expect(!rideIsOver(s, clock: clock, snapshotAt: 4100, now: 5300) && rideIsOver(s, clock: clock, snapshotAt: 4100, now: 5601))
  }

  @Test func theLockScreenTurnsToTheRideAsTheTrainLeaves() {
    let soon = Date.now.addingTimeInterval(300), later = Date.now.addingTimeInterval(900)
    var s = TripActivityAttributes.ContentState(boardAt: soon, arriveAt: later, vehicleLabel: "", status: "live", whereText: "")
    #expect(s.staleDate == soon)
    s.boardAt = Date.now.addingTimeInterval(-10)
    #expect(s.staleDate == later.addingTimeInterval(120))
  }

  @Test func namesVehicleKinds() {
    #expect(vehicleKind(.bart, .bart) == "BART")
    #expect(vehicleKind(.muni, .metro) == "train")
    #expect(vehicleKind(.muni, .streetcar) == "car")
    #expect(vehicleKind(.muni, nil) == "bus")
  }
}

extension LiveActivityTests {
  private var clock: ServerClock { ServerClock(monotonic: { 0 }, wall: { 5000 }) }
  private func phone(_ t: Double) -> Date { Date(timeIntervalSince1970: t) }

  /// Three minutes' walk, a K at 5300 with a second one behind it, and seven minutes on it.
  private var trip: CityPlanner.Trip {
    let walk = CityPlanner.Leg(kind: "walk", from: "My location", to: "Church", line: "", mode: "",
                               destination: "", vehicleId: "", path: [.init(x: 123.45, y: 456.7)],
                               minutes: 3, stops: 0, wait: 0, metres: 230, startAt: 5060, endAt: 5240)
    let ride = CityPlanner.Leg(kind: "ride", from: "Church", to: "Powell", line: "K", mode: "metro",
                               destination: "Embarcadero", vehicleId: "private-id", path: [],
                               minutes: 7, stops: 3, wait: 2, metres: 0, startAt: 5300, endAt: 5720, platform: 1,
                               calls: [.init(name: "Van Ness", at: 5420), .init(name: "Civic Center", at: 5600), .init(name: "Powell", at: 5720)],
                               later: [.init(vehicleId: "other-id", startAt: 5900, endAt: 6320)])
    return CityPlanner.Trip(legs: [walk, ride], minutes: 12, walking: 3, live: true)
  }

  @Test func cityCountsDownToBeingAtTheStationAndThenToGettingOff() throws {
    let start = try #require(CityActivity(id: "sf", trip: trip, progress: TripProgress(), now: 5000, clock: clock, styles: [:]))
    let city = try #require(start.state.city)
    #expect(city.now.title == "Be at Church by \(clockTime(5240))" && city.now.until == phone(5240) && city.now.unit == "to be there")
    #expect(city.now.kicker == "Leave by \(clockTime(5060))" && city.now.badge.isEmpty)
    #expect(city.later == "Next K \(clockTime(5900))" && city.destination == "Powell")
    // It turns over by itself as the train leaves.
    #expect(start.state.staleDate == phone(5300))
    let after = try #require(start.state.stage(stale: true))
    #expect(after.badge == "K" && after.title == "Get off at Powell" && after.until == phone(5720) && after.detail.hasSuffix("3 stops"))
    #expect(start.attributes.isCity && start.state.arriveAt == phone(5720))
  }

  @Test func cityCountsDownToABusOnTheTimetable() throws {
    var planned = trip
    (planned.legs[1].vehicleId, planned.legs[1].scheduled, planned.legs[1].mode, planned.legs[1].calls) = ("", true, "bus", nil)
    let card = try #require(CityActivity(id: "sf", trip: planned, progress: TripProgress(), now: 5000, clock: clock, styles: [:]))
    let city = try #require(card.state.city)
    #expect(city.now.title == "Be at Church by \(clockTime(5240))" && city.now.kicker == "Leave by \(clockTime(5060))")
    #expect(city.next?.title == "Get off at Powell" && card.state.staleDate == phone(5300))
  }

  @MainActor @Test func cityStaysForALateTrain() throws {
    var aboard = TripProgress()
    _ = aboard.advance(trip, now: 5400, here: nil)
    func card(_ now: Double) -> CityActivity? {
      CityActivity(id: "sf", trip: trip, progress: aboard, now: now, clock: clock, styles: [:])
    }
    let late = try #require(card(6319))
    #expect(late.state.city?.now.title == "Get off at Powell" && late.state.arriveAt == phone(5720))
    #expect(card(6320) == nil)

    // Its last report has it still short of the stop.
    var held = trip
    held.legs[1].calls = [.init(name: "Powell", at: 5720, by: 5900)]
    let short = try #require(CityActivity(id: "sf", trip: held, progress: aboard, now: 5800, clock: clock, styles: [:]))
    #expect(short.state.city?.now.detail == "Was due at \(clockTime(5720)) · 1 stop")

    let activities = TripActivityController()
    activities.pretendToTrack(late.attributes, state: late.state)
    activities.endExpiredJourney(now: phone(6319))
    #expect(activities.lastState != nil)
    activities.endExpiredJourney(now: phone(6320))
    #expect(activities.lastState == nil)
  }

  @Test func theNewHomesCardSaysWhereToBoardAndWhatToCheck() throws {
    func card(_ unconfirmed: Bool, phone: Bool = true) throws -> CityActivity {
      try #require(CityActivity(id: "sf", trip: trip, progress: TripProgress(), now: 5000, clock: clock, styles: [:], phone: phone, unconfirmed: unconfirmed))
    }
    let sure = try card(false), unsure = try card(true)
    #expect(sure.attributes.phone == true && sure.state.city?.now.sign == "Embarcadero")
    #expect(sure.state.city?.now.first == "Board at Church · \(clockTime(5300))" && sure.state.city?.now.second == "Get off at Powell · \(clockTime(5720))")
    #expect(sure.state.stage(stale: true)?.second == "Off at Powell · \(clockTime(5720))")
    #expect(unsure.state.city?.now.second == "Check your transfer · Off at \(clockTime(5720))")
    // Everybody else's card is as it was.
    #expect(try card(false, phone: false).attributes.phone == nil)
  }

  /// The Worker makes the same card to send while the phone is locked.
  @Test func theWorkerSendsTheSameCard() throws {
    struct Golden: Decodable {
      struct Badge: Decodable { let text: String; let background, foreground: RGB }
      struct Stage: Decodable { let badge, kicker, title, detail, unit: String; let sign, first, second: String?; let background, foreground: RGB; let until: Double; let leg: Int }
      struct Card: Decodable { let now: Stage; let next: Stage?; let turn, arrive: Double; let legs: [Int]; let later: String }
      struct Progress: Decodable { let step: Int; let aboard: Bool }
      struct Case: Decodable { let name: String; let legs: [CityPlanner.Leg]; let progress: Progress; let now: Double; let card: Card }
      let badges: [String: Badge]
      let cases: [Case]
    }
    let golden = try Repo.decode(Golden.self, "shared/fixtures/golden/trip-cards.json")
    func hex(_ c: RGB) -> String { "#" + [c.r, c.g, c.b].map { String(format: "%02x", Int(($0 * 255).rounded())) }.joined() }
    let styles = Dictionary(uniqueKeysWithValues: golden.badges.map { line, badge in
      (line, LineInfo(agency: .muni, line: line, name: line, mode: .metro, color: hex(badge.background), textColor: hex(badge.foreground), cars: 1))
    })
    for c in golden.cases {
      var progress = TripProgress()
      (progress.step, progress.aboard) = (c.progress.step, c.progress.aboard)
      let trip = CityPlanner.Trip(legs: c.legs, minutes: 0, walking: 0, live: true)
      let card = try #require(CityActivity(id: "sf", trip: trip, progress: progress, now: c.now, clock: clock, styles: styles), "\(c.name)")
      let city = try #require(card.state.city)
      func date(_ t: Double) -> Date { clock.date(forServerTime: t).roundedToSecond }
      func same(_ a: TripActivityAttributes.CityStage?, _ b: Golden.Stage?) {
        #expect(a?.badge == b?.badge && a?.kicker == b?.kicker && a?.detail == b?.detail && a?.unit == b?.unit && a?.leg == b?.leg, "\(c.name)")
        #expect(a?.background == b?.background && a?.foreground == b?.foreground && a?.until == b.map { date($0.until) }, "\(c.name)")
        #expect(a?.sign == b?.sign && a?.first == b?.first && a?.second == b?.second, "\(c.name)")
        // The server never learns where the trip ends.
        #expect(a?.title == (b?.title == "" ? "Walk to " : b?.title), "\(c.name)")
      }
      same(city.now, c.card.now)
      same(city.next, c.card.next)
      #expect(city.turn == date(c.card.turn) && card.state.arriveAt == date(c.card.arrive) && city.legs == c.card.legs && city.later == c.card.later, "\(c.name)")
    }
  }

  @Test func anUpdateIsNamedByThePhone() throws {
    var last = trip
    last.legs.append(CityPlanner.Leg(kind: "walk", from: "Powell", to: "Home", line: "", mode: "", destination: "", vehicleId: "", path: [],
                                     minutes: 2, stops: 0, wait: 0, metres: 150, startAt: 5720, endAt: 5840))
    var progress = TripProgress()
    (progress.step, progress.aboard) = (1, true)
    let card = try #require(CityActivity(id: "sf", trip: last, progress: progress, now: 5400, clock: clock, styles: [:]))
    #expect(card.attributes.destinationName == "Home")
    #expect(card.state.ending(at: "Elsewhere") == card.state)
    var update = card.state
    update.city?.destination = ""
    update.city?.next = card.state.city?.next?.titled("")
    #expect(update.ending(at: "Home") == card.state)
    #expect(update.ending(at: "").city?.next?.title == "Walk to your destination")
  }

  @Test func cityKeepsCoordinatesAndVehiclesOutOfTheWidget() throws {
    let state = try #require(CityActivity(id: "sf", trip: trip, progress: TripProgress(), now: 5000, clock: clock, styles: [:])).state
    let data = try JSONEncoder().encode(state)
    #expect(try JSONDecoder().decode(TripActivityAttributes.ContentState.self, from: data) == state)
    let json = String(decoding: data, as: UTF8.self)
    #expect(!json.contains("private-id") && !json.contains("other-id") && !json.contains("123.45") && !json.contains("My location"))
    #expect(data.count < 2048)
  }

  @Test func aFewSecondsAreNotWorthAnUpdate() throws {
    func state(_ shift: Double) throws -> TripActivityAttributes.ContentState {
      var trip = trip
      trip.legs[1].startAt = 5300 + shift
      return try #require(CityActivity(id: "sf", trip: trip, progress: TripProgress(), now: 5000, clock: clock, styles: [:])).state
    }
    #expect(try state(0).matches(state(3)))
    #expect(try !state(0).matches(state(90)))
  }
}
