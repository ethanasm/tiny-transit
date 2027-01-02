import CoreGraphics
import Foundation
import Testing
@testable import TinyTransit

/// Planning a trip on the phone's new home.
struct PhonePlanTests {
  typealias Leg = CityPlanner.Leg
  typealias Trip = CityPlanner.Trip

  /// Tuesday, January 5, 2027, 9:00 AM in San Francisco.
  static let nine = 1_799_168_400.0

  private func walk(_ from: String, _ to: String, _ minutes: Int, at: Double) -> Leg {
    Leg(kind: "walk", from: from, to: to, line: "", mode: "", destination: "", vehicleId: "", path: [], minutes: minutes, stops: 0, wait: 0, metres: Double(minutes) * 78,
        startAt: at, endAt: at + Double(minutes * 60))
  }

  private func ride(_ line: String, _ from: String, _ to: String, id: String = "v", at: Double, minutes: Int, mode: String = "metro", predicted: Bool = true, scheduled: Bool? = nil, margin: Double? = nil) -> Leg {
    var leg = Leg(kind: "ride", from: from, to: to, line: line, mode: mode, destination: "Ocean Beach", vehicleId: id, path: [], minutes: minutes, stops: 4, wait: 0, metres: 0,
                  startAt: at, endAt: at + Double(minutes * 60))
    (leg.predicted, leg.scheduled, leg.margin) = (predicted, scheduled, margin)
    return leg
  }

  private func trip(_ legs: [Leg], live: Bool = true) -> Trip { Trip(legs: legs, minutes: 30, walking: 3, live: live) }

  /// Three minutes' walk, a 22, and an N a while after it.
  private func change(gap: Double = 420, margin: Double? = nil, predicted: Bool = true, scheduled: Bool? = nil) -> Trip {
    let nine = Self.nine
    return trip([walk("Home", "Haight & Fillmore", 3, at: nine), ride("22", "Haight & Fillmore", "Church & Duboce", at: nine + 300, minutes: 5, mode: "bus"),
                 ride("N", "Church & Duboce", "Powell", at: nine + 600 + gap, minutes: 10, predicted: predicted, scheduled: scheduled, margin: margin)])
  }

  // MARK: - Times

  @Test func draftsTheNextQuarterHour() {
    let draft = TripTimeDraft(nil, now: Self.nine + 60)
    #expect(draft.mode == .now && draft.time(now: Self.nine) == nil && draft.problem(now: Self.nine) == nil)
    #expect(draft.at.timeIntervalSince1970 == Self.nine + 1800)
    let set = TripTime(mode: .arrive, at: Self.nine + 7200)
    #expect(TripTimeDraft(set, now: Self.nine).time(now: Self.nine) == set)
  }

  @Test func refusesTimesThatCannotBeMeant() {
    var draft = TripTimeDraft(TripTime(mode: .leave, at: Self.nine - 60), now: Self.nine)
    #expect(draft.problem(now: Self.nine)?.hasPrefix("That time has passed") == true && draft.time(now: Self.nine) == nil)
    // This minute can still be meant.
    draft.at = Date(timeIntervalSince1970: Self.nine + 20)
    #expect(draft.problem(now: Self.nine) == nil)
    // 1:30 AM on November 7, 2027 comes twice, and 2:30 once.
    draft.at = Date(timeIntervalSince1970: 1_825_576_200)
    #expect(draft.problem(now: Self.nine)?.contains("twice") == true)
    draft.at = Date(timeIntervalSince1970: 1_825_576_200 + 3600)
    #expect(draft.problem(now: Self.nine)?.contains("twice") == true)
    draft.at = Date(timeIntervalSince1970: 1_825_576_200 + 7200)
    #expect(draft.problem(now: Self.nine) == nil)
  }

  @Test func movesByDaysButNotBeforeToday() {
    var draft = TripTimeDraft(TripTime(mode: .leave, at: Self.nine + 3600), now: Self.nine)
    #expect(!draft.canGoBack(now: Self.nine))
    draft.move(days: -1, now: Self.nine)
    #expect(draft.at.timeIntervalSince1970 == Self.nine + 3600)
    draft.move(days: 1, now: Self.nine)
    #expect(draft.canGoBack(now: Self.nine) && CityTime.day(draft.at.timeIntervalSince1970, now: Self.nine) == "Tomorrow")
    // The clock time stays over the spring change, on March 14.
    draft.at = Date(timeIntervalSince1970: 1_804_957_200)
    let before = riderClock(draft.at.timeIntervalSince1970, twelve: true)
    draft.move(days: 1, now: Self.nine)
    #expect(riderClock(draft.at.timeIntervalSince1970, twelve: true) == before)
  }

  @Test func saysDaysAndTimes() {
    #expect(CityTime.day(Self.nine + 3600, now: Self.nine) == "Today")
    #expect(CityTime.day(Self.nine + 8 * 86400, now: Self.nine) == "Wed, Jan 13")
    #expect(CityTime.day(Self.nine + 370 * 86400, now: Self.nine).hasSuffix("2028"))
    #expect(riderClock(Self.nine, twelve: true) == "9:00 AM" && riderClock(Self.nine, twelve: false) == "09:00")
    #expect(PlanWords.span(Self.nine, Self.nine + 1800, twelve: true) == "9:00 – 9:30 AM")
    #expect(PlanWords.span(Self.nine, Self.nine + 4 * 3600, twelve: true) == "9:00 AM – 1:00 PM")
    #expect(PlanWords.span(Self.nine, Self.nine + 1800, twelve: false) == "09:00 – 09:30")
  }

  // MARK: - Changes

  @Test func saysWhatIsLeftAtAChange() throws {
    let safe = try #require(PlanChange(change(margin: 250)))
    #expect(safe.state == .safe && safe.title == "4 min to spare" && safe.allow == 170 && safe.reason == "Allow 3 min to walk and reach the platform.")
    let tight = try #require(PlanChange(change(margin: 45)))
    #expect(tight.state == .tight && tight.title == "Tight · under 1 min to spare")
    // Without a margin, two minutes are kept free.
    #expect(PlanChange(change(gap: 420))?.spare == 300)
    #expect(PlanChange(change(gap: 60))?.spareText == "No time to spare")
    #expect(PlanChange(trip([ride("N", "A", "B", at: Self.nine, minutes: 5)])) == nil)
  }

  @Test func confirmsNoChangeFromTheTimetable() throws {
    let estimated = try #require(PlanChange(change(predicted: false)))
    #expect(estimated.state == .unconfirmed && estimated.reason == "About 5 min to spare, by estimated times.")
    let scheduled = try #require(PlanChange(change(scheduled: true).with(vehicle: "", at: 2)))
    #expect(scheduled.reason == "About 5 min to spare, by the timetable.")
    let guess = try #require(PlanChange(change().with(vehicle: "", at: 2)))
    #expect(guess.reason == "No live time for the N yet.")
  }

  // MARK: - Words

  @Test func saysAWayToGo() {
    let two = PlanWords.Choice(change(margin: 250))
    #expect(two.what == "1 transfer · Church & Duboce" && two.last == "4 min to spare" && two.tone == .safe && !two.times.hasPrefix("~"))
    let one = PlanWords.Choice(trip([walk("Home", "Church", 8, at: Self.nine), ride("N", "Church", "Powell", at: Self.nine + 600, minutes: 8, predicted: false)]))
    #expect(one.what == "N · No transfers" && one.last == "Includes an 8 min walk" && one.times.hasPrefix("~") && one.spoken.hasPrefix("about "))
    let guess = PlanWords.Choice(trip([ride("N", "Church", "Powell", id: "", at: Self.nine, minutes: 8, predicted: false, scheduled: true)]))
    #expect(guess.last == "Scheduled · no walking" && guess.tone == .unconfirmed)
    #expect(PlanWords.Choice(trip([walk("A", "B", 12, at: Self.nine)])).what == "On foot all the way")
  }

  @Test func saysHowEarlyATimedTripIs() {
    let trip = change()  // Leaves at 9:00 and is there at 9:27.
    let arrive = PlanWords.Choice(trip, for: TripTime(mode: .arrive, at: Self.nine + 2400))
    #expect(arrive.what == "1 transfer · 27 min" && arrive.last == "Arrive 13 min early")
    #expect(PlanWords.Choice(trip, for: TripTime(mode: .arrive, at: Self.nine + 1650)).last == "Arrive on time")
    #expect(PlanWords.Choice(trip, for: TripTime(mode: .leave, at: Self.nine + 300)).last == "Leave 5 min earlier")
    // For half past midnight the day before is said.
    #expect(PlanWords.Choice(trip, for: TripTime(mode: .leave, at: Self.nine + 86400)).times.hasPrefix("Jan 5 · "))
  }

  @Test func givesATimeToEachStep() {
    let steps = PlanWords.steps(change(margin: 250, scheduled: true), for: TripTime(mode: .arrive, at: Self.nine + 2400), from: "Home", to: "Work")
    #expect(steps.map(\.title) == ["Home", "Toward Ocean Beach", "Church & Duboce", "Toward Ocean Beach", "Powell", "Work"])
    #expect(steps.map(\.at) == [0, 300, 600, 1020, 1620, 1620].map { Self.nine + $0 })
    #expect(steps[0].text == "Walk · 3 min" && steps[1].text.hasSuffix("Live times") && !steps[3].text.contains("Live") && steps[2].text == "3 min to transfer · 4 min to spare")
    #expect(steps.filter { $0.ride != nil }.map { $0.ride?.line } == ["22", "N"])
  }

  @Test func countsTheWayUpToTheStreet() {
    var out = walk("Powell", "Union Square", 4, at: Self.nine + 480)
    (out.platform, out.endAt) = (1, Self.nine + 768)
    let timed = trip([ride("N", "Church", "Powell", at: Self.nine, minutes: 8, scheduled: true), out])
    let time = TripTime(mode: .arrive, at: Self.nine + 900)
    #expect(PlanWords.steps(timed, for: time, from: "Church", to: "Union Square").map(\.text).contains("Get off · Walk and exit · 5 min"))
    #expect(PlanWords.Choice(timed, for: time).last == "Arrive 2 min early")
    out.platform = 0
    #expect(PlanWords.wayOut(out) == "Walk 4 min")
    // Once they are off, the walk keeps its length to the second.
    var on = TripProgress(step: 0, aboard: true, sure: true)
    let off = on.done(in: timed, now: Self.nine + 500)
    #expect(on.step == 1 && off.legs[1].endAt == Self.nine + 788)
  }

  @Test func namesTheAgenciesWithoutATimetable() {
    #expect(PlanWords.gaps([]) == "" && PlanWords.gaps(["bart"]) == "BART" && PlanWords.gaps(["bus", "muni", "bart"]) == "Muni bus, Muni rail or BART")
  }

  // MARK: - What was called off

  @Test @MainActor func aTripFromElsewhereTakesThePlaceOfWhatIsBeingPlanned() {
    let journey = CityJourney(), place = CityPlanner.Place(name: "A", detail: "", x: 1, y: 1)
    journey.planning.begin(here: nil)
    journey.plan(nil)
    #expect(journey.planning.page == .plan)
    journey.plan(.init(from: place, to: place))
    #expect(journey.planning.page == nil && journey.pair != nil)
    // With a trip under way, not before the rider has agreed.
    (journey.asks, journey.phase) = (true, .active)
    journey.planning.begin(here: nil)
    journey.ask(.init(from: place, to: place))
    #expect(journey.planning.page == .plan && journey.replacing != nil)
  }

  @Test func leavesOutWhatWasCalledOffAWhileAgo() throws {
    func service(_ time: Double) throws -> PublicService {
      try JSONDecoder().decode(PublicService.self, from: Data("""
        {"generatedAt":\(time),"notices":{"muni":{"known":true,"items":[]},"bart":{"known":true,"items":[]}},"elevators":{"known":true,"text":"","stations":[]},"trips":{"known":true,"time":\(time),"cancelled":[{"tripId":"1","serviceDay":"","line":"N","direction":1,"stops":{"Powell":\(Self.nine + 60),"Church":\(Self.nine)}}],
         "skipping":[{"tripId":"2","serviceDay":"","line":"22","direction":0,"vehicle":"8801","stops":[{"stop":"Church & Duboce","at":\(Self.nine)},{"stop":null,"at":1}]}]},
         "trains":{"known":true,"time":\(time),"cancelled":[{"line":"Yellow","direction":1,"sign":"","station":"POWL","time":\(Self.nine + 120)}]}}
        """.utf8))
    }
    let powell = CityRail.Stop(name: "Powell", x: 0, y: 0, lines: ["Yellow"], bart: "POWL")
    let off = try service(Self.nine - 60).calledOff(stations: [powell], now: Self.nine)
    #expect(off.map(\.line) == ["N", "22", "Yellow"] && off.map(\.whole) == [true, false, true] && off[1].vehicle == "8801")
    #expect(off[0].calls.map(\.name) == ["Church", "Powell"] && off[1].calls.map(\.name) == ["Church & Duboce"] && off[2].calls.map(\.name) == ["Powell"])
    #expect(try service(Self.nine - 900).calledOff(stations: [powell], now: Self.nine).isEmpty)
  }
}

private extension CityPlanner.Trip {
  func with(vehicle: String, at i: Int) -> Self {
    var trip = self
    trip.legs[i].vehicleId = vehicle
    return trip
  }
}

/// The pages of planning, and the planner behind them.
@MainActor
struct PhonePlanningTests {
  private let nine = PhonePlanTests.nine
  private let here = CityPlanner.Place(name: "My location", detail: "", x: 779, y: 552)

  private func station(_ name: String) throws -> CityPlanner.Place {
    let stop = try #require(try Repo.decode(CityRail.self, "web/public/sf/rail.json").stops.first { $0.name == name && $0.lines.contains("K") })
    return CityPlanner.Place(name: name, detail: "", x: stop.x, y: stop.y)
  }

  private func world(_ now: Double, here: CityPlanner.Place? = nil, off: [CalledOff] = []) -> PhonePlanning.World {
    .init(vehicles: [], now: now, stale: nil, hidden: [], off: off, here: here)
  }

  @Test func looksAgainFromAnotherPlaceForALaterDay() async throws {
    let planning = PhonePlanning(), planner = CityPlanner()
    try await planner.setRailTimetable()
    planning.set(from: here, to: try station("Powell"))
    planning.draft = TripTimeDraft(TripTime(mode: .leave, at: nine + 86400), now: nine)
    planning.applyTime(here: here, problem: nil, now: nine)
    planning.find(here: here, problem: nil, now: nine)
    await planning.refresh(planner, world(nine, here: here))
    await planning.refresh(planner, world(nine + 5, here: here))
    #expect(planning.found?.at == nine)
    let there = CityPlanner.Place(name: here.name, detail: "", x: here.x + 20, y: here.y)
    await planning.refresh(planner, world(nine + 5, here: there))
    #expect(planning.found?.at == nine + 5 && planning.found?.from == there)
  }

  @Test func waitsForTheRidersPlace() throws {
    let planning = PhonePlanning()
    planning.begin(here: nil)
    #expect(planning.page == .plan && planning.isFirst)
    planning.find(here: nil, problem: nil, now: nine)
    #expect(planning.hint == "Choose where to start.")
    planning.set(from: here, to: try station("Powell"))
    planning.find(here: nil, problem: nil, now: nine)
    #expect(planning.waiting && planning.page == .plan)
    planning.located(nil, problem: "No place.", now: nine)
    #expect(!planning.waiting && planning.hint == "No place.")
    planning.find(here: nil, problem: nil, now: nine)
    planning.located(here, problem: nil, now: nine)
    #expect(planning.page == .trips && planning.hint.isEmpty)
    planning.back()
    #expect(planning.page == .plan && planning.returned == "find")
    planning.back()
    #expect(planning.page == nil)
  }

  @Test func startsWhereTheRiderIsUnlessTheyChose() throws {
    let planning = PhonePlanning()
    planning.begin(here: nil)
    planning.located(here, problem: nil, now: nine)
    #expect(planning.ask.from == here)
    planning.swap()
    planning.located(here, problem: nil, now: nine)
    #expect(planning.ask.from == nil && planning.ask.to == here)
  }

  @Test func aLatePlaceTakesNobodyOutOfTheEditor() throws {
    let planning = PhonePlanning()
    planning.begin(here: nil)
    planning.set(from: here, to: try station("Powell"))
    planning.find(here: nil, problem: nil, now: nine)
    planning.openTime(from: "time", now: nine)
    planning.draft.mode = .arrive
    planning.located(here, problem: nil, now: nine)
    #expect(planning.page == .time && planning.draft.mode == .arrive && !planning.waiting)
    // Without a start of their own it is filled in all the same.
    planning.begin(here: nil)
    planning.openTime(from: "time", now: nine)
    planning.located(here, problem: nil, now: nine)
    planning.back()
    #expect(planning.page == .plan && planning.ask.from == here)
  }

  @Test func appliesATimeAndGoesOn() throws {
    let planning = PhonePlanning()
    planning.begin(here: here)
    planning.openTime(from: "time", now: nine)
    planning.draft.mode = .arrive
    planning.applyTime(here: here, problem: nil, now: nine)
    // Nowhere to go yet.
    #expect(planning.page == .plan && planning.ask.time?.mode == .arrive && planning.returned == "time")
    planning.set(from: here, to: try station("Powell"))
    planning.openTime(from: "time", now: nine)
    planning.applyTime(here: here, problem: nil, now: nine)
    #expect(planning.page == .trips)
    planning.openTime(from: "time", now: nine)
    planning.draft.at = Date(timeIntervalSince1970: nine - 600)
    planning.applyTime(here: here, problem: nil, now: nine)
    #expect(planning.page == .time)
    planning.edit()
    #expect(planning.page == .plan)
  }

  @Test func findsTripsThatArriveInTime() async throws {
    let planner = CityPlanner(), planning = PhonePlanning()
    try await planner.setRailTimetable()
    let time = TripTime(mode: .arrive, at: nine + 3600)
    planning.begin(here: nil)
    planning.set(from: try station("Church"), to: try station("Powell"))
    planning.openTime(from: "time", now: nine)
    planning.draft = TripTimeDraft(time, now: nine)
    planning.applyTime(here: nil, problem: nil, now: nine)
    #expect(planning.page == .trips && planning.empty(here: nil, problem: nil, now: nine) == .finding)
    await planning.refresh(planner, world(nine))
    let found = try #require(planning.trips(now: nine)), first = try #require(found.trips.first)
    #expect(found.trips.allSatisfy { $0.ends <= time.at && !$0.rides.isEmpty && $0.rides.allSatisfy { $0.certainty == .scheduled } })
    #expect(PlanWords.steps(first, for: time, from: "Church", to: "Powell").count >= 3)
    planning.choose(first, origin: "row")
    #expect(planning.shown == first && first.legs.contains { $0.path.count > 1 })
    let open = try #require(planning.open)
    // Nothing from the timetable alone can be started.
    #expect(!planning.canStart(open, now: nine))
    // The same trip stays open when it is looked for again.
    await planning.refresh(planner, world(nine + 20))
    #expect(planning.open?.gone == false && planning.open?.trip.sets == first.sets && planning.open?.at == nine + 20)
    // It goes when the agency calls it off.
    let ride = try #require(first.rides.first), leaves = try #require(ride.startAt)
    await planning.refresh(planner, world(nine + 40, off: [0, 1].map { .init(line: ride.line, direction: $0, whole: true, calls: [.init(name: ride.from, at: leaves)]) }))
    #expect(planning.open?.gone == true)
    // And there is nothing to say about a time that is over.
    planning.back()
    #expect(planning.trips(now: time.at + 1) == nil && planning.empty(here: nil, problem: nil, now: time.at + 1) == .passed("\(time.said) has passed."))
  }

  @Test func asksAgainWhenAnAgencyIsHidden() async throws {
    let planner = CityPlanner(), planning = PhonePlanning()
    try await planner.setRailTimetable()
    planning.begin(here: nil)
    planning.set(from: try station("Church"), to: try station("Powell"))
    planning.openTime(from: "time", now: nine)
    planning.draft = TripTimeDraft(TripTime(mode: .arrive, at: nine + 86400), now: nine)
    planning.applyTime(here: nil, problem: nil, now: nine)
    await planning.refresh(planner, world(nine))
    #expect(planning.trips(now: nine)?.trips.isEmpty == false)
    // A few seconds later, when the timetable of another day wouldn't be asked again.
    await planning.refresh(planner, .init(vehicles: [], now: nine + 5, stale: nil, hidden: .all, off: [], here: nil))
    #expect(planning.trips(now: nine + 5)?.trips.isEmpty == true)
    planning.retry()
    #expect(planning.trips(now: nine + 5) == nil && planning.empty(here: nil, problem: nil, now: nine + 5) == .finding)
  }

  @Test func findsATrainThatIsOnItsWay() async throws {
    let planner = CityPlanner(), planning = PhonePlanning()
    try await planner.setTimetable()
    planning.begin(here: nil)
    planning.set(from: CityPlanner.Place(name: "Church", detail: "", x: 779.67, y: 552.75), to: try station("Powell"))
    planning.find(here: nil, problem: nil, now: nine)
    let train = CitySnapshot.Vehicle(id: "m", destination: "Embarcadero", mode: "metro", line: "M", x: 686.67, y: 599.71, angle: 58, time: nine)
    await planning.refresh(planner, .init(vehicles: [train], now: nine, stale: nil, hidden: [], off: [], here: nil))
    let trips = try #require(planning.trips(now: nine)).trips
    let trip = try #require(trips.first { $0.rides.contains { $0.vehicleId == "m" } })
    #expect(PlanWords.Choice(trip).what == "M · No transfers")
    planning.choose(trip, origin: "row")
    let open = try #require(planning.open)
    #expect(planning.canStart(open, now: nine) && !planning.canStart(open, now: nine + PhonePlanning.old + 1))
    #expect(planning.pair(here: nil)?.to.name == "Powell")
    // With Muni hidden there is nothing to go by.
    planning.back()
    planning.show(.mixed)
    await planning.refresh(planner, .init(vehicles: [train], now: nine, stale: nil, hidden: [], off: [], here: nil))
    #expect(planning.trips(now: nine)?.trips.isEmpty == true && planning.empty(here: nil, problem: nil, now: nine) == .none("No trips by bus and rail between these places right now."))
  }

  @Test func aStartedTripReplacesTheOneInHand() throws {
    let journey = CityJourney()
    let trip = CityPlanner.Trip(legs: [], minutes: 5, walking: 0, live: true)
    // One is under way already.
    journey.begin(CityPlanner.Trip(legs: [], minutes: 9, walking: 0, live: true), .init(from: try station("Powell"), to: here), now: nine)
    journey.planning.begin(here: here)
    let before = journey.id
    journey.begin(trip, .init(from: here, to: try station("Powell")), now: nine)
    #expect(journey.phase == .active && journey.selected == trip && journey.planning.page == nil && journey.id != before)
  }
}
