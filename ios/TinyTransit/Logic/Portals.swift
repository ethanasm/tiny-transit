// Port of web/src/vehicles/portals.ts: where vehicles come into sight other than at the edge of
// the map art.
import Foundation

struct TubeMouth: Sendable, Hashable {
  var name: String
  var agency: Agency
  /// Where the tube reaches the shore. Trains are fully shown from here inland.
  var mouth: LatLon
  /// Seaward of the mouth, trains fade in (or out) over this many metres of track, as if seen
  /// through the water; beyond that they are hidden. The far end is where they come into sight.
  var fadeMetres: Double
}

/// The Transbay Tube. The mouth is where BART's track crosses the pierhead line east of the Ferry
/// Building, the same point where the corridor data's tube stretch begins. Trains come up out of
/// the bay over the 350 m before it. To follow a redrawn shoreline, move this point, the page's
/// (portals.ts) and the data's tube cut together.
let tubeMouths = [TubeMouth(name: "Transbay Tube", agency: .bart, mouth: LatLon(lat: 37.7957, lon: -122.3921), fadeMetres: 350)]
