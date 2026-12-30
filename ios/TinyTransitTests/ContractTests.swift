import Foundation
import Testing
@testable import TinyTransit

/// Every key path in a JSON value: "a.b", "a.list[]", "a.list[].c".
private func keyPaths(_ value: Any, _ prefix: String = "") -> Set<String> {
  var out = Set<String>()
  if let dict = value as? [String: Any] {
    for (k, v) in dict {
      let p = prefix.isEmpty ? k : "\(prefix).\(k)"
      out.insert(p)
      out.formUnion(keyPaths(v, p))
    }
  } else if let list = value as? [Any] {
    for v in list { out.formUnion(keyPaths(v, "\(prefix)[]")) }
  }
  return out
}

/// Decodes `path` as T, encodes it again and checks nothing was dropped or changed.
private func roundTrips<T: Codable>(_ type: T.Type, _ path: String) throws {
  let original = try Repo.data(path)
  let decoded = try JSONDecoder().decode(T.self, from: original)
  let encoded = try JSONEncoder().encode(decoded)
  let a = try JSONSerialization.jsonObject(with: original)
  let b = try JSONSerialization.jsonObject(with: encoded)
  let ka = keyPaths(a)
  let kb = keyPaths(b)
  #expect(ka.subtracting(kb).isEmpty, "keys lost from \(path): \(ka.subtracting(kb).sorted())")
  #expect(kb.subtracting(ka).isEmpty, "keys added to \(path): \(kb.subtracting(ka).sorted())")
  #expect((a as AnyObject).isEqual(b), "values changed in \(path)")
}

@Suite("Contract types")
struct ContractTests {
  @Test func staticSampleRoundTrips() throws { try roundTrips(StaticData.self, "shared/fixtures/static.sample.json") }
  @Test func staticCorridorRoundTrips() throws { try roundTrips(StaticData.self, "shared/data/static.json") }
  @Test func snapshotSampleRoundTrips() throws { try roundTrips(Snapshot.self, "shared/fixtures/snapshot.sample.json") }
  @Test func snapshotRecordedRoundTrips() throws { try roundTrips(Snapshot.self, "shared/fixtures/snapshot.recorded.json") }

  @Test func aBadEntryLeavesTheRestOfTheSnapshot() throws {
    var json = try JSONSerialization.jsonObject(with: Repo.data("shared/fixtures/snapshot.recorded.json")) as! [String: Any]
    var vehicles = json["vehicles"] as! [[String: Any]]
    var trips = json["trips"] as! [[String: Any]]
    let (vehicleCount, tripCount) = (vehicles.count, trips.count)
    vehicles[0]["agency"] = "caltrain"  // One this version doesn't know.
    vehicles[1]["lat"] = NSNull()
    trips[0]["agency"] = "caltrain"
    json["vehicles"] = vehicles
    json["trips"] = trips
    let s = try JSONDecoder().decode(Snapshot.self, from: JSONSerialization.data(withJSONObject: json))
    #expect(s.vehicles.count == vehicleCount - 2 && s.trips.count == tripCount - 1)
    #expect(s.vehicles.map(\.id) == vehicles.dropFirst(2).map { $0["id"] as? String })
    // None that can be read is a broken reply, not a city without vehicles.
    json["vehicles"] = vehicles.map { $0.merging(["agency": "caltrain"]) { $1 } }
    let broken = try JSONSerialization.data(withJSONObject: json)
    #expect(throws: (any Error).self) { try JSONDecoder().decode(Snapshot.self, from: broken) }
    json["vehicles"] = [Any]()
    #expect(try JSONDecoder().decode(Snapshot.self, from: JSONSerialization.data(withJSONObject: json)).vehicles.isEmpty)
  }

  @Test func aBadVehicleLeavesTheRestOfTheCityFeeds() throws {
    let city = #"{"vehicles":[{"id":"a","line":"M","x":1,"y":2,"angle":null,"time":5},{"id":"b","line":"M","x":1,"y":2,"angle":3,"time":5},7]}"#
    #expect(try JSONDecoder().decode(CitySnapshot.self, from: Data(city.utf8)).vehicles.map(\.key) == ["b"])
    let buses = #"{"vehicles":[{"id":"ggt:1","line":"GG 101","time":1,"lat":37,"lon":-122,"bearing":0},{"id":"ggt:2"}]}"#
    #expect(try JSONDecoder().decode(MarketBusFeed.self, from: Data(buses.utf8)).vehicles.map(\.id) == ["ggt:1"])
  }

  @Test func theCityFeedSaysWhichAgenciesAreBehind() throws {
    func note(_ stale: String, _ hidden: HiddenAgencies = []) throws -> String? {
      let feed = try JSONDecoder().decode(CitySnapshot.self, from: Data(#"{"vehicles":[]\#(stale)}"#.utf8))
      return hidden.behindNote(feed.stale)
    }
    #expect(try note("") == nil)  // An older server.
    #expect(try note(#","stale":{"muni":true,"bart":false}"#) == "Muni data is behind")
    #expect(try note(#","stale":{"muni":true,"bart":true}"#) == "Muni and BART data are behind")
    #expect(try note(#","stale":{"muni":true,"bart":true}"#, .muni) == "BART data is behind")
  }

  @Test func manifestRoundTrips() throws { try roundTrips(MapManifest.self, "web/public/lidar/manifest.json") }

  @Test func goldenTripOptionsDecodeAsTripOptions() throws {
    // TripOption has no fixture of its own; the golden file holds hundreds of them.
    let golden = try JSONSerialization.jsonObject(with: Repo.data("shared/fixtures/golden/trip-options.json")) as! [String: Any]
    let cases = golden["cases"] as! [[String: Any]]
    let options = cases.compactMap { $0["options"] as? [Any] }.flatMap { $0 }
    #expect(options.count > 100)
    let data = try JSONSerialization.data(withJSONObject: options)
    let decoded = try JSONDecoder().decode([TripOption].self, from: data)
    let again = try JSONSerialization.jsonObject(with: JSONEncoder().encode(decoded))
    #expect(keyPaths(options) == keyPaths(again))
    #expect((options as AnyObject).isEqual(again))
  }

  // The counts move whenever shared/data/static.json or the recorded snapshot is rebuilt
  // (npm run build:static, npm run fixtures:recorded): update them with the data.
  @Test func recordedSnapshotHasWhatTheHandOverSays() throws {
    let s = try Repo.recordedSnapshot
    #expect(s.generatedAt == 1_797_128_594)
    #expect(s.vehicles.filter { $0.agency == .bart }.count == 6)
    #expect(s.vehicles.filter { $0.agency == .muni }.count == 200)
    #expect(s.vehicles.contains { $0.bearing == nil })
    let st = try Repo.recordedStatic
    #expect(st.places.count == 31)
    #expect(st.places.filter(\.station).count == 18)
  }
}
