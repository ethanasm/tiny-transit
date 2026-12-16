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
