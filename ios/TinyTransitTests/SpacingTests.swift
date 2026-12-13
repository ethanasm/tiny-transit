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

  /// A vehicle the feed puts at (x, y) metres on the map, on `line`, its fix `fix` seconds after the
  /// start (by default 5 s before it).
  private static func vehicle(_ id: String, _ line: String, _ direction: Direction, _ x: Double, _ y: Double, fix: Double = -5, tracks: Tracks) -> Vehicle {
    let p = fromMetres(tracks.geometry.manifest.origin, x, 2000 - y)
    let mode = modeLookup(tracks.staticData)
    let agency: Agency = line == "Y" ? .bart : .muni
    var v = Vehicle(
      id: "\(agency.rawValue):\(id)", agency: agency, line: line, headsign: "", label: id, direction: direction, bearing: nil, cars: 1, source: .gps,
      fixTime: t0 + fix, tripId: nil, lat: p.lat, lon: p.lon)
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
    play(tracks, modeOf: modeOf, seconds: seconds) { _ in vehicles }
  }

  /// The same, with a snapshot from `feed` (given the seconds since the start) every 15 s, to
  /// `fleet` if given, else to a new one.
  private static func play(_ tracks: Tracks, modeOf: @escaping @Sendable (Vehicle) -> Mode, seconds: Double, feed: (Double) -> [Vehicle], fleet given: Fleet? = nil) -> [[String: FleetItem]] {
    let fleet = given ?? Fleet(tracks, modeOf: modeOf)
    var frames: [[String: FleetItem]] = []
    for n in 0..<Int(seconds * 30) {
      let dt = Double(n) / 30
      if n % (15 * 30) == 0 {
        var snap = Snapshot.empty
        snap.generatedAt = t0 + dt
        snap.vehicles = feed(dt)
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

  @Test func noSwapWithoutRoomToLand() throws {
    let (tracks, modeOf) = try Self.world()
    // The M "1" is stuck at y 1200 (its fix never changes). The M "3" stands at y 1150 with a fresh fix
    // every snapshot. The M "2" comes up behind "1" from y 1300, its fix put at y 1130 from 15 s on: past
    // both. Where its plan has it there is room ahead of "1" for only 10 m, so it is not let past.
    let frames = Self.play(tracks, modeOf: modeOf, seconds: 75) { dt in
      [
        Self.vehicle("1", "M", .outbound, 200, 1200, fix: -10, tracks: tracks),
        Self.vehicle("3", "M", .outbound, 200, 1150, fix: dt - 5, tracks: tracks),
        dt < 15 ? Self.vehicle("2", "M", .outbound, 200, 1300, fix: -10, tracks: tracks) : Self.vehicle("2", "M", .outbound, 200, 1130, fix: dt - 5, tracks: tracks),
      ]
    }
    let gap = tailMetres(.metro, 2) + noseMetres(.metro, 2) + Spacing.gapMarginMetres
    let ids = ["muni:1", "muni:2", "muni:3"]
    for (n, f) in frames.enumerated() {
      for a in 0..<ids.count {
        for b in (a + 1)..<ids.count {
          guard let p = f[ids[a]], let q = f[ids[b]], p.alpha == 1, q.alpha == 1, p.presence == 1, q.presence == 1 else { continue }
          #expect(abs(Self.y(p) - Self.y(q)) > gap - 0.01, "\(ids[a]) and \(ids[b]) at \(Double(n) / 30) s")
        }
      }
      #expect(f["muni:2"]?.alpha == 1)
    }
    #expect(abs(Self.y(frames.last!["muni:2"]) - (1200 + gap)) < 0.1)
  }

  @Test func noPassingALeaderThatIsStillMoving() throws {
    let (tracks, modeOf) = try Self.world()
    // Southbound, the M and the L both 500 m up their branches, then both reported 500 m past the
    // join, on one spot. The second onto the shared track has its plan past the first for good, but
    // the first does not stop until it is at that spot, so the second follows it down the shared
    // track: it is never let past it, and neither ever fades.
    let frames = Self.play(tracks, modeOf: modeOf, seconds: 90) { dt in
      dt < 15
        ? [Self.vehicle("1", "M", .inbound, 100, 300, tracks: tracks), Self.vehicle("2", "L", .inbound, 300, 300, tracks: tracks)]
        : [Self.vehicle("1", "M", .inbound, 200, 1300, fix: 10, tracks: tracks), Self.vehicle("2", "L", .inbound, 200, 1300, fix: 10, tracks: tracks)]
    }
    var first: String?
    var both = 0
    for (n, f) in frames.enumerated() {
      let t = Double(n) / 30
      #expect(f["muni:1"]?.alpha == 1 && f["muni:2"]?.alpha == 1, "at \(t) s")
      guard let m = f["muni:1"], let l = f["muni:2"], Self.y(m) > 850, Self.y(l) > 850 else { continue }
      both += 1
      let ahead = Self.y(m) > Self.y(l) ? "muni:1" : "muni:2"
      if first == nil { first = ahead }
      #expect(ahead == first, "at \(t) s")
    }
    #expect(both > 30 * 10)
  }

  @Test func neverDrawnBeforeItsTrackNorOnTheOneAhead() throws {
    let (tracks, modeOf) = try Self.world()
    // Two 19s reported at its first stop, at y 1500; from 15 s on the first is reported 50 m on.
    let frames = Self.play(tracks, modeOf: modeOf, seconds: 40) { dt in
      [
        dt < 15 ? Self.vehicle("1", "19", .inbound, 150, 1500, tracks: tracks) : Self.vehicle("1", "19", .inbound, 150, 1450, fix: dt - 5, tracks: tracks),
        Self.vehicle("2", "19", .inbound, 150, 1500, tracks: tracks),
      ]
    }
    let clear = tailMetres(.bus, 1) + noseMetres(.bus, 1)
    for (n, f) in frames.enumerated() {
      let t = Double(n) / 30
      for (id, item) in f { #expect(item.lineTrack!.track.metresAt(item.s!) >= -1e-6, "\(id) at \(t) s") }
      guard let a = f["muni:1"], let b = f["muni:2"] else { continue }
      if a.presence > 0 && b.presence > 0 { #expect(Self.y(b) - Self.y(a) > clear, "at \(t) s") }
      if t < 15 { #expect(b.presence == 0, "at \(t) s") }
    }
    #expect(frames.last!["muni:2"]!.presence == 1)
    #expect(abs(Self.y(frames.last!["muni:2"]) - 1500) < 0.5)
  }

  @Test func fleetsShareOneSharedTracks() throws {
    let (tracks, modeOf) = try Self.world()
    let shared = SharedTracks(tracks.all)
    let feed: (Double) -> [Vehicle] = { _ in
      [Self.vehicle("1", "M", .inbound, 100, 900, tracks: tracks), Self.vehicle("2", "L", .inbound, 100, 950, tracks: tracks)]
    }
    // A fleet given the tracks' SharedTracks moves exactly as one that works them out itself.
    let own = Self.play(tracks, modeOf: modeOf, seconds: 20, feed: feed)
    let given = Self.play(tracks, modeOf: modeOf, seconds: 20, feed: feed, fleet: Fleet(tracks, modeOf: modeOf, shared: shared))
    #expect(own.count == given.count)
    for (a, b) in zip(own, given) {
      #expect(Set(a.keys) == Set(b.keys))
      for (id, x) in a { #expect(Self.y(x) == Self.y(b[id]) && x.presence == b[id]!.presence) }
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
