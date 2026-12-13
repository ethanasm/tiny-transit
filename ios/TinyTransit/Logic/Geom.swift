// Port of web/src/map/geom.ts: polyline maths in ground metres east and north of the map origin.
import Foundation

struct Line: Sendable, Hashable {
  var pts: [EN]
  /// Arc length at each point, from 0.
  var cum: [Double]
  var length: Double

  init(_ pts: [EN]) {
    self.pts = pts
    var cum = [0.0]
    for i in pts.indices.dropFirst() {
      cum.append(cum[i - 1] + hypot(pts[i].e - pts[i - 1].e, pts[i].n - pts[i - 1].n))
    }
    self.cum = cum
    length = cum.last ?? 0
  }

  /// A line whose arc lengths are already known: one segment of a longer line, measured along that one.
  init(pts: [EN], cum: [Double], length: Double) {
    self.pts = pts
    self.cum = cum
    self.length = length
  }
}

struct OnLine: Sendable, Hashable {
  var e: Double
  var n: Double
  /// Distance from the query point to the line.
  var dist: Double
  /// Arc length of the nearest point.
  var s: Double
  /// Unit tangent in the line's direction of travel.
  var t: EN
  /// Signed distance to the left of the direction of travel.
  var left: Double
}

private func segTangent(_ line: Line, _ i: Int) -> EN {
  let a = line.pts[i]
  let b = line.pts[min(i + 1, line.pts.count - 1)]
  let h = hypot(b.e - a.e, b.n - a.n)
  let len = h == 0 ? 1 : h
  return EN(e: (b.e - a.e) / len, n: (b.n - a.n) / len)
}

/// The nearest point of the line to p, optionally only between arc lengths `from` and `to`.
func nearestOnLine(_ line: Line, _ p: EN, from: Double = 0, to: Double = .infinity) -> OnLine? {
  guard line.pts.count >= 2 else { return nil }
  var best: OnLine?
  for i in 0..<(line.pts.count - 1) {
    let a = line.pts[i]
    let b = line.pts[i + 1]
    let c0 = line.cum[i]
    let c1 = line.cum[i + 1]
    if c1 < from || c0 > to { continue }
    let de = b.e - a.e
    let dn = b.n - a.n
    let len2 = de * de + dn * dn
    if len2 == 0 { continue }
    let len = len2.squareRoot()
    let lo = max(0, (from - c0) / len)
    let hi = min(1, (to - c0) / len)
    let u = max(lo, min(hi, ((p.e - a.e) * de + (p.n - a.n) * dn) / len2))
    let q = EN(e: a.e + u * de, n: a.n + u * dn)
    let dist = hypot(p.e - q.e, p.n - q.n)
    if best == nil || dist < best!.dist {
      let t = EN(e: de / len, n: dn / len)
      best = OnLine(e: q.e, n: q.n, dist: dist, s: c0 + u * len, t: t, left: -t.n * (p.e - q.e) + t.e * (p.n - q.n))
    }
  }
  return best
}

/// Every place along the line that is locally nearest to p (one per approach, so a line that
/// doubles back past p gives two), in order along the line.
func nearestPlacesOnLine(_ line: Line, _ p: EN, from: Double = 0, to: Double = .infinity) -> [OnLine] {
  var perSeg: [OnLine] = []
  for i in 0..<max(0, line.pts.count - 1) {
    if line.cum[i + 1] < from || line.cum[i] > to { continue }
    let seg = Line(pts: [line.pts[i], line.pts[i + 1]], cum: [line.cum[i], line.cum[i + 1]], length: line.cum[i + 1])
    if let on = nearestOnLine(seg, p, from: from, to: to) { perSeg.append(on) }
  }
  var out: [OnLine] = []
  for (i, on) in perSeg.enumerated() {
    if i > 0 && perSeg[i - 1].dist < on.dist { continue }
    if i + 1 < perSeg.count && perSeg[i + 1].dist < on.dist { continue }
    if let last = out.last, abs(last.s - on.s) < 1 { continue }  // the same corner reached from both sides
    out.append(on)
  }
  return out
}

/// The point at arc length s (clamped to the line), with its tangent.
func pointAt(_ line: Line, _ s: Double) -> (p: EN, t: EN) {
  let c = max(0, min(line.length, s))
  var i = 0
  while i < line.cum.count - 2 && line.cum[i + 1] < c { i += 1 }
  let t = segTangent(line, i)
  let a = line.pts[i]
  let d = c - line.cum[i]
  return (EN(e: a.e + t.e * d, n: a.n + t.n * d), t)
}

/// Left of a direction of travel, in ground metres.
func leftOf(_ t: EN) -> EN { EN(e: -t.n, n: t.e) }

/// A copy of the line moved sideways, `off` metres to the left of its direction of travel.
func offsetLine(_ line: Line, _ off: Double) -> [EN] {
  let n = line.pts.count
  guard n >= 2 else { return line.pts }
  return line.pts.indices.map { i in
    let p = line.pts[i]
    let t0 = segTangent(line, max(0, i - 1))
    let t1 = segTangent(line, min(n - 2, i))
    let avg = EN(e: t0.e + t1.e, n: t0.n + t1.n)
    let h = hypot(avg.e, avg.n)
    let len = h == 0 ? 1 : h
    let cos = (t0.e * t1.e + t0.n * t1.n + 1) / 2  // keep the band width at bends
    let k = off / max(0.5, max(0, cos).squareRoot())
    let l = leftOf(EN(e: avg.e / len, n: avg.n / len))
    return EN(e: p.e + l.e * k, n: p.n + l.n * k)
  }
}
