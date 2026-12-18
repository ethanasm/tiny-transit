import Foundation
import JavaScriptCore

/// The city planner and street index are bundled together. Keep one context on
/// this actor so searching and routing never block the map's animation thread.
actor CityPlanner {
  struct Point: Decodable, Sendable, Equatable {
    let x, y: Double
  }

  struct Place: Codable, Sendable, Hashable {
    let name, detail: String
    let x, y: Double
    var isLocation: Bool { name == "My location" }

    /// Services can change between searches. Save station names and
    /// coordinates without caching the agencies that happened to be on.
    var recent: Self {
      let labels = detail.components(separatedBy: " · ")
      guard labels.allSatisfy({ ["Muni", "BART", "Caltrain"].contains($0) }) else { return self }
      return Self(name: name, detail: "Station", x: x, y: y)
    }

    var point: Point { Point(x: x, y: y) }
    fileprivate var object: [String: Any] { ["name": name, "detail": detail, "x": x, "y": y] }
  }

  struct Arrival: Decodable, Sendable, Identifiable {
    let id, line, mode, destination: String
    let minutes, direction: Int
  }

  struct Direction: Decodable, Sendable {
    let name: String
    let angle: Double
  }

  struct Board: Decodable, Sendable {
    let directions: [Direction]
    let arrivals: [Arrival]

    func arrivals(toward direction: Int?) -> [Arrival] {
      arrivals.filter { direction == nil || $0.direction == direction }
    }
  }

  struct Leg: Decodable, Sendable, Equatable {
    let kind, from, to, line, mode, destination, vehicleId: String
    let path: [Point]
    let minutes, stops, wait: Int
    let metres: Double
    var walking: Bool { kind == "walk" }
  }

  struct Trip: Decodable, Sendable, Equatable {
    let legs: [Leg]
    let minutes, walking: Int
    let live: Bool

    var rides: [Leg] { legs.filter { !$0.walking } }
    var vehicleIDs: Set<String> { Set(rides.map(\.vehicleId).filter { !$0.isEmpty }) }
    var firstBoardIsLive: Bool { rides.first.map { !$0.vehicleId.isEmpty } ?? false }
    var boardAfter: Int? {
      guard let ride = rides.first else { return nil }
      return legs.prefix(while: \.walking).reduce(ride.wait) { $0 + $1.minutes }
    }

    /// Keep the selected route through the next set of live estimates.
    func follows(_ other: Trip) -> Bool {
      rides.count == other.rides.count && zip(rides, other.rides).allSatisfy {
        $0.line == $1.line && $0.from == $1.from && $0.to == $1.to
      }
    }
  }

  private var module: JSValue?
  private enum Failure: Error { case unavailable }

  private func call<T: Decodable>(_ name: String, _ args: [Any]) throws -> T {
    if module == nil {
      let script = try String(contentsOf: BundleData.url("Data/city-planner.js"), encoding: .utf8)
      guard let context = JSContext() else { throw Failure.unavailable }
      let network = try String(contentsOf: BundleData.url("Data/city-network.json"), encoding: .utf8)
      context.setObject(network, forKeyedSubscript: "cityNetworkJSON" as NSString)
      context.evaluateScript(script)
      guard context.exception == nil else { throw Failure.unavailable }
      module = context.objectForKeyedSubscript("CityPlanner")
    }
    guard let result = module?.invokeMethod(name, withArguments: args),
          result.context.exception == nil, !result.isUndefined else { throw Failure.unavailable }
    let value: Any = result.toObject() ?? NSNull()
    return try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: value, options: .fragmentsAllowed))
  }

  private func reports(_ vehicles: [CitySnapshot.Vehicle]) -> [[String: Any]] {
    vehicles.filter { !$0.isBus }.map { vehicle in
      var report: [String: Any] = ["id": vehicle.key, "line": vehicle.line, "x": vehicle.x, "y": vehicle.y,
                                   "angle": vehicle.angle, "time": vehicle.time]
      report["destination"] = vehicle.destination
      return report
    }
  }

  func search(_ query: String, hidden: HiddenAgencies = []) throws -> [Place] {
    try call("search", [query, hidden.excludedModes])
  }

  func locate(_ coordinate: LatLon) throws -> Place? { try call("locate", [coordinate.lat, coordinate.lon]) }

  func board(_ stop: CityRail.Stop, vehicles: [CitySnapshot.Vehicle], now: Double, hidden: HiddenAgencies = []) throws -> Board {
    let station: [String: Any] = ["name": stop.name, "x": stop.x, "y": stop.y]
    return try call("board", [station, reports(vehicles), now, hidden.excludedModes])
  }

  func trips(from: Place, to: Place, vehicles: [CitySnapshot.Vehicle], now: Double, hidden: HiddenAgencies = []) throws -> [Trip] {
    try call("trips", [from.object, to.object, reports(vehicles), now, hidden.excludedModes])
  }
}
