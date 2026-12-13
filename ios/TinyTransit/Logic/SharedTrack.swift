// Port of web/src/motion/shared-track.ts: where two vehicles' tracks are one physical track (the same
// lane, run the same way, at the same level), so that one vehicle on it can be told to stay behind
// another.
//
// Each line and direction has a track of its own (Tracks), so the M and the L under Market St run on
// two tracks that lie on top of each other for 4 km and then part. Nothing in the data says so: it
// is found here from the tracks themselves, for every pair at once when the fleet is made.
//
// The direction a feed gives does not count. For a bus route "inbound" is whatever its operator
// called direction 0, and the 9 "outbound" runs down Market St with the 19 "inbound". The way each
// track runs does count: two tracks that lie together running opposite ways are a street's two
// sides, or a tunnel's two tracks.
//
// The lane and heading tests, which decide every run, compare squared distances and take square
// roots with squareRoot(), which IEEE 754 rounds exactly, as the page's Math.sqrt is: both platforms
// get the same bits. hypot() is used only where its last place cannot change a run: to cut a segment
// into grid pieces (forCells), where every cell the segment reaches is visited either way. (The pair
// prefilter in Spacing.plan uses it too, as the page does, only to skip pairs too far apart to
// be one.)
import Foundation

/// A stretch where two tracks are one: `a[i]` metres along the first and `b[i]` along the second are
/// the same place. Both strictly increase. The first and last entries are where the run begins and
/// ends on each.
struct SharedRun: Sendable, Hashable {
  var a: [Double]
  var b: [Double]
}

/// Where `x` on one side of a run is on the other: the run's `xs` and `ys` the other way round map
/// back. Straight between the matched places, and on a metre for a metre past either end.
func mapAlong(_ xs: [Double], _ ys: [Double], _ x: Double) -> Double {
  let n = xs.count
  if x <= xs[0] { return ys[0] + (x - xs[0]) }
  if x >= xs[n - 1] { return ys[n - 1] + (x - xs[n - 1]) }
  var lo = 0
  var hi = n - 1
  while hi - lo > 1 {
    let mid = (lo + hi) >> 1
    if xs[mid] <= x { lo = mid } else { hi = mid }
  }
  return ys[lo] + ((ys[hi] - ys[lo]) * (x - xs[lo])) / (xs[hi] - xs[lo])
}

/// The point m ground metres along a line, clamped to it.
func groundPoint(_ line: Line, _ m: Double) -> EN {
  let pts = line.pts
  let cum = line.cum
  let c = max(0, min(line.length, m))
  var lo = 0
  var hi = pts.count - 1
  while hi - lo > 1 {
    let mid = (lo + hi) >> 1
    if cum[mid] <= c { lo = mid } else { hi = mid }
  }
  let len = cum[hi] - cum[lo]
  let u = len > 0 ? (c - cum[lo]) / len : 0
  return EN(e: pts[lo].e + (pts[hi].e - pts[lo].e) * u, n: pts[lo].n + (pts[hi].n - pts[lo].n) * u)
}

/// Street, Metro tunnel or BART tunnel at ground metres m along a line track.
func levelAtMetres(_ lt: LineTrack, _ m: Double) -> Level {
  (lt.stretches.first { m < $0.to } ?? lt.stretches[lt.stretches.count - 1]).level
}

/// The runs of shared track between every pair of line tracks, found all at once when made.
///
/// One sweep, not a search per pair: every track's segments go in one grid per agency, and each
/// track is walked once, every stepMetres, looking in the grid for the tracks later in the list that
/// are within a lane of it there. So the work goes with how much track lies close to other track,
/// not with how many pairs there are. For each segment of the track walked, the segments within a
/// lane of it are found once; if none of them runs the same way the segment's places are not looked
/// at, and each place looks only at the segments whose ends fall within a lane of it along the
/// track. None of that changes which place is in which lane: it only skips places and segments that
/// cannot be. A pair is worked out one way round only, walking the track earlier in the list, and
/// the runs the other way round are the same runs with the sides swapped.
final class SharedTracks: Sendable {
  /// Two tracks closer than this are one lane: vehicles on them are drawn over each other. About a
  /// vehicle's width (a bus, a Metro car and a streetcar are drawn 3 m wide).
  static let laneMetres = 3.0
  /// Tracks within this cosine of parallel run the same way (about 25 degrees).
  static let parallelCos = 0.9
  /// One track is looked at every this many metres...
  static let stepMetres = 4.0
  /// ...and a run carries on over a stretch this long that is out of the lane, where shapes drift apart a little.
  static let bridgeMetres = 20.0
  /// Shorter runs than this are crossings, not shared track.
  static let minRunMetres = 20.0
  /// Grid cell for finding a track's segments near a point, in metres.
  static let cellMetres = 25.0

  private let list: [LineTrack]
  /// Runs per ordered pair of list indices, keyed i * n + j; a pair with none is not kept.
  private let known: [Int: [SharedRun]]

  init(_ list: [LineTrack]) {
    self.list = list
    known = SharedTracks.sweep(list)
  }

  /// Where `from` and `to` are one track, as runs from `from`'s side (`a`) to `to`'s (`b`). None for
  /// a track and itself (it is all one with itself), tracks of two agencies, or tracks not in the list.
  func runs(_ from: LineTrack, _ to: LineTrack) -> [SharedRun] {
    guard let i = place(from), let j = place(to) else { return [] }
    return known[i * list.count + j] ?? []
  }

  /// A track's place in the list, by identity.
  private func place(_ lt: LineTrack) -> Int? {
    if list.indices.contains(lt.index) && list[lt.index] === lt { return lt.index }
    return list.firstIndex { $0 === lt }
  }

  /// A walk along one track looking for another: the runs found so far and the one going on.
  private final class Walk {
    var runs: [SharedRun] = []
    var cur: SharedRun?
    /// Metres along the track walked of the last place that was in the other's lane.
    var lastIn = -Double.infinity

    /// Ends the run going on, keeping it if it is long enough to be shared track.
    func close() {
      if let c = cur, c.a.count >= 2, c.a[c.a.count - 1] - c.a[0] >= SharedTracks.minRunMetres { runs.append(c) }
      cur = nil
    }

    /// A place s metres along the track walked that is in the other track's lane, bs metres along
    /// that: on with the run going on, or the start of a new one. Places between that are out of the
    /// lane count only as a gap: a run carries on over a gap up to bridgeMetres long.
    func follow(_ s: Double, _ bs: Double) {
      let lane = SharedTracks.laneMetres
      let lastB = cur.map { $0.b[$0.b.count - 1] } ?? 0
      // Carries on the run: not too long after the last place in the lane, and on along B by about as far as along A.
      let along = cur != nil && s - lastIn <= SharedTracks.bridgeMetres && bs - lastB <= s - lastIn + 2 * lane && bs - lastB >= -2 * lane
      if !along {
        close()
        cur = SharedRun(a: [s], b: [bs])
      } else if bs > lastB {
        cur!.a.append(s)
        cur!.b.append(bs)
      }  // else: no further along B (a bend's inside, or noise): skipped, so both sides keep increasing
      lastIn = s
    }
  }

  private static func sweep(_ list: [LineTrack]) -> [Int: [SharedRun]] {
    var known: [Int: [SharedRun]] = [:]
    let n = list.count
    // Every segment of every track has a number: track i's segment k is off[i] + k.
    var off: [Int] = []
    var total = 0
    for lt in list {
      off.append(total)
      total += max(0, lt.ground.pts.count - 1)
    }
    var owner = [Int](repeating: 0, count: total)
    var seen = [Int](repeating: -1, count: total)
    var grids: [Agency: [Int: [Int]]] = [:]
    for (i, lt) in list.enumerated() {
      var cells = grids.removeValue(forKey: lt.agency) ?? [:]
      let pts = lt.ground.pts
      var k = 0
      while k < pts.count - 1 {
        let id = off[i] + k
        owner[id] = i
        forCells(pts[k], pts[k + 1], 0) { key in
          if cells[key]?.last != id { cells[key, default: []].append(id) }
        }
        k += 1
      }
      grids[lt.agency] = cells
    }
    // Per track, the nearest of its segments to the place being looked round (squared distance, segment,
    // share of the way along it) and the look that found it.
    var bestD2 = [Double](repeating: 0, count: n)
    var bestSeg = [Int](repeating: 0, count: n)
    var bestU = [Double](repeating: 0, count: n)
    var bestAt = [Int](repeating: -1, count: n)
    // Per track, the last segment of the track walked that has a segment of it running the same way within a lane.
    var alongAt = [Int](repeating: -1, count: n)
    var near: [Int] = []
    var cand: [Int] = []
    // The candidates of tracks running the same way, flat: track, segment, start, and run east and north...
    var cj: [Int] = []
    var ck: [Int] = []
    var ce: [Double] = []
    var cn: [Double] = []
    var cde: [Double] = []
    var cdn: [Double] = []
    // ...and the stretch of the track walked, in metres along it, that is within a lane of it end to end.
    var clo: [Double] = []
    var chi: [Double] = []
    let lane = laneMetres
    let lane2 = lane * lane
    var look = 0
    for (i, A) in list.enumerated() {
      let cells = grids[A.agency] ?? [:]
      var walks: [Int: Walk] = [:]
      let pts = A.ground.pts
      let cum = A.ground.cum
      let length = A.ground.length
      let last = pts.count - 2
      var seg = 0
      while seg <= last {
        defer { seg += 1 }
        let p0 = pts[seg]
        let p1 = pts[seg + 1]
        let len = cum[seg + 1] - cum[seg]
        if len == 0 { continue }
        let te = (p1.e - p0.e) / len
        let tn = (p1.n - p0.n) / len
        // The segments of later tracks within a lane of this one: only they can be within a lane of a place on it.
        look += 1
        let q0 = look
        let mark = off[i] + seg
        cand.removeAll(keepingCapacity: true)
        var any = false
        forCells(p0, p1, lane) { key in
          for id in cells[key] ?? [] {
            let j = owner[id]
            if j <= i || seen[id] == q0 { continue }
            seen[id] = q0
            let B = list[j].ground.pts
            let a = B[id - off[j]]
            let b = B[id - off[j] + 1]
            let de = b.e - a.e
            let dn = b.n - a.n
            let len2 = de * de + dn * dn
            if len2 == 0 || segmentGap2(p0, p1, a, b) > lane2 + 1e-6 { continue }
            cand.append(id)
            if (te * de + tn * dn) / len2.squareRoot() >= parallelCos - 1e-9 {
              alongAt[j] = mark
              any = true
            }
          }
        }
        // No track runs the same way within a lane anywhere on this segment: none of its places is in a lane.
        if !any { continue }
        // Only tracks with a segment here running the same way can be in the lane, but all their segments here count for the nearest.
        cj.removeAll(keepingCapacity: true)
        ck.removeAll(keepingCapacity: true)
        ce.removeAll(keepingCapacity: true)
        cn.removeAll(keepingCapacity: true)
        cde.removeAll(keepingCapacity: true)
        cdn.removeAll(keepingCapacity: true)
        clo.removeAll(keepingCapacity: true)
        chi.removeAll(keepingCapacity: true)
        for id in cand {
          let j = owner[id]
          if alongAt[j] != mark { continue }
          let B = list[j].ground.pts
          let k2 = id - off[j]
          cj.append(j)
          ck.append(k2)
          ce.append(B[k2].e)
          cn.append(B[k2].n)
          cde.append(B[k2 + 1].e - B[k2].e)
          cdn.append(B[k2 + 1].n - B[k2].n)
          // A place on A within a lane of this segment is within a lane of it along A too: between where its ends fall on A, a lane more each way.
          let s0 = cum[seg] + (B[k2].e - p0.e) * te + (B[k2].n - p0.n) * tn
          let s1 = cum[seg] + (B[k2 + 1].e - p0.e) * te + (B[k2 + 1].n - p0.n) * tn
          clo.append(min(s0, s1) - lane - 1e-6)
          chi.append(max(s0, s1) + lane + 1e-6)
        }
        let nc = cj.count
        // A's places every stepMetres from its start that fall on this segment, and its very end on the last.
        var k = (cum[seg] / stepMetres).rounded(.up)
        while true {
          defer { k += 1 }
          var s = k * stepMetres
          if s >= cum[seg + 1] {
            if seg != last || (k - 1) * stepMetres >= length { break }
            s = length
          }
          let pe = p0.e + te * (s - cum[seg])
          let pn = p0.n + tn * (s - cum[seg])
          // The nearest segment within a lane of p of each track later in the list; ties go to the earlier segment.
          look += 1
          let q = look
          near.removeAll(keepingCapacity: true)
          for c in 0..<nc {
            if s < clo[c] || s > chi[c] { continue }
            let de = cde[c]
            let dn = cdn[c]
            let len2 = de * de + dn * dn
            let u = max(0, min(1, ((pe - ce[c]) * de + (pn - cn[c]) * dn) / len2))
            let xe = pe - ce[c] - u * de
            let xn = pn - cn[c] - u * dn
            let d2 = xe * xe + xn * xn
            if d2 > lane2 { continue }
            let j = cj[c]
            let k2 = ck[c]
            if bestAt[j] != q {
              bestAt[j] = q
              bestD2[j] = d2
              bestSeg[j] = k2
              bestU[j] = u
              near.append(j)
            } else if d2 < bestD2[j] || (d2 == bestD2[j] && k2 < bestSeg[j]) {
              bestD2[j] = d2
              bestSeg[j] = k2
              bestU[j] = u
            }
          }
          for j in near {
            if bestD2[j] >= lane2 { continue }
            let B = list[j]
            let h = bestSeg[j]
            let a = B.ground.pts[h]
            let b = B.ground.pts[h + 1]
            let de = b.e - a.e
            let dn = b.n - a.n
            let blen = (de * de + dn * dn).squareRoot()
            let bs = B.ground.cum[h] + bestU[j] * blen
            if (te * de + tn * dn) / blen < parallelCos || levelAtMetres(A, s) != levelAtMetres(B, bs) { continue }
            let w: Walk
            if let known = walks[j] {
              w = known
            } else {
              w = Walk()
              walks[j] = w
            }
            w.follow(s, bs)
          }
          if s == length { break }
        }
      }
      for (j, w) in walks {
        w.close()
        if w.runs.isEmpty { continue }
        known[i * n + j] = w.runs
        known[j * n + i] = w.runs.map { SharedRun(a: $0.b, b: $0.a) }
      }
    }
    return known
  }
}

/// Calls back with the key of every grid cell that the segment ab, widened by r metres each side,
/// reaches into: ab cut into pieces no longer than a cell, and each piece's box widened by r. Some
/// cells more than once, and some a little further than r away; never one missed.
private func forCells(_ a: EN, _ b: EN, _ r: Double, _ cb: (Int) -> Void) {
  let cell = SharedTracks.cellMetres
  let pieces = max(1, Int((hypot(b.e - a.e, b.n - a.n) / cell).rounded(.up)))
  for k in 0..<pieces {
    let u0 = Double(k) / Double(pieces)
    let u1 = Double(k + 1) / Double(pieces)
    let e0 = a.e + (b.e - a.e) * u0
    let e1 = a.e + (b.e - a.e) * u1
    let n0 = a.n + (b.n - a.n) * u0
    let n1 = a.n + (b.n - a.n) * u1
    let cx1 = Int(((max(e0, e1) + r) / cell).rounded(.down))
    let cy1 = Int(((max(n0, n1) + r) / cell).rounded(.down))
    var cx = Int(((min(e0, e1) - r) / cell).rounded(.down))
    while cx <= cx1 {
      var cy = Int(((min(n0, n1) - r) / cell).rounded(.down))
      while cy <= cy1 {
        cb(cx * 100_003 + cy)
        cy += 1
      }
      cx += 1
    }
  }
}

/// The shortest distance between segments pq and ab, squared: nothing if they cross, else from an end of one to the other.
private func segmentGap2(_ p: EN, _ q: EN, _ a: EN, _ b: EN) -> Double {
  func side(_ o: EN, _ x: EN, _ y: EN) -> Double { (x.e - o.e) * (y.n - o.n) - (x.n - o.n) * (y.e - o.e) }
  let d1 = side(p, q, a)
  let d2 = side(p, q, b)
  let d3 = side(a, b, p)
  let d4 = side(a, b, q)
  if ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0)) { return 0 }
  return min(toSegment2(p, a, b), toSegment2(q, a, b), toSegment2(a, p, q), toSegment2(b, p, q))
}

/// How far x is from segment ab, squared.
private func toSegment2(_ x: EN, _ a: EN, _ b: EN) -> Double {
  let de = b.e - a.e
  let dn = b.n - a.n
  let len2 = de * de + dn * dn
  let u = len2 == 0 ? 0 : max(0, min(1, ((x.e - a.e) * de + (x.n - a.n) * dn) / len2))
  let xe = x.e - a.e - u * de
  let xn = x.n - a.n - u * dn
  return xe * xe + xn * xn
}
