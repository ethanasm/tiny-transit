import Foundation
import Testing
@testable import TinyTransit

/// Rides of a trip under way that an agency calls off: the website's rules, from web/src/home/called-off.test.ts.
struct TripOffTests {
  private typealias Leg = CityPlanner.Leg
  private typealias Trip = CityPlanner.Trip
  /// 9:30 AM in San Francisco.
  private let now = 1_798_651_800.0
  private let calls: [CityBus.Stop] = [("Pierce", 40.0, 5.0, 0), ("Masonic", 20, 5, 0), ("Ocean Beach", 0, 5, 0), ("Masonic", 21, 8, 1), ("Pierce", 41, 8, 1)]
    .map { .init(name: $0.0, x: $0.1, y: $0.2, direction: $0.3) }
  private var places: ServicePlaces {
    ServicePlaces(rail: CityRail(routes: [.init(line: "N", mode: "metro", color: "", paths: [[[0, 0], [50, 0], [100, 0]], [[100, 0], [50, 0], [0, 0]]], directions: [0, 1]),
                                          .init(line: "Green", mode: "bart", color: "", paths: [[[50, 0], [50, 100]], [[50, 100], [50, 0]]], directions: [1, 0])],
                                 stops: [.init(name: "16th St", x: 50, y: 0, lines: ["Green"], bart: "16TH")], labels: []),
                  bus: CityBus(routes: [.init(line: "7", name: "", paths: [], stops: calls)]))
  }

  private func ride(_ line: String, _ mode: String, _ from: (String, Double, Double), _ to: (String, Double, Double), id: String, at: Double, scheduled: Bool? = nil) -> Leg {
    var leg = Leg(kind: "ride", from: from.0, to: to.0, line: line, mode: mode, destination: "Daly City", vehicleId: id, path: [.init(x: from.1, y: from.2), .init(x: to.1, y: to.2)],
                  minutes: 10, stops: 3, wait: 0, metres: 0, startAt: at, endAt: at + 600)
    leg.scheduled = scheduled
    return leg
  }
  private func bus(id: String = "muni:1", at: Double = 600, scheduled: Bool? = nil) -> Leg {
    ride("7", "bus", ("Pierce", 40, 5), ("Ocean Beach", 0, 5), id: id, at: now + at, scheduled: scheduled)
  }
  private var train: Leg { ride("Green", "bart", ("16th St", 50, 0), ("Balboa Park", 50, 100), id: "bart:1", at: now + 1500) }

  private func service(_ trips: String = "", trains: String = "", at: Double? = nil, known: Bool = true) throws -> PublicService {
    let feed = "{\"known\":true,\"items\":[]}"
    return try JSONDecoder().decode(PublicService.self, from: Data("""
      {"generatedAt":\(at ?? now),"notices":{"muni":\(feed),"bart":\(feed)},"elevators":{"known":true,"text":"","stations":[]},
       "trips":{"time":\(now),"known":\(known)\(trips)},"trains":{"time":\(now),"known":\(known),"cancelled":[\(trains)]}}
      """.utf8))
  }
  private func skips(_ stop: String, _ index: Int, at: Double, vehicle: String? = "muni:1", line: String = "7", direction: Int = 0) -> String {
    ",\"skipping\":[{\"tripId\":\"1\",\"line\":\"\(line)\",\"serviceDay\":\"d\",\"direction\":\(direction)\(vehicle.map { ",\"vehicle\":\"\($0)\"" } ?? ""),"
      + "\"stops\":[{\"stop\":\"\(stop)\"\(line == "7" ? ",\"index\":\(index)" : ""),\"at\":\(now + at)}]}]"
  }
  private func cancelled(_ from: Double, _ to: Double) -> String {
    ",\"cancelled\":[{\"tripId\":\"1\",\"line\":\"7\",\"serviceDay\":\"d\",\"stops\":{\"Pierce\":\(now + from),\"Ocean Beach\":\(now + to)}}]"
  }

  @Test func aCancelledTrainIsThatTrainOnly() throws {
    func said(_ time: Double, _ direction: String = "1", sign: String = "Daly City", at: Double? = nil, known: Bool = true) throws -> RideSaid? {
      let trains = "{\"station\":\"16TH\",\"sign\":\"\(sign)\",\"line\":\"Green\",\"direction\":\(direction),\"time\":\(now + time)}"
      return places.said(try service(trains: trains, at: at, known: known), train, now: now)
    }
    #expect(try said(1500) == .off && said(1580, "null") == .off)
    #expect(try said(2100) == .runs && said(1500, "0") == .runs && said(1500, "null", sign: "Berryessa") == .runs)
    // An old answer, or one that isn't whole, says only what is wrong.
    #expect(try said(2100, at: now - 301) == nil && said(2100, known: false) == nil && said(1500, at: now - 3000) == .off)
    #expect(places.said(nil, train, now: now) == nil)
  }

  @Test func aCancelledBusIsToldOfByTheTimetable() throws {
    let planned = bus(id: "", scheduled: true)
    #expect(places.said(try service(cancelled(600, 1200)), planned, now: now) == .off)
    #expect(places.said(try service(cancelled(840, 1440)), planned, now: now) == .runs)
    // The other way, and a live bus, which runs whatever else doesn't.
    #expect(places.said(try service(cancelled(600, 0)), planned, now: now) == .runs)
    #expect(places.said(try service(cancelled(600, 1200)), bus(), now: now) == .runs)
  }

  @Test func aCancelledBusIsKnownByItsPackedTimesToo() throws {
    let key = try #require(places.keys["7"])
    func cancelled(_ at: Double) -> String { ",\"cancelled\":[{\"tripId\":\"1\",\"line\":\"7\",\"serviceDay\":\"d\",\"due\":[\(key),0,\(now + at),30,30]}]" }
    #expect(places.said(try service(cancelled(600)), bus(id: "", scheduled: true), now: now) == .off)
    #expect(places.said(try service(cancelled(840)), bus(id: "", scheduled: true), now: now) == .runs)
  }

  @Test func aBusSkipsWhereTheyGetOnOrOff() throws {
    func said(_ trips: String, _ leg: Leg) throws -> RideSaid? { places.said(try service(trips), leg, now: now) }
    #expect(try said(skips("Pierce", 0, at: 200), bus()) == .skips(["Pierce"]))
    #expect(try said(skips("Ocean Beach", 2, at: 1000), bus()) == .skips(["Ocean Beach"]))
    // Another bus, the stop across the street, and the next trip of this one.
    #expect(try said(skips("Pierce", 0, at: 200, vehicle: "muni:2"), bus()) == .runs)
    #expect(try said(skips("Pierce", 4, at: 200), bus()) == .runs)
    #expect(try said(skips("Pierce", 0, at: 4200), bus()) == nil)
    #expect(try said(skips("Pierce", 0, at: 200, vehicle: nil), bus()) == nil)
    #expect(try said(skips("Pierce", 0, at: 600, vehicle: nil), bus(id: "", scheduled: true)) == .skips(["Pierce"]))
    // A train's two platforms have one name.
    let metro = ride("N", "metro", ("Duboce", 10, 0), ("Civic Center", 90, 0), id: "muni:1", at: now + 600)
    #expect(try said(skips("Duboce", 0, at: 600, line: "N", direction: 0), metro) == .skips(["Duboce"]))
    #expect(try said(skips("Duboce", 0, at: 600, line: "N", direction: 1), metro) == .runs)
  }

  @Test func aBusIsDueByItsOwnTimes() throws {
    let key = Double(try #require(places.keys["7"]))
    func vehicle(_ due: [Double?]?, later: [Double?]? = nil) -> CitySnapshot.Vehicle {
      var it = CitySnapshot.Vehicle(id: "muni:1", destination: nil, mode: "bus", line: "7", x: 0, y: 0, angle: 0, time: now)
      it.due = due
      it.later = later.map { CitySnapshot.Vehicle.LaterTrip(direction: 0, due: $0) }
      return it
    }
    // Packed: the line, the first stop's place and time, then tens of seconds to each after it.
    #expect(places.due(bus(), on: vehicle([key, 0, now + 700, 30])) == now + 700)
    #expect(places.due(bus(), on: vehicle([key, 1, now + 60])) == nil)
    // Still on the trip before the rider's.
    #expect(places.due(bus(), on: vehicle([key, 2, now + 60], later: [key, 0, now + 640])) == now + 640)
    var metro = CitySnapshot.Vehicle(id: "bart:1", destination: nil, mode: "bart", line: "Green", x: 0, y: 0, angle: 0, time: now)
    metro.stops = ["16th St": now + 1510]
    #expect(places.due(train, on: metro) == now + 1510)
  }

  private func marked(_ trip: Trip, _ progress: TripProgress, before: [TripOff] = [], at: Double? = nil, due: Double? = nil, _ said: RideSaid?) -> [TripOff] {
    TripOff.marked(trip, progress, before, now: at ?? now, said: { $0.line == "7" ? said : .runs }, due: { $0.line == "7" ? due : nil })
  }

  @Test func whatIsCalledOffStaysSoUntilItIsSeenToRun() {
    let trip = Trip(legs: [bus(), train], minutes: 35, walking: 0, live: true)
    let off = marked(trip, TripProgress(), .off)
    #expect(off == [TripOff(step: 0, vehicleId: "muni:1", at: now + 600)])
    #expect(TripOff.at(0, trip, TripProgress(), off) != nil && TripOff.at(1, trip, TripProgress(), off) == nil)
    #expect(marked(trip, TripProgress(), before: off, nil) == off && marked(trip, TripProgress(), before: off, .runs) == off)
    #expect(marked(trip, TripProgress(), before: off, due: now + 600, .runs).isEmpty)
    // The clock takes nobody along.
    var waits = TripProgress()
    _ = waits.advance(trip, now: now + 700, here: nil, asks: true, off: [0])
    #expect(!waits.aboard)
    // They say that they are on it.
    #expect(TripOff.at(0, trip, TripProgress(step: 0, aboard: true, sure: true), off) == nil)
  }

  @Test func aRideBehindThemIsNeverCalledOff() {
    let trip = Trip(legs: [bus(), train], minutes: 35, walking: 0, live: true), off = marked(trip, TripProgress(), .off)
    #expect(TripOff.first(trip, TripProgress(), off) == 0)
    #expect(TripOff.first(trip, TripProgress(step: 1, aboard: false, sure: false), off) == nil)
  }

  /// They say that they are on one that was called off, and get off it, before the next look at the trip.
  @Test @MainActor func theTripGoesOnFromARideThatRanAfterAll() throws {
    let defaults = try #require(UserDefaults(suiteName: "off \(UUID().uuidString)")), journey = CityJourney(defaults: defaults)
    let trip = Trip(legs: [bus(), train], minutes: 35, walking: 0, live: true)
    journey.asks = true
    KeptTrip(id: "a", from: .init(name: "Pierce", detail: "", x: 40, y: 5), to: .init(name: "Balboa Park", detail: "", x: 50, y: 100), trip: trip, step: 0, aboard: false, sure: false, off: false,
             calledOff: marked(trip, TripProgress(), .off)).save(defaults)
    journey.restore(now: now)
    #expect(journey.offWords == "\(clockAndHalf(now + 600)) bus canceled" && journey.warning?.waits == true)
    #expect(journey.press(.board, now: now + 600) && journey.offWords == nil && journey.warning == nil)
    #expect(journey.press(.exit, now: now + 700) && journey.offWords == nil && journey.warning == nil && journey.off(0) == nil)
  }

  /// "Getting off" pressed too early on the last ride.
  @Test @MainActor func undoPutsTheRiderBackOnTheLastRide() throws {
    let defaults = try #require(UserDefaults(suiteName: "undo \(UUID().uuidString)")), journey = CityJourney(defaults: defaults)
    journey.asks = true
    KeptTrip(id: "a", from: .init(name: "Pierce", detail: "", x: 40, y: 5), to: .init(name: "Ocean Beach", detail: "", x: 1, y: 5),
             trip: Trip(legs: [bus()], minutes: 10, walking: 0, live: true), step: 0, aboard: false, sure: false, off: false).save(defaults)
    journey.restore(now: now)
    #expect(journey.press(.board, now: now + 600) && journey.press(.exit, now: now + 700) && journey.off)
    journey.stepBack()
    #expect(!journey.off && journey.progress.aboard)
    journey.stepBack()
    #expect(!journey.progress.aboard && journey.phase == .active)
  }

  @Test func aboardOneThatSkipsTheirExit() {
    let trip = Trip(legs: [bus(at: -120)], minutes: 10, walking: 0, live: true), on = TripProgress(step: 0, aboard: true, sure: false)
    let off = marked(trip, on, .skips(["Ocean Beach"]))
    #expect(TripOff.exit(trip, on, off) == "Ocean Beach" && TripOff.at(0, trip, on, off) == nil)
    #expect(marked(trip, on, before: off, nil) == off && marked(trip, on, before: off, .runs).isEmpty)
    // The clock can't have taken them from a stop that it skips.
    #expect(TripOff.exit(trip, on, marked(trip, on, .skips(["Pierce"]))) == nil && !marked(trip, on, .skips(["Pierce"])).isEmpty)
  }

  @Test func anotherIsOfferedAndTheirsStays() async throws {
    let first = bus(at: -60), trip = Trip(legs: [first, train], minutes: 35, walking: 0, live: true)
    var later = train
    (later.vehicleId, later.startAt, later.endAt) = ("bart:2", now + 2400, now + 3000)
    let latest = Trip(legs: [first, later], minutes: 50, walking: 0, live: true)
    let (own, change) = await TripChange.keepingOwn(trip, latest: latest, step: 0, now: now, off: [1], seen: { _ in true }, alone: { _ in nil })
    #expect(own.legs == trip.legs)
    let it = try #require(change)
    #expect(it.off && it.step == 1 && it.arrive == first.endAt && it.trip == latest)
    // A sooner one of another line, and then that one has gone too.
    let blue = CityPlanner.Boarding(vehicleId: "bart:3", startAt: now + 1800, endAt: now + 2400, line: "Blue")
    let sooner = await TripChange.keepingOwn(trip, latest: latest, step: 0, now: now, off: [1], seen: { _ in true }, alone: { ask in
      var leg = ask
      leg.later = [blue]
      return leg
    })
    #expect(sooner.change?.trip?.legs[1].line == "Blue")
    let past = try #require(sooner.change?.current(TripProgress(), now: now + 1900))
    #expect(past.off && past.trip == nil)
    // None at all.
    let none = await TripChange.keepingOwn(trip, latest: Trip(legs: [first, train.unseen], minutes: 0, walking: 0, live: false), step: 0, now: now, off: [1], seen: { _ in true }, alone: { _ in nil })
    #expect(none.change?.off == true && none.change?.trip == nil)
  }

  @Test func saysWhatIsCalledOff() {
    #expect(PhoneTrip.off(train, skips: nil) == "\(clockAndHalf(now + 1500)) train canceled")
    #expect(PhoneTrip.off(bus(), skips: "Pierce") == "\(clockAndHalf(now + 600)) bus skips Pierce")
    let trip = Trip(legs: [bus()], minutes: 20, walking: 0, live: true)
    let card = CityActivity(id: "a", trip: trip, progress: TripProgress(), now: now, clock: ServerClock(monotonic: { 0 }, wall: { 0 }), styles: [:], phone: true,
                            warning: .init(first: "9:40 AM bus canceled", second: "Open Tiny Transit for another", waits: true))
    #expect(card?.state.city?.now.first == "9:40 AM bus canceled" && card?.state.city?.next == nil)
    #expect(card?.state.city?.now.off == true && card?.state.city?.now.badge.isEmpty == false)
    // The same again is no update.
    #expect(card.map { $0.state.matches($0.state) } == true)
  }
}
