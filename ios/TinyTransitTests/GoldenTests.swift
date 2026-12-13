import Foundation
import Testing
@testable import TinyTransit

// The Swift ports must give the TypeScript's answers. shared/fixtures/golden/*.json is written by
// `npm run golden` from the TypeScript; a Vitest test fails when those files are stale.

private let tolerance = 1e-6

private func close(_ a: Double, _ b: Double) -> Bool { abs(a - b) <= tolerance }

private func golden<T: Decodable>(_ type: T.Type, _ name: String) throws -> T {
  try Repo.decode(T.self, "shared/fixtures/golden/\(name)")
}

private struct ProjectionGolden: Decodable {
  struct ProjectCase: Decodable { var manifest: String; var lat, lon, x, y: Double }
  struct UnprojectCase: Decodable { var manifest: String; var x, y, lat, lon: Double }
  struct MetresCase: Decodable { var a, b: LatLon; var metres: Double }
  var manifests: [String: MapManifest]
  var project: [ProjectCase]
  var unproject: [UnprojectCase]
  var metres: [MetresCase]
}

private struct TripGolden: Decodable {
  struct Case: Decodable {
    var fixture, origin, dest: String
    var now: Double
    var options: [TripOption]?
    var error: String?
    var placeId: String?
  }
  var cases: [Case]
}

private struct NearestGolden: Decodable {
  struct Case: Decodable {
    var fixture: String
    var lat, lon, maxMetres: Double
    var placeId: String?
  }
  var cases: [Case]
}

private struct FreshnessGolden: Decodable {
  struct Case: Decodable { var fixture, id: String; var serverNow: Double; var freshness: Freshness }
  var cases: [Case]
}

private struct PlacementGolden: Decodable {
  struct P: Decodable {
    var x, y, screenAngle, lane: Double
    var view: VehicleView
    var level: Level
  }
  struct Case: Decodable {
    var fixture, manifest, vehicleId: String
    var placement: P?
  }
  var cases: [Case]
}

private struct VehicleInfoGolden: Decodable {
  struct Case: Decodable {
    var fixture, vehicleId: String
    var now: Double
    var info: VehicleInfo
  }
  var cases: [Case]
}

@Suite("Golden parity with the TypeScript")
struct GoldenTests {
  @Test func projectAndUnproject() throws {
    let g = try golden(ProjectionGolden.self, "projection.json")
    #expect(g.project.count > 50)
    for c in g.project {
      let m = try #require(g.manifests[c.manifest])
      let p = project(m, LatLon(lat: c.lat, lon: c.lon))
      #expect(close(p.x, c.x) && close(p.y, c.y), "project \(c.manifest) \(c.lat),\(c.lon): \(p) vs \(c.x),\(c.y)")
    }
    for c in g.unproject {
      let m = try #require(g.manifests[c.manifest])
      let ll = unproject(m, Pt(x: c.x, y: c.y))
      #expect(close(ll.lat, c.lat) && close(ll.lon, c.lon), "unproject \(c.manifest) \(c.x),\(c.y)")
    }
    for c in g.metres {
      #expect(close(metresBetween(c.a, c.b), c.metres))
    }
  }

  @Test func tripOptionsMatch() throws {
    let g = try golden(TripGolden.self, "trip-options.json")
    let fixtures = ["recorded": try Repo.fixture("recorded"), "sample": try Repo.fixture("sample")]
    #expect(g.cases.count > 100)
    var compared = 0
    for c in g.cases {
      let f = try #require(fixtures[c.fixture])
      let label = "\(c.fixture) \(c.origin) to \(c.dest) at \(c.now)"
      do {
        let got = try tripOptions(snapshot: f.snapshot, staticData: f.staticData, origin: c.origin, dest: c.dest, now: c.now)
        let want = try #require(c.options, "\(label): expected an error, got \(got.count) options")
        #expect(got == want, "\(label)")
        compared += want.count
      } catch let e as UnknownPlaceError {
        #expect(c.error == "unknownPlace" && c.placeId == e.placeId, "\(label): unexpected \(e)")
      }
    }
    #expect(compared > 500)
  }

  @Test func nearestPlaceMatches() throws {
    let g = try golden(NearestGolden.self, "nearest-place.json")
    let fixtures = ["recorded": try Repo.recordedStatic, "sample": try Repo.sampleStatic]
    for c in g.cases {
      let s = try #require(fixtures[c.fixture])
      let got = nearestPlace(s, LatLon(lat: c.lat, lon: c.lon), maxMetres: c.maxMetres)
      #expect(got?.id == c.placeId, "\(c.fixture) \(c.lat),\(c.lon) within \(c.maxMetres)")
    }
  }

  @Test func freshnessMatches() throws {
    let g = try golden(FreshnessGolden.self, "freshness.json")
    let fixtures = ["recorded": try Repo.recordedSnapshot, "sample": try Repo.sampleSnapshot]
    let byId = fixtures.mapValues { s in Dictionary(s.vehicles.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b }) }
    #expect(g.cases.contains { $0.freshness == .faded } && g.cases.contains { $0.freshness == .live })
    for c in g.cases {
      let vehicle = try #require(byId[c.fixture]?[c.id])
      #expect(freshness(vehicle, serverNow: c.serverNow) == c.freshness, "\(c.id) at \(c.serverNow)")
    }
  }

  @Test func placementMatches() throws {
    let g = try golden(PlacementGolden.self, "placement.json")
    let manifests = try golden(ProjectionGolden.self, "projection.json").manifests
    var geometries: [String: MapGeometry] = [:]
    var placed = 0
    for c in g.cases {
      let f = try Repo.fixture(c.fixture)
      let key = "\(c.fixture)/\(c.manifest)"
      let geo = try geometries[key] ?? MapGeometry(manifest: #require(manifests[c.manifest]), staticData: f.staticData)
      geometries[key] = geo
      let v = try #require(f.snapshot.vehicles.first { $0.id == c.vehicleId })
      let got = geo.placeVehicle(v)
      guard let want = c.placement else {
        #expect(got == nil, "\(c.vehicleId) should not be placed")
        continue
      }
      let p = try #require(got, "\(c.vehicleId) should be placed")
      #expect(close(p.x, want.x) && close(p.y, want.y), "\(c.vehicleId) at \(p.x),\(p.y) not \(want.x),\(want.y)")
      #expect(close(p.screenAngle, want.screenAngle), "\(c.vehicleId) angle \(p.screenAngle) not \(want.screenAngle)")
      #expect(p.view == want.view && p.level == want.level && close(p.lane, want.lane), "\(c.vehicleId) view or level")
      placed += 1
    }
    #expect(placed > 150)
  }

  @Test func vehicleInfoMatches() throws {
    let g = try golden(VehicleInfoGolden.self, "vehicle-info.json")
    let fixtures = ["recorded": try Repo.fixture("recorded"), "sample": try Repo.fixture("sample")]
    #expect(g.cases.contains { !$0.info.nextStops.isEmpty } && g.cases.contains { $0.info.tripId == nil })
    for c in g.cases {
      let f = try #require(fixtures[c.fixture])
      let v = try #require(f.snapshot.vehicles.first { $0.id == c.vehicleId })
      let got = vehicleInfo(v, snapshot: f.snapshot, staticData: f.staticData, now: c.now)
      #expect(got == c.info, "\(c.fixture) \(c.vehicleId) at \(c.now)")
    }
  }
}
