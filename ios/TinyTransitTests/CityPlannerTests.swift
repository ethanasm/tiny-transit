import CoreLocation
import Foundation
import Testing
@testable import TinyTransit

/// Exercise the bundled planner through the same JSCore boundary as the app.
@MainActor
struct CityPlannerTests {
  private let church = CityRail.Stop(name: "Church", x: 779.67, y: 552.75, lines: ["K", "L", "M"])
  private let vehicles: [CitySnapshot.Vehicle] = [
    .init(id: "m", destination: "Embarcadero", mode: "metro", line: "M", x: 686.67, y: 599.71, angle: 58, time: 1000),
    .init(id: "k", destination: "Balboa Park", mode: "metro", line: "K", x: 835, y: 511, angle: 235, time: 1000),
    .init(id: "gone", destination: "Embarcadero", mode: "metro", line: "M", x: 835, y: 511, angle: 55, time: 1000),
  ]

  @Test func stationDirectionFiltersTheListAndTheMapTogether() async throws {
    let journey = CityJourney()
    await journey.refresh(stop: church, vehicles: vehicles, now: 1000)
    let board = try #require(journey.board)
    #expect(board.directions.count == 2)
    #expect(board.directions.first?.name == "Downtown")
    #expect(Set(journey.arrivals.map(\.id)) == ["m", "k"])
    #expect(journey.visibleVehicles(vehicles).map(\.key) == ["m", "k"])
    journey.direction = 0
    #expect(journey.arrivals.map(\.id) == ["m"])
    #expect(journey.visibleVehicles(vehicles).map(\.key) == ["m"])
    journey.direction = 1
    #expect(journey.visibleVehicles(vehicles).map(\.key) == ["k"])
    await journey.refresh(stop: church, vehicles: vehicles, now: 1700)
    #expect(journey.arrivals.isEmpty)
    #expect(journey.visibleVehicles(vehicles).isEmpty)
    journey.resetBoard()
    #expect(journey.direction == nil)
    #expect(journey.visibleVehicles(vehicles) == vehicles)
  }

  @Test func listsWhatLeavesAroundTheRider() async throws {
    let journey = CityJourney()
    let here = try #require(try await journey.planner.locate(LatLon(lat: 37.7675, lon: -122.431)))
    let train = CitySnapshot.Vehicle(id: "near", destination: "Embarcadero", mode: "metro", line: "M", x: 543, y: 685, angle: 55, time: 1000)
    let stops = try await journey.planner.nearby(here, vehicles: [train], now: 1000)
    let stop = try #require(stops.first)
    #expect(stops.count == 1 && stop.name == "Church" && stop.walk > 0)
    let line = try #require(stop.lines.first)
    #expect(line.times.map(\.id) == ["near"])
    #expect(line.leave < line.times[0].minutes)
    #expect(try await journey.planner.nearby(here, vehicles: [train], now: 1000, hidden: .all).isEmpty)
    // Without a place on the map there is no list, rather than an empty one.
    await journey.refreshNearby(vehicles: [train], now: 1000)
    #expect(journey.nearby == nil)
  }

  @Test func onlyTheNewHomeCountsToTheDepartureItself() async throws {
    let journey = CityJourney()
    let here = try #require(try await journey.planner.locate(LatLon(lat: 37.7675, lon: -122.431)))
    let train = CitySnapshot.Vehicle(id: "near", destination: "Embarcadero", mode: "metro", line: "M", x: 543, y: 685, angle: 55, time: 1000)
    await journey.useTimetable()
    #expect(journey.timetable)
    journey.location.place = here
    for departures in [true, false, true] {
      await journey.refreshNearby(vehicles: [train], now: 1000, departures: departures)
      let stop = try #require(journey.nearby?.first { $0.name == "Church" })
      let line = try #require(stop.lines.first { $0.times.contains { $0.id == "near" } })
      let time = try #require(line.times.first { $0.id == "near" })
      if departures { #expect(time.minutes - line.leave <= 1) } else { #expect(stop.walk > 0 && time.minutes - line.leave >= stop.walk) }
    }
  }

  @Test func listsWhatLeavesWhereTheMapWasMovedTo() async throws {
    let journey = CityJourney()
    let train = CitySnapshot.Vehicle(id: "near", destination: "Embarcadero", mode: "metro", line: "M", x: 543, y: 685, angle: 55, time: 1000)
    // Where the map opens says nothing.
    await journey.mapRested(at: .init(x: 600, y: 600), scale: 3)
    #expect(journey.look.place == nil)
    await journey.mapRested(at: CityPlanner.Point(x: church.x, y: church.y), scale: 3)
    #expect(journey.look.place?.name == "Church")
    await journey.refreshNearby(vehicles: [train], now: 1000)
    #expect(journey.nearbyPlace?.name == "Church")
    let line = try #require(journey.nearby?.first?.lines.first)
    // No walk is taken off, but `leave` is rounded down and `minutes` isn't.
    #expect(line.times[0].minutes - line.leave <= 1)
    // Back on the rider, it is their list again.
    journey.location.place = try await journey.planner.locate(LatLon(lat: 37.7675, lon: -122.431))
    let here = try #require(journey.location.place)
    await journey.mapRested(at: here.point, scale: 3)
    #expect(journey.look.place == nil)
  }

  @Test func listsBARTTrainsThatAreNotOnTheMapYet() async throws {
    let json = #"{"vehicles":[],"upcoming":[{"id":"bart:1","line":"Yellow","direction":0,"destination":"Antioch","time":1000,"stops":{"Montgomery":1840,"Embarcadero":1900}}]}"#
    let feed = try JSONDecoder().decode(CitySnapshot.self, from: Data(json.utf8))
    // The map draws `vehicles` alone.
    #expect(feed.vehicles.isEmpty)
    let trains = feed.upcoming.map(\.vehicle)
    let journey = CityJourney()
    let here = try #require(try await journey.planner.locate(LatLon(lat: 37.793, lon: -122.3965)))
    // Embarcadero is the last stop on the map, not of the trip.
    let stop = try #require(try await journey.planner.nearby(here, vehicles: trains, now: 1000).first)
    #expect(stop.name == "Embarcadero" && stop.lines.first?.times.map(\.id) == ["bart:1"])
    let rail = try BundleData.decode(CityRail.self, "sf/rail.json")
    let platform = try #require(rail.stops.first { $0.name == "Montgomery" })
    await journey.refresh(stop: platform, vehicles: trains, now: 1000)
    #expect(journey.arrivals.map(\.minutes) == [14])
    // A server that doesn't send them yet.
    #expect(try JSONDecoder().decode(CitySnapshot.self, from: Data(#"{"vehicles":[]}"#.utf8)).upcoming.isEmpty)
  }

  @Test func aFailedLocationUpdateKeepsThePlace() {
    let location = CityLocation(), manager = CLLocationManager()
    location.setActive(true)
    location.locationManager(manager, didFailWithError: CLError(.locationUnknown))
    #expect(location.message != nil && location.unfound)
    // Back in the app, it looks afresh.
    location.setActive(false)
    location.setActive(true)
    #expect(location.message == nil && !location.unfound)
    location.locationManager(manager, didFailWithError: CLError(.locationUnknown))
    location.locationManager(manager, didUpdateLocations: [CLLocation(latitude: 37.7675, longitude: -122.431)])
    #expect(location.message == nil && !location.unfound)
    location.place = .init(name: "My location", detail: "", x: 768, y: 556)
    location.locationManager(manager, didFailWithError: CLError(.locationUnknown))
    #expect(location.fix != nil && location.place != nil && location.message == nil)
    location.locationManager(manager, didFailWithError: CLError(.denied))
    #expect(location.fix == nil && location.place == nil && location.message != nil && !location.unfound)
    location.setActive(false)
  }

  @Test func busStopsHaveBoardsAndJoinTheListAroundTheRider() async throws {
    let bus = try BundleData.decode(CityBus.self, "sf/bus.json")
    let rail = try BundleData.decode(CityRail.self, "sf/rail.json")
    let journey = CityJourney()
    try await journey.planner.setBuses(bus)
    let near = { (at: Double) in
      CitySnapshot.Vehicle(id: "b", destination: "Transit Center", mode: "bus", line: "38R", x: 330, y: 453, angle: 90, time: at, direction: 1)
    }
    let here = try #require(try await journey.planner.locate(LatLon(lat: 37.78, lon: -122.48)))
    let stops = try await journey.planner.nearby(here, vehicles: [near(1000)], now: 1000)
    let stop = try #require(stops.first { $0.name == "Geary Blvd & 20th Ave" })
    #expect(stop.lines.first?.times.first?.mode == "bus")
    #expect(try await journey.planner.nearby(here, vehicles: [near(1000)], now: 1000, hidden: .buses).isEmpty)

    let corners = bus.corners(beside: rail)
    let corner = try #require(rail.stop(for: stop.place, corners: corners))
    #expect(rail.isBusStop(corner) && corner.lines.contains("38R") && rail.services(at: corner, hidden: []).isEmpty)
    #expect(!corners.contains { $0.lines.contains { $0.contains(":") } })
    await journey.refresh(stop: corner, vehicles: [near(1000)], now: 1000)
    #expect(journey.board?.directions.map(\.name) == ["Inbound", "Outbound"])
    #expect(journey.arrivals.map(\.id) == ["b"])
    journey.applyFilters(.buses)
    #expect(journey.arrivals.isEmpty)
  }

  @Test func aNearbyRowOpensTheStopItIsAt() {
    // 19th Ave & Junipero Serra Blvd: the M's platform, and a pole of the 28 across the street.
    let rail = CityRail(routes: [], stops: [.init(name: "A", x: 0, y: 0, lines: ["M"])], labels: [])
    let corners = [CityRail.Stop(name: "A", x: 6, y: 0, lines: ["28"]), .init(name: "B", x: 1, y: 0, lines: ["28"])]
    let opened = { (x: Double) in rail.stop(for: .init(name: "A", detail: "Station", x: x, y: 0), corners: corners)?.lines }
    #expect(opened(6) == ["28"] && opened(1) == ["M"])
  }

  @Test func aBusesPackedTimesReachThePlanner() async throws {
    let bus = CityBus(routes: [.init(line: "9", name: "Nine", paths: [], stops: [
      .init(name: "A", x: 0, y: 0, direction: 0), .init(name: "B", x: 100, y: 0, direction: 0), .init(name: "C", x: 200, y: 0, direction: 0),
    ])])
    // The first number is `stopsKey` of these stops. With another, the times are for a list that has changed.
    let json = { (key: Int) in Data(#"""
      {"vehicles":[{"id":"n","line":"9","mode":"bus","x":10,"y":0,"angle":90,"time":1000,"direction":0,"destination":"C","due":[\#(key),1,1240,null]}]}
      """#.utf8) }
    let planner = CityJourney().planner
    let own = try JSONDecoder().decode(CitySnapshot.self, from: json(636558)).vehicles
    #expect(try await planner.nextStops(of: own[0], bus: bus, now: 1000).map(\.minutes) == [4])
    let other = try JSONDecoder().decode(CitySnapshot.self, from: json(1)).vehicles
    let guessed = try await planner.nextStops(of: other[0], bus: bus, now: 1000)
    #expect(guessed.map(\.name) == ["B", "C"] && guessed.allSatisfy { !$0.predicted })
  }

  @Test func aBoardReturnsToTheDirectionItsCardWasOpenedFrom() async {
    let journey = CityJourney()
    await journey.refresh(stop: church, vehicles: vehicles, now: 1000)
    #expect(journey.directionName == nil)
    journey.direction = 1
    let name = journey.directionName
    #expect(name == "Outbound")
    journey.resetBoard(returningTo: name)
    #expect(journey.direction == nil)
    await journey.refresh(stop: church, vehicles: vehicles, now: 1000)
    #expect(journey.direction == 1 && journey.arrivals.map(\.id) == ["k"])
    journey.direction = nil
    await journey.refresh(stop: church, vehicles: vehicles, now: 1000)
    #expect(journey.direction == nil)
  }

  @Test func aNextStopOpensThePreviewOfARideOnThatTrain() async throws {
    let journey = CityJourney()
    let m = vehicles[0]
    let next = try await journey.planner.nextStops(of: m, bus: CityBus(routes: []), now: 1000)
    #expect(next.map(\.name) == ["Castro", "Church", "Van Ness", "Civic Center", "Powell", "Montgomery", "Embarcadero"])
    #expect(next.first?.minutes == 2)
    let first = try #require(next.first)
    let last = try #require(next.last)
    journey.plan(.init(from: first.place, to: last.place), riding: m.key)
    #expect(journey.phase == .choices && journey.loading)
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1000)
    #expect(journey.phase == .preview)
    #expect(journey.selected?.vehicleIDs == ["m"])
    // Asked for the other trips, a later poll leaves the rider with them.
    journey.showOptions()
    #expect(journey.phase == .choices && journey.loading)
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1000)
    #expect(journey.phase == .choices && journey.trips.count > 1)
    #expect(journey.selected?.vehicleIDs == ["m"])
  }

  @Test func aRideStaysOnItsTrainAsItMovesAndNeverMovesToAnother() async throws {
    func train(_ id: String, _ x: Double, _ y: Double, _ angle: Double, time: Double = 1000) -> CitySnapshot.Vehicle {
      .init(id: id, destination: "Embarcadero", mode: "metro", line: "M", x: x, y: y, angle: angle, time: time)
    }
    let journey = CityJourney()
    let behind = train("behind", 543, 685, 55)
    let ahead = train("ahead", 686.67, 599.71, 58)
    let next = try await journey.planner.nextStops(of: ahead, bus: CityBus(routes: []), now: 1000)
    let first = try #require(next.first)
    journey.plan(.init(from: first.place, to: try #require(next.last).place), riding: ahead.key)
    await journey.refresh(stop: nil, vehicles: [behind, ahead], now: 1000)
    #expect(journey.trips.count == 1 && journey.selected?.vehicleIDs == ["ahead"])
    #expect(journey.selected?.minutes == next.last?.minutes)
    // Past Castro, the ride starts at Church. The train behind still calls at Castro.
    await journey.refresh(stop: nil, vehicles: [behind, train("ahead", 760, 568, 57)], now: 1000)
    #expect(journey.phase == .preview && journey.selected?.vehicleIDs == ["ahead"])
    #expect(journey.pair?.from.name == "Church" && journey.selected?.legs.first?.from == "Church")
    // Missing from a report, or before the first one after coming back to the app, the ride waits.
    for vehicles in [[], [behind]] {
      await journey.refresh(stop: nil, vehicles: vehicles, now: 1010)
      #expect(journey.phase == .preview && journey.riding == "ahead" && journey.notice == nil)
      #expect(journey.selected?.vehicleIDs == ["ahead"])
    }
    // Muni's positions are asked for every 150 s, so one bad answer keeps it away this long.
    await journey.refresh(stop: nil, vehicles: [behind], now: 1165)
    #expect(journey.phase == .preview && journey.riding == "ahead" && journey.notice == nil)
    await journey.refresh(stop: nil, vehicles: [train("ahead", 760, 568, 57, time: 1170)], now: 1170)
    #expect(journey.phase == .preview && !journey.updating(at: 1170))
    await journey.refresh(stop: nil, vehicles: [behind], now: 1175)
    journey.phase = .active
    journey.phase = .preview
    // Time in guidance doesn't count, so the wait starts again here.
    await journey.refresh(stop: nil, vehicles: [behind], now: 1600)
    await journey.refresh(stop: nil, vehicles: [behind], now: 1925)
    #expect(journey.phase == .preview)
    // Still gone after two bad answers in a row, it says so instead of offering the other train as the same ride.
    await journey.refresh(stop: nil, vehicles: [behind], now: 1935)
    #expect(journey.phase == .choices && journey.riding == nil && !journey.trips.isEmpty)
    #expect(journey.notice == "That train can no longer take you to Embarcadero.")
    journey.phase = .preview
    journey.showOptions()
    #expect(journey.notice == nil)
  }

  @Test func aRideWaitsForTheFeedAfterTheAppWasAway() async throws {
    let journey = CityJourney()
    let m = vehicles[0]
    let next = try await journey.planner.nextStops(of: m, bus: CityBus(routes: []), now: 1000)
    journey.plan(.init(from: try #require(next.first).place, to: try #require(next.last).place), riding: m.key)
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1000)
    #expect(!journey.updating(at: 1015))
    // A miss, then five minutes away and longer without signal than a missing train is given.
    await journey.refresh(stop: nil, vehicles: [], now: 1005)
    journey.feedLost()
    for now in [1305.0, 1320, 1345] {
      await journey.refresh(stop: nil, vehicles: [], now: now)
      #expect(journey.phase == .preview && journey.riding == "m" && journey.updating(at: now))
    }
    journey.feedArrived()
    let back = CitySnapshot.Vehicle(id: "m", destination: "Embarcadero", mode: "metro", line: "M", x: 760, y: 568, angle: 57, time: 1350)
    await journey.refresh(stop: nil, vehicles: [back], now: 1350)
    #expect(journey.phase == .preview && journey.pair?.from.name == "Church" && !journey.updating(at: 1350))
  }

  @Test func theLockScreenKeepsATripUntilItIsKnownToHaveArrived() async throws {
    let journey = CityJourney()
    let castro = try #require(try await journey.planner.search("Castro").first)
    let powell = try #require(try await journey.planner.search("Powell").first)
    func train(_ time: Double) -> [CitySnapshot.Vehicle] {
      [.init(id: "m", destination: "Embarcadero", mode: "metro", line: "M", x: 543, y: 685, angle: 55, time: time)]
    }
    journey.feedArrived(at: 1000)
    journey.plan(.init(from: castro, to: powell))
    await journey.refresh(stop: nil, vehicles: train(1000), now: 1000)
    journey.selected = try #require(journey.trips.first { $0.vehicleIDs == ["m"] && $0.legs.last?.walking == false })
    journey.phase = .active
    let end = try #require(journey.selected?.arriveAt)
    // No signal: overdue is not arrived.
    journey.feedLost()
    await journey.refresh(stop: nil, vehicles: train(1000), now: end + 30)
    #expect(journey.progress.aboard && !journey.isOver(at: end + 500))
    // It was late: the report puts the arrival off again.
    journey.feedArrived(at: end + 40)
    await journey.refresh(stop: nil, vehicles: train(end + 40), now: end + 40)
    let later = try #require(journey.selected?.arriveAt)
    #expect(later > end + 60 && !journey.isOver(at: later))
    // Seen until it got there, and then no more.
    let there = CitySnapshot.Vehicle(id: "m", destination: "Embarcadero", mode: "metro", line: "M", x: powell.x, y: powell.y, angle: 57, time: later)
    await journey.refresh(stop: nil, vehicles: [there], now: later)
    let arrived = try #require(journey.selected?.arriveAt)
    for t in stride(from: later, through: later + 200, by: 15) { await journey.refresh(stop: nil, vehicles: t < later + 40 ? [there] : train(0), now: t) }
    #expect(arrived <= later + 60 && journey.isOver(at: later + 200))
  }

  @Test func aShortLastWalkIsNoArrivalWithoutSignal() async throws {
    let journey = CityJourney()
    let church = try #require(try await journey.planner.search("Church").first)
    let door = try #require(try await journey.planner.search("865 Market St").first)
    journey.feedArrived(at: 1000)
    journey.plan(.init(from: church, to: door))
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1000)
    journey.selected = try #require(journey.trips.first { trip in
      trip.live && trip.legs.last.map { $0.walking && $0.metres < TripProgress.arrived } == true
    })
    journey.phase = .active
    journey.feedLost()
    let end = try #require(journey.selected?.arriveAt)
    for t in stride(from: end - 60, through: end + 540, by: 15) {
      await journey.refresh(stop: nil, vehicles: [], now: t)
      #expect(!journey.isOver(at: t))
    }
    #expect(journey.selected?.legs.count == journey.step + 1)
  }

  @Test func theLockScreenLetsGoOfARiderAtTheEndOfTheWalk() async throws {
    let journey = CityJourney()
    let church = try #require(try await journey.planner.search("Church").first)
    let door = try #require(try await journey.planner.search("415 Mission St").first)
    journey.feedArrived(at: 1000)
    journey.location.setActive(true)
    journey.location.place = .init(name: "My location", detail: "", x: door.x + 1, y: door.y)
    journey.plan(.init(from: .init(name: "My location", detail: "", x: church.x, y: church.y), to: door))
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1000)
    journey.selected = try #require(journey.trips.first { $0.legs.last?.walking == true })
    journey.phase = .active
    while let trip = journey.selected, journey.step + 1 < trip.legs.count { journey.stepDone(at: 1000) }
    // Each report measures the walk again, which puts the arrival off for ever.
    for t in stride(from: 1000.0, through: 1075, by: 15) {
      await journey.refresh(stop: nil, vehicles: vehicles, now: t)
      #expect(try #require(journey.selected?.arriveAt) > t && journey.isOver(at: t) == (t >= 1060))
    }
  }

  @Test func withoutSignalOnlyTripsWhoseTrainHasYetToLeaveKeepTheirTimes() async throws {
    let journey = CityJourney()
    let castro = try #require(try await journey.planner.search("Castro").first)
    let embarcadero = try #require(try await journey.planner.search("Embarcadero").first)
    let fleet = vehicles + [.init(id: "l", destination: "Embarcadero", mode: "metro", line: "L", x: 543, y: 685, angle: 55, time: 1000)]
    journey.feedArrived(at: 1000)
    journey.plan(.init(from: castro, to: embarcadero))
    await journey.refresh(stop: nil, vehicles: fleet, now: 1000)
    let first = try #require(journey.trips.first { $0.vehicleIDs == ["m"] })
    let second = try #require(journey.trips.first { $0.vehicleIDs == ["l"] })
    let (leaves, last) = (try #require(first.rides[0].startAt), try #require(second.rides[0].startAt))
    #expect(leaves < last)
    journey.selected = second
    journey.feedLost()
    await journey.refresh(stop: nil, vehicles: fleet, now: leaves - 1)
    #expect(journey.trips.contains(first) && journey.selected == second)
    // The first has left. The later one still stands, and is still chosen.
    await journey.refresh(stop: nil, vehicles: fleet, now: leaves + 1)
    #expect(!journey.trips.contains(first) && journey.selected == second)
    // Nor does choosing an estimate cost the other its time.
    journey.selected = try #require(journey.trips.first { !$0.live })
    await journey.refresh(stop: nil, vehicles: fleet, now: leaves + 16)
    #expect(journey.trips.contains(second) && journey.selected?.live == false)
    // Planned now, a trip is as old as the last answer.
    journey.plan(.init(from: castro, to: embarcadero))
    await journey.refresh(stop: nil, vehicles: fleet, now: 1070)
    #expect(journey.selected != nil && journey.updating(at: 1070))
  }

  @Test func aPreviewKeepsItsTrainsTimesWithoutSignal() async throws {
    let journey = CityJourney()
    let castro = try #require(try await journey.planner.search("Castro").first)
    let embarcadero = try #require(try await journey.planner.search("Embarcadero").first)
    journey.plan(.init(from: castro, to: embarcadero))
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1000)
    let known = try #require(journey.trips.first { $0.vehicleIDs == ["m"] })
    let leaves = try #require(known.rides.first?.startAt)
    journey.selected = known
    journey.phase = .preview
    journey.feedArrived(at: 1000)
    journey.feedLost()
    // By now the report is too old to plan from.
    for now in [1015.0, leaves - 1] {
      await journey.refresh(stop: nil, vehicles: vehicles, now: now)
      #expect(journey.phase == .preview && journey.selected == known)
    }
    #expect(!journey.updating(at: 1015) && journey.updating(at: 1061))
    // Once it has left there is nothing known to keep.
    await journey.refresh(stop: nil, vehicles: vehicles, now: leaves + 300)
    #expect(journey.selected != known && journey.selected?.live == false)
    // With the signal back, the trip is planned from the new reports.
    journey.feedArrived()
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1000)
    #expect(journey.trips.contains { $0.vehicleIDs == ["m"] } && !journey.updating(at: 1015))
  }

  @Test func aPreviewStaysOpenWhenOtherLinesBecomeBetter() async throws {
    let journey = CityJourney()
    let embarcadero = try #require(try await journey.planner.search("Embarcadero").first)
    let powell = try #require(try await journey.planner.search("Powell").first)
    let yellow = CitySnapshot.Vehicle(id: "yellow", destination: nil, mode: "bart", line: "Yellow", x: 1150, y: 309.5, angle: 247, time: 1000)
    journey.plan(.init(from: embarcadero, to: powell))
    await journey.refresh(stop: nil, vehicles: [yellow], now: 1000)
    let chosen = try #require(journey.trips.first { $0.vehicleIDs == ["yellow"] })
    journey.selected = chosen
    journey.phase = .preview
    // The train has gone, and other lines now come first.
    await journey.refresh(stop: nil, vehicles: [], now: 1010)
    #expect(journey.phase == .preview)
    #expect(journey.selected?.follows(chosen) == true && journey.selected?.vehicleIDs.isEmpty == true)
    // Every line that goes there is on the list.
    journey.phase = .choices
    await journey.refresh(stop: nil, vehicles: [], now: 1020)
    #expect(journey.trips.count == 10 && journey.trips.first?.follows(chosen) == false)
  }

  @Test func aRideGivenUpIsNotKeptAmongTheOtherTrips() async throws {
    let journey = CityJourney()
    // With no reports, other BART lines come before Yellow.
    let yellow = CitySnapshot.Vehicle(id: "yellow", destination: nil, mode: "bart", line: "Yellow", x: 1150, y: 309.5, angle: 247, time: 1000)
    let next = try await journey.planner.nextStops(of: yellow, bus: CityBus(routes: []), now: 1000)
    try #require(next.count > 1)
    journey.plan(.init(from: next[0].place, to: next[1].place), riding: "yellow")
    await journey.refresh(stop: nil, vehicles: [yellow], now: 1000)
    #expect(journey.phase == .preview)
    await journey.refresh(stop: nil, vehicles: [], now: 1010)
    await journey.refresh(stop: nil, vehicles: [], now: 1400)
    #expect(journey.phase == .choices && journey.notice != nil)
    let pair = try #require(journey.pair)
    let expected = try await journey.planner.trips(from: pair.from, to: pair.to, vehicles: [], now: 1400)
    #expect(journey.trips == expected && journey.selected == expected.first)
  }

  @Test func aPreviewOpenedWhileItsTripsArePlannedIsPlannedAgain() async throws {
    let journey = CityJourney()
    let next = try await journey.planner.nextStops(of: vehicles[0], bus: CityBus(routes: []), now: 1000)
    journey.plan(.init(from: try #require(next.first).place, to: try #require(next.last).place), riding: "m")
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1000)
    let ride = try #require(journey.selected)
    journey.showOptions()
    let opening = Task { journey.phase = .preview }
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1000)
    await opening.value
    #expect(!journey.loading && !journey.trips.isEmpty)
    #expect(journey.phase == .preview && journey.selected?.follows(ride) == true)
  }

  @Test func aMomentAwayKeepsWhatTheRiderWasLookingAt() async throws {
    let journey = CityJourney()
    let next = try await journey.planner.nextStops(of: vehicles[0], bus: CityBus(routes: []), now: 1000)
    journey.plan(.init(from: try #require(next.first).place, to: try #require(next.last).place))
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1000)
    let chosen = try #require(journey.selected)
    journey.phase = .preview
    journey.feedLost(.waiting)
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1400)
    #expect(journey.phase == .preview && journey.selected == chosen)
    // Asking for the other trips has nothing to keep, so it is answered from the last reports.
    let ride = CityJourney()
    ride.plan(.init(from: try #require(next.first).place, to: try #require(next.last).place), riding: "m")
    await ride.refresh(stop: nil, vehicles: vehicles, now: 1000)
    ride.feedLost(.waiting)
    ride.showOptions()
    await ride.refresh(stop: nil, vehicles: vehicles, now: 1010)
    #expect(!ride.loading && !ride.trips.isEmpty)
    // A station keeps its board too, until the feed says otherwise.
    journey.plan(nil)
    await journey.refresh(stop: church, vehicles: vehicles, now: 1000)
    let ids = journey.arrivals.map(\.id)
    #expect(!ids.isEmpty)
    await journey.refresh(stop: church, vehicles: [], now: 1010)
    #expect(journey.arrivals.map(\.id) == ids)
    journey.feedLost()
    await journey.refresh(stop: church, vehicles: [], now: 1020)
    #expect(journey.arrivals.isEmpty && journey.feed == .lost)
    // Recorded data doesn't keep the live feed's warning.
    journey.feedArrived(stale: .init(muni: true, bart: false))
    journey.feedLost()
    #expect(journey.stale?.muni == true)
    journey.feedLost(.off)
    #expect(journey.stale == nil)
  }

  @Test func aShortRideWaitsForANewReportToSayItsTrainHasPassed() async throws {
    let journey = CityJourney()
    let m = vehicles[0]
    let next = try await journey.planner.nextStops(of: m, bus: CityBus(routes: []), now: 1000)
    journey.plan(.init(from: next[0].place, to: next[1].place), riding: m.key)
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1000)
    #expect(journey.phase == .preview)
    // By now the same report puts it past the stop, but only as an estimate.
    for now in [1100.0, 1175, 1200, 1300] {
      await journey.refresh(stop: nil, vehicles: vehicles, now: now)
      #expect(journey.phase == .preview && journey.riding == "m" && journey.notice == nil)
    }
    #expect(journey.updating(at: 1300))
    let moved = CitySnapshot.Vehicle(id: "m", destination: "Embarcadero", mode: "metro", line: "M", x: 760, y: 568, angle: 57, time: 1310)
    await journey.refresh(stop: nil, vehicles: [moved], now: 1310)
    #expect(journey.phase == .choices && journey.riding == nil && journey.notice == "That train’s next stop is Church.")
  }

  @Test func aRideAskedForWithoutSignalIsPlannedFromTheLastReport() async throws {
    let journey = CityJourney()
    let m = vehicles[0]
    let next = try await journey.planner.nextStops(of: m, bus: CityBus(routes: []), now: 1000)
    journey.feedLost()
    journey.plan(.init(from: try #require(next.first).place, to: try #require(next.last).place), riding: m.key)
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1010)
    #expect(journey.phase == .preview && !journey.loading && journey.selected?.vehicleIDs == ["m"])
  }

  @Test func hidingARidesModeAfterItStartedEndsIt() async throws {
    let journey = CityJourney()
    let m = vehicles[0]
    let next = try await journey.planner.nextStops(of: m, bus: CityBus(routes: []), now: 1000)
    journey.plan(.init(from: try #require(next.first).place, to: try #require(next.last).place), riding: m.key)
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1000)
    journey.phase = .active
    journey.applyFilters(.muni)
    journey.phase = .preview
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1000)
    #expect(journey.riding == nil && journey.phase == .choices && journey.notice == nil)
    #expect(!journey.trips.contains { $0.rides.contains { $0.mode == "metro" } })
  }

  @Test func aRideEndsAtOnceWhenItsTrainIsArrivingOrPast() async throws {
    let journey = CityJourney()
    let castro = CitySnapshot.Vehicle(id: "a", destination: "Embarcadero", mode: "metro", line: "M", x: 686.67, y: 599.71, angle: 58, time: 1000)
    let next = try await journey.planner.nextStops(of: castro, bus: CityBus(routes: []), now: 1000)
    try #require(next.count > 2)
    for (at, message) in [(next[0], "That train’s next stop is Church."), (next[2], "That train can no longer take you to Church.")] {
      let church = next[1]
      journey.plan(.init(from: next[0].place, to: church.place), riding: castro.key)
      await journey.refresh(stop: nil, vehicles: [castro], now: 1000)
      #expect(journey.phase == .preview)
      let moved = CitySnapshot.Vehicle(id: "a", destination: "Embarcadero", mode: "metro", line: "M",
                                       x: at.name == "Castro" ? 760 : at.x, y: at.name == "Castro" ? 568 : at.y, angle: 57, time: 1000)
      await journey.refresh(stop: nil, vehicles: [moved], now: 1000)
      #expect(journey.phase == .choices && journey.riding == nil && journey.notice == message)
    }
  }

  @Test func busesUseTheirRoutesPaceForNextStops() async throws {
    let bus = try BundleData.decode(CityBus.self, "sf/bus.json")
    let route = try #require(bus.routes.first { $0.line == "14" })
    #expect(route.pace != nil)
    let calls = (route.stops ?? []).filter { $0.direction == 0 && $0.variant != true }
    try #require(calls.count > 10)
    func report(_ line: String) -> CitySnapshot.Vehicle {
      .init(id: "b", destination: nil, mode: "bus", line: line, x: calls[3].x, y: calls[3].y, angle: 0, time: 1000, direction: 0)
    }
    let planner = CityPlanner()
    let next = try await planner.nextStops(of: report("14"), bus: bus, now: 1000)
    #expect(next.map(\.name) == calls.dropFirst(3).map(\.name))
    #expect(next.first?.minutes == 0)
    let unknown = try await planner.nextStops(of: report("no such line"), bus: bus, now: 1000)
    #expect(unknown.isEmpty)
  }

  @Test func disabledServicesLeavePlacesButRemoveApproachesAndRouteChoices() async throws {
    let journey = CityJourney()
    await journey.refresh(stop: church, vehicles: vehicles, now: 1000)
    journey.direction = 0
    journey.applyFilters(.streetcars)
    await journey.refresh(stop: church, vehicles: vehicles, now: 1000)
    #expect(journey.direction == 0 && journey.arrivals.map(\.id) == ["m"])
    journey.applyFilters(.muni)
    #expect(journey.arrivals.isEmpty)
    await journey.refresh(stop: church, vehicles: vehicles, now: 1000)
    #expect(journey.direction == nil)
    #expect(journey.board?.directions.isEmpty == true)
    #expect(journey.visibleVehicles(vehicles).isEmpty)

    let planner = journey.planner
    let start = try await planner.search("Powell", hidden: .muni)
    let powell = try #require(start.first)
    #expect(powell.detail == "BART")
    let end = try await planner.search("Ferry Building")
    let ferry = try #require(end.first)
    journey.plan(.init(from: powell, to: ferry))
    await journey.refresh(stop: nil, vehicles: [], now: 1000)
    let rides = journey.trips.flatMap(\.rides)
    #expect(!rides.isEmpty)
    #expect(rides.allSatisfy { $0.mode == "bart" })
    journey.phase = .preview
    let selected = journey.selected
    journey.applyFilters([.muni, .caltrain])
    #expect(journey.phase == .preview && journey.selected == selected)
    journey.applyFilters(.all)
    // Only the walk is left.
    #expect(journey.selected == nil && journey.trips.allSatisfy(\.rides.isEmpty))
    await journey.refresh(stop: nil, vehicles: [], now: 1000)
    #expect(journey.trips.first?.rides.isEmpty == true)
    let stations = try await planner.search("Powell", hidden: .all)
    #expect(stations.first?.name == "Powell")
    #expect(stations.first?.detail == "Station")
    #expect(stations.first == powell.recent)
    #expect(ferry.recent == ferry)
  }

  @Test func voiceOverSpeaksTheWholeArrivalWithoutRepeatingCaltrain() {
    let directions = [CityPlanner.Direction(name: "Downtown", angle: 24)]
    let muni = CityPlanner.Arrival(id: "m", line: "M", mode: "metro", destination: "Embarcadero", minutes: 1, direction: 0, at: 60, predicted: false)
    #expect(muni.spokenArrival(service: "Muni Metro", lineName: "M Ocean View", directions: directions) ==
            "Muni Metro M Ocean View, to Embarcadero, Downtown, in 1 minute")
    let bart = CityPlanner.Arrival(id: "b", line: "Blue", mode: "bart", destination: "Dublin", minutes: 3, direction: 1, at: 180, predicted: false)
    #expect(bart.spokenArrival(service: "BART", lineName: nil, directions: []) == "BART Blue, to Dublin, in 3 minutes")
    let train = CityPlanner.Arrival(id: "ct", line: "Caltrain", mode: "train", destination: "San Jose", minutes: 0, direction: 0, at: 0, predicted: false)
    #expect(train.spokenArrival(service: "Caltrain Express", lineName: nil, directions: []) == "Caltrain Express, to San Jose, now")
  }

  @Test func arrivalsOfOneServiceShareARowWithItsNextThreeTimes() throws {
    func at(_ minutes: Int, _ id: String, line: String = "M", mode: String = "metro", to: String = "Embarcadero", direction: Int = 0, predicted: Bool = false) -> CityPlanner.Arrival {
      CityPlanner.Arrival(id: id, line: line, mode: mode, destination: to, minutes: minutes, direction: direction, at: Double(minutes) * 60, predicted: predicted)
    }
    let rows = cityBoardRows([
      at(12, "a"), at(3, "b"), at(7, "c"), at(20, "d"), at(5, "e", to: "Balboa Park"), at(4, "f", direction: 1), at(0, "g", line: "K"),
      at(6, "local", line: "Caltrain", mode: "train", to: "San Jose"), at(9, "express", line: "Caltrain", mode: "train", to: "San Jose"),
    ], service: { ["local": CaltrainService.local, "express": .express][$0.id] })
    #expect(rows.map(\.arrival.id) == ["g", "b", "f", "e", "local", "express"])
    #expect(Set(rows.map(\.id)).count == rows.count)
    #expect(rows.map(\.service) == [nil, nil, nil, nil, .local, .express])
    let m = try #require(rows.first { $0.arrival.id == "b" })
    #expect(m.minutes == [3, 7, 12])
    // Worked out from where the vehicles are, so never shown as a sure time.
    #expect(m.first == "~3 min" && m.next == "then 7, 12")
    #expect(rows[0].first == "now" && rows[0].next == "estimated")
    let directions = [CityPlanner.Direction(name: "Downtown", angle: 24)]
    #expect(m.spoken(service: "Muni Metro", lineName: "M Ocean View", directions: directions) ==
            "Muni Metro M Ocean View, to Embarcadero, Downtown, in 3 minutes, then 7, 12 minutes")
    #expect(rows[0].spoken(service: "Muni Metro", lineName: nil, directions: directions) == "Muni Metro K, to Embarcadero, Downtown, now")
    let signed = cityBoardRows([at(2, "x", to: "Balboa Park Station"), at(8, "y", to: "Balboa Park")], service: { _ in nil })
    #expect(signed.map(\.title) == ["Balboa Park"] && signed.first?.minutes == [2, 8])
    #expect(cityBoardRows([], service: { _ in nil }).isEmpty)
    // Muni's own predictions are live. BART's stay marked as estimates.
    let live = cityBoardRows([at(4, "p", predicted: true), at(9, "q", line: "Red", mode: "bart", predicted: true)], service: { _ in nil })
    #expect(live.map(\.first) == ["4 min", "~9 min"] && live.map(\.next) == ["", "estimated"])
    #expect(live.map(\.tone) == [.live, .estimated])
    let mixed = try #require(cityBoardRows([at(4, "p", predicted: true), at(9, "q")], service: { _ in nil }).first)
    #expect(mixed.next == "then ~9")
    #expect(mixed.spoken(service: "Muni Metro", lineName: "M Ocean View", directions: directions).hasSuffix("then about 9 minutes"))
  }

  @Test func aWaitingCaltrainSaysWhenItLeaves() async throws {
    // December 29, 2026, 4:00 PM. The train is parked at 4th & King, due out at 4:20.
    let now = 1_798_588_800.0
    let json = """
    [{"id":"caltrain:518","destination":"San Jose Diridon","line":"Caltrain","x":1051.39,"y":491.25,"angle":232.08,"time":\(now),
      "direction":1,"service":"Express","timetable":{"4th & King":\(now + 1200),"22nd Street":\(now + 1440)}}]
    """
    let vehicles = try JSONDecoder().decode([CitySnapshot.Vehicle].self, from: Data(json.utf8))
    let planner = CityPlanner()
    let stop = CityRail.Stop(name: "22nd Street", x: 1076.68, y: 634.59, lines: ["Caltrain"])
    let board = try await planner.board(stop, vehicles: vehicles, now: now)
    let row = try #require(cityBoardRows(board.arrivals, service: { _ in .express }).first)
    #expect(row.first == "24 min" && row.next == "leaves 4:24" && row.tone == .scheduled)
    #expect(row.spoken(service: "Caltrain Express", lineName: nil, directions: board.directions) ==
            "Caltrain Express, to San Jose Diridon, Southbound, in 24 minutes, scheduled, leaves 4:24")
    let next = try await planner.nextStops(of: vehicles[0], bus: CityBus(routes: []), now: now)
    #expect(next.map(\.name) == ["4th & King", "22nd Street"] && next.map(\.scheduled) == [true, true])
  }

  @Test func agencyPredictionsReachTheBoardAndTheCard() async throws {
    let json = """
    [{"id":"m","destination":"Embarcadero Station","mode":"metro","line":"M","x":686.67,"y":599.71,"angle":58,"time":1000,"direction":1,
      "stops":{"Church":1545},"next":{"line":"M","direction":0,"destination":"Balboa Park","stops":{"Church":2800}}}]
    """
    let reported = try JSONDecoder().decode([CitySnapshot.Vehicle].self, from: Data(json.utf8))
    #expect(reported[0].stops == ["Church": 1545] && reported[0].next?.stops == ["Church": 2800])
    let journey = CityJourney()
    await journey.refresh(stop: church, vehicles: reported, now: 1000)
    #expect(journey.arrivals.map(\.at) == [1545, 2800] && journey.arrivals.allSatisfy(\.live))
    #expect(journey.arrivals.map(\.minutes) == [9, 30])
  }

  @Test func aRunSignedForThisStopIsNotLeavingIt() async throws {
    #expect(endsHere("Embarcadero Station", stop: "Embarcadero"))
    #expect(endsHere("Caltrain/Ballpark", stop: "4th & King"))
    #expect(!endsHere("Embarcadero", stop: "Church") && !endsHere("", stop: "Church"))
    let journey = CityJourney()
    let ending: [CitySnapshot.Vehicle] = [
      .init(id: "ending", destination: "Church", mode: "metro", line: "M", x: 686.67, y: 599.71, angle: 58, time: 1000),
    ]
    await journey.refresh(stop: church, vehicles: vehicles + ending, now: 1000)
    #expect(Set(journey.arrivals.map(\.id)) == ["m", "k"])
    #expect(!journey.visibleVehicles(vehicles + ending).contains { $0.key == "ending" })
  }

  @Test func localTripUsesAReachableTrainAndShowsBothWalks() async throws {
    let journey = CityJourney()
    let planner = journey.planner
    let outside = try await planner.locate(.init(lat: 37.804, lon: -122.271))
    #expect(outside == nil)
    let here = try await planner.locate(.init(lat: 37.7675, lon: -122.431))
    let origin = try #require(here)
    #expect(origin.isLocation)
    let places = try await planner.search("Ferry Building")
    let ferry = try #require(places.first)
    #expect(ferry.name == "Ferry Building")
    journey.plan(.init(from: origin, to: ferry))
    // Far enough away for the walk to Church and the way down to its platform.
    let vehicles = [CitySnapshot.Vehicle(id: "m", destination: "Embarcadero", mode: "metro", line: "M", x: 665.21, y: 609.74, angle: 75, time: 1000)]
    await journey.refresh(stop: nil, vehicles: vehicles, now: 1000)
    let trip = try #require(journey.trips.first { $0.vehicleIDs.contains("m") && $0.rides.count == 1 })
    #expect(trip.live)
    #expect(trip.legs.map(\.kind) == ["walk", "ride", "walk"])
    #expect(trip.legs.allSatisfy { $0.path.count >= 2 })
    #expect(trip.minutes == trip.legs.reduce(0) { $0 + $1.minutes + $1.wait })
    journey.selected = trip
    #expect(journey.visibleVehicles(vehicles).map(\.key) == ["m"])
    journey.phase = .active
    // On the walk there, the train to catch stays on the map.
    #expect(journey.visibleVehicles(vehicles).map(\.key) == ["m"])
    let go = try #require(journey.stage(at: 1000, badge: \.line))
    let boards = try #require(trip.legs[1].startAt)
    #expect(go.kind == .go && go.title == "Be at Church by \(clockTime(boards - 60))")
    // A minute later the train hasn't moved, so there is a minute more to get there.
    let late = [CitySnapshot.Vehicle(id: "m", destination: "Embarcadero", mode: "metro", line: "M", x: 665.21, y: 609.74, angle: 75, time: 1060)]
    await journey.refresh(stop: nil, vehicles: late, now: 1060)
    let followed = try #require(journey.selected)
    let later = try #require(followed.legs[1].startAt)
    #expect(later - boards == 60)
    // Without a signal it keeps its times and says so.
    journey.feedLost()
    await journey.refresh(stop: nil, vehicles: [], now: 1130)
    #expect(journey.selected == followed && journey.updating(at: 1130))
    journey.feedArrived()
    journey.stepDone(at: 1130)
    #expect(journey.step == 1 && !journey.progress.aboard)
    #expect(journey.visibleVehicles(vehicles).map(\.key) == ["m"])
    journey.applyFilters(.all)
    #expect(journey.phase == .active && journey.selected == followed && journey.step == 1)
    journey.stepBack()
    journey.stepBack()
    #expect(journey.phase == .preview)
    journey.applyFilters([])
    journey.plan(nil)
    #expect(journey.visibleVehicles(vehicles) == vehicles)
    let stations = try await planner.search("Church")
    let stop = try #require(stations.first)
    let nearby = try await planner.trips(from: stop, to: origin, vehicles: [], now: 1000)
    #expect(nearby.first?.legs.map(\.kind) == ["walk"])
  }

  @Test func leavesOutOnlyLinesOfAnAgencyKnownToBeReporting() async throws {
    let journey = CityJourney()
    func place(_ name: String) async throws -> CityPlanner.Place { try #require(try await journey.planner.search(name).first) }
    let castro = try await place("Castro Street Station"), westPortal = try await place("West Portal")
    let mission = try await place("16th Street / Mission"), embarcadero = try await place("Embarcadero")
    func vehicle(_ line: String, _ mode: String) -> CitySnapshot.Vehicle {
      CitySnapshot.Vehicle(id: line, destination: nil, mode: mode, line: line, x: 867, y: 668, angle: 354, time: 1000)
    }
    func found(_ from: CityPlanner.Place, _ to: CityPlanner.Place, _ vehicles: [CitySnapshot.Vehicle], bart: Bool?) async -> Bool {
      journey.plan(.init(from: from, to: to))
      journey.feedArrived(stale: bart.map { Snapshot.Stale(muni: false, bart: $0) })
      await journey.refresh(stop: nil, vehicles: vehicles, now: 1000)
      #expect(journey.closed == journey.trips.isEmpty && !journey.failed)
      return !journey.trips.isEmpty
    }
    let owl = vehicle("NOWL", "bus"), bart = vehicle("Yellow", "bart"), regional = vehicle("GG:101", "bus")
    #expect(await !found(castro, westPortal, [owl], bart: nil))
    #expect(await found(castro, westPortal, [], bart: false))
    #expect(await found(castro, westPortal, [bart], bart: false))
    #expect(await found(castro, westPortal, [regional], bart: false))
    #expect(await found(mission, embarcadero, [owl], bart: nil))
    #expect(await found(mission, embarcadero, [owl], bart: true))
    #expect(await !found(mission, embarcadero, [owl], bart: false))
  }

  @Test func marketStreetsPlacesAreFoundOnTheCityMap() async throws {
    let places = try Repo.recordedStatic.places
    let journey = CityJourney()
    await journey.locateCorridor(places)
    #expect(journey.corridor.count == places.count)
    let powell = try #require(places.first { $0.id == "powell" })
    let found = try await journey.planner.search("powell")
    let market = searchResults("powell", places: places, city: found, at: journey.corridor, onMarket: true)
    #expect(market.first == SearchPlace(powell))
    #expect(market.filter { $0.name == "Powell" }.count == 1 && market.count > 1)
    // A station of the same name on both maps is one place.
    for place in places where place.station {
      let city = try await journey.planner.search(place.name)
      let results = searchResults(place.name, places: places, city: city, at: journey.corridor, onMarket: false)
      #expect(Set(results.map(\.id)).count == results.count)
      if city.contains(where: { $0.name == place.name }) {
        #expect(results.contains { $0.corridor == place.id }, "\(place.name)")
      }
    }
  }

  @Test func aStationFoundInTheSearchOpensItsOwnBoard() async throws {
    let rail = try BundleData.decode(CityRail.self, "sf/rail.json")
    let planner = CityPlanner()
    let found = try await planner.search("powell").first { $0.name == "Powell" }
    let powell = try #require(found)
    let stop = try #require(rail.stop(for: powell))
    #expect(stop.name == "Powell" && hypot(stop.x - powell.x, stop.y - powell.y) < 3)
    let board = try await planner.board(stop, vehicles: vehicles, now: 1000)
    #expect(!board.directions.isEmpty)
    #expect(rail.stop(for: .init(name: "City Hall", detail: "", x: 866, y: 462)) == nil)
  }

  @Test func everyPlanHasItsOwnId() {
    let journey = CityJourney()
    let a = CityPlanner.Place(name: "A", detail: "", x: 1, y: 1)
    let b = CityPlanner.Place(name: "B", detail: "", x: 2, y: 2)
    journey.plan(.init(from: a, to: b))
    let first = journey.id
    journey.plan(.init(from: a, to: b))
    #expect(journey.id != first)
  }

  @Test func aLiveTransferDoesNotTurnTheFirstWaitIntoALiveEstimate() {
    func ride(_ line: String, vehicleID: String) -> CityPlanner.Leg {
      CityPlanner.Leg(kind: "ride", from: "A", to: "B", line: line, mode: "metro", destination: "B",
                      vehicleId: vehicleID, path: [], minutes: 3, stops: 1, wait: 6, metres: 500)
    }
    let trip = CityPlanner.Trip(legs: [ride("M", vehicleID: ""), ride("J", vehicleID: "train")],
                                minutes: 18, walking: 0, live: true)
    #expect(!trip.firstBoardIsLive)
    #expect(trip.boardAfter == 6)
  }

  @Test func fitsBothWalksAndTheStationBetweenTheControls() {
    var camera = CityCamera()
    camera.resize(CGSize(width: 390, height: 750))
    let area = CGRect(x: 0, y: 148, width: 390, height: 290)
    let points = [CityPlanner.Point(x: 765, y: 551), .init(x: 1067, y: 341), .init(x: 686, y: 600)]
    camera.focus(points, in: area, maxScale: 12)
    for point in points { #expect(area.contains(camera.screen(point.x, point.y))) }
    camera.focus([.init(x: 1000, y: 994)], in: area, maxScale: 2)
    #expect(area.contains(camera.screen(1000, 994)))
    camera.fit()
    #expect(camera.centre == CGPoint(x: 750, y: 516))
  }
}
