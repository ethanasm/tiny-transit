// Port of web/src/vehicles/freshness.ts.
import Foundation

enum Freshness: String, Codable, Sendable, Hashable { case live, faded, estimated }

/// A GPS fix counts as live while it is under this many seconds old.
let liveSeconds = 180.0

/// How a marker is drawn. serverNow is the server's clock, never the phone's (see ServerClock).
func freshness(_ v: Vehicle, serverNow: Double) -> Freshness {
  if v.source == .estimated { return .estimated }
  return serverNow - v.fixTime < liveSeconds ? .live : .faded
}
