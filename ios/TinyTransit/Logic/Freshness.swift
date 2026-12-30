// Port of web/src/vehicles/freshness.ts.
import Foundation

enum Freshness: String, Codable, Sendable, Hashable { case live, faded, estimated }

/// Seconds a vehicle's position counts as live. Caltrain, Golden Gate Transit and SamTrans are
/// fetched every three minutes, so theirs is older than the usual 180 just before each fetch.
/// Port of shared/src/city-fresh.ts.
func liveSeconds(_ line: String) -> Double {
  line == "Caltrain" || line.hasPrefix("GG:") || line.hasPrefix("SM:") ? 300 : 180
}

/// How a marker is drawn. serverNow is the server's clock, never the phone's (see ServerClock).
func freshness(_ v: Vehicle, serverNow: Double) -> Freshness {
  if v.source == .estimated { return .estimated }
  return serverNow - v.fixTime < liveSeconds(v.line) ? .live : .faded
}
