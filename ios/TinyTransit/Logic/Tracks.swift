// Port of the tracks half of web/src/vehicles/place.ts: the path every vehicle runs along, one per
// line and direction, built once from the static shapes. Built from the shapes as served: the app
// draws its tunnel band from them too (Map/TunnelBand.swift), so there is no layoutTunnels here.
import Foundation

/// One shape's part of a line track.
struct Stretch: Sendable, Hashable {
  var shape: Shape
  /// The shape's place in staticData.shapes.
  var shapeIndex: Int
  var level: Level
  /// Ground metres along the line track.
  var from: Double
  var to: Double
}

/// One line in one direction as a single path through its stretches, each in its lane. A class, so
/// two tracks are told apart by identity as the page tells them.
final class LineTrack: Sendable {
  /// Its place in Tracks.all.
  let index: Int
  let agency: Agency
  let line: String
  let direction: Direction
  /// The path in ground metres.
  let ground: Line
  /// The same path in map px.
  let track: Track
  let stretches: [Stretch]
  /// The track starts or ends on the corridor's edge, where its shapes were cut off: vehicles come
  /// in or go out there. A false end is a terminal inside the corridor.
  let open: (start: Bool, end: Bool)

  init(index: Int, agency: Agency, line: String, direction: Direction, ground: Line, track: Track, stretches: [Stretch], open: (start: Bool, end: Bool)) {
    self.index = index
    self.agency = agency
    self.line = line
    self.direction = direction
    self.ground = ground
    self.track = track
    self.stretches = stretches
    self.open = open
  }
}

/// A place on a line track: map px along it.
struct TrackSpot: Sendable {
  var lineTrack: LineTrack
  var s: Double
}

/// Where p sits along a line that may double back past it (a terminal loop runs back up the same
/// street a few metres away). Approaches heading against the vehicle's bearing are skipped; of
/// the rest, the nearest wins, and a near-tie goes to the earlier one so a stop is found on the way
/// out rather than the way back.
func pickOnLine(_ line: Line, _ p: EN, from: Double, to: Double, bearing: Double?) -> OnLine? {
  var cands = nearestPlacesOnLine(line, p, from: from, to: to)
  if let bearing {
    let b = bearingVector(bearing)
    let along = cands.filter { $0.t.e * b.e + $0.t.n * b.n > 0 }
    if !along.isEmpty { cands = along }
  }
  guard let best = cands.map(\.dist).min() else { return nil }
  return cands.first { $0.dist <= best + Tracks.doubleBackSlackMetres }
}

/// Metres to the left of a shape's own direction of travel that its vehicles run.
func laneOffset(_ shape: Shape) -> Double {
  if shape.level == .street { return -Tracks.streetKeepRight }
  let lane = tunnelLane(shape.level, shape.direction)
  return shape.direction == .outbound ? lane : -lane  // lanes are left of outbound
}

private func dist(_ a: EN, _ b: EN) -> Double { hypot(a.e - b.e, a.n - b.n) }

private func toward(_ a: EN, _ b: EN, _ d: Double) -> EN {
  let h = dist(a, b)
  let len = h == 0 ? 1 : h
  return EN(e: a.e + ((b.e - a.e) * d) / len, n: a.n + ((b.n - a.n) * d) / len)
}

/// A centreline moved `off` metres to its left, mitred at bends so the lane keeps its width. A
/// lone point goes the same way, square to the direction from `before` to `after` (the points of
/// the track either side of it).
private func laneLine(_ centre: [EN], _ off: Double, before: EN?, after: EN?) -> [EN] {
  var c: [EN] = []
  for (i, p) in centre.enumerated() where i == 0 || dist(centre[i - 1], p) >= 0.5 { c.append(p) }
  let n = c.count
  func unit(_ a: EN, _ b: EN) -> EN {
    let h = dist(a, b)
    let len = h == 0 ? 1 : h
    return EN(e: (b.e - a.e) / len, n: (b.n - a.n) / len)
  }
  if n < 2 {
    guard let p = c.first, before != nil || after != nil, off != 0 else { return c }
    let l = leftOf(unit(before ?? p, after ?? p))
    return [EN(e: p.e + l.e * off, n: p.n + l.n * off)]
  }
  return c.indices.map { i in
    let p = c[i]
    let t0 = unit(c[max(0, i - 1)], c[max(1, i)])
    let t1 = unit(c[min(n - 2, i)], c[min(n - 1, i + 1)])
    let avg = EN(e: t0.e + t1.e, n: t0.n + t1.n)
    let h = hypot(avg.e, avg.n)
    let len = h == 0 ? 1 : h
    let cos = (t0.e * t1.e + t0.n * t1.n + 1) / 2
    let k = off / max(0.5, max(0, cos).squareRoot())
    let l = leftOf(EN(e: avg.e / len, n: avg.n / len))
    return EN(e: p.e + l.e * k, n: p.n + l.n * k)
  }
}

/// The tracks every vehicle runs on, built once from the static shapes: each line and direction's
/// stretches joined end to end in `seq` order (split where the line leaves the map and comes back),
/// each stretch moved into its lane: tunnel lanes from tunnelLane, street vehicles keeping right.
final class Tracks: Sendable {
  /// Street vehicles run this many metres right of their shape, which is the street's centreline.
  static let streetKeepRight = 2.0
  /// A stop farther than this from a vehicle's track is not used to time its movement.
  static let stopSnapMetres = 120.0
  /// A stop of a line within this of its track, in metres, is one it may stop at (lineStops). Its own
  /// stops are within 10 m, the ones across the street within 20 m; stops of the line on another
  /// street (a one-way pair) are over 120 m off.
  static let lineStopSnapMetres = 30.0
  /// A line's stops closer than this along its track, in metres, are one place to stop: the two
  /// platforms of a Metro station (60 to 92 m apart), a stop and the one across the street.
  static let stopGroupMetres = 100.0
  /// Stretches of one line closer than this end to start are joined into one track.
  private static let joinMetres = 60.0
  /// Where a line changes lane (surfacing, say) it moves across over this distance.
  private static let taperMetres = 40.0
  /// A shape end this close to the corridor box's edge, in metres, was cut there. (The page lays
  /// underground shapes out sideways first, by up to 9 m, which is why it is not smaller.)
  static let edgeMetres = 12.0
  /// Two approaches this close in distance count as a tie, and the earlier one along the line wins.
  fileprivate static let doubleBackSlackMetres = 8.0

  let geometry: MapGeometry
  let all: [LineTrack]
  /// By a shape's place in staticData.shapes: its line track and its stretch of it, as places in `all` and `stretches`.
  private let byShape: [Int: (lineTrack: Int, stretch: Int)]
  /// By a line track's place in `all`: lineStops.
  private let stopsOn: [[Double]]

  var staticData: StaticData { geometry.staticData }

  init(geometry geo: MapGeometry) {
    geometry = geo
    let shapes = geo.staticData.shapes
    var keys: [String] = []
    var groups: [String: [Int]] = [:]
    for (i, shape) in shapes.enumerated() {
      if shape.points.count < 2 { continue }
      let k = "\(shape.agency.rawValue):\(shape.line):\(shape.direction.rawValue)"
      if groups[k] == nil { keys.append(k) }
      groups[k, default: []].append(i)
    }
    var all: [LineTrack] = []
    var byShape: [Int: (lineTrack: Int, stretch: Int)] = [:]
    func add(_ run: [Int]) {
      guard let lineTrack = Tracks.build(run, geo, index: all.count) else { return }
      for (j, stretch) in lineTrack.stretches.enumerated() { byShape[stretch.shapeIndex] = (all.count, j) }
      all.append(lineTrack)
    }
    for key in keys {
      let sorted = groups[key]!.stableSorted { shapes[$0].seq < shapes[$1].seq }
      var run: [Int] = []
      for i in sorted {
        if let prev = run.last, dist(geo.lines[prev].pts.last!, geo.lines[i].pts[0]) > Tracks.joinMetres {
          add(run)
          run = []
        }
        run.append(i)
      }
      add(run)
    }
    self.all = all
    self.byShape = byShape
    self.stopsOn = all.map { Tracks.findLineStops($0, geo) }
  }

  /// Where along a track (ground metres) a vehicle of its line may stop, from the static data alone:
  /// each group of its line's stops (stopGroupMetres) at its far end, in travel order. The far end:
  /// a Metro station has a platform for each direction, and each direction's is the further on. Only
  /// stops in the static data, which has the stops near the corridor: none for a line that only
  /// crosses it.
  func lineStops(_ lt: LineTrack) -> [Double] { stopsOn[lt.index] }

  private static func findLineStops(_ lt: LineTrack, _ geo: MapGeometry) -> [Double] {
    var at: [Double] = []
    var seen = Set<String>()
    for place in geo.staticData.places {
      for stop in place.stops {
        if seen.contains(stop.id) || stop.agency != lt.agency || !stop.lines.contains(lt.line) { continue }
        seen.insert(stop.id)
        if let on = pickOnLine(lt.ground, geo.toEN(stop), from: 0, to: .infinity, bearing: nil), on.dist <= lineStopSnapMetres {
          at.append(lt.track.metresAt(lt.track.sAt(on.s)))
        }
      }
    }
    at.sort()
    var out: [Double] = []
    var first = -Double.infinity
    for m in at {
      if m - first < stopGroupMetres { out[out.count - 1] = m } else {
        out.append(m)
        first = m
      }
    }
    return out
  }

  /// One run of shapes (places in staticData.shapes) as a line track; nil when it comes to less than two points.
  private static func build(_ run: [Int], _ geo: MapGeometry, index: Int) -> LineTrack? {
    let shapes = geo.staticData.shapes
    // Consecutive stretches in one lane are one line: centrelines joined, then moved into the lane
    // together (laneLine), so they meet mitred. Lines in different lanes are joined in lane space,
    // not by centreline, so at a portal the tunnel lane meets the street lane.
    // `meets`: the next stretch starts at this very point (its own first point is dropped as a repeat).
    struct GroupPoint {
      var p: EN
      var k: Int
      var meets: Bool
    }
    struct Group {
      var off: Double
      var pts: [GroupPoint]
    }
    var groups: [Group] = []
    for (k, i) in run.enumerated() {
      let off = laneOffset(shapes[i])
      if groups.isEmpty || groups[groups.count - 1].off != off { groups.append(Group(off: off, pts: [])) }
      let g = groups.count - 1
      for p in geo.lines[i].pts {
        if let prev = groups[g].pts.last, dist(prev.p, p) < 0.5 {
          if prev.k != k { groups[g].pts[groups[g].pts.count - 1].meets = true }
          continue
        }
        groups[g].pts.append(GroupPoint(p: p, k: k, meets: false))
      }
    }
    struct Vertex {
      var p: EN
      var k: Int
      var first: Bool
      var meets: Bool
    }
    var v: [Vertex] = []
    for (gi, g) in groups.enumerated() {
      let before = gi > 0 ? groups[gi - 1].pts.last?.p : nil
      let after = gi + 1 < groups.count ? groups[gi + 1].pts.first?.p : nil
      for (j, p) in laneLine(g.pts.map(\.p), g.off, before: before, after: after).enumerated() {
        let k = g.pts[j].k
        let meets = g.pts[j].meets
        if let prev = v.last, dist(prev.p, p) < 0.5 {
          // The lanes meet: nothing to cross. Or it repeats the point before it, and hands on its own mark.
          if prev.k != k || meets { v[v.count - 1].meets = true }
          continue
        }
        v.append(Vertex(p: p, k: k, first: j == 0 && gi > 0, meets: meets))
      }
    }
    // Where a stretch starts in another lane than the last one ends (surfacing, say), cross over
    // between a point just before the join and one just after it instead of stepping sideways.
    for i in stride(from: v.count - 2, through: 1, by: -1) {
      let a = v[i]
      let b = v[i + 1]
      if !b.first || i + 2 >= v.count { continue }
      let back = min(taperMetres / 2, dist(v[i - 1].p, a.p) * 0.45)
      let ahead = min(taperMetres / 2, dist(b.p, v[i + 2].p) * 0.45)
      v[i].p = toward(a.p, v[i - 1].p, back)
      v[i + 1].p = toward(b.p, v[i + 2].p, ahead)
    }
    if v.count < 2 { return nil }
    let n = v.count
    let pts = v.map(\.p)
    let ground = Line(pts)
    let track = Track(pts.map { enToPx(geo.manifest, $0) }, ground: pts)
    // Two stretches that meet at a point change over there. Where there is a gap or a crossing
    // between them, they change over halfway along it.
    var stretches = run.map { Stretch(shape: shapes[$0], shapeIndex: $0, level: shapes[$0].level, from: 0, to: ground.length) }
    for i in 0..<(n - 1) {
      if v[i].k == v[i + 1].k { continue }
      let at = v[i].meets ? ground.cum[i] : (ground.cum[i] + ground.cum[i + 1]) / 2
      stretches[v[i].k].to = at
      stretches[v[i + 1].k].from = at
    }
    let first = shapes[run[0]]
    let last = shapes[run[run.count - 1]]
    let b = geo.staticData.bounds
    func onEdge(_ at: ShapePoint) -> Bool {
      let p = geo.toEN(at)
      let edges = [
        geo.toEN(LatLon(lat: b.south, lon: at.lon)), geo.toEN(LatLon(lat: b.north, lon: at.lon)),
        geo.toEN(LatLon(lat: at.lat, lon: b.west)), geo.toEN(LatLon(lat: at.lat, lon: b.east)),
      ]
      return edges.contains { dist(p, $0) < edgeMetres }
    }
    let open = (start: onEdge(first.points[0]), end: onEdge(last.points[last.points.count - 1]))
    return LineTrack(index: index, agency: first.agency, line: first.line, direction: first.direction, ground: ground, track: track, stretches: stretches, open: open)
  }

  /// The line track a shape belongs to, and its stretch of it. `shapeIndex` is its place in staticData.shapes.
  func of(shapeIndex: Int) -> (lineTrack: LineTrack, stretch: Stretch)? {
    guard let found = byShape[shapeIndex] else { return nil }
    let lineTrack = all[found.lineTrack]
    return (lineTrack, lineTrack.stretches[found.stretch])
  }

  /// Street, Metro tunnel or BART tunnel at map px s along the track.
  func levelAt(_ lt: LineTrack, _ s: Double) -> Level {
    let metres = lt.track.metresAt(s)
    return (lt.stretches.first { metres < $0.to } ?? lt.stretches[lt.stretches.count - 1]).level
  }

  /// Ground position at map px s along the track.
  func groundAt(_ lt: LineTrack, _ s: Double) -> LatLon {
    let metres = max(0, min(lt.ground.length, lt.track.metresAt(s)))
    var i = 0
    while i < lt.ground.cum.count - 2 && lt.ground.cum[i + 1] < metres { i += 1 }
    let a = lt.ground.pts[i]
    let p = toward(a, lt.ground.pts[i + 1], metres - lt.ground.cum[i])
    return fromMetres(geometry.manifest.origin, p.e, p.n)
  }

  /// The track a vehicle is on and where along it (map px): the shape matchShape picks, then the
  /// nearest point of that shape's stretch. Nil when it is near none of its line's shapes.
  func locateVehicle(_ v: Vehicle) -> TrackSpot? {
    guard let match = geometry.matchShape(v), let found = of(shapeIndex: match.index) else { return nil }
    let (lineTrack, stretch) = found
    guard let on = pickOnLine(lineTrack.ground, geometry.toEN(v), from: stretch.from, to: stretch.to, bearing: v.bearing) else { return nil }
    return TrackSpot(lineTrack: lineTrack, s: lineTrack.track.sAt(on.s))
  }

  /// A trip's predicted stops as places along the track (map px), in travel order. A stop farther
  /// than stopSnapMetres from the track is left out; each stop is looked for only beyond the last.
  func planStops(_ lt: LineTrack, _ stops: [TripStop]) -> [PlanStop] {
    var out: [PlanStop] = []
    var from = 0.0
    for ts in stops {
      guard let stop = geometry.stop(ts.stopId) else { continue }
      guard let on = pickOnLine(lt.ground, geometry.toEN(stop), from: from, to: .infinity, bearing: nil), on.dist <= Tracks.stopSnapMetres else { continue }
      out.append(PlanStop(s: lt.track.sAt(on.s), arrive: ts.arrive, depart: ts.depart))
      from = on.s
    }
    return out
  }
}
