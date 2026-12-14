import Foundation

#if canImport(TinyTransit)
  @testable import TinyTransit
#endif

// Replays shared/fixtures/golden/motion.json through the Swift motion engine and compares every
// number. The file is written by `npm run golden` (tools/golden/motion-golden.ts) from the page's
// TypeScript engine; its `about` says what each row holds. The fleet and a vehicle's motion keep
// state between calls, so each run is replayed call by call, in the file's order.
//
// Foundation only, and no test framework: MotionGoldenTests runs it under Swift Testing, and it
// also compiles with the Logic files into a command-line check on a Mac.

/// What is compared, each with its own tolerance. The golden file rounds px, metres and angles to
/// 3 places, shares and speeds to 4, so a tolerance is that rounding plus room for the last bits
/// of sin, cos, atan2 and hypot, which differ between JavaScript and Swift. The engine's own
/// differences come to less than a millionth of a px; a real fault moves a vehicle by metres.
enum MotionKind: String, CaseIterable, Sendable {
  /// Map px: a point, or a place along a track.
  case px
  /// Ground metres along a track.
  case metres
  /// Degrees on screen.
  case angle
  /// Alpha and presence, 0 to 1.
  case share
  /// Metres per second.
  case speed
  /// Latitude and longitude written to 7 places (about a centimetre).
  case degrees
  /// Latitude and longitude written to 6 places, in the fleet's rows.
  case rowDegrees
  /// The animation clock, seconds.
  case seconds
  /// A frame's sum of x or of y over its items: `px` for each item.
  case sumPx
  /// A frame's sum of alpha times presence: `share` for each item.
  case sumShare

  var tolerance: Double {
    switch self {
    case .px, .metres, .angle, .sumPx: 0.01
    case .share, .speed, .sumShare: 0.001
    case .degrees: 1.5e-7
    case .rowDegrees: 1e-6
    case .seconds: 1e-5
    }
  }
}

/// What a replay found: how many values of each kind it compared, the largest difference of each,
/// and the ones outside their tolerance.
struct MotionReport: Sendable {
  private(set) var compared: [MotionKind: Int] = [:]
  private(set) var worst: [MotionKind: Double] = [:]
  /// Values compared that must be equal: ids, tracks, views, levels, flags, counts.
  private(set) var exact = 0
  private(set) var failureCount = 0
  /// The first failures, in words.
  private(set) var failures: [String] = []

  var total: Int { compared.values.reduce(exact, +) }

  mutating func fail(_ what: @autoclosure () -> String) {
    failureCount += 1
    if failures.count < 25 { failures.append(what()) }
  }

  /// `scale`: how many values the tolerance is for (a sum over a frame's items).
  mutating func near(_ kind: MotionKind, _ got: Double, _ want: Double, scale: Double = 1, _ what: @autoclosure () -> String) {
    var d = abs(got - want)
    if kind == .angle { d = min(d, abs(360 - d)) }  // 359.999 and 0 are the same way
    compared[kind, default: 0] += 1
    if !(d <= kind.tolerance * max(1, scale)) {
      fail("\(what()): \(kind.rawValue) \(got), not \(want)")
      return
    }
    worst[kind] = max(worst[kind] ?? 0, d / max(1, scale))
  }

  mutating func same<T: Equatable>(_ got: T, _ want: T, _ what: @autoclosure () -> String) {
    exact += 1
    if got != want { fail("\(what()): \(got), not \(want)") }
  }

  mutating func add(_ other: MotionReport) {
    for (k, n) in other.compared { compared[k, default: 0] += n }
    for (k, d) in other.worst { worst[k] = max(worst[k] ?? 0, d) }
    exact += other.exact
    failureCount += other.failureCount
    failures += other.failures.prefix(max(0, 25 - failures.count))
  }

  /// One line per kind, then the failures.
  var summary: String {
    var lines = MotionKind.allCases.compactMap { k -> String? in
      guard let n = compared[k] else { return nil }
      return "\(k.rawValue): \(n) compared, largest difference \(worst[k] ?? 0) (tolerance \(k.tolerance))"
    }
    lines.append("exact: \(exact) compared")
    lines.append("failures: \(failureCount)")
    return (lines + failures).joined(separator: "\n")
  }
}

/// A JSON value in a row that mixes numbers, strings and lists.
indirect enum GoldenValue: Decodable, Sendable {
  case number(Double)
  case string(String)
  case bool(Bool)
  case list([GoldenValue])
  case null

  init(from decoder: any Decoder) throws {
    let c = try decoder.singleValueContainer()
    if c.decodeNil() {
      self = .null
    } else if let b = try? c.decode(Bool.self) {
      self = .bool(b)
    } else if let n = try? c.decode(Double.self) {
      self = .number(n)
    } else if let s = try? c.decode(String.self) {
      self = .string(s)
    } else {
      self = .list(try c.decode([GoldenValue].self))
    }
  }

  var number: Double? { if case .number(let n) = self { n } else { nil } }
  var string: String? { if case .string(let s) = self { s } else { nil } }
  var bool: Bool? { if case .bool(let b) = self { b } else { nil } }
  var list: [GoldenValue]? { if case .list(let l) = self { l } else { nil } }
}

struct MotionGolden: Decodable, Sendable {
  struct World: Decodable, Sendable {
    var staticFile: String?
    var staticData: StaticData?
    var manifest: MapManifest
    var drawn: [[Double]]?
  }
  struct TrackCase: Decodable, Sendable {
    var key: String
    var metres: Double
    var length: Double
    var open: [Bool]
    var stretches: [[GoldenValue]]
    var sAt: [Double]
    var at: [[GoldenValue]]
  }
  struct Geometry: Decodable, Sendable {
    struct Cars: Decodable, Sendable {
      var leadS: Double
      var cars: Int
      var lengths: [Double]
      var at: [[Double]]
    }
    var track: Int
    var locate: [[Double]]
    var cars: [Cars]
  }
  struct Located: Decodable, Sendable {
    var snapshot: String
    var vehicles: [[GoldenValue]]
  }
  struct Plans: Decodable, Sendable {
    struct Trip: Decodable, Sendable {
      var tripId: String
      var track: Int
      var stops: [[Double]]
    }
    var snapshot: String
    var trips: [Trip]
  }
  struct MotionCase: Decodable, Sendable {
    var name: String
    var track: Int
    var mode: Mode
    var reducedMotion: Bool
    var t0: Double
    var calls: [[GoldenValue]]
  }
  struct ClockCase: Decodable, Sendable {
    var rebaseSec: Double?
    var calls: [[Double]]
  }
  /// A snapshot written out in the file, or one in a file of the repo (the `index`th of a list, if given).
  enum Source: Decodable, Sendable {
    case inline(Snapshot)
    case file(String, Int?)

    private enum Keys: String, CodingKey { case file, index }

    init(from decoder: any Decoder) throws {
      let c = try decoder.container(keyedBy: Keys.self)
      if let file = try c.decodeIfPresent(String.self, forKey: .file) {
        self = .file(file, try c.decodeIfPresent(Int.self, forKey: .index))
      } else {
        self = .inline(try Snapshot(from: decoder))
      }
    }
  }
  struct FleetRun: Decodable, Sendable {
    var name: String
    var world: String
    var reducedMotion: Bool
    var t0: Double
    var snapshots: [Source]
    var vehicles: [String]
    var calls: [GoldenValue]
  }

  var worlds: [String: World]
  var tracks: [TrackCase]
  var geometry: Geometry
  var locate: Located
  var plans: Plans
  var motion: [MotionCase]
  var clock: [ClockCase]
  var fleet: [FleetRun]
}

struct MotionReplayError: Error, CustomStringConvertible {
  var description: String
}

private let views: [VehicleView] = [.front, .tail, .sideLeft, .sideRight]
private let levels: [Level] = [.street, .metro, .bart]

struct MotionReplay {
  let golden: MotionGolden
  /// Reads a file of the repo by its path from the repo's root.
  private let load: (String) throws -> Data

  init(load: @escaping (String) throws -> Data) throws {
    self.load = load
    golden = try JSONDecoder().decode(MotionGolden.self, from: load("shared/fixtures/golden/motion.json"))
  }

  /// Every part of the file by name, each a replay that reports what it compared.
  var sections: [(name: String, run: () throws -> MotionReport)] {
    [
      ("tracks", tracks), ("track geometry", trackGeometry), ("locateVehicle", locate), ("planStops", plans),
      ("VehicleMotion", vehicleMotion), ("MotionClock", clock),
    ] + golden.fleet.indices.map { i in ("Fleet: \(golden.fleet[i].name)", { try fleet(i) }) }
  }

  // MARK: - Worlds

  private struct World {
    var geometry: MapGeometry
    var tracks: Tracks
    var drawn: [ImageRect]?
  }

  /// The line track the golden file names by its place in the list, or an error when there are too few.
  private func lineTrack(_ w: World, _ index: Int) throws -> LineTrack {
    guard w.tracks.all.indices.contains(index) else { throw MotionReplayError(description: "no line track \(index): there are \(w.tracks.all.count)") }
    return w.tracks.all[index]
  }

  private func world(_ name: String) throws -> World {
    guard let w = golden.worlds[name] else { throw MotionReplayError(description: "no world \(name)") }
    let staticData: StaticData
    if let inline = w.staticData {
      staticData = inline
    } else if let file = w.staticFile {
      staticData = try JSONDecoder().decode(StaticData.self, from: load(file))
    } else {
      throw MotionReplayError(description: "world \(name) has no static data")
    }
    let geometry = MapGeometry(manifest: w.manifest, staticData: staticData)
    let drawn = w.drawn.map { $0.map { ImageRect(x0: $0[0], y0: $0[1], x1: $0[2], y1: $0[3]) } }
    return World(geometry: geometry, tracks: Tracks(geometry: geometry), drawn: drawn)
  }

  private func snapshot(_ file: String) throws -> Snapshot {
    try JSONDecoder().decode(Snapshot.self, from: load(file))
  }

  // MARK: - Tracks

  func tracks() throws -> MotionReport {
    var r = MotionReport()
    let w = try world("corridor")
    r.same(w.tracks.all.count, golden.tracks.count, "number of line tracks")
    for (i, want) in golden.tracks.enumerated() where i < w.tracks.all.count {
      let lt = w.tracks.all[i]
      let t = lt.track
      let name = "track \(i) \(want.key)"
      r.same("\(lt.agency.rawValue):\(lt.line):\(lt.direction.rawValue)", want.key, "\(name) key")
      r.same(lt.index, i, "\(name) index")
      r.near(.metres, lt.ground.length, want.metres, "\(name) ground length")
      r.near(.metres, t.metres, want.metres, "\(name) track metres")
      r.near(.px, t.length, want.length, "\(name) length")
      r.same([lt.open.start, lt.open.end], want.open, "\(name) open ends")
      r.same(lt.stretches.count, want.stretches.count, "\(name) stretches")
      for (j, row) in want.stretches.enumerated() where j < lt.stretches.count {
        let s = lt.stretches[j]
        r.same(Double(s.shapeIndex), row[0].number ?? -1, "\(name) stretch \(j) shape")
        r.same(w.geometry.staticData.shapes[s.shapeIndex], s.shape, "\(name) stretch \(j) shape record")
        r.same(s.level.rawValue, row[1].string ?? "", "\(name) stretch \(j) level")
        r.near(.metres, s.from, row[2].number ?? .nan, "\(name) stretch \(j) from")
        r.near(.metres, s.to, row[3].number ?? .nan, "\(name) stretch \(j) to")
      }
      r.near(.px, t.sAt(want.sAt[0]), want.sAt[1], "\(name) sAt(\(want.sAt[0]))")
      for row in want.at {
        guard let s = row[0].number else { throw MotionReplayError(description: "\(name): a row with no s") }
        let at = "\(name) at \(s)"
        let p = t.pointAt(s)
        r.near(.px, p.x, row[1].number ?? .nan, "\(at) x")
        r.near(.px, p.y, row[2].number ?? .nan, "\(at) y")
        r.near(.angle, t.angleAt(s), row[3].number ?? .nan, "\(at) angle")
        r.near(.angle, t.angleAt(s, span: 19), row[4].number ?? .nan, "\(at) angle over a span")
        r.near(.metres, t.metresAt(s), row[5].number ?? .nan, "\(at) metres")
        r.same(w.tracks.levelAt(lt, s).rawValue, row[6].string ?? "", "\(at) level")
        let g = w.tracks.groundAt(lt, s)
        r.near(.degrees, g.lat, row[7].number ?? .nan, "\(at) lat")
        r.near(.degrees, g.lon, row[8].number ?? .nan, "\(at) lon")
      }
    }
    return r
  }

  func trackGeometry() throws -> MotionReport {
    var r = MotionReport()
    let w = try world("corridor")
    let t = try lineTrack(w, golden.geometry.track).track
    for row in golden.geometry.locate {
      let on = t.locate(Pt(x: row[0], y: row[1]), from: row[2], to: row[3])
      r.near(.px, on.s, row[4], "locate \(row[0]),\(row[1]) in \(row[2])...\(row[3]): s")
      r.near(.px, on.offset, row[5], "locate \(row[0]),\(row[1]) in \(row[2])...\(row[3]): offset")
    }
    for c in golden.geometry.cars {
      let got = carPositions(t, leadS: c.leadS, cars: c.cars, carLengthPx: c.lengths)
      r.same(got.count, c.at.count, "carPositions from \(c.leadS): cars")
      for (i, want) in c.at.enumerated() where i < got.count {
        r.near(.px, got[i].x, want[0], "car \(i) from \(c.leadS) x")
        r.near(.px, got[i].y, want[1], "car \(i) from \(c.leadS) y")
        r.near(.angle, got[i].angle, want[2], "car \(i) from \(c.leadS) angle")
      }
    }
    return r
  }

  func locate() throws -> MotionReport {
    var r = MotionReport()
    let w = try world("corridor")
    let snap = try snapshot(golden.locate.snapshot)
    r.same(snap.vehicles.count, golden.locate.vehicles.count, "vehicles located")
    for (v, row) in zip(snap.vehicles, golden.locate.vehicles) {
      r.same(v.id, row[0].string ?? "", "vehicle id")
      let at = w.tracks.locateVehicle(v)
      r.same(Double(at?.lineTrack.index ?? -1), row[1].number ?? .nan, "\(v.id) track")
      if let at, let s = row[2].number { r.near(.px, at.s, s, "\(v.id) s") }
    }
    return r
  }

  func plans() throws -> MotionReport {
    var r = MotionReport()
    let w = try world("corridor")
    let snap = try snapshot(golden.plans.snapshot)
    var cases = golden.plans.trips[...]
    for trip in snap.trips {
      guard let v = snap.vehicles.first(where: { $0.tripId == trip.tripId }), let at = w.tracks.locateVehicle(v) else { continue }
      guard let want = cases.popFirst() else {
        r.fail("trip \(trip.tripId): a plan the golden file does not have")
        continue
      }
      r.same(trip.tripId, want.tripId, "trip id")
      r.same(at.lineTrack.index, want.track, "\(trip.tripId) track")
      let stops = w.tracks.planStops(at.lineTrack, trip.stops)
      r.same(stops.count, want.stops.count, "\(trip.tripId) stops")
      for (i, row) in want.stops.enumerated() where i < stops.count {
        r.near(.px, stops[i].s, row[0], "\(trip.tripId) stop \(i) s")
        r.same(stops[i].arrive - snap.generatedAt, row[1], "\(trip.tripId) stop \(i) arrive")
        r.same(stops[i].depart - snap.generatedAt, row[2], "\(trip.tripId) stop \(i) depart")
      }
    }
    r.same(cases.count, 0, "plans in the golden file with no trip")
    return r
  }

  // MARK: - One vehicle through time

  func vehicleMotion() throws -> MotionReport {
    var r = MotionReport()
    let w = try world("corridor")
    for c in golden.motion {
      let motion = VehicleMotion(try lineTrack(w, c.track).track, c.mode, reducedMotion: c.reducedMotion)
      for (i, call) in c.calls.enumerated() {
        let what = "motion '\(c.name)' call \(i)"
        func number(_ k: Int) throws -> Double {
          guard k < call.count, let n = call[k].number else { throw MotionReplayError(description: "\(what): no number at \(k)") }
          return n
        }
        switch call.first?.string {
        case "fix":
          motion.setFix(try number(1), c.t0 + (try number(2)))
        case "plan":
          let stops = try (call[1].list ?? []).map { stop -> PlanStop in
            guard let f = stop.list, f.count == 4 || f.count == 5, let s = f[0].number, let arrive = f[1].number, let depart = f[2].number else {
              throw MotionReplayError(description: "\(what): not a plan stop")
            }
            return PlanStop(s: s, arrive: c.t0 + arrive, depart: c.t0 + depart, cruise: f[3].number, guess: f.count == 5 && f[4].bool == true)
          }
          motion.setPlan(stops)
        case "start":
          motion.startFrom(try number(1))
        case "runOn":
          motion.runOn(to: try number(1), mps: try number(2), now: c.t0 + (try number(3)))
        case "at":
          let t = try number(1)
          let got = motion.at(c.t0 + t)
          r.near(.px, got.s, try number(2), "\(what) at \(t): s")
          r.near(.speed, got.speed, try number(3), "\(what) at \(t): speed")
          r.near(.share, got.alpha, try number(4), "\(what) at \(t): alpha")
          r.same(got.hidden, call[5].bool ?? false, "\(what) at \(t): hidden")
        case "shownAt":
          r.same(motion.shownAt == nil, call[1].number == nil, "\(what) shownAt")
          if let got = motion.shownAt, let want = call[1].number { r.near(.px, got, want, "\(what) shownAt") }
        case "planEnd":
          r.same(motion.planEnd.map { $0 - c.t0 }, call[1].number, "\(what) planEnd")
        case "pace":
          r.same(motion.pace == nil, call[1].number == nil, "\(what) pace")
          if let got = motion.pace, let mps = call[1].number, let sec = call[2].number {
            r.near(.speed, got.mps, mps, "\(what) pace mps")
            r.near(.seconds, got.sec, sec, "\(what) pace sec")
          }
        default:
          throw MotionReplayError(description: "\(what): unknown call")
        }
      }
    }
    return r
  }

  // MARK: - The clock

  func clock() throws -> MotionReport {
    var r = MotionReport()
    for (i, c) in golden.clock.enumerated() {
      final class Hands {
        var target = 0.0
        var real = 0.0
      }
      let hands = Hands()
      let clock = c.rebaseSec.map { MotionClock({ hands.target }, rebaseSec: $0, real: { hands.real }) } ?? MotionClock({ hands.target }, real: { hands.real })
      for (k, call) in c.calls.enumerated() {
        hands.target = call[0]
        hands.real = call[1]
        r.near(.seconds, clock.now(), call[2], "clock \(i) call \(k)")
      }
    }
    r.same(stepped(7.5, 3), 6, "stepped(7.5, 3)")
    r.same(stepped(-0.5, 3), -3, "stepped(-0.5, 3)")
    return r
  }

  // MARK: - The fleet

  func fleet(_ index: Int) throws -> MotionReport {
    var r = MotionReport()
    let run = golden.fleet[index]
    let w = try world(run.world)
    var files: [String: Data] = [:]
    let snaps = try run.snapshots.map { source -> Snapshot in
      switch source {
      case .inline(let snap): return snap
      case .file(let file, let i):
        if files[file] == nil { files[file] = try load(file) }
        guard let i else { return try JSONDecoder().decode(Snapshot.self, from: files[file]!) }
        return try JSONDecoder().decode([Snapshot].self, from: files[file]!)[i]
      }
    }
    let fleet = Fleet(w.tracks, modeOf: modeLookup(w.geometry.staticData), reducedMotion: run.reducedMotion, drawn: w.drawn)
    for (k, call) in run.calls.enumerated() {
      if let n = call.number {
        fleet.update(snaps[Int(n)])
        continue
      }
      guard let f = call.list, f.count >= 5, let dt = f[0].number, let count = f[1].number, let sumX = f[2].number, let sumY = f[3].number, let sumShown = f[4].number else {
        throw MotionReplayError(description: "fleet '\(run.name)' call \(k): not a frame")
      }
      let items = fleet.frame(run.t0 + dt)
      let what = "fleet '\(run.name)' frame at \(dt)"
      r.same(items.count, Int(count), "\(what): items")
      let n = Double(max(items.count, Int(count)))
      r.near(.sumPx, items.reduce(0) { $0 + $1.placement.x }, sumX, scale: n, "\(what): sum of x")
      r.near(.sumPx, items.reduce(0) { $0 + $1.placement.y }, sumY, scale: n, "\(what): sum of y")
      r.near(.sumShare, items.reduce(0) { $0 + $1.alpha * $1.presence }, sumShown, scale: n, "\(what): sum shown")
      guard f.count > 5, let rows = f[5].list, rows.count == items.count else { continue }
      for (item, row) in zip(items, rows) {
        guard let v = row.list, v.count == 12, let id = v[0].number.map({ run.vehicles[Int($0)] }), let track = v[1].number, let code = v[2].number.map({ Int($0) }),
          let x = v[3].number, let y = v[4].number, let angle = v[5].number, let alpha = v[7].number, let presence = v[8].number, let lat = v[9].number,
          let lon = v[10].number, let lane = v[11].number
        else { throw MotionReplayError(description: "\(what): not an item row") }
        let its = "\(what) \(id)\(code >= 16 ? " (ghost)" : "")"
        r.same(item.vehicle.id, id, "\(what): vehicle")
        r.same(Double(item.lineTrack?.index ?? -1), track, "\(its): track")
        r.same(item.placement.view, views[code % 4], "\(its): view")
        r.same(item.placement.level, levels[(code / 4) % 4], "\(its): level")
        r.same(item.ghost, code >= 16, "\(its): ghost")
        r.near(.px, item.placement.x, x, "\(its): x")
        r.near(.px, item.placement.y, y, "\(its): y")
        r.near(.angle, item.placement.screenAngle, angle, "\(its): angle")
        r.same(item.s == nil, v[6].number == nil, "\(its): on a track")
        if let got = item.s, let want = v[6].number { r.near(.px, got, want, "\(its): s") }
        r.same(item.track == nil, item.lineTrack == nil, "\(its): track path")
        r.near(.share, item.alpha, alpha, "\(its): alpha")
        r.near(.share, item.presence, presence, "\(its): presence")
        r.near(.rowDegrees, item.vehicle.lat, lat, "\(its): lat")
        r.near(.rowDegrees, item.vehicle.lon, lon, "\(its): lon")
        r.same(item.placement.lane, lane, "\(its): lane")
      }
    }
    return r
  }
}
