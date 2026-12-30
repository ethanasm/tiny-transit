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

  @MainActor @Test func cityStaysForALateTrain() throws {
    var aboard = TripProgress()
    _ = aboard.advance(trip, now: 5400, here: nil)
    func card(_ now: Double, grace: Double) -> CityActivity? {
      CityActivity(id: "sf", trip: trip, progress: aboard, now: now, clock: clock, styles: [:], grace: grace)
    }
    // With old times the train may be late. With current ones it is there.
    let late = try #require(card(6300, grace: CityActivity.lateGrace))
    #expect(late.state.city?.now.title == "Get off at Powell" && late.state.arriveAt == phone(5720))
    #expect(card(6320, grace: CityActivity.lateGrace) == nil)
    #expect(card(5779, grace: CityActivity.grace) != nil && card(5780, grace: CityActivity.grace) == nil)

    let activities = TripActivityController()
    activities.pretendToTrack(late.attributes, state: late.state)
    activities.endExpiredJourney(now: phone(6319))
    #expect(activities.lastState != nil)
    activities.endExpiredJourney(now: phone(6320))
    #expect(activities.lastState == nil)
    activities.pretendToTrack(late.attributes, state: late.state)
    activities.endExpiredJourney(after: CityActivity.grace, now: phone(5780))
    #expect(activities.lastState == nil)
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
