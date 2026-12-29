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

  /// Church to the Ferry Building: five minutes to the platform for an M at 9:46.
  private var trip: CityPlanner.Trip {
    let ride = CityPlanner.Leg(
      kind: "ride", from: "Church", to: "Embarcadero", line: "M", mode: "metro", destination: "Embarcadero", vehicleId: "a", path: [],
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
    #expect(first.number == "8 min" && first.title == "Be at Church by 9:46" && first.kicker == "Leave in 3 min" && first.tone == .good)
    #expect(first.fallback == "Miss it? The next M is at 9:55.")
    #expect(stage(trip, TripProgress(), 170)?.kicker == "Leave now")
    let late = try #require(stage(trip, TripProgress(), 200))
    #expect(late.kicker == "Hurry" && late.tone == .hurry)
    #expect(stage(trip, TripProgress(), 400)?.kicker == "You’ll probably miss it")
  }

  @Test func movesOnFromTheWalkToTheTrainToTheDoor() throws {
    var progress = TripProgress()
    var trip = progress.advance(trip, now: start + 170, located: true)
    trip.legs[0] = walk(to: "Church", minutes: 2, metres: 150, at: start + 240)
    trip = progress.advance(trip, now: start + 240, located: true)
    #expect(progress.step == 0 && stage(trip, progress, 240)?.kicker == "On time, 1 min to spare")
    // At the station.
    trip.legs[0] = walk(to: "Church", minutes: 1, metres: 40, at: start + 400)
    trip = progress.advance(trip, now: start + 400, located: true)
    #expect(progress.step == 1 && !progress.aboard && stage(trip, progress, 400)?.title == "M toward Embarcadero")
    // It leaves, with the rider on it.
    trip = progress.advance(trip, now: start + 510, located: false)
    #expect(progress.aboard && stage(trip, progress, 510)?.number == "3 stops" && stage(trip, progress, 510)?.kicker == "Next stop: Powell")
    #expect(stage(trip, progress, 1300)?.kicker == "Get off next")
    trip = progress.advance(trip, now: start + 1420, located: false)
    #expect(progress.step == 2 && stage(trip, progress, 1420)?.title == "Walk to Ferry Building")
    trip.legs[2] = walk(to: "Ferry Building", minutes: 1, metres: 30, at: start + 1900)
    trip = progress.advance(trip, now: start + 1900, located: true)
    #expect(stage(trip, progress, 1900)?.kind == .arrived)
  }

  @Test func catchesUpAfterTheAppWasAway() {
    var progress = TripProgress()
    _ = progress.advance(trip, now: start + 1100, located: false)
    #expect(progress.step == 1 && progress.aboard)
    _ = progress.advance(trip, now: start + 1500, located: false)
    #expect(progress.step == 2)
  }

  @Test func aRiderLeftBehindGetsTheNextTrain() throws {
    var progress = TripProgress()
    var trip = trip
    trip.legs[0] = walk(to: "Church", minutes: 3, metres: 230, at: start + 495)
    trip = progress.advance(trip, now: start + 495, located: true)
    trip = progress.advance(trip, now: start + 510, located: true)
    #expect(progress.step == 0 && trip.legs[1].vehicleId == "b" && progress.notice != nil)
    #expect(stage(trip, progress, 510)?.title == "Be at Church by 9:55")
  }

  @Test func theButtonsPutItRight() {
    var progress = TripProgress()
    var trip = trip
    progress.done(in: trip)
    progress.done(in: trip)
    #expect(progress.step == 1 && progress.aboard)
    let took = progress.missed(in: &trip)
    #expect(took && !progress.aboard && trip.legs[1].vehicleId == "b" && trip.legs[1].endAt == start + 1920)
    #expect(trip.legs[1].calls?.last?.at == start + 1920)
    let again = progress.missed(in: &trip)
    #expect(!again)
    progress.done(in: trip)
    progress.done(in: trip)
    progress.back(in: trip)
    #expect(progress.step == 1 && progress.aboard)
  }

  @Test func aTrainNobodyCanSeeIsNotCountedDownTo() throws {
    var trip = trip
    trip.legs[1].vehicleId = ""
    trip.legs[1].later = nil
    let stage = try #require(stage(trip, TripProgress(), 0))
    #expect(stage.title == "Walk to Church" && stage.detail.contains("guess") && stage.fallback == nil)
  }
}
