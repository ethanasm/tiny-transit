import Foundation
import Testing
@testable import TinyTransit

// Vehicles that share a track keep their order along it and stay a vehicle's length apart; opposite
// directions, other levels and other agencies are free. The plainest cases of the page's
// fleet-spacing.test.ts, on the same made-up map: the `spacing` world of the motion golden file,
// 400 m wide and 2000 m tall at 2 px to the metre, where every track here runs north, up the screen.
// Its tracks are the raw ones: the M, the Y (BART, beneath it) and the 38 bus (on the street above it)
// all lie along x 192.5. A smaller y is further on.

@Suite("Vehicles that share a track")
struct SpacingTests {
  private static let t0 = 1_797_128_400.0

  /// The spacing world's tracks, and the mode of each of its vehicles.
  private static func world() throws -> (tracks: Tracks, modeOf: @Sendable (Vehicle) -> Mode) {
    let golden = try JSONDecoder().decode(MotionGolden.self, from: Repo.data("shared/fixtures/golden/motion.json"))
    let w = try #require(golden.worlds["spacing"])
    let staticData = try #require(w.staticData)
    return (Tracks(geometry: MapGeometry(manifest: w.manifest, staticData: staticData)), modeLookup(staticData))
  }

  /// A vehicle the feed puts at (x, y) metres on the map, on `line`, its fix 5 s old at the start.
  private static func vehicle(_ id: String, _ line: String, _ direction: Direction, _ x: Double, _ y: Double, tracks: Tracks) -> Vehicle {
    let p = fromMetres(tracks.geometry.manifest.origin, x, 2000 - y)
    let mode = modeLookup(tracks.staticData)
    let agency: Agency = line == "Y" ? .bart : .muni
    var v = Vehicle(
      id: "\(agency.rawValue):\(id)", agency: agency, line: line, headsign: "", label: id, direction: direction, bearing: nil, cars: 1, source: .gps,
      fixTime: t0 - 5, tripId: nil, lat: p.lat, lon: p.lon)
    v.cars = switch mode(v) {
    case .metro: 2
    case .bart: 5
    default: 1
    }
    return v
  }

  /// Plays the fleet for `seconds` at 30 frames a second, the same snapshot every 15 s, and gives
  /// each frame's live items by vehicle id.
  private static func play(_ vehicles: [Vehicle], _ tracks: Tracks, modeOf: @escaping @Sendable (Vehicle) -> Mode, seconds: Double = 30) -> [[String: FleetItem]] {
    let fleet = Fleet(tracks, modeOf: modeOf)
    var frames: [[String: FleetItem]] = []
    for n in 0..<Int(seconds * 30) {
      let dt = Double(n) / 30
      if n % (15 * 30) == 0 {
        var snap = Snapshot.empty
        snap.generatedAt = t0 + dt
        snap.vehicles = vehicles
        fleet.update(snap)
      }
      let items = fleet.frame(t0 + dt).filter { !$0.ghost }
      frames.append(Dictionary(items.map { ($0.vehicle.id, $0) }, uniquingKeysWith: { a, _ in a }))
    }
    return frames
  }

  /// Metres from the art's top where an item is drawn.
  private static func y(_ item: FleetItem?) -> Double { (item?.placement.y ?? .nan) / 2 }

  @Test func twoTrainsOnOneSpotSitAGapApart() throws {
    let (tracks, modeOf) = try Self.world()
    let frames = Self.play([Self.vehicle("1", "M", .outbound, 200, 1200, tracks: tracks), Self.vehicle("2", "M", .outbound, 200, 1200, tracks: tracks)], tracks, modeOf: modeOf)
    // Lead point to lead point: the leader's tail, the follower's nose and the margin. About 40 m for two-car Metro trains.
    let gap = tailMetres(.metro, 2) + noseMetres(.metro, 2) + Spacing.gapMarginMetres
    #expect(abs(gap - 40.15) < 0.1)
    for f in frames {
      // The lower id leads, at its fix; the other sits the gap behind it, from the first frame on.
      #expect(abs(Self.y(f["muni:1"]) - 1200) < 0.5)
      #expect(abs(Self.y(f["muni:2"]) - Self.y(f["muni:1"]) - gap) < 0.01)
    }
  }

  @Test func oppositeDirectionsAreNotHeld() throws {
    let (tracks, modeOf) = try Self.world()
    // A tunnel's two tracks, and two buses whose feeds both say "outbound" but which run opposite ways along one street.
    let frames = Self.play(
      [
        Self.vehicle("1", "M", .outbound, 200, 1000, tracks: tracks), Self.vehicle("2", "M", .inbound, 200, 1000, tracks: tracks),
        Self.vehicle("3", "X", .outbound, 346, 1000, tracks: tracks), Self.vehicle("4", "Z", .outbound, 350, 1000, tracks: tracks),
      ], tracks, modeOf: modeOf)
    for f in frames {
      #expect(f.count == 4)
      for (id, item) in f { #expect(abs(Self.y(item) - 1000) < 0.5, "\(id) at y \(Self.y(item))") }
    }
  }

  @Test func bartUnderMuniIsNotHeld() throws {
    let (tracks, modeOf) = try Self.world()
    // Their tracks lie on top of each other, one level apart, and they are two agencies.
    let frames = Self.play([Self.vehicle("1", "Y", .outbound, 194, 1200, tracks: tracks), Self.vehicle("2", "M", .outbound, 200, 1200, tracks: tracks)], tracks, modeOf: modeOf)
    for f in frames {
      #expect(abs(Self.y(f["bart:1"]) - 1200) < 0.5)
      #expect(abs(Self.y(f["muni:2"]) - 1200) < 0.5)
    }
  }
}
