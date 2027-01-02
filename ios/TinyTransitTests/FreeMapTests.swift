import Foundation
import Testing
@testable import TinyTransit

@Suite("Free map")
struct FreeMapTests {
  private let bus: CityBus
  private let rail: CityRail
  init() throws {
    bus = try Repo.decode(CityBus.self, "web/public/sf/bus.json")
    rail = try Repo.decode(CityRail.self, "web/public/sf/rail.json")
  }

  private func call(_ line: String, _ mode: String, _ direction: Int, _ destination: String) throws -> CityPlanner.Calling {
    try JSONDecoder().decode(CityPlanner.Calling.self, from: JSONEncoder().encode(Words(line: line, mode: mode, destination: destination, direction: direction)))
  }
  private struct Words: Encodable { let line, mode, destination: String; let direction: Int }

  private func vehicle(_ id: String, _ line: String, _ mode: String? = nil, to: String? = nil, x: Double = 740, y: Double = 517, direction: Int? = nil, time: Double = 1000) -> CitySnapshot.Vehicle {
    .init(id: id, destination: to, mode: mode, line: line, x: x, y: y, angle: 90, time: time, direction: direction)
  }

  // MARK: - A stop's lines

  @Test func aStopListsItsLinesBothWaysWithoutTimes() throws {
    let calls = [try call("7", "bus", 1, "Ortega St & 48th Ave"), try call("7", "bus", 0, "Transit Center Bay E"), try call("NOWL", "bus", 1, "Judah/La Playa/Ocean Beach")]
    // An arrival's direction 1 is the vehicles' 0 on a bus.
    let way = routeDirection(line: "7", mode: "bus", arrival: 1)
    let out = [vehicle("a", "7", to: "Ocean Beach", direction: way), vehicle("b", "7", to: "Ocean Beach", direction: way), vehicle("c", "7", to: "Stanyan", direction: way)]
    let rows = FreeMap.rows(calls, vehicles: out)
    #expect(rows.map(\.key.way) == ["7:1", "7:0"])
    #expect(rows[0].key.sign == "Ocean Beach")
    #expect(rows.allSatisfy { $0.times.isEmpty })
    // The night bus has a row while one is out.
    #expect(FreeMap.rows(calls, vehicles: out + [vehicle("n", "NOWL")]).map(\.key.line).contains("NOWL"))
  }

  @Test func aStationGroupsItsLines() throws {
    let rows = FreeMap.rows([try call("N", "metro", 1, "Ocean Beach"), try call("N", "metro", 0, "4th & King"), try call("J", "metro", 1, "Balboa Park"),
                             try call("Blue", "bart", 1, "Daly City"), try call("F", "f", 1, "Castro")], vehicles: [])
    let groups = FreeMap.groups(rows)
    #expect(groups.map(\.title) == ["F Market & Wharves", "Muni Metro", "BART"])
    #expect(groups.map(\.sub) == ["Castro", "J · N", "Daly City"])
    #expect(groups[0].line == "F" && groups[1].line == nil)
    #expect(FreeMap.isStation(groups))
    #expect(FreeMap.linesNote(rows) == "F · Muni Metro · BART")
    #expect(FreeMap.stopNote(rows, bus: bus) == "BART · Muni")
  }

  @Test func aStopWithOneLineNamesIt() throws {
    let rows = FreeMap.rows([try call("7", "bus", 1, "Ocean Beach"), try call("7", "bus", 0, "Transit Center")], vehicles: [])
    #expect(!FreeMap.isStation(FreeMap.groups(rows)))
    #expect(FreeMap.linesNote(rows) == "7 · Ocean Beach / Transit Center")
    #expect(FreeMap.stopNote(rows, bus: bus).hasPrefix("Muni · 7 "))
    #expect(FreeMap.lineName("F", bus: bus) == "F Market & Wharves" && FreeMap.lineName("nope", bus: bus) == "nope")
  }

  // MARK: - Vehicles

  @Test func bartSaysThatItsPlacesAreEstimates() {
    #expect(FreeMap.modeName("Blue", rail: rail).hasSuffix("Estimated"))
    #expect(!FreeMap.modeName("N", rail: rail).contains("Estimated"))
    #expect(FreeMap.modeName("7", rail: rail) == "Muni")
    #expect(FreeMap.ago(-2) == "0s ago" && FreeMap.ago(59) == "59s ago" && FreeMap.ago(61) == "1 min ago")
  }

  @Test func theNearestOfALineIsOneThatStillReports() {
    let here = CityPlanner.Point(x: 740, y: 517)
    let all = [vehicle("old", "7", time: 0), vehicle("far", "7", x: 900, time: 2000), vehicle("near", "7", x: 760, time: 2000), vehicle("other", "22", time: 2000)]
    #expect(FreeMap.nearest("7", to: here, in: all, now: 2000)?.id == "near")
    #expect(FreeMap.nearest("33", to: here, in: all, now: 2000) == nil)
  }

  @Test func aVehicleGoesTheWayOfOneRow() throws {
    let rows = FreeMap.rows([try call("7", "bus", 1, "Ocean Beach"), try call("7", "bus", 0, "Transit Center")], vehicles: [])
    for direction in [0, 1] { #expect(rows.filter { FreeMap.goes(vehicle("a", "7", direction: direction), as: $0) }.count == 1) }
    #expect(rows.allSatisfy { FreeMap.goes(vehicle("a", "7"), as: $0) })
    #expect(rows.allSatisfy { !FreeMap.goes(vehicle("a", "22", direction: 1), as: $0) })
    // BART's reports have no direction, only a sign.
    let trains = FreeMap.rows([try call("Blue", "bart", 1, "Daly City"), try call("Blue", "bart", 0, "Dublin/Pleasanton")], vehicles: [])
    #expect(trains.filter { FreeMap.goes(vehicle("t", "Blue", "bart", to: "Daly City"), as: $0) }.map(\.key.sign) == ["Daly City"])
    #expect(trains.filter { FreeMap.goes(vehicle("t", "Blue", "bart", to: "Dublin/Pleasanton"), as: $0) }.map(\.key.sign).count == 1)
  }

  // MARK: - Going back

  private let stop = CityRail.Stop(name: "Haight St & Pierce St", x: 741, y: 517, lines: ["7"])
  private func camera(_ zoom: Double) -> CityCamera {
    var camera = CityCamera()
    camera.resize(CGSize(width: 390, height: 844))
    camera.zoom(zoom)
    return camera
  }

  @Test func backRestoresThePageAndItsCamera() throws {
    var flow = FreeFlow()
    let start = camera(1), near = camera(3)
    flow.open(.stop(stop), from: "row", camera: start)
    flow.open(.way(stop, "7:1"), from: "way", camera: near)
    #expect(flow.stop == stop && !flow.closes)
    #expect(flow.back() == near)
    #expect(flow.page == .stop(stop) && flow.returned == "way" && flow.closes)
    #expect(flow.back() == start)
    #expect(flow.isHome && flow.returned == "row" && flow.back() == nil)
  }

  @Test func whatWasOpenStaysWhenASubscriptionEnds() {
    let home = camera(1)
    func kept(_ stop: CityRail.Stop?, _ vehicle: CitySnapshot.Vehicle?) -> FreeFlow { FreeFlow(keeping: stop, vehicle: vehicle, home: home) }
    let bus = vehicle("a", "7")
    var flow = kept(stop, bus)
    #expect(flow.page == .stop(stop) && flow.homeCamera == home && flow.back() == home && flow.isHome)
    flow = kept(nil, bus)
    #expect(flow.page == .vehicle(line: bus.line, id: bus.key) && flow.vehicle == bus.key && flow.back() == home)
    #expect(kept(nil, nil).isHome && kept(nil, nil).homeCamera == nil)
  }

  @Test func bothWaysGoesBackOnlyToItsOwnStop() {
    var flow = FreeFlow()
    flow.open(.stop(stop), from: "", camera: .init())
    flow.open(.way(stop, "7:1"), from: "", camera: .init())
    flow.both(camera: .init())
    #expect(flow.page == .stop(stop) && flow.closes)
    // Straight from the first page there is nothing to go back to, so the stop takes its place.
    var straight = FreeFlow()
    straight.open(.way(stop, "7:1"), from: "", camera: .init())
    straight.both(camera: .init())
    #expect(straight.page == .stop(stop) && straight.closes)
  }

  @Test func closingGoesAllTheWayAndForgettingStartsOver() {
    var flow = FreeFlow()
    let start = camera(3), fresh = camera(1)
    flow.open(.search, from: "search", camera: start)
    flow.open(.vehicle(line: "7", id: nil), from: "line", camera: start)
    flow.swap(.vehicle(line: "7", id: "a"))
    #expect(flow.vehicle == "a")
    flow.forget(home: fresh)
    #expect(flow.close() == fresh && flow.isHome && flow.returned == "search")
    #expect(flow.close() == nil)
  }

  // MARK: - Search and the first page

  private var finder: PhoneFinder {
    PhoneFinder(rail.stops + bus.corners(beside: rail), lineNames: ["N": ["N Judah"], "NOWL": ["N Judah Owl"], "7": ["Haight-Noriega"], "38R": ["Geary Rapid"]].merging(FreeMap.names.mapValues { [$0] }) { $0 + $1 })
  }

  @Test func searchFindsLines() {
    #expect(finder.lines("n") == ["N"])
    #expect(finder.lines("judah") == ["N"])
    #expect(finder.lines("n judah") == ["N"])
    #expect(finder.lines("f market") == ["F"])
    #expect(finder.lines("f judah").isEmpty)
    #expect(finder.lines("38 r") == ["38R"])
    #expect(finder.lines("haight") == ["7"])
    #expect(finder.lines("") == [] && finder.lines("zzz") == [])
  }

  @Test func whatIsAroundAddsALineEachTime() throws {
    let here = CityPlanner.Point(x: 741, y: 517)
    let stops = finder.around(here)
    #expect(!stops.isEmpty && stops.count <= 4)
    #expect(Set(stops.map(\.name)).count == stops.count)
    var shown = Set<String>()
    for stop in stops { #expect(!Set(stop.lines).isSubset(of: shown)); shown.formUnion(stop.lines) }
    // Lines that aren't running bring no stop.
    #expect(finder.around(here, running: []).isEmpty)
    #expect(finder.around(here, running: ["7"]).allSatisfy { $0.lines.contains("7") })
    #expect(finder.named("Embarcadero") != nil && finder.named("Nowhere") == nil)
  }

  // MARK: - The bundled planner

  @MainActor @Test func thePlannerNamesEveryLineAtAStationAndTheStreetcarAboveIt() async throws {
    let planner = CityJourney().planner
    try await planner.setBuses(bus)
    let station = try #require(rail.stops.first { $0.name == "Embarcadero" && !$0.lines.contains("F") })
    let calls = try await planner.calling(at: station, rail: rail)
    #expect(Set(calls.map(\.line)).isSuperset(of: ["J", "N", "F", "Blue", "Yellow"]))
    #expect(Set(calls.map { "\($0.line):\($0.direction)" }).count == calls.count)
  }

  // MARK: - The server

  @MainActor @Test func thePaywallStaysUntilTheServerHasAFreeMap() async throws {
    let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
    defaults.set(true, forKey: "accountsInstalled")
    let access = Access(api: Server([:]).api, shop: FakeShop(), vault: MemoryVault(), defaults: defaults, record: { nil }, recordFailing: { false })
    func open() -> AppModel {
      AppModel(store: TransitStore(source: LiveSource(baseURL: URL(string: "https://example.test")!)), defaults: defaults, launch: [:], access: access)
    }
    let model = open()
    // A subscriber is not asked about.
    await model.askFreeMap {}
    #expect(!model.guest && !model.freeMapOpen)
    _ = try? await access.newPass(after: nil)
    #expect(access.locked && model.showsPaywall)
    await model.askFreeMap { throw SubscriptionNeeded() }
    #expect(model.showsPaywall)
    await model.askFreeMap {}
    #expect(model.guest && !model.showsPaywall)
    // Kept for the next launch, and through a lost connection.
    let next = open()
    #expect(next.guest)
    await next.askFreeMap { throw URLError(.notConnectedToInternet) }
    #expect(next.guest)
    await next.askFreeMap { throw HTTPError(status: 404) }
    #expect(next.showsPaywall)
    #expect(open().showsPaywall)
  }

  @Test func theFreeVehiclesHaveAnAddressOfTheirOwn() throws {
    let source = LiveSource(baseURL: URL(string: "https://example.test")!)
    #expect(source.url("public/sf-vehicles").absoluteString == "https://example.test/api/public/sf-vehicles?buses=1")
    let free = try JSONDecoder().decode(CitySnapshot.self, from: Data(#"{"generatedAt":1200,"vehicles":[],"stale":{"muni":false,"bart":false}}"#.utf8))
    #expect(free.generatedAt == 1200 && free.vehicles.isEmpty)
    #expect(try JSONDecoder().decode(CitySnapshot.self, from: Data(#"{"vehicles":[]}"#.utf8)).generatedAt == nil)
  }
}
