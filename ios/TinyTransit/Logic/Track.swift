// Port of web/src/motion/track.ts: a path a vehicle runs along, in map pixels, with positions
// measured as distance along it.
import Foundation

/// A polyline in full-resolution map px; `s` is distance along it in px. Given the same points in
/// ground metres it also converts between px and metres segment by segment, because the camera
/// foreshortens the along-street direction and a px is not the same distance everywhere. Without
/// ground points a px counts as a metre.
struct Track: Sendable, Hashable {
  let pts: [Pt]
  /// Pixel distance at each point.
  let cum: [Double]
  /// Ground distance at each point; nil without ground points, when it is `cum`.
  private let cumM: [Double]?
  let length: Double
  let metres: Double

  init(_ points: [Pt], ground: [EN]? = nil) {
    precondition(points.count >= 2, "a track needs two points")
    precondition(ground == nil || ground!.count == points.count, "ground points must match the track points")
    pts = points
    var cum = [0.0]
    for i in points.indices.dropFirst() { cum.append(cum[i - 1] + hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)) }
    self.cum = cum
    if let ground {
      var cumM = [0.0]
      for i in ground.indices.dropFirst() { cumM.append(cumM[i - 1] + hypot(ground[i].e - ground[i - 1].e, ground[i].n - ground[i - 1].n)) }
      self.cumM = cumM
      metres = cumM.last!
    } else {
      cumM = nil
      metres = cum.last!
    }
    length = cum.last!
  }

  /// Index of the segment holding s; s outside the track falls in the first or last segment.
  private func seg(_ s: Double, _ cum: [Double]) -> Int {
    var lo = 0
    var hi = cum.count - 2
    while lo < hi {
      let mid = (lo + hi + 1) >> 1
      if cum[mid] <= s { lo = mid } else { hi = mid - 1 }
    }
    // Skip zero-length segments so a direction always exists.
    while lo < cum.count - 2 && cum[lo + 1] - cum[lo] == 0 { lo += 1 }
    return lo
  }

  /// The point at distance s. Past either end it carries on in a straight line along the end segment.
  func pointAt(_ s: Double) -> Pt {
    let i = seg(s, cum)
    let a = pts[i]
    let b = pts[i + 1]
    let len = cum[i + 1] - cum[i]
    let u = len > 0 ? (s - cum[i]) / len : 0
    return Pt(x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u)
  }

  /// Direction of travel at s, in degrees clockwise from screen up, 0 to 360. With a span, the
  /// direction from s - span/2 to s + span/2: a vehicle that long turns gradually through a bend
  /// instead of snapping round at the corner point.
  func angleAt(_ s: Double, span: Double = 0) -> Double {
    let dx: Double
    let dy: Double
    if span > 0 {
      let a = pointAt(s - span / 2)
      let b = pointAt(s + span / 2)
      dx = b.x - a.x
      dy = b.y - a.y
    } else {
      let i = seg(s, cum)
      dx = pts[i + 1].x - pts[i].x
      dy = pts[i + 1].y - pts[i].y
    }
    let deg = (atan2(dx, -dy) * 180) / Double.pi
    return (deg + 360).truncatingRemainder(dividingBy: 360)
  }

  /// The nearest point of the track to p between `from` and `to`: its distance along, and p's
  /// signed offset in px, positive to the left of travel as seen on screen.
  func locate(_ p: Pt, from: Double = 0, to: Double? = nil) -> (s: Double, offset: Double) {
    let to = to ?? length
    var best = (s: 0.0, offset: 0.0, d: Double.infinity)
    for i in 0..<(pts.count - 1) {
      let c0 = cum[i]
      let c1 = cum[i + 1]
      let len = c1 - c0
      if len == 0 || c1 < from || c0 > to { continue }
      let a = pts[i]
      let b = pts[i + 1]
      let tx = (b.x - a.x) / len
      let ty = (b.y - a.y) / len
      let along = max(max(0, from - c0), min(min(len, to - c0), (p.x - a.x) * tx + (p.y - a.y) * ty))
      let qx = a.x + tx * along
      let qy = a.y + ty * along
      let d = hypot(p.x - qx, p.y - qy)
      // Left of travel on screen (y down) is the direction turned a quarter anticlockwise: (ty, -tx).
      if d < best.d { best = (c0 + along, (p.x - qx) * ty - (p.y - qy) * tx, d) }
    }
    return (best.s, best.offset)
  }

  /// Ground metres at pixel distance s.
  func metresAt(_ s: Double) -> Double {
    guard let cumM else { return s }
    return convert(s, cum, cumM)
  }

  /// Pixel distance at ground metres m.
  func sAt(_ m: Double) -> Double {
    guard let cumM else { return m }
    return convert(m, cumM, cum)
  }

  private func convert(_ v: Double, _ from: [Double], _ to: [Double]) -> Double {
    let i = seg(v, from)
    let len = from[i + 1] - from[i]
    let u = len > 0 ? (v - from[i]) / len : 0
    return to[i] + (to[i + 1] - to[i]) * u
  }
}

/// One car of a train on its track: its centre in map px and the way it points.
struct CarPosition: Sendable, Hashable {
  var x: Double
  var y: Double
  /// Degrees clockwise from screen up.
  var angle: Double
}

/// Where each car of a train sits: the lead car's centre at leadS, every car behind it one car
/// length further back along the same track, so a train bends round a curve. Each car's angle is
/// the direction from its rear end to its front end, both on the track, as its bogies would be.
/// `carLengthPx` is a length per car, lead first (the last one stands for any car past the list);
/// neighbours' centres sit half of each one's length apart.
func carPositions(_ track: Track, leadS: Double, cars: Int, carLengthPx: [Double]) -> [CarPosition] {
  func lenOf(_ i: Int) -> Double { i < carLengthPx.count ? carLengthPx[i] : carLengthPx.last ?? 0 }
  var out: [CarPosition] = []
  var s = leadS
  for i in 0..<max(0, cars) {
    if i > 0 { s -= (lenOf(i - 1) + lenOf(i)) / 2 }
    let p = track.pointAt(s)
    out.append(CarPosition(x: p.x, y: p.y, angle: track.angleAt(s, span: lenOf(i))))
  }
  return out
}
