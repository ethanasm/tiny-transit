// Port of replayFixture from web/src/data/client.ts, used for the app's fixture mode.
import Foundation

/// A stand-in for the snapshot service: a recorded snapshot replayed as if it was generated when the
/// replay began (`startAt` seconds into the run), with the server clock moving on at each poll.
/// After `loopSeconds` the run starts over, so an app left open keeps showing movement.
struct FixtureReplay: Sendable {
  let raw: Snapshot
  let wallNow: @Sendable () -> Double
  let loopSeconds: Double
  /// Wall time of replay second 0.
  private let t0: Double

  init(raw: Snapshot, wallNow: @escaping @Sendable () -> Double = { Date().timeIntervalSince1970 }, loopSeconds: Double = 420, startAt: Double = 0) {
    self.raw = raw
    self.wallNow = wallNow
    self.loopSeconds = loopSeconds
    t0 = wallNow() - startAt
  }

  func snapshot() -> Snapshot {
    let r = wallNow() - t0
    let k = (r / loopSeconds).rounded(.down)
    // Math.round: halves go up.
    let shift = (t0 + k * loopSeconds - raw.generatedAt + 0.5).rounded(.down)
    var s = raw
    s.generatedAt = raw.generatedAt + shift + (r - k * loopSeconds)
    s.vehicles = raw.vehicles.map { v in
      var v = v
      v.fixTime += shift
      return v
    }
    s.trips = raw.trips.map { t in
      var t = t
      t.stops = t.stops.map { TripStop(stopId: $0.stopId, placeId: $0.placeId, arrive: $0.arrive + shift, depart: $0.depart + shift) }
      return t
    }
    s.fetchedAt = Snapshot.FetchedAt(
      muniPositions: raw.fetchedAt.muniPositions.map { $0 + shift },
      muniTrips: raw.fetchedAt.muniTrips.map { $0 + shift },
      bart: raw.fetchedAt.bart.map { $0 + shift })
    return s
  }
}
