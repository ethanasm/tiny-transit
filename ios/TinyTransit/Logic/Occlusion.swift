// Port of web/src/vehicles/occlusion.ts and the out-of-sight strengths in web/src/vehicles/layer.ts:
// where the map art hides the street behind buildings, from the building-height mask the art
// pipeline writes next to the tiles (lidar/occlusion.png and occlusion.json; see art/pilot/CORRIDOR.md), and
// how far out of sight each vehicle is drawn.
import Foundation

/// The T changes level under I-80. The building mask omits the freeway, so keep the
/// train dim until the Brannan side of the deck, where the surface rails first show.
let fourthStreetRamp = LatLon(lat: 37.779976, lon: -122.39863)

/// Distances along the two offset vehicle lanes, in map px. The painted rails and
/// the train's shading meet at exactly the same point, including with Reduce Motion.
struct FourthStreetDeck {
  struct Span {
    var mouth: Double
    var split: Double
  }
  let ramp: Pt
  private(set) var spans: [Int: Span] = [:]

  init(_ tracks: Tracks) {
    ramp = project(tracks.geometry.manifest, fourthStreetRamp)
    for lt in tracks.all where lt.agency == .muni && lt.line == "T" {
      for (i, st) in lt.stretches.enumerated() where st.level == .street {
        let side = lt.direction == .outbound ? -1 : 1
        guard lt.stretches.indices.contains(i + side), lt.stretches[i + side].level == .metro else { continue }
        let start = lt.track.sAt(st.from)
        let end = lt.track.sAt(st.to)
        let mouth = lt.track.locate(ramp, from: start, to: end).s
        spans[lt.index] = Span(mouth: mouth, split: side < 0 ? start : end)
      }
    }
  }

  func covers(_ item: BehindItem) -> Bool {
    guard let track = item.track, let span = spans[track], let s = item.s else { return false }
    return s >= min(span.mouth, span.split) && s <= max(span.mouth, span.split)
  }
}

/// A street vehicle is tested this high above the street, in metres: about half a bus or cable car (VEHICLE_Z).
let vehicleZ = 1.5
/// A vehicle moves between shown and behind over this many seconds, so it doesn't flicker at a building's edge (BEHIND_SEC).
let behindSec = 0.3
/// How much a vehicle out of sight (behind a building or underground) fades: it keeps 45% of its strength (BEHIND_DIM).
let behindDim = 0.55
/// Out of sight, a vehicle is drawn at no less than this; a faded one would otherwise go to 0.2 (BEHIND_FLOOR).
let behindFloor = 0.3

/// How strongly a vehicle's cars are drawn, before how much of it shows: dimmed out of sight, but
/// never below behindFloor unless it was already fainter. `fresh` is its freshness strength (1, 0.88
/// or 0.45), `behind` 0 in the open to 1 out of sight.
func carStrength(fresh: Double, behind: Double) -> Double {
  max(fresh * (1 - behindDim * behind), min(fresh, behindFloor))
}

/// Building heights over the map, one byte per mask px (metres, 0 = open ground). A point z metres
/// above the ground at map px (x, y) is hidden when the mask at (x, y - z * kPxPerMetre) is higher
/// than z. Outside the mask nothing is hidden.
struct OcclusionMask: Sendable {
  let heights: [UInt8]
  let width: Int
  let height: Int
  /// Bytes from one row of `heights` to the next: a decoded PNG may pad its rows.
  let rowBytes: Int
  /// Map px per mask px, both ways.
  let scale: Double
  /// Map px a point moves up the screen per metre above the ground.
  let kPxPerMetre: Double

  init?(heights: [UInt8], width: Int, height: Int, rowBytes: Int? = nil, scale: Double, kPxPerMetre: Double) {
    let stride = rowBytes ?? width
    guard width > 0, height > 0, stride >= width, heights.count >= stride * (height - 1) + width, scale > 0 else { return nil }
    self.heights = heights
    self.width = width
    self.height = height
    self.rowBytes = stride
    self.scale = scale
    self.kPxPerMetre = kPxPerMetre
  }

  func hidden(x: Double, y: Double, z: Double = vehicleZ) -> Bool {
    let fi = (x / scale).rounded(.down)
    let fj = ((y - z * kPxPerMetre) / scale).rounded(.down)
    guard fi >= 0, fj >= 0, fi < Double(width), fj < Double(height) else { return false }
    return Double(heights[Int(fj) * rowBytes + Int(fi)]) > z
  }
}

/// occlusion.json's fields: the mask's path, map px per mask px, and how far up the screen a metre is.
struct OcclusionMeta: Equatable, Sendable {
  let path: String
  let scale: Double
  let kPxPerMetre: Double
}

/// The fields the mask needs from lidar/occlusion.json, or nil when they are not there.
func parseOcclusionMeta(_ data: Data) -> OcclusionMeta? {
  guard let meta = parseWaterMeta(data), let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
    let k = j["kPxPerMetre"] as? NSNumber, CFGetTypeID(k) != CFBooleanGetTypeID(), k.doubleValue >= 0
  else { return nil }
  return OcclusionMeta(path: meta.path, scale: meta.scale, kPxPerMetre: k.doubleValue)
}

/// The key of the `n`th copy of a vehicle fading out (a ghost) in a frame, counting from 0.
func ghostKey(_ id: String, _ n: Int) -> String { "\(id)#\(n)" }

/// One drawn copy of a vehicle, as Behind needs it.
struct BehindItem {
  /// The copy's key: the vehicle's id, or for a ghost ghostKey(id, n).
  var key: String
  var id: String
  var ghost: Bool
  /// On the street, not underground.
  var street: Bool
  /// The lead car, map px.
  var point: Pt
  /// The track it runs on (its index in Tracks.all), if any.
  var track: Int?
  /// Lead car distance along the same track as the rails.
  var s: Double? = nil
}

/// How far out of sight each vehicle is drawn, 0 (in the open) to 1 (behind a building or
/// underground), eased over behindSec. One mask lookup per street vehicle per frame, at its lead
/// car. Underground trains are always 1: drawn dimmed and outlined in the tunnel band, so a train
/// in the subway doesn't read as on the street. One passing a portal eases between the two looks.
struct Behind {
  private struct State {
    var v: Double
    var t: Double
    var seen: Int
    var track: Int?
  }

  /// Per drawn copy, by its key. A copy left behind on a track switch takes its vehicle's first ghost
  /// key, ghostKey(id, 0).
  private var state: [String: State] = [:]
  private var steps = 0
  var reducedMotion: Bool

  let deck: FourthStreetDeck?

  init(reducedMotion: Bool = false, deck: FourthStreetDeck? = nil) {
    self.reducedMotion = reducedMotion
    self.deck = deck
  }

  /// How far out of sight each item is, in order. The fleet lists every live copy before any ghost,
  /// so a track switch is seen on the live copy first.
  mutating func step(_ items: [BehindItem], mask: OcclusionMask?, now: Double) -> [Double] {
    steps += 1
    let n = steps
    var out: [Double] = []
    out.reserveCapacity(items.count)
    for p in items {
      let target: Double = !p.street || deck?.covers(p) == true || (mask?.hidden(x: p.point.x, y: p.point.y) ?? false) ? 1 : 0
      var old = state[p.key]
      if let o = old, !p.ghost, o.track != p.track {
        // Onto another track: the copy left behind keeps this easing as it fades out; the live one
        // starts afresh where it is now.
        state[ghostKey(p.id, 0)] = o
        state[p.key] = nil
        old = nil
      }
      var v = target
      if let o = old, !reducedMotion {
        let dv = max(0, now - o.t) / behindSec
        v = target > o.v ? min(target, o.v + dv) : max(target, o.v - dv)
      }
      state[p.key] = State(v: v, t: now, seen: n, track: old?.track ?? p.track)
      out.append(v)
    }
    let gone = state.compactMap { $0.value.seen == n ? nil : $0.key }
    for k in gone { state[k] = nil }
    return out
  }
}
