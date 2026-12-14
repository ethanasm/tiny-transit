// Port of web/src/vehicles/outline.ts: the outline drawn round a train (the selected glow, the
// dashed outline of an estimated position, the outline of one out of sight). It follows the cars,
// so on a curve it bends with them instead of cutting across them as one straight box would.
import CoreGraphics
import Foundation

/// A train's outline as a ring of corners.
struct OutlineRing: Equatable, Sendable {
  /// The left side nose to tail, then the right side tail to nose.
  var corners: [Pt]
  /// The corners that are rounded: the train's four ends.
  var ends: [Int]
}

/// Two cars turned further apart than this, degrees, are going round a street corner. The sides
/// don't meet near the cars there, so the outline is the hull round every car instead.
let outlineCornerTurn = 45.0

/// The corners of a train's outline, `pad` wider than its cars (image px, half on each side and at
/// each end). In the lead car's own frame: the lead car's centre at the origin, y down the screen,
/// the lead travelling up it. See outlineRing.
func outlineCorners(_ t: TrainLayout, pad: Double) -> OutlineRing {
  guard let lead = t.cars.first else { return OutlineRing(corners: [], ends: []) }
  let f = t.forward
  let right = Pt(x: -f.y, y: f.x)
  let cars = t.cars.map { car -> OutlineBox in
    let v = Pt(x: car.centre.x - lead.centre.x, y: car.centre.y - lead.centre.y)
    return OutlineBox(
      centre: Pt(x: v.x * right.x + v.y * right.y, y: -(v.x * f.x + v.y * f.y)), angle: car.turn - lead.turn,
      length: t.look.side ? car.width : car.height)
  }
  return outlineRing(cars, width: t.width, pad: pad)
}

/// One car as the outline goes round it.
struct OutlineBox: Sendable {
  var centre: Pt
  /// Direction of travel, degrees clockwise from up.
  var angle: Double
  /// Length along the direction of travel.
  var length: Double
}

/// The ring round some cars, `width` across, `pad` wider than them. Each car is a box along its own
/// stretch of track; where two cars meet, the sides carry on until they cross, as a stroke's mitre
/// join does, unless a car's corner reaches past the crossing. Then any corner that only steps out
/// by less than half the pad is dropped if every car stays inside without it, so the outline runs
/// straight past small steps at the joins. Every car lies inside, and the ring never crosses
/// itself: where it would (a kink in the track puts two cars side by side, or two cars stand more
/// than outlineCornerTurn apart at a street corner), or would leave a car out or run an edge through
/// one, it is the hull round every car instead.
func outlineRing(_ cars: [OutlineBox], width: Double, pad: Double) -> OutlineRing {
  let n = cars.count
  guard n > 0 else { return OutlineRing(corners: [], ends: []) }
  let half = (width + pad) / 2
  let axes = cars.enumerated().map { i, car -> (front: Pt, rear: Pt, c: Pt, d: Pt) in
    let a = car.angle * Double.pi / 180
    let d = Pt(x: sin(a), y: -cos(a))
    let c = car.centre
    let ahead = car.length / 2 + (i == 0 ? pad / 2 : 0)
    let behind = car.length / 2 + (i == n - 1 ? pad / 2 : 0)
    return (Pt(x: c.x + d.x * ahead, y: c.y + d.y * ahead), Pt(x: c.x - d.x * behind, y: c.y - d.y * behind), c, d)
  }
  // `o` across the train: positive to the left of travel. Left of (dx, dy), y down, is (dy, -dx).
  func across(_ p: Pt, _ d: Pt, _ o: Double) -> Pt { Pt(x: p.x + d.y * o, y: p.y - d.x * o) }
  // Each car's own box, a hair inside, for checking that it stays inside the ring.
  let boxes: [[Pt]] = zip(cars, axes).map { car, ax in
    let l = car.length / 2 - 0.05
    let w = width / 2 - 0.05
    let fwd = Pt(x: ax.c.x + ax.d.x * l, y: ax.c.y + ax.d.y * l)
    let back = Pt(x: ax.c.x - ax.d.x * l, y: ax.c.y - ax.d.y * l)
    return [across(fwd, ax.d, w), across(back, ax.d, w), across(back, ax.d, -w), across(fwd, ax.d, -w)]
  }
  func hull() -> OutlineRing {
    var pts: [Pt] = []
    for ax in axes {
      for o in [half, -half] { pts += [across(ax.front, ax.d, o), across(ax.rear, ax.d, o)] }
    }
    let h = convexHull(pts)
    return OutlineRing(corners: h, ends: Array(h.indices))
  }
  if zip(cars, cars.dropFirst()).contains(where: { a, b in abs((b.angle - a.angle + 540).truncatingRemainder(dividingBy: 360) - 180) > outlineCornerTurn }) {
    return hull()
  }
  func side(_ o: Double) -> [Pt] {
    let sign = o < 0 ? -1.0 : 1.0
    var pts = [across(axes[0].front, axes[0].d, o)]
    for i in 0..<(n - 1) {
      // The side's end on the car ahead (a) and its start on the car behind (b), each with the
      // direction out of its car on this side.
      let a = across(axes[i].rear, axes[i].d, o)
      let b = across(axes[i + 1].front, axes[i + 1].d, o)
      let (da, db) = (axes[i].d, axes[i + 1].d)
      let outA = Pt(x: da.y * sign, y: -da.x * sign)
      let outB = Pt(x: db.y * sign, y: -db.x * sign)
      // Cars overlap along the track, so a car's corner may stand out past the other car's side.
      let aOut = (a.x - b.x) * outB.x + (a.y - b.y) * outB.y > 1e-9
      let bOut = (b.x - a.x) * outA.x + (b.y - a.y) * outA.y > 1e-9
      // Nearer the nose first: the order the side passes them.
      let bevel = (a.x - b.x) * (da.x + db.x) + (a.y - b.y) * (da.y + db.y) >= 0 ? [a, b] : [b, a]
      var join: [Pt]
      switch (aOut, bOut) {
      case (false, false):
        // The outside of a bend: the sides carry on until they cross. Nearly in line, halfway between the ends.
        join = [outlineMeet(a, da, b, db) ?? Pt(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2)]
      case (true, true):
        // The outside of a bend where the cars overlap: each corner stands out past the other car's side.
        join = bevel
      case (true, false):
        // Only the car ahead's corner: across its rear end to the side of the car behind.
        join = [a] + (outlineMeet(a, outA, b, db).map { [$0] } ?? [])
      case (false, true):
        join = (outlineMeet(a, da, b, outB).map { [$0] } ?? []) + [b]
      }
      // Turned so far that the sides would meet far off, or a point that has landed on the other
      // side of either car's axis (two cars side by side at a kink): a bevel.
      let reach = 2 * abs(o)
      // Split up so the type checker doesn't time out on it.
      func tooFar(_ p: Pt) -> Bool {
        let fromA: Double = hypot(p.x - a.x, p.y - a.y)
        let fromB: Double = hypot(p.x - b.x, p.y - b.y)
        return min(fromA, fromB) > reach
      }
      func pastAxis(_ p: Pt, _ j: Int) -> Bool {
        let cross: Double = (p.x - axes[j].c.x) * axes[j].d.y - (p.y - axes[j].c.y) * axes[j].d.x
        return sign * cross <= 0
      }
      let wrong = join.contains { p in tooFar(p) || pastAxis(p, i) || pastAxis(p, i + 1) }
      if wrong { join = bevel }
      pts += join
    }
    pts.append(across(axes[n - 1].rear, axes[n - 1].d, o))
    return pts
  }
  let left = side(half)
  let rightSide = side(-half)
  var ring = left + rightSide.reversed()
  var isEnd = [Bool](repeating: false, count: ring.count)
  for k in [0, left.count - 1, left.count, ring.count - 1] { isEnd[k] = true }
  // Drop the small steps: a corner within half the pad of the line past it, when no car pokes out.
  let tolerance = pad / 2
  var k = 0
  while k < ring.count && ring.count > 4 {
    let m = ring.count
    let (prev, p, next) = (ring[(k + m - 1) % m], ring[k], ring[(k + 1) % m])
    if !isEnd[k] && outlineDistance(p, prev, next) <= tolerance
      && !boxes.contains(where: { box in
        box.contains { outlineInTriangle($0, prev, p, next) }
          || (0..<4).contains { e in outlineCross(prev, next, box[e], box[(e + 1) % 4]) }
      })
    {
      ring.remove(at: k)
      isEnd.remove(at: k)
      if k > 0 { k -= 1 }
    } else {
      k += 1
    }
  }
  // A car's corners can all be inside while a ring edge still runs through it (a corner of one car
  // inside the next at a join): check the edges too.
  func cuts(_ box: [Pt]) -> Bool {
    for e in 0..<4 {
      for k in ring.indices where outlineCross(box[e], box[(e + 1) % 4], ring[k], ring[(k + 1) % ring.count]) { return true }
    }
    return false
  }
  func inside(_ box: [Pt]) -> Bool { box.allSatisfy { outlineInside(ring, $0) } }
  guard outlineIsSimple(ring), boxes.allSatisfy(inside), !boxes.contains(where: cuts) else { return hull() }
  return OutlineRing(corners: ring, ends: isEnd.indices.filter { isEnd[$0] })
}

/// Where the line through p along d meets the line through q along e; nil when they are parallel.
func outlineMeet(_ p: Pt, _ d: Pt, _ q: Pt, _ e: Pt) -> Pt? {
  let cross = d.x * e.y - d.y * e.x
  guard abs(cross) > 0.02 else { return nil }
  let k = ((q.x - p.x) * e.y - (q.y - p.y) * e.x) / cross
  return Pt(x: p.x + d.x * k, y: p.y + d.y * k)
}

/// How far p is from the segment a b.
func outlineDistance(_ p: Pt, _ a: Pt, _ b: Pt) -> Double {
  let (dx, dy) = (b.x - a.x, b.y - a.y)
  let len2 = dx * dx + dy * dy
  let t = len2 == 0 ? 0 : min(1, max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2))
  return hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

private func cross(_ o: Pt, _ a: Pt, _ b: Pt) -> Double { (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x) }

/// Whether p is strictly inside the triangle a b c.
func outlineInTriangle(_ p: Pt, _ a: Pt, _ b: Pt, _ c: Pt) -> Bool {
  let (d1, d2, d3) = (cross(a, b, p), cross(b, c, p), cross(c, a, p))
  return (d1 > 1e-9 && d2 > 1e-9 && d3 > 1e-9) || (d1 < -1e-9 && d2 < -1e-9 && d3 < -1e-9)
}

/// Whether the segments a b and c d cross at a point inside both.
func outlineCross(_ a: Pt, _ b: Pt, _ c: Pt, _ d: Pt) -> Bool {
  let (d1, d2, d3, d4) = (cross(c, d, a), cross(c, d, b), cross(a, b, c), cross(a, b, d))
  return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9))
}

/// Whether p is inside a ring (even-odd).
func outlineInside(_ ring: [Pt], _ p: Pt) -> Bool {
  var hit = false
  var j = ring.count - 1
  for i in ring.indices {
    let (a, b) = (ring[i], ring[j])
    if (a.y > p.y) != (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x { hit.toggle() }
    j = i
  }
  return hit
}

/// Whether a ring never crosses itself: no two edges that don't share a corner cross.
func outlineIsSimple(_ ring: [Pt]) -> Bool {
  let n = ring.count
  for i in 0..<n {
    for j in (i + 2)..<max(i + 2, n) where !(i == 0 && j == n - 1) {
      if outlineCross(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n]) { return false }
    }
  }
  return true
}

/// The convex hull of some points, in order round it (Andrew's monotone chain).
func convexHull(_ points: [Pt]) -> [Pt] {
  let p = points.sorted { $0.x != $1.x ? $0.x < $1.x : $0.y < $1.y }
  guard p.count > 2 else { return p }
  var lower: [Pt] = []
  for q in p {
    while lower.count >= 2 && cross(lower[lower.count - 2], lower[lower.count - 1], q) <= 0 { lower.removeLast() }
    lower.append(q)
  }
  var upper: [Pt] = []
  for q in p.reversed() {
    while upper.count >= 2 && cross(upper[upper.count - 2], upper[upper.count - 1], q) <= 0 { upper.removeLast() }
    upper.append(q)
  }
  return Array(lower.dropLast() + upper.dropLast())
}

/// The outline through a ring's corners (outlineCorners), its four ends rounded by up to `radius`
/// and its joins left sharp. `ySign` -1 turns y up, for SpriteKit.
func outlinePath(_ ring: OutlineRing, radius: Double, ySign: Double = 1) -> CGPath {
  let path = CGMutablePath()
  let corners = ring.corners
  let n = corners.count
  guard n >= 4 else { return path }
  func cg(_ p: Pt) -> CGPoint { CGPoint(x: p.x, y: p.y * ySign) }
  func dist(_ a: Pt, _ b: Pt) -> Double { hypot(a.x - b.x, a.y - b.y) }
  let ends = Set(ring.ends)
  let first = corners[0]
  let last = corners[n - 1]
  path.move(to: cg(Pt(x: (first.x + last.x) / 2, y: (first.y + last.y) / 2)))  // the middle of the nose
  for k in 0..<n {
    let p = corners[k]
    let prev = corners[(k + n - 1) % n]
    let next = corners[(k + 1) % n]
    let r = min(radius, dist(p, prev) / 2, dist(p, next) / 2)
    if ends.contains(k) && r > 0 {
      path.addArc(tangent1End: cg(p), tangent2End: cg(next), radius: r)
    } else {
      path.addLine(to: cg(p))
    }
  }
  path.closeSubpath()
  return path
}

/// What an outline's shape depends on, to the nearest screen point and half degree at `scale`
/// points per image px (finer than that doesn't show under a 1.5 pt line): the cars' places and turns in the lead car's frame. A
/// train on a straight or a single car always gives the same key, so its outline is built once.
func outlineKey(_ t: TrainLayout, scale: Double) -> [Int32] {
  guard let lead = t.cars.first, t.cars.count > 1 else { return [] }
  let f = t.forward
  var key: [Int32] = []
  key.reserveCapacity(3 * (t.cars.count - 1))
  func q(_ v: Double) -> Int32 { Int32(clamping: Int((v).rounded())) }
  for car in t.cars.dropFirst() {
    let v = Pt(x: car.centre.x - lead.centre.x, y: car.centre.y - lead.centre.y)
    key.append(q((v.x * -f.y + v.y * f.x) * scale))
    key.append(q(-(v.x * f.x + v.y * f.y) * scale))
    key.append(q((car.turn - lead.turn) * 2))
  }
  return key
}
