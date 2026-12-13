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
/// the lead travelling up it. Each car is a box along its own stretch of track; where two cars meet,
/// the sides carry on until they cross, as a stroke's mitre join does, unless a car's corner reaches
/// past the crossing. Every car lies inside.
func outlineCorners(_ t: TrainLayout, pad: Double) -> OutlineRing {
  guard let lead = t.cars.first else { return OutlineRing(corners: [], ends: []) }
  let f = t.forward
  let right = Pt(x: -f.y, y: f.x)
  let half = (t.width + pad) / 2
  let n = t.cars.count
  var axes: [(front: Pt, rear: Pt, d: Pt)] = []
  axes.reserveCapacity(n)
  for (i, car) in t.cars.enumerated() {
    let v = Pt(x: car.centre.x - lead.centre.x, y: car.centre.y - lead.centre.y)
    let c = Pt(x: v.x * right.x + v.y * right.y, y: -(v.x * f.x + v.y * f.y))
    let a = (car.turn - lead.turn) * Double.pi / 180
    let d = Pt(x: sin(a), y: -cos(a))
    let length = t.look.side ? car.width : car.height
    let ahead = length / 2 + (i == 0 ? pad / 2 : 0)
    let behind = length / 2 + (i == n - 1 ? pad / 2 : 0)
    axes.append((Pt(x: c.x + d.x * ahead, y: c.y + d.y * ahead), Pt(x: c.x - d.x * behind, y: c.y - d.y * behind), d))
  }
  // `o` across the train: positive to the left of travel. Left of (dx, dy), y down, is (dy, -dx).
  func across(_ p: Pt, _ d: Pt, _ o: Double) -> Pt { Pt(x: p.x + d.y * o, y: p.y - d.x * o) }
  /// Where the line through p along d meets the line through q along e; nil when they are parallel.
  func meet(_ p: Pt, _ d: Pt, _ q: Pt, _ e: Pt) -> Pt? {
    let cross = d.x * e.y - d.y * e.x
    guard abs(cross) > 0.02 else { return nil }
    let k = ((q.x - p.x) * e.y - (q.y - p.y) * e.x) / cross
    return Pt(x: p.x + d.x * k, y: p.y + d.y * k)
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
        // The outside of a bend: the sides carry on until they cross, as a mitre join does. Nearly
        // in line, halfway between the ends.
        join = [meet(a, da, b, db) ?? Pt(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2)]
      case (true, true):
        // The outside of a bend where the cars overlap: each corner stands out past the other
        // car's side. Straight from one to the other.
        join = bevel
      case (true, false):
        // Only the car ahead's corner: across its rear end to the side of the car behind.
        join = [a] + (meet(a, outA, b, db).map { [$0] } ?? [])
      case (false, true):
        join = (meet(a, da, b, outB).map { [$0] } ?? []) + [b]
      }
      // Turned so far (round a street corner) that the sides would meet far off: a bevel.
      let reach = 2 * abs(o)
      if join.contains(where: { min(hypot($0.x - a.x, $0.y - a.y), hypot($0.x - b.x, $0.y - b.y)) > reach }) { join = bevel }
      pts += join
    }
    pts.append(across(axes[n - 1].rear, axes[n - 1].d, o))
    return pts
  }
  let corner = zip(t.cars, t.cars.dropFirst()).contains { a, b in
    abs((b.turn - a.turn + 540).truncatingRemainder(dividingBy: 360) - 180) > outlineCornerTurn
  }
  if corner {
    var pts: [Pt] = []
    for (front, rear, d) in axes {
      for o in [half, -half] { pts += [across(front, d, o), across(rear, d, o)] }
    }
    let hull = convexHull(pts)
    return OutlineRing(corners: hull, ends: Array(hull.indices))
  }
  let left = side(half)
  let rightSide = side(-half)
  return OutlineRing(corners: left + rightSide.reversed(), ends: [0, left.count - 1, left.count, left.count + rightSide.count - 1])
}

/// The convex hull of some points, in order round it (Andrew's monotone chain).
func convexHull(_ points: [Pt]) -> [Pt] {
  let p = points.sorted { $0.x != $1.x ? $0.x < $1.x : $0.y < $1.y }
  guard p.count > 2 else { return p }
  func cross(_ o: Pt, _ a: Pt, _ b: Pt) -> Double { (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x) }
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

/// What an outline's shape depends on, to the nearest quarter of a screen point and an eighth of a
/// degree at `scale` points per image px: the cars' places and turns in the lead car's frame. A
/// train on a straight or a single car always gives the same key, so its outline is built once.
func outlineKey(_ t: TrainLayout, scale: Double) -> [Int32] {
  guard let lead = t.cars.first, t.cars.count > 1 else { return [] }
  let f = t.forward
  var key: [Int32] = []
  key.reserveCapacity(3 * (t.cars.count - 1))
  func q(_ v: Double) -> Int32 { Int32(clamping: Int((v).rounded())) }
  for car in t.cars.dropFirst() {
    let v = Pt(x: car.centre.x - lead.centre.x, y: car.centre.y - lead.centre.y)
    key.append(q((v.x * -f.y + v.y * f.x) * scale * 4))
    key.append(q(-(v.x * f.x + v.y * f.y) * scale * 4))
    key.append(q((car.turn - lead.turn) * 8))
  }
  return key
}
