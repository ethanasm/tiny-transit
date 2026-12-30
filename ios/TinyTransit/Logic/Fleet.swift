// Port of web/src/motion/fleet.ts: every vehicle in the snapshot, moving along its track from
// frame to frame.
import Foundation

/// The kind of vehicle, from its line (modeOf in web/src/vehicles/layer.ts).
func modeOf(_ v: Vehicle, _ line: LineInfo?) -> Mode {
  line?.mode ?? (v.agency == .bart ? .bart : .bus)
}

/// The mode of any vehicle of this corridor, by its line, as the page gives it to its fleet (main.ts).
func modeLookup(_ staticData: StaticData) -> @Sendable (Vehicle) -> Mode {
  let lines = Dictionary(staticData.lines.map { ("\($0.agency.rawValue):\($0.line)", $0) }, uniquingKeysWith: { _, b in b })
  return { v in modeOf(v, lines["\(v.agency.rawValue):\(v.line)"]) }
}

/// Rough length of a lead car in metres, used to turn it gradually through bends.
func leadMetres(_ mode: Mode) -> Double {
  switch mode {
  case .bus: 12
  case .streetcar: 14
  case .cablecar: 9
  case .metro: 19
  case .bart: 18
  }
}

/// Metres of track from a vehicle's lead point, the centre of its lead car, back to the rear of its
/// last car as it is drawn: 134 m for a nine-car BART train, 6 m for a bus. Worked out from the
/// sprites the way the cars are laid out, for the longest of the vehicle's looks.
func tailMetres(_ mode: Mode, _ cars: Int) -> Double {
  let looks: [(VehicleView, Double)] = [(.front, 180), (.tail, 0), (.sideLeft, 270), (.sideRight, 90)]
  var metres = 0.0
  for (view, angle) in looks {
    let look = trainLook(mode: mode, cars: cars, view: view, screenAngle: angle)
    let lengths = look.cars.map { look.length($0) }
    var units = lengths[lengths.count - 1] / 2
    for i in lengths.indices.dropFirst() { units += (lengths[i - 1] + lengths[i]) / 2 - look.overlap }
    metres = max(metres, units / spriteUnitsPerMetre)
  }
  return metres
}

/// Metres of track from a vehicle's lead point forward to the front of its lead car as it is drawn:
/// half the lead car, for the longest of the vehicle's looks. 9.6 m for a Metro train, 6.3 m for a bus.
func noseMetres(_ mode: Mode, _ cars: Int) -> Double {
  let looks: [(VehicleView, Double)] = [(.front, 180), (.tail, 0), (.sideLeft, 270), (.sideRight, 90)]
  var metres = 0.0
  for (view, angle) in looks {
    let look = trainLook(mode: mode, cars: cars, view: view, screenAngle: angle)
    metres = max(metres, look.length(look.cars[0]) / 2 / spriteUnitsPerMetre)
  }
  return metres
}

struct FleetItem: Sendable {
  /// The vehicle, with lat and lon where it is drawn now.
  var vehicle: Vehicle
  var placement: Placement
  /// 1, except while fading across a large correction.
  var alpha: Double
  /// 1 when fully in sight. Less while it fades in or out: just appeared or gone from the feed,
  /// at the edge of the map art, or seaward of a tube mouth.
  var presence: Double
  /// The line track it runs on and where along it (map px), when it was matched to one.
  var lineTrack: LineTrack?
  var s: Double?
  /// Gone from the feed or from this track, drawn only while it fades out. The same vehicle may be
  /// in the list again, live: where it is, what is tapped and what is selected go by that one.
  var ghost = false

  /// The path its lead point is on, in map px.
  var track: Track? { lineTrack?.track }
}

/// Holds one VehicleMotion per vehicle. update() takes each snapshot: a vehicle near one of its
/// line's shapes gets that line's track, its fix and its trip's stops; one near none is drawn where
/// its feed puts it. frame() says where each is drawn at a moment, and how much of it shows: no
/// vehicle pops in or out. One that appears or goes fades; one that moves to another track
/// crossfades; at the edge of the map art and at a tube mouth it fades as it goes; where its track
/// is cut at the corridor's edge it runs in from the art's edge and on out over it. Vehicles that
/// share a track (a train behind another in one tunnel, a bus behind another in one lane) keep their
/// order and stay a vehicle's length apart (space(), Spacing).
final class Fleet {
  /// A vehicle fades in over this many seconds when it is first drawn, and out over as many when it goes.
  static let appearSec = 0.8
  /// A new fix this many metres back along the track a vehicle is on, and further on along its line's
  /// track the other way, means it is running the other way: it has turned round at its terminal and
  /// the feed still gives the direction it came in. It is then put on the other track, and kept there
  /// while the feed repeats that direction and trip for it. Only for a GPS fix, and not against the
  /// bearing: a vehicle that reports one more than a quarter turn off the other track is not on it.
  static let turnedBackMetres = 100.0
  /// At the edge of the map art, under its fog, a vehicle fades in over this many metres as its lead
  /// car comes onto the art, and out over as many as the rear of its last car leaves it.
  static let mapEdgeFadeMetres = 20.0
  /// The feed has no vehicles past the corridor's edge, where the tracks are cut. So a vehicle new to
  /// the feed this close (metres of track) to the cut its track comes in at came in there, and one
  /// that drops out of the feed this close to the cut its track goes out at has gone out there. It is
  /// run in from where its track comes onto the map art, or on out until all of it is off the art,
  /// instead of fading in, or standing and then fading out, where it was reported. Not BART: its
  /// positions are estimated right up to the corridor's edge (runOffMps).
  static func edgeReachMetres(_ mode: Mode) -> Double? {
    switch mode {
    case .bus: 300
    case .streetcar: 300
    case .cablecar: 150
    case .metro: 1000
    case .bart: nil
    }
  }
  /// A vehicle running on out does so at this share of its mode's speed cap.
  static let runOutShare = 0.65
  /// A vehicle running in starts with its lead point this far off the map art, in metres; one running out stops with its rear as far off it.
  private static let clearOfArtMetres = 2.0
  /// A snapshot this long after the one before (the app was in the background, the connection
  /// dropped) is read like the first: the vehicles new in it were there already, and the ones gone
  /// from it left unseen. None is run in or out. Snapshots come every 15 s.
  static let gapSec = 60.0
  /// The same for one agency's vehicles when its positions were fetched this long after the fetch
  /// before, in seconds: the service kept sending snapshots with the old list while the feed was down.
  /// The first list an agency ever sends counts too: nothing says how long its vehicles had been there.
  static let feedGapSec = 150.0
  /// A cut on the map art whose track, carried straight on, is still on the art this many metres later is not run out or in over.
  private static let pastCutMaxMetres = 100.0
  /// A vehicle shown this far past where the feed has it again, in metres, did run on out: it starts afresh.
  private static let ranOnMetres = 15.0
  /// Spare seconds a run out needs before the vehicle would be hidden for the age of its last fix.
  private static let runOutSpareSec = 10.0
  /// A train first seen up to this far inland of a tube mouth comes out of the tube from where it
  /// comes into sight and runs up to where it is, instead of appearing there. Not on the first
  /// snapshot: those trains were already there when the app opened.
  static let slideInMetres = 600.0
  /// A tube mouth this far from a track, in metres, is not on it.
  private static let mouthSnapMetres = 80.0
  /// BART's estimated positions run to the corridor's edge at this speed, m/s (EDGE_RUN_MPS in shared/src/bart.ts).
  static let edgeRunMps = 17.0
  /// Past its last stop, a vehicle on a track cut at the corridor's edge keeps going at this speed
  /// (m/s) to the edge instead of standing at the stop until it leaves the feed. BART only: its
  /// positions are estimated afresh for every snapshot at this speed.
  private static func runOffMps(_ mode: Mode) -> Double? { mode == .bart ? edgeRunMps : nil }
  /// A vehicle with no stops ahead on its track (no trip, or none of its trip's stops on this track) is
  /// run on at its recent pace (VehicleMotion.pace) instead of standing at its fix until the next one:
  /// glide(). Not below this pace, in m/s: a vehicle standing at a stop or a terminal reports a few
  /// metres of GPS drift between fixes, and 0.5 m/s over a 90 s gap is 45 m, more than drift.
  static let glideMinMps = 0.5
  /// It glides for the time between its last two fixes and this many seconds more, so that it is still
  /// on its way when the next fix comes in. A fix reaches the app 10 to 30 s after its time, the app
  /// polls every 15 s, and braking to rest from a Metro train's pace takes about 5 s: 30 + 15 + 5.
  static let glideMarginSec = 50.0
  /// Nor from two fixes less than this far apart, in metres, however far apart in time: GPS wanders a
  /// few metres at a stop, and fixes 15 s apart that wander 9 m give 0.6 m/s, over glideMinMps.
  static let glideMinMetres = 20.0
  /// And never for longer than this: past it, with no news, it stops where the guess has it. It glides
  /// at its whole pace, not a share of it (see GLIDE_MAX_SEC in web/src/motion/fleet.ts for why).
  static let glideMaxSec = 150.0
  /// Nor further than this past its fix, in metres. The next stop on its track bounds most glides
  /// (Tracks.lineStops); this bounds the rest (see GLIDE_MAX_METRES in web/src/motion/fleet.ts for the
  /// measurements behind it).
  static let glideMaxMetres = VehicleMotion.holdAheadMetres

  /// What the feed said of a vehicle when it was put on the other direction's track.
  private struct Turned {
    var direction: Direction?
    var tripId: String?
  }

  private final class Entry {
    var vehicle: Vehicle
    var lineTrack: LineTrack?
    var motion: VehicleMotion?
    /// Frame time it was first drawn.
    var born: Double?
    /// Frame time it began to go: left the feed, moved to another track, or hidden.
    var gone: Double?
    /// Back while it was still fading out: fade in from how much of it showed then, not from nothing.
    var resume: Entry?
    /// The presence it fades in from (0 for a new vehicle).
    var from: Double?
    /// Not in the latest snapshot.
    var missing = false
    /// Its fixes run against the direction the feed gives, so it is on the other direction's track
    /// (turnedBackMetres): what the feed said of it then. Dropped when the feed says otherwise.
    var turned: Turned?
    /// Out of sight at the last frame: off the art, or past a tube's fade.
    var unseen = false
    /// Brought into sight by a correction too large to slide: fading in as a new vehicle does, not crossfading.
    var landing = false
    /// Whether, once missing, it was run on out of the corridor. Nil until that is decided, at the next frame.
    var out: Bool?
    /// What was drawn of it at the last frame, and how much of it the map showed there apart from
    /// fading in and out (at the art's edge, at a tube mouth, for room on its track). Nil if nothing
    /// was. Its ghost is drawn there.
    var drawn: (item: FleetItem, scene: Double)?

    init(vehicle: Vehicle, lineTrack: LineTrack? = nil, motion: VehicleMotion? = nil) {
      self.vehicle = vehicle
      self.lineTrack = lineTrack
      self.motion = motion
    }

    /// The same entry with another vehicle record.
    func with(vehicle v: Vehicle) -> Entry {
      let e = Entry(vehicle: v, lineTrack: lineTrack, motion: motion)
      e.born = born
      e.gone = gone
      e.resume = resume
      e.from = from
      e.missing = missing
      e.turned = turned
      e.unseen = unseen
      e.landing = landing
      e.out = out
      e.drawn = drawn
      return e
    }
  }

  /// Entries by vehicle id, in the order they were first set: frames list vehicles in it.
  private struct Entries {
    private(set) var ids: [String] = []
    private var byId: [String: Entry] = [:]

    subscript(id: String) -> Entry? { byId[id] }

    mutating func set(_ id: String, _ e: Entry) {
      if byId[id] == nil { ids.append(id) }
      byId[id] = e
    }
  }

  /// A tube mouth on one track: metres along it, and which way is seaward (+1 toward the track's end).
  private struct MouthOn {
    var tube: TubeMouth
    var at: Double
    var seaward: Double
  }

  private let tracks: Tracks
  private let m: MapManifest
  private let modeOf: (Vehicle) -> Mode
  private let reducedMotion: Bool
  private var entries = Entries()
  /// Gone from `entries`, still fading out.
  private var leaving: [Entry] = []
  /// By a line track's place in tracks.all.
  private var mouths: [Int: MouthOn] = [:]
  /// How far each track carries on past its cut ends to the map art's edge (see pastCut).
  private var cuts: [Int: (start: Double, end: Double)] = [:]
  /// When the last snapshot was generated; nil before the first.
  private var lastAt: Double?
  /// When each agency's positions in the last snapshot were fetched.
  private var fetched: [Agency: Double] = [:]
  private let drawn: Drawn
  private var tails: [String: Double] = [:]
  private var noses: [String: Double] = [:]
  /// Keeps vehicles that share a track in order and apart (Spacing).
  private let spacing: Spacing

  /// `drawn`: the rectangles the art fills, when it does not fill the map's (lidar/extent.json).
  /// Nil: all of it. `tubes`: the tube mouths, the Transbay Tube's by default. `shared`: where the
  /// tracks are one, worked out from these same tracks, to reuse rather than work out again (it
  /// walks every pair of tracks); nil works it out here.
  init(_ tracks: Tracks, modeOf: @escaping (Vehicle) -> Mode, reducedMotion: Bool = false, tubes: [TubeMouth] = tubeMouths, drawn: [ImageRect]? = nil, shared: SharedTracks? = nil) {
    self.tracks = tracks
    m = tracks.geometry.manifest
    self.modeOf = modeOf
    self.reducedMotion = reducedMotion
    self.drawn = drawnArea(drawn, width: m.width, height: m.height)
    spacing = Spacing(shared ?? SharedTracks(tracks.all))
    for tube in tubes {
      let p = tracks.geometry.toEN(tube.mouth)
      for lt in tracks.all {
        if lt.agency != tube.agency { continue }
        guard let on = nearestOnLine(lt.ground, p), on.dist <= Fleet.mouthSnapMetres else { continue }
        // Seaward is toward the track's open end nearer the mouth: the end cut at the corridor's edge, out in the bay.
        let toStart = lt.open.start ? on.s : Double.infinity
        let toEnd = lt.open.end ? lt.ground.length - on.s : Double.infinity
        if toStart == .infinity && toEnd == .infinity { continue }  // both ends inside the corridor: no sea to come from
        mouths[lt.index] = MouthOn(tube: tube, at: on.s, seaward: toStart < toEnd ? -1 : 1)
      }
    }
  }

  func update(_ snap: Snapshot) {
    var trips: [String: TripPrediction] = [:]
    for t in snap.trips { trips[t.tripId] = t }
    var next = Entries()
    // Per agency: nothing was seen of its vehicles for too long to say how they came or went.
    let gap = lastAt == nil || snap.generatedAt - lastAt! > Fleet.gapSec
    lastAt = snap.generatedAt
    var cold: [Agency: Bool] = [.muni: gap, .bart: gap]
    for (agency, at) in [(Agency.muni, snap.fetchedAt.muniPositions), (Agency.bart, snap.fetchedAt.bart)] {
      let was = fetched[agency]
      guard let at else { continue }
      if was == nil || at - was! > Fleet.feedGapSec { cold[agency] = true }
      fetched[agency] = at
    }
    for v in snap.vehicles {
      // On its way, still past the corridor's edge: the rows say where it is. It comes into the
      // fleet, and slides in from the edge, once it is inside.
      if v.agency == .muni, beyondCorridor(v, tracks.staticData) { continue }
      let old = entries[v.id]
      let (found, turned, from, last) = locate(v, old)
      guard let loc = found else {
        if let old, old.lineTrack != nil { leaving.append(old) }  // off its track: crossfade to where the feed puts it
        let kept = old != nil && old!.lineTrack == nil
        // `turned` is kept: one fix off its line does not undo what its fixes along it showed.
        let e = Entry(vehicle: v)
        e.born = kept && old!.gone == nil ? old!.born : nil
        e.resume = kept && old!.gone != nil ? old : nil
        e.turned = turned
        next.set(v.id, e)
        continue
      }
      let track = loc.lineTrack.track
      // One that ran on out and is in the feed again with a newer fix starts afresh, its old self
      // fading out where it got to: eased back, it would hold there. One that had not got going
      // carries on as it was.
      let far = old?.out == true && old?.motion != nil && track.metresAt(old!.motion!.shownAt ?? loc.s) - track.metresAt(loc.s) > Fleet.ranOnMetres
      let ranOn = far && v.fixTime > old!.vehicle.fixTime
      let same = old?.motion != nil && old!.lineTrack === loc.lineTrack && !ranOn
      if same, far, let old {
        // Back with the fix it ran out with, or an older one: that says nothing new about where it
        // is. It keeps running on out as it was. Started afresh at that fix it would be drawn going
        // back, and given its old plan again it would stand where it got to.
        next.set(v.id, old.with(vehicle: v))
        continue
      }
      if same, let old, v.fixTime < old.vehicle.fixTime {
        // A fix older than the one it has (the feed sent an earlier one again) says nothing new: it
        // carries on as it was, with its newer fix, its pace and its plan. It is in the feed, though.
        let kept = old.with(vehicle: old.vehicle)
        kept.missing = false
        kept.out = nil
        next.set(v.id, kept)
        continue
      }
      let motion: VehicleMotion
      if same {
        motion = old!.motion!
      } else {
        if let old { leaving.append(old) }  // onto another track, or back after running out: crossfade
        motion = VehicleMotion(track, modeOf(v), reducedMotion: reducedMotion)
        if old == nil && !cold[v.agency]! {
          inFromEdge(motion, loc.lineTrack, loc.s)
          outOfTube(motion, loc.lineTrack, loc.s)
        }
        // Turned round: it sets off along its new track from where it was shown on the old one. Its
        // last fix, read on the new track as the turn was found, gives its pace along it.
        if let from { motion.startFrom(from) }
        if let last, let old { motion.setFix(last, old.vehicle.fixTime) }
      }
      let lt = loc.lineTrack
      let mode = motion.mode
      motion.seen = { [weak self] at in self?.inSight(lt, at, v, mode) ?? true }
      motion.setFix(loc.s, v.fixTime)
      let trip = v.tripId.flatMap { $0.isEmpty ? nil : trips[$0] }
      motion.setPlan(plan(loc.lineTrack, motion, loc.s, v.fixTime, trip))
      if same, let old, old.gone != nil, v.fixTime <= old.vehicle.fixTime {
        next.set(v.id, old.with(vehicle: v))  // the same stale fix again: still going
        continue
      }
      // Back after being hidden: fade in again, from however much of it still showed.
      let e = Entry(vehicle: v, lineTrack: loc.lineTrack, motion: motion)
      e.born = same && old!.gone == nil ? old!.born : nil
      e.resume = same && old!.gone != nil ? old : nil
      e.turned = turned
      e.landing = same ? old!.landing : false  // a snapshot that comes while it fades in does not stop that
      next.set(v.id, e)
    }
    // A vehicle missing from one snapshot (a feed gap, a layover) keeps its motion, so it comes
    // back eased or faded rather than jumping; it goes once it would be hidden anyway.
    for id in entries.ids {
      if next[id] != nil { continue }
      let old = entries[id]!
      if snap.generatedAt - old.vehicle.fixTime <= VehicleMotion.hideAfterSec {
        old.missing = true
        if cold[old.vehicle.agency]! && old.out == nil { old.out = false }  // it went while no one was looking: it stands and fades where it was
        next.set(id, old)
      } else {
        leaving.append(old)
      }
    }
    entries = next
  }

  /// The track a vehicle is on and where along it. That is the track of the direction the feed
  /// gives, unless its fixes run back along that one and on along the other (turnedBackMetres).
  /// `turned` is then what to remember of it, and `from` where it is shown now, as a place on the
  /// track it is moved to (map px), when this fix is the one that moved it.
  private func locate(_ v: Vehicle, _ old: Entry?) -> (loc: TrackSpot?, turned: Turned?, from: Double?, last: Double?) {
    func facing(_ x: Vehicle, _ flip: Bool) -> Vehicle {
      guard flip, let direction = x.direction else { return x }
      var y = x
      y.direction = direction == .inbound ? .outbound : .inbound
      return y
    }
    let held = old?.turned != nil && old!.turned!.direction == v.direction && old!.turned!.tripId == v.tripId
    var flip = held
    var loc = tracks.locateVehicle(facing(v, flip))
    var from: Double?
    var lastS: Double?
    if let first = loc, v.direction != nil, v.source == .gps, let old, old.lineTrack === first.lineTrack, v.fixTime > old.vehicle.fixTime {
      // Its last fix, read as this one is read.
      var last = v
      last.lat = old.vehicle.lat
      last.lon = old.vehicle.lon
      last.bearing = old.vehicle.bearing
      func metres(_ at: TrackSpot) -> Double { at.lineTrack.track.metresAt(at.s) }
      if let was = tracks.locateVehicle(facing(last, flip)), was.lineTrack === first.lineTrack, metres(was) - metres(first) > Fleet.turnedBackMetres {
        let a = tracks.locateVehicle(facing(last, !flip))
        let b = tracks.locateVehicle(facing(v, !flip))
        if let a, let b, a.lineTrack === b.lineTrack, b.lineTrack !== first.lineTrack, metres(b) > metres(a), headsAlong(v, b.lineTrack, b.s) {
          var here: TrackSpot?
          if let shownAt = old.motion?.shownAt {
            var shown = facing(v, !flip)
            shown.bearing = nil
            let ground = tracks.groundAt(first.lineTrack, shownAt)
            shown.lat = ground.lat
            shown.lon = ground.lon
            here = tracks.locateVehicle(shown)
          }
          // No further on than its fix: shown past that, it would be faded back to it at once.
          if let here, here.lineTrack === b.lineTrack { from = min(here.s, b.s) } else { from = a.s }
          lastS = a.s
          flip = !flip
          loc = b
        }
      }
    }
    return (loc, flip ? Turned(direction: v.direction, tripId: v.tripId) : nil, from, lastS)
  }

  /// Whether the bearing a vehicle reports lets it be running along a track at s: within a quarter
  /// turn of the track there. So does no bearing, and 0, which the feed also sends for "none".
  private func headsAlong(_ v: Vehicle, _ lt: LineTrack, _ s: Double) -> Bool {
    guard let bearing = v.bearing, bearing != 0, !bearing.isNaN else { return true }
    let d = 10 * m.pxPerMetre
    let a = tracks.groundAt(lt, s - d)
    let b = tracks.groundAt(lt, s + d)
    let east = (b.lon - a.lon) * cos((a.lat * Double.pi) / 180)
    let north = b.lat - a.lat
    let rad = (bearing * Double.pi) / 180
    return east * sin(rad) + north * cos(rad) > 0
  }

  /// A new vehicle near the cut its track comes in at (see edgeReachMetres) came along the track
  /// from there: it starts where that brought it onto the map art and runs up to its fix.
  private func inFromEdge(_ motion: VehicleMotion, _ lt: LineTrack, _ s: Double) {
    guard let reach = Fleet.edgeReachMetres(motion.mode), lt.open.start, !(lt.track.metresAt(s) > reach) else { return }
    if let from = ontoArt(lt, s) { motion.startFrom(from) }
  }

  /// Back along the track from s, and straight on back past a cut start, the nearest place where a
  /// vehicle's lead point is just off the map art, in map px along the track. Nil if it is off the
  /// art at s, or if there is no such place.
  private func ontoArt(_ lt: LineTrack, _ s: Double) -> Double? {
    func off(_ at: Double) -> Bool { offArt(lt.track.pointAt(at)) }
    if off(s) { return nil }
    let step = 5 * m.pxPerMetre
    let past = pastCut(lt, end: false)
    let back = -((past.isFinite ? past : 0) + step)  // by here, at the latest, it is off the art
    var on = s
    while on > back {
      if off(on - step) {
        var lo = on - step
        var hi = on
        for _ in 0..<8 {
          let mid = (lo + hi) / 2
          if off(mid) { lo = mid } else { hi = mid }
        }
        return lo - Fleet.clearOfArtMetres * m.pxPerMetre
      }
      on -= step
    }
    return nil
  }

  /// A vehicle that drops out of the feed near the cut its track goes out at (see
  /// edgeReachMetres) runs on past it, and stops once all of it is off the map art: far enough on
  /// that it is still at speed as its rear leaves the art. Not if its last fix is so old that it
  /// would be hidden before it got there. Says whether it did.
  private func runOut(_ e: Entry, _ s: Double, _ now: Double) -> Bool {
    guard let lt = e.lineTrack, let motion = e.motion, lt.open.end else { return false }
    let past = pastCut(lt, end: true)
    guard let reach = Fleet.edgeReachMetres(motion.mode), !(lt.track.metres - lt.track.metresAt(s) > reach), past.isFinite else { return false }
    let mps = (Fleet.runOutShare * VehicleMotion.speedCapKmh(motion.mode)) / 3.6
    let clear = tail(motion.mode, e.vehicle.cars) + (mps * mps) / (2 * VehicleMotion.braking) + Fleet.clearOfArtMetres
    let to = lt.track.length + past + clear * m.pxPerMetre
    // It sets off now, or when a stop still ahead in its plan lets it go.
    let setOff = max(now, motion.planEnd ?? now)
    let seconds = (lt.track.metresAt(to) - lt.track.metresAt(s)) / mps + Fleet.runOutSpareSec
    if setOff - e.vehicle.fixTime + seconds > VehicleMotion.hideAfterSec { return false }
    motion.runOn(to: to, mps: mps, now: now)
    return true
  }

  /// Map px from a track's cut end (`end`: its end, else its start), straight on the way the track
  /// was going, to the edge of the map art. 0 for an end that is not cut, or is cut off the art;
  /// infinity if the art's edge is more than pastCutMaxMetres on.
  private func pastCut(_ lt: LineTrack, end: Bool) -> Double {
    if let known = cuts[lt.index] { return end ? known.end : known.start }
    func reach(_ at: Double, _ on: Double) -> Double {
      func off(_ px: Double) -> Bool { offArt(lt.track.pointAt(at + on * px)) }
      if off(0) { return 0 }
      let step = 2 * m.pxPerMetre
      var hi = step
      while hi <= Fleet.pastCutMaxMetres * m.pxPerMetre {
        if off(hi) {
          var lo = hi - step
          for _ in 0..<8 {
            let mid = (lo + hi) / 2
            if off(mid) { hi = mid } else { lo = mid }
          }
          return hi
        }
        hi += step
      }
      return .infinity
    }
    let known = (start: lt.open.start ? reach(0, -1) : 0, end: lt.open.end ? reach(lt.track.length, 1) : 0)
    cuts[lt.index] = known
    return end ? known.end : known.start
  }

  /// A new train inland of a tube mouth starts where it comes into sight, seaward, and runs out to its fix.
  private func outOfTube(_ motion: VehicleMotion, _ lt: LineTrack, _ s: Double) {
    guard let mouth = mouths[lt.index], mouth.seaward == -1 else { return }  // only on a track that runs in from the sea
    let metres = lt.track.metresAt(s)
    let from = max(0, mouth.at - mouth.tube.fadeMetres)
    if metres > from && metres <= mouth.at + Fleet.slideInMetres { motion.startFrom(lt.track.sAt(from)) }
  }

  /// The trip's stops on this track, then (where runOffMps says) a run to the corridor's edge. With
  /// no stops ahead and no run off, a glide on at its recent pace (glide()). The run off wins over the
  /// glide: an estimated BART train with no stops ahead goes on to the corridor's edge as before.
  private func plan(_ lt: LineTrack, _ motion: VehicleMotion, _ s: Double, _ fixTime: Double, _ trip: TripPrediction?) -> [PlanStop] {
    let stops = trip.map { tracks.planStops(lt, $0.stops) } ?? []
    guard let speed = Fleet.runOffMps(motion.mode), speed != 0, lt.open.end else { return stopsAhead(lt, stops, s, fixTime) ? stops : glide(lt, motion, s, fixTime) }
    let last = stops.last
    let from = last.map { max($0.s, s) } ?? s
    let metres = lt.track.metres - lt.track.metresAt(from)
    if metres < 1 { return stops }
    let arrive = max(last?.depart ?? fixTime, fixTime) + metres / speed
    return stops + [PlanStop(s: lt.track.length, arrive: arrive, depart: arrive)]
  }

  /// Whether any of `stops` is ahead of a vehicle at s when fixTime: past it by more than
  /// VehicleMotion.atStopMetres, or one it is standing at (within atStopMetres) that it has yet to
  /// leave. Stops further behind (a trip's stops it has passed, the ones before it got onto this
  /// track) do not count: with none ahead it glides (glide()), rather than standing at each fix.
  private func stopsAhead(_ lt: LineTrack, _ stops: [PlanStop], _ s: Double, _ fixTime: Double) -> Bool {
    let m = lt.track.metresAt(s)
    return stops.contains { x in
      let d = lt.track.metresAt(x.s) - m
      return d > VehicleMotion.atStopMetres || (d >= -VehicleMotion.atStopMetres && x.depart > fixTime)
    }
  }

  /// For a vehicle with no stops ahead: one guessed stop where it would be if it kept up its recent
  /// pace for the time between its last two fixes and glideMarginSec more, capped at glideMaxSec and
  /// glideMaxMetres. No further on than the next place its line stops (Tracks.lineStops) past the one
  /// it may be standing at, within VehicleMotion.atStopMetres of its fix: it may be dwelling there,
  /// and it waits there for the next fix, as a train does. Nor past the end of its track. It cruises
  /// there at that pace and, if no new fix comes first, brakes to rest there. None with a pace under
  /// glideMinMps, or from fixes under glideMinMetres apart, or none at all.
  private func glide(_ lt: LineTrack, _ motion: VehicleMotion, _ s: Double, _ fixTime: Double) -> [PlanStop] {
    guard let pace = motion.pace, pace.mps >= Fleet.glideMinMps, pace.mps * pace.sec >= Fleet.glideMinMetres else { return [] }
    let mps = pace.mps
    let from = lt.track.metresAt(s)
    let stop = tracks.lineStops(lt).first { $0 > from + VehicleMotion.atStopMetres }
    let metres = min(mps * min(Fleet.glideMaxSec, pace.sec + Fleet.glideMarginSec), Fleet.glideMaxMetres, (stop ?? .infinity) - from, lt.track.metres - from)
    if metres < 1 { return [] }
    let arrive = fixTime + metres / mps
    return [PlanStop(s: lt.track.sAt(from + metres), arrive: arrive, depart: arrive, cruise: mps, guess: true)]
  }

  /// Where every vehicle is drawn at `now` (unix seconds), live ones first in the order the feed
  /// first listed them, then the ones fading out.
  func frame(_ now: Double) -> [FleetItem] {
    var out: [FleetItem] = []
    let spaced = space(now)
    for id in entries.ids {
      let e = entries[id]!
      let given = spaced[ObjectIdentifier(e)]
      if let item = place(e, now, given: given?.state, fit: given?.fit ?? 1) { out.append(item) }
    }
    var still: [Entry] = []
    for e in leaving {
      guard e.born != nil, let drawn = e.drawn else { continue }  // never drawn, or out of sight when it went: nothing to fade
      if e.gone == nil { e.gone = now }
      if reducedMotion || now - e.gone! >= Fleet.appearSec { continue }
      // It stands where it was last drawn while it fades: it is held behind no one, and gliding on
      // it would run into whatever is ahead of it.
      let presence = temporal(e, now) * drawn.scene
      if presence > 0 {
        var item = drawn.item
        item.presence = presence
        item.ghost = true
        out.append(item)
      }
      still.append(e)
    }
    leaving = still
    return out
  }

  /// Where each vehicle on a track is along it at `now`, held behind any vehicle in front of it on
  /// the same track (Spacing): leaders are worked out first, and each follower is held no further on
  /// than its leaders' places this frame, less the gap. Every vehicle on a track takes part, drawn or
  /// not (off the art, out in the tube, not yet run in), so vehicles are in order before they come
  /// into sight, and ones fading out for an old fix hold others back until they have gone. One fading
  /// across a large correction takes part where it lands: it lands behind any vehicle it does not fit
  /// in front of, and holds others back from there. Ghosts, the old selves of vehicles that have
  /// moved on, do not take part. Then any follower held behind a stuck leader for long enough is let
  /// past. Keyed by entry.
  ///
  /// No vehicle is drawn before the start of its track: there is no track there. One with no room
  /// behind the one ahead before then waits at the start, and is not drawn there, on top of the one
  /// ahead: it fades in over the last gapMarginMetres of room the one ahead makes (`fit`).
  private func space(_ now: Double) -> [ObjectIdentifier: (state: MotionState, fit: Double)] {
    var taking: [Entry] = []
    var runners: [SpacingRunner] = []
    for id in entries.ids {
      let e = entries[id]!
      guard let motion = e.motion, let lt = e.lineTrack else { continue }
      // Hidden for the age of its fix: never drawn, or gone: it holds no one back.
      if now - e.vehicle.fixTime > VehicleMotion.hideAfterSec && (e.born == nil || (e.gone != nil && (reducedMotion || now - e.gone! >= Fleet.appearSec))) { continue }
      let m = motion.placeFor(now)
      let p = groundPoint(lt.ground, m)
      let cars = e.vehicle.cars == 0 ? 1 : e.vehicle.cars
      let landing = motion.isLanding
      let cap = VehicleMotion.speedCapKmh(motion.mode) / 3.6
      taking.append(e)
      runners.append(
        SpacingRunner(
          id: e.vehicle.id, agency: lt.agency, lt: lt, m: m, shown: motion.shownAt != nil && !landing, nose: nose(motion.mode, cars), tail: tail(motion.mode, cars),
          brake: cap * cap / (2 * VehicleMotion.braking) + cap, e: p.e, n: p.n, key: motion, epoch: motion.jumps, landing: landing))
    }
    var states: [ObjectIdentifier: (state: MotionState, fit: Double)] = [:]
    if runners.isEmpty { return states }
    let plan = spacing.plan(runners)
    // Metres along its track where each is this frame; until it is worked out, where it was.
    var at = runners.map(\.m)
    var held = [Bool](repeating: false, count: runners.count)
    var planned = [Double?](repeating: nil, count: runners.count)
    for i in plan.order {
      var limit = Double.infinity
      for k in plan.leaders[i] {
        let link = plan.links[k]
        limit = min(limit, holdAt(link, at[link.lead]))
      }
      let e = taking[i]
      let motion = e.motion!
      let r = motion.at(now, limit: max(0, limit))
      states[ObjectIdentifier(e)] = (r, limit >= 0 ? 1 : smoothStep((limit + Spacing.gapMarginMetres) / Spacing.gapMarginMetres))
      // Landing: others are held back from where it lands, not from where it fades out.
      at[i] = motion.isLanding ? min(motion.placeFor(now), limit) : e.lineTrack!.track.metresAt(r.s)
      // Where the feed has it, not where a guess runs it on to: a guess lets no one past.
      planned[i] = motion.reportedAt(now)
      held[i] = planned[i] != nil && planned[i]! > limit
    }
    for i in spacing.settle(runners, plan, at: at, planned: planned, held: held, now: now) { taking[i].motion!.jump(now) }
    return states
  }

  /// Where an entry is drawn at `now`, or nil if it isn't. `given`: its motion's state this frame, if
  /// already worked out. `fit`: how much of it shows for the room it has on its track (space()).
  private func place(_ e: Entry, _ now: Double, given: MotionState? = nil, fit: Double = 1) -> FleetItem? {
    let vehicle = e.vehicle
    e.drawn = nil
    guard let motion = e.motion, let lineTrack = e.lineTrack else {
      guard let placement = tracks.geometry.placeVehicle(vehicle) else { return nil }
      // On no track there is no tail to find: it goes by where the feed puts it.
      let scene = nearMapEdge(placement.point)
      let item = FleetItem(vehicle: vehicle, placement: placement, alpha: 1, presence: temporal(e, now) * scene)
      e.drawn = (item, scene)
      return item
    }
    let r = given ?? motion.at(now)
    if r.hidden {
      if e.born == nil { return nil }  // already hidden when it arrived
      if e.gone == nil { e.gone = now }
    }
    if e.missing && e.out == nil { e.out = runOut(e, r.s, now) }
    let track = lineTrack.track
    let p = track.pointAt(r.s)
    let (edge, along) = sight(lineTrack, r.s, vehicle, motion.mode)
    if edge == 0 || along == 0 {
      e.unseen = true
      return nil
    }
    // A correction too large to slide is crossfaded: out where the vehicle was shown, in at its
    // fix (VehicleMotion, over fadeSec). When it was out of sight where it was shown there is
    // nothing to fade from, and the second half alone would bring it into sight in half of
    // fadeSec. It arrives as a new vehicle does instead, over appearSec.
    if r.alpha == 1 {
      e.landing = false
    } else if e.unseen && e.gone == nil {
      e.landing = true
      e.born = nil
      e.resume = nil  // from nothing, not from what showed of it before it was hidden
    }
    e.unseen = false
    let screenAngle = track.angleAt(r.s, span: leadMetres(motion.mode) * m.pxPerMetre)
    let level = tracks.levelAt(lineTrack, r.s)
    let placement = Placement(x: p.x, y: p.y, screenAngle: screenAngle, view: viewFor(screenAngle), level: level, lane: level == .street ? 0 : tunnelLane(level, lineTrack.direction))
    let scene = edge * along * fit
    let presence = temporal(e, now) * scene
    if presence <= 0 && e.gone != nil { return nil }
    var moved = vehicle
    let ground = tracks.groundAt(lineTrack, r.s)
    moved.lat = ground.lat
    moved.lon = ground.lon
    let item = FleetItem(vehicle: moved, placement: placement, alpha: e.landing ? 1 : r.alpha, presence: presence, lineTrack: lineTrack, s: r.s)
    e.drawn = (item, scene)
    return item
  }

  /// Fading in since it was first drawn, and out since it began to go. Reduced motion: no fading.
  private func temporal(_ e: Entry, _ now: Double) -> Double {
    if e.born == nil {
      e.born = now
      e.from = e.resume != nil && !reducedMotion ? temporal(e.resume!, now) : 0
      e.resume = nil
    }
    if reducedMotion { return e.gone == nil ? 1 : 0 }
    let f = e.from ?? 0
    let fadeIn = f + (1 - f) * smoothStep((now - e.born!) / Fleet.appearSec)
    let fadeOut = e.gone == nil ? 1 : 1 - smoothStep((now - e.gone!) / Fleet.appearSec)
    return fadeIn * fadeOut
  }

  /// tailMetres, worked out once for each mode and number of cars. No cars reported counts as one.
  private func tail(_ mode: Mode, _ cars: Int) -> Double {
    let n = cars == 0 ? 1 : cars
    let key = "\(mode.rawValue):\(n)"
    if let known = tails[key] { return known }
    let metres = tailMetres(mode, n)
    tails[key] = metres
    return metres
  }

  /// noseMetres, worked out once for each mode and number of cars. No cars reported counts as one.
  private func nose(_ mode: Mode, _ cars: Int) -> Double {
    let n = cars == 0 ? 1 : cars
    let key = "\(mode.rawValue):\(n)"
    if let known = noses[key] { return known }
    let metres = noseMetres(mode, n)
    noses[key] = metres
    return metres
  }

  /// How much of a vehicle at s on lt the map shows: `edge` toward the art's edge, `along` toward a
  /// tube's fade. Out of sight where either is 0.
  private func sight(_ lt: LineTrack, _ s: Double, _ v: Vehicle, _ mode: Mode) -> (edge: Double, along: Double) {
    // The fog past the art's edge is solid, and a train is in sight until its last car is under it
    // too: at the edge it shows by whichever of its two ends is deeper inside the art.
    let lead = nearMapEdge(lt.track.pointAt(s))
    let edge = lead == 1 ? 1 : max(lead, nearMapEdge(lt.track.pointAt(s - lengthPx(v, mode))))
    let along = edge == 0 ? 0 : alongTrack(lt, s)  // 0 beyond a tube's fade: out of sight
    return (edge, along)
  }

  /// Whether a vehicle at s on lt is in sight (sight()): where place() draws it, and where it does not.
  private func inSight(_ lt: LineTrack, _ s: Double, _ v: Vehicle, _ mode: Mode) -> Bool {
    let (edge, along) = sight(lt, s, v, mode)
    return edge > 0 && along > 0
  }

  /// Track from a vehicle's lead point back to the rear of its last car, in map px.
  private func lengthPx(_ v: Vehicle, _ mode: Mode) -> Double {
    tail(mode, v.cars) * m.pxPerMetre
  }

  /// Fading out toward the edge of the map art; 0 off it.
  private func nearMapEdge(_ p: Pt) -> Double {
    smoothStep(drawnDepth(drawn, p) / m.pxPerMetre / Fleet.mapEdgeFadeMetres)
  }

  /// Off the map art, or on its very edge: where nearMapEdge shows nothing. The one test of it, for the runs in and out too.
  private func offArt(_ p: Pt) -> Bool {
    nearMapEdge(p) <= 0
  }

  /// Fading out seaward of a tube mouth. Not toward a cut end of the track: a vehicle near one is
  /// out of sight when it is off the map art, and in plain sight when it is on it.
  private func alongTrack(_ lt: LineTrack, _ s: Double) -> Double {
    guard let mouth = mouths[lt.index] else { return 1 }
    let seaward = (lt.track.metresAt(s) - mouth.at) * mouth.seaward
    return seaward > 0 ? 1 - smoothStep(seaward / mouth.tube.fadeMetres) : 1
  }
}
