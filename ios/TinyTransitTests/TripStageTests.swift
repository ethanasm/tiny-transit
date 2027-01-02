import Testing
@testable import TinyTransit

/// What a trip in progress asks of the rider, from the door to the destination.
struct TripStageTests {
  /// 9:38 in San Francisco.
  private let start = 1798565880.0

  private func walk(to: String, minutes: Int, metres: Double, at: Double) -> CityPlanner.Leg {
    CityPlanner.Leg(kind: "walk", from: "", to: to, line: "", mode: "", destination: "", vehicleId: "", path: [],
                    minutes: minutes, stops: 0, wait: 0, metres: metres, startAt: at, endAt: at + Double(minutes * 60))
  }

  /// Off to one side of the line, which runs along y = 0.
  private let home = CityPlanner.Point(x: 0, y: 30)

  /// Church to the Ferry Building: five minutes to the platform for an M at 9:46.
  private var trip: CityPlanner.Trip {
    let ride = CityPlanner.Leg(
      kind: "ride", from: "Church", to: "Embarcadero", line: "M", mode: "metro", destination: "Embarcadero", vehicleId: "a",
      path: [.init(x: 0, y: 0), .init(x: 400, y: 0)],
      minutes: 15, stops: 3, wait: 3, metres: 0, startAt: start + 480, endAt: start + 1380, platform: 1, predicted: true,
      calls: [.init(name: "Powell", at: start + 1080), .init(name: "Montgomery", at: start + 1260), .init(name: "Embarcadero", at: start + 1380)],
      later: [.init(vehicleId: "b", startAt: start + 1020, endAt: start + 1920)])
    return CityPlanner.Trip(legs: [walk(to: "Church", minutes: 4, metres: 257, at: start + 180), ride,
                                   walk(to: "Ferry Building", minutes: 10, metres: 756, at: start + 1380)],
                            minutes: 33, walking: 14, live: true)
  }

  private func stage(_ trip: CityPlanner.Trip, _ progress: TripProgress, _ seconds: Double) -> TripStage? {
    TripStage.of(trip, progress, now: start + seconds, badge: \.line)
  }

  @Test func countsDownToBeingAtTheStation() throws {
    let first = try #require(stage(trip, TripProgress(), 0))
    #expect(first.number == "7 min" && first.title == "Be at Church by 9:45" && first.kicker == "Leave in 3 min" && first.tone == .good)
    #expect(first.detail == "4 min walk · M leaves at 9:46")
    #expect(first.fallback == "Miss it? The next M is at 9:55.")
    #expect(stage(trip, TripProgress(), 170)?.kicker == "Leave now")
    // Nobody knows where they are, so they are taken to have left on time.
    #expect(stage(trip, TripProgress(), 400)?.kicker == "You should be on your way")
    // The phone says that they haven't.
    var progress = TripProgress()
    var late = trip
    for (at, kicker) in [(200.0, "Hurry"), (320, "You’ll probably miss it")] {
      late.legs[0].endAt = start + at + 240
      late = progress.advance(late, now: start + at, here: home)
      let now = try #require(stage(late, progress, at))
      #expect(now.kicker == kicker && now.tone == .hurry)
    }
  }

  @Test func oldTimesAreNotGreen() throws {
    let stage = TripStage.of(trip, TripProgress(), now: start, fresh: false, badge: \.line)
    let old = try #require(stage)
    #expect(old.kicker == "Leave in 3 min" && old.tone == .plain)
    #expect(old.detail == "4 min walk · M leaves at 9:46 · Updating…")
  }

  @Test func bartTimesAreEstimates() throws {
    var bart = trip
    (bart.legs[1].line, bart.legs[1].mode) = ("Y", "bart")
    let walk = try #require(stage(bart, TripProgress(), 0))
    #expect(walk.number == "~7 min" && walk.kicker == "Leave in ~3 min" && walk.tone == .plain)
    #expect(TripStage.spoken(walk.kicker) == "Leave in about 3 min")
    #expect(walk.detail == "4 min walk · Y leaves at 9:46 · Estimated")
    var progress = TripProgress()
    progress.step = 1
    #expect(stage(trip, progress, 300)?.kicker == "Live" && stage(trip, progress, 300)?.number == "3 min")
    let wait = try #require(stage(bart, progress, 300))
    #expect(wait.number == "~3 min" && wait.kicker == "Estimated" && wait.tone == .plain)
    #expect(stage(bart, progress, 460)?.number == "Now")
    progress.aboard = true
    let ride = try #require(stage(bart, progress, 1300))
    #expect(ride.kicker == "Get off next" && ride.number == "~1 min" && ride.detail.hasSuffix(" · Estimated"))
    #expect(TripStage.certainty(bart, fresh: true) == "Estimated" && TripStage.certainty(bart, fresh: false) == "Updating…")
    // Muni's are its own predictions, and stay live.
    #expect(TripStage.certainty(trip, fresh: true) == "Live")
    // One BART ride makes the whole trip an estimate.
    bart.legs.insert(trip.legs[1], at: 1)
    #expect(TripStage.certainty(bart, fresh: true) == "Estimated")
  }

  @Test func saysWhereTheTrainIs() throws {
    var ride = trip.legs[1]
    #expect(ride.trainNow(aboard: false, now: start, badge: "M") == nil)
    ride.train = .init(where: "Between Forest Hill and Castro", away: 2, time: start - 70, path: [.init(x: -90, y: 0), .init(x: 0, y: 0)])
    let coming = try #require(ride.trainNow(aboard: false, now: start, badge: "M"))
    #expect(coming.title == "Between Forest Hill and Castro" && coming.detail == "M is 2 stops away · seen 1 min ago")
    ride.train?.away = 0
    ride.train?.estimated = true
    #expect(ride.trainNow(aboard: false, now: start - 60, badge: "Y")?.detail == "Y is at your stop · estimated just now")
    ride.train = .init(where: "Hasn’t started this trip yet", time: start, waiting: true, path: [])
    #expect(ride.trainNow(aboard: false, now: start, badge: "M")?.detail == "Where the M is")
    ride.train?.finishing = true
    #expect(ride.trainNow(aboard: false, now: start, badge: "M")?.detail == "M is on another trip first · seen just now")
    #expect(ride.unseen.train == nil)
  }

  @Test func aWalkToATrainShowsTheWayItComes() {
    var ride = trip.legs[1]
    ride.train = .init(where: "At Castro", away: 1, time: start, path: [.init(x: -90, y: 0), .init(x: 0, y: 0)])
    #expect(ride.coming.path == [.init(x: 0, y: 0)] && ride.coming.to == "Church" && ride.coming.vehicleId == "a")
    #expect(CityPlanner.Trip(legs: [trip.legs[0], ride.coming], minutes: 4, walking: 4, live: true).approach == ride.train?.path)
  }

  @Test func aRideTakesAsLongAsItsClockTimesSay() {
    var ride = trip.legs[1]
    // 9:46:05 to 9:52:55.
    (ride.startAt, ride.endAt, ride.minutes) = (start + 485, start + 895, 7)
    #expect(ride.shownMinutes == 6)
  }

  @Test func aLateTrainsStopsAreLeftUntilItCanHaveGotThere() throws {
    var progress = TripProgress()
    var trip = progress.advance(trip, now: start + 510, here: nil)
    #expect(progress.step == 1 && progress.aboard)
    // Past every time, but last seen short of Montgomery.
    trip.legs[1].calls?[1].by = start + 1450
    trip.legs[1].calls?[2].by = start + 1560
    trip = progress.advance(trip, now: start + 1430, here: nil)
    #expect(progress.step == 1 && stage(trip, progress, 1430)?.number == "2 stops")
    #expect(stage(trip, progress, 1430)?.kicker == "Next stop: Montgomery")
    #expect(stage(trip, progress, 1500)?.kicker == "Get off next")
    #expect(stage(trip, progress, 1500)?.number == "1 stop")
    #expect(stage(trip, progress, 1500)?.detail.hasPrefix("Was due at ") == true)
    trip = progress.advance(trip, now: start + 1581, here: nil)
    #expect(progress.step == 2)
  }

  @Test func movesOnFromTheWalkToTheTrainToTheDoor() throws {
    var progress = TripProgress()
    var trip = progress.advance(trip, now: start + 170, here: home)
    trip.legs[0] = walk(to: "Church", minutes: 2, metres: 150, at: start + 240)
    trip = progress.advance(trip, now: start + 240, here: home)
    #expect(progress.step == 0 && stage(trip, progress, 240)?.kicker == "On time, 1 min to spare")
    // At the station.
    trip.legs[0] = walk(to: "Church", minutes: 1, metres: 40, at: start + 400)
    trip = progress.advance(trip, now: start + 400, here: home)
    #expect(progress.step == 1 && !progress.aboard && stage(trip, progress, 400)?.title == "M toward Embarcadero")
    // It leaves, with the rider on it.
    trip = progress.advance(trip, now: start + 510, here: nil)
    #expect(progress.aboard && stage(trip, progress, 510)?.number == "3 stops" && stage(trip, progress, 510)?.kicker == "Next stop: Powell")
    #expect(stage(trip, progress, 1300)?.kicker == "Get off next")
    trip = progress.advance(trip, now: start + 1420, here: nil)
    #expect(progress.step == 2 && stage(trip, progress, 1420)?.title == "Walk to Ferry Building")
    trip.legs[2] = walk(to: "Ferry Building", minutes: 1, metres: 30, at: start + 1900)
    trip = progress.advance(trip, now: start + 1900, here: home)
    #expect(stage(trip, progress, 1900)?.kind == .arrived)
  }

  @Test func catchesUpAfterTheAppWasAway() {
    var progress = TripProgress()
    _ = progress.advance(trip, now: start + 1100, here: nil)
    #expect(progress.step == 1 && progress.aboard)
    _ = progress.advance(trip, now: start + 1500, here: nil)
    #expect(progress.step == 2)
  }

  @Test func aRiderLeftBehindGetsTheNextTrain() throws {
    var progress = TripProgress()
    var trip = trip
    trip.legs[0] = walk(to: "Church", minutes: 3, metres: 230, at: start + 495)
    trip = progress.advance(trip, now: start + 495, here: home)
    trip = progress.advance(trip, now: start + 510, here: home)
    #expect(progress.step == 0 && trip.legs[1].vehicleId == "b" && progress.notice != nil)
    #expect(stage(trip, progress, 510)?.title == "Be at Church by 9:54")
  }

  @Test func aRiderWhoCouldHaveRunForItIsOnIt() {
    // Two or four minutes' walk away 50 s before it left, and now some way along the line.
    for (minutes, caught) in [(2, true), (4, false)] {
      var progress = TripProgress()
      var trip = trip
      trip.legs[0] = walk(to: "Church", minutes: minutes, metres: 150, at: start + 430)
      trip = progress.advance(trip, now: start + 430, here: home)
      trip = progress.advance(trip, now: start + 510, here: .init(x: 90, y: 2))
      #expect(progress.aboard == caught && trip.legs[1].vehicleId == (caught ? "a" : "b"))
    }
  }

  @Test func aRiderStillWalkingLongAfterwardsMissedIt() {
    var trip = trip
    trip.legs[0] = walk(to: "Church", minutes: 4, metres: 257, at: start + 600)
    var progress = TripProgress()
    let next = progress.advance(trip, now: start + 600, here: home)
    #expect(progress.step == 0 && next.legs[1].vehicleId == "b")
    // With no other train in sight it says so.
    trip.legs[1].later = nil
    progress = TripProgress()
    let none = progress.advance(trip, now: start + 600, here: home)
    #expect(progress.step == 0 && !none.legs[1].tracked && progress.notice?.contains("no other is in sight") == true)
    // Far from the station, but along the line: they are on it.
    progress = TripProgress()
    _ = progress.advance(trip, now: start + 600, here: .init(x: 90, y: 2))
    #expect(progress.step == 1 && progress.aboard)
  }

  @Test func theNextTrainCanBeOfAnotherLine() throws {
    var trip = trip
    let k = CityPlanner.Boarding(
      vehicleId: "k", startAt: start + 540, endAt: start + 1500, line: "K", destination: "Embarcadero Station",
      path: [.init(x: 0, y: 1), .init(x: 400, y: 1)], minutes: 16, stops: 4, metres: 100, predicted: true,
      calls: [.init(name: "Embarcadero", at: start + 1500)])
    let late = try #require(trip.legs[1].later?.first)
    trip.legs[1].later = [k, late]
    #expect(stage(trip, TripProgress(), 0)?.fallback == "Miss it? The K is at 9:47.")
    // Four minutes away as the M leaves, there is no making the K a minute later.
    trip.legs[0] = walk(to: "Church", minutes: 4, metres: 257, at: start + 503)
    var progress = TripProgress()
    let walking = progress.advance(trip, now: start + 503, here: home)
    #expect(walking.legs[1].vehicleId == "b" && walking.legs[1].line == "M")
    #expect(progress.notice == "You missed that one. This is the next M.")
    // On the platform, the K is next.
    progress = TripProgress()
    trip = progress.done(in: trip, now: start + 480)
    let took = progress.missed(in: &trip, now: start + 490)
    let ride = trip.legs[1]
    #expect(took && ride.vehicleId == "k" && ride.line == "K" && ride.destination == "Embarcadero Station")
    #expect(ride.stops == 4 && ride.minutes == 16 && ride.calls?.last?.at == start + 1500 && ride.later == [late])
  }

  @Test func aRiderWalkingAlongTheLineStillMissesIt() {
    var trip = trip
    var progress = TripProgress()
    for at in [488.0, 503] {
      trip.legs[0] = walk(to: "Church", minutes: 4, metres: 257, at: start + at)
      trip = progress.advance(trip, now: start + at, here: .init(x: 25, y: 2))
    }
    #expect(progress.step == 0 && trip.legs[1].vehicleId == "b")
  }

  @Test func waitsForTheirPlaceOnComingBack() {
    var trip = trip
    var progress = TripProgress()
    trip = progress.advance(trip, now: start + 600, here: nil, locating: true)
    #expect(progress.step == 0)
    trip.legs[0] = walk(to: "Church", minutes: 4, metres: 257, at: start + 615)
    trip = progress.advance(trip, now: start + 615, here: home)
    #expect(progress.step == 0 && trip.legs[1].vehicleId == "b")
  }

  @Test func theLastWalkStartsWhenTheRiderGetsOff() {
    var progress = TripProgress()
    var trip = progress.advance(trip, now: start + 1500, here: nil)
    progress.back(in: trip)
    trip = progress.done(in: trip, now: start + 1900)
    #expect(progress.step == 2 && trip.legs[2].startAt == start + 1900 && trip.legs[2].endAt == start + 2500)
  }

  @Test func dropsTheNoticeOnceAnotherTrainIsInSight() {
    var trip = trip
    trip.legs[0] = walk(to: "Church", minutes: 4, metres: 257, at: start + 600)
    trip.legs[1].later = nil
    var progress = TripProgress()
    let caught = trip.legs[1]
    trip = progress.advance(trip, now: start + 600, here: home)
    #expect(progress.notice != nil)
    trip.legs[1] = caught
    trip.legs[1].startAt = start + 1300
    _ = progress.advance(trip, now: start + 615, here: home)
    #expect(progress.notice == nil)
  }

  @Test func theButtonsPutItRight() {
    var progress = TripProgress()
    var trip = trip
    trip = progress.done(in: trip, now: start)
    #expect(!progress.canMiss(in: trip, now: start + 400) && progress.canMiss(in: trip, now: start + 490))
    trip = progress.done(in: trip, now: start)
    #expect(progress.step == 1 && progress.aboard && progress.sure)
    let took = progress.missed(in: &trip, now: start + 490)
    #expect(took && !progress.aboard && trip.legs[1].vehicleId == "b" && trip.legs[1].endAt == start + 1920)
    #expect(trip.legs[1].calls?.last?.at == start + 1920)
    let again = progress.missed(in: &trip, now: start + 490)
    #expect(!again)
    trip = progress.done(in: trip, now: start)
    trip = progress.done(in: trip, now: start)
    progress.back(in: trip)
    #expect(progress.step == 1 && progress.aboard)
  }

  @Test func goingBackIsNotUndoneByTheClock() {
    var progress = TripProgress()
    var trip = progress.advance(trip, now: start + 600, here: nil)
    #expect(progress.aboard && !progress.sure && progress.canMiss(in: trip, now: start + 600))
    progress.back(in: trip)
    trip = progress.advance(trip, now: start + 615, here: nil)
    #expect(!progress.aboard && progress.canMiss(in: trip, now: start + 615))
    // The next train is another matter.
    _ = progress.missed(in: &trip, now: start + 490)
    trip = progress.advance(trip, now: start + 1100, here: nil)
    #expect(progress.aboard)
    // Nor is going back from the last walk.
    trip = progress.advance(trip, now: start + 2000, here: nil)
    #expect(progress.step == 2)
    progress.back(in: trip)
    trip = progress.advance(trip, now: start + 2015, here: nil)
    #expect(progress.step == 1 && progress.aboard)
  }

  @Test func aTripCanEndWithTheRide() throws {
    let ride = CityPlanner.Trip(legs: [trip.legs[1]], minutes: 15, walking: 0, live: true)
    var progress = TripProgress()
    let on = progress.advance(ride, now: start + 1300, here: nil)
    #expect(progress.aboard && stage(on, progress, 1300)?.done == "Finish")
    #expect(stage(on, progress, 1390)?.kind == .ride && stage(on, progress, 1420)?.kind == .arrived)
  }

  @Test func aTrainNobodyCouldSeeRunsFromWhenItIsBoarded() throws {
    var trip = trip
    trip.legs[1] = trip.legs[1].unseen
    var progress = TripProgress()
    trip = progress.done(in: trip, now: start + 300)
    trip = progress.done(in: trip, now: start + 600)
    #expect(progress.aboard && trip.legs[1].endAt == start + 1500)
    let on = try #require(stage(trip, progress, 600))
    #expect(on.kicker == "On the M" && on.number == "~15 min" && on.detail.contains("guess"))
  }

  @Test func aTrainNobodyCanSeeIsNotCountedDownTo() throws {
    var trip = trip
    trip.legs[1].vehicleId = ""
    trip.legs[1].later = nil
    let guess = try #require(stage(trip, TripProgress(), 0))
    #expect(guess.title == "Walk to Church" && guess.detail.contains("guess") && guess.fallback == nil)
  }

  /// The same trip by a bus that is on the timetable only.
  private var bus: CityPlanner.Trip {
    var legs = trip.legs
    (legs[1].line, legs[1].mode, legs[1].vehicleId, legs[1].scheduled, legs[1].predicted) = ("22", "bus", "", true, nil)
    (legs[1].calls, legs[1].later) = (nil, nil)
    return CityPlanner.Trip(legs: legs, minutes: 33, walking: 14, live: false)
  }

  @Test func aTripOnTheTimetableSaysWhenToLeave() throws {
    #expect(bus.planned == start + 180 && trip.planned == nil)
    #expect(TripStage.certainty(bus, fresh: true) == "Scheduled")
    let first = try #require(stage(bus, TripProgress(), 0))
    #expect(first.kicker != "Leave now" && first.title == "Be at Church by 9:45" && first.tone == .plain)
  }

  @Test func aBusIsNoTrain() throws {
    var progress = TripProgress()
    _ = progress.done(in: bus, now: start + 400)
    _ = progress.done(in: bus, now: start + 480)
    let riding = try #require(stage(bus, progress, 500))
    #expect(riding.kind == .ride && riding.done == "I’m off the 22")
  }
}
