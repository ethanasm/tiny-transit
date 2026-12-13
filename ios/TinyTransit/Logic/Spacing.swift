// Port of web/src/motion/spacing.ts: vehicles that share a track keep their order along it, a
// vehicle's length apart.
//
// Each frame the fleet hands over every vehicle that takes part (see Fleet.space) as a runner: its
// track, where it is along it and how long it is. plan() says which pairs share a track now, which
// of each pair leads, and an order to work the vehicles out in, leaders first. The fleet then holds
// each follower to no further on than its leaders' places this frame, less the gap: the follower's
// own motion slows and waits there (VehicleMotion.at's limit) and never steps back. settle() then
// looks for a follower held behind a leader that the feed has stuck behind it, and lets it by.
//
// Which of a pair leads is decided once, when they come to share a track, and kept while they do:
// the eye has seen that order, and only a pass could change it. It is decided by where they are
// drawn; a vehicle not yet drawn goes behind one that is unless it is far enough ahead to fit.
//
// Two coming up to where their tracks join are a pair before either is on the shared stretch, from
// as far out as the one behind needs to stop from its top speed: the one nearer the join goes
// first, and the other waits short of the join (holdAt) until the first is through.
//
// Everything here is plain and ordered as the page's is: runners are taken in vehicle id order, ids
// compared byte for byte as ASCII, and nothing depends on the order a dictionary is filled in.
import Foundation

/// Whether vehicle id `a` comes before `b`: byte for byte, as the page compares its ASCII ids.
func idBefore(_ a: String, _ b: String) -> Bool {
  a.utf8.lexicographicallyPrecedes(b.utf8)
}

struct SpacingRunner {
  /// The vehicle's id: pairs and their order are kept by it.
  var id: String
  var agency: Agency
  var lt: LineTrack
  /// Ground metres along lt where it is now: where it was last drawn, or where it will first be.
  var m: Double
  /// It has been drawn before.
  var shown: Bool
  /// Metres from its lead point forward to its nose, and back to the rear of its last car.
  var nose: Double
  var tail: Double
  /// Metres it needs to stop from its speed cap, braking at VehicleMotion.braking, and a second more
  /// at that speed: a pair forms at least this far apart (plus the gap), so a follower always has
  /// room to slow down behind its leader, even when the pair forms a frame late.
  var brake: Double
  /// Where it is on the ground, in metres east and north: only to rule out pairs far apart quickly.
  var e: Double
  var n: Double
  /// Its motion: a pair's order is forgotten when either gets a new one (a new track, back after running out).
  var key: AnyObject
  /// Its motion's count of fades and jumps: a pair's order is forgotten when either changes.
  var epoch: Int
  /// Fading across a correction or a jump: `m` is where it lands. It is not let past anyone, nor anyone past it.
  var landing: Bool
}

/// One vehicle held behind another. Indices are into the runners given to plan().
struct SpacingLink {
  var lead: Int
  var follow: Int
  /// Metres along the leader's track and the follower's that are the same place; nil when they share one track.
  var xs: [Double]?
  var ys: [Double]?
  /// Lead point to lead point, in metres: the leader's tail, the follower's nose and the margin.
  var gap: Double
  /// Metres along the leader's track from which it holds the follower back: a vehicle length (its
  /// own) short of the stretch their tracks share. -infinity when they share one track.
  var from: Double
}

/// Where `m` metres along the leader's track is along the follower's.
func toFollower(_ k: SpacingLink, _ m: Double) -> Double {
  if let xs = k.xs { return mapAlong(xs, k.ys!, m) }
  return m
}

/// Where `m` metres along the follower's track is along the leader's.
func toLeader(_ k: SpacingLink, _ m: Double) -> Double {
  if let xs = k.xs { return mapAlong(k.ys!, xs, m) }
  return m
}

/// The furthest along its own track the follower may be, in metres, with the leader `m` metres along
/// its: a gap behind the leader. A leader short of the stretch their two tracks share is on a track
/// of its own, so it holds the follower back as if on one track only from a vehicle length short of
/// that stretch, where the two lanes are about to become one (SpacingLink.from). Until the leader
/// gets there, the follower may come up to a gap behind that place, and waits there for it.
func holdAt(_ k: SpacingLink, _ m: Double) -> Double {
  toFollower(k, max(m, k.from)) - k.gap
}

struct SpacingPlan {
  var links: [SpacingLink]
  /// Runner indices, every leader before its followers.
  var order: [Int]
  /// Per runner, the indices of the links it follows by.
  var leaders: [[Int]]
}

final class Spacing {
  /// The follower's nose stays this many metres behind the leader's tail: "plus a little".
  static let gapMarginMetres = 4.0
  /// A follower held behind a leader that has stood still for this long, while its own plan has it
  /// far enough past the leader to fit there, goes past it: it fades out where it is held and in
  /// where its plan has it. The leader is stuck (an old fix, a layover) or its order was wrong from
  /// the start. A leader that is moving is never passed, however long the follower's plan has had it
  /// in front: vehicles on one track do not overtake. Muni fixes come about every 90 s; a leader with
  /// a fresh fix moves on well before this.
  static let swapSec = 30.0
  /// A leader that moves more than this along its track while the follower waits to go past it is
  /// not stopped, and the wait starts again from where it is. A stopped vehicle is drawn standing
  /// still, so its place does not drift at all; a new fix of one that is standing may ease it on by
  /// that fix's error, a few metres. Moving 5 m in swapSec is under 0.2 m/s, slower than any vehicle
  /// running.
  static let stillMetres = 5.0
  /// Past the leader by this much more than the gap, so the leader does not run into it while it fades.
  static let swapSlackMetres = 20.0
  /// Two vehicles further apart along their shared track than their gap and this, or than their gap
  /// and the distance either needs to stop from its speed cap (SpacingRunner.brake), whichever is
  /// more, are not a pair yet.
  static let reachMetres = 50.0

  /// The gap between two vehicles, whichever leads: lead point to lead point, in metres.
  private static func reachOf(_ P: SpacingRunner, _ Q: SpacingRunner) -> Double {
    max(P.tail + Q.nose, Q.tail + P.nose) + gapMarginMetres
  }

  /// How far apart along their shared track two vehicles become a pair, in metres.
  private static func farOf(_ P: SpacingRunner, _ Q: SpacingRunner) -> Double {
    reachOf(P, Q) + max(reachMetres, P.brake, Q.brake)
  }

  /// How far short of the stretch two tracks share a vehicle coming up to it is paired, in metres:
  /// farOf and a vehicle length more, as the follower is held from a leader's length short of it (holdAt).
  private static func comingOf(_ P: SpacingRunner, _ Q: SpacingRunner) -> Double {
    farOf(P, Q) + max(P.nose + P.tail, Q.nose + Q.tail)
  }

  /// Which of a pair leads. A class, so that settle() can mark it where plan() kept it.
  private final class Order {
    /// The id of the one in front.
    let lead: String
    /// The two motions it was decided for, the lower id's first, and their counts of fades and jumps then.
    let a: AnyObject
    let b: AnyObject
    let ea: Int
    let eb: Int
    /// When the follower's plan first had it far enough past the leader to fit, while held, with the leader stopped.
    var since: Double?
    /// Where the leader was along its track then: if it moves on more than stillMetres, the wait starts again.
    var from: Double?

    init(lead: String, a: AnyObject, b: AnyObject, ea: Int, eb: Int, since: Double?, from: Double?) {
      self.lead = lead
      self.a = a
      self.b = b
      self.ea = ea
      self.eb = eb
      self.since = since
      self.from = from
    }
  }

  private let shared: SharedTracks
  /// By pair, "idA idB" with the lower id first.
  private var orders: [String: Order] = [:]

  init(_ shared: SharedTracks) {
    self.shared = shared
  }

  func plan(_ runners: [SpacingRunner]) -> SpacingPlan {
    let n = runners.count
    // By id; then, agency by agency, sweep eastward, so only pairs near each other are looked at.
    // Straight-line distance on the ground is never more than distance along a track, give or take
    // a lane's width; two coming up to a join from either side are no further apart than their two
    // distances to it. So no pair is further apart than twice comingOf.
    let byId = runners.indices.sorted { idBefore(runners[$0].id, runners[$1].id) }
    var rank = [Int](repeating: 0, count: n)
    for (r, i) in byId.enumerated() { rank[i] = r }
    let byE = byId.sorted { i, j in
      let (a, b) = (runners[i].agency.rawValue, runners[j].agency.rawValue)
      if a != b { return idBefore(a, b) }
      return runners[i].e != runners[j].e ? runners[i].e < runners[j].e : rank[i] < rank[j]
    }
    var longest: [Agency: Double] = [:]
    var brake: [Agency: Double] = [:]
    for r in runners {
      longest[r.agency] = max(longest[r.agency] ?? 0, r.nose + r.tail)
      brake[r.agency] = max(brake[r.agency] ?? 0, r.brake)
    }
    var next: [String: Order] = [:]
    var links: [SpacingLink] = []
    for u in 0..<n {
      let p0 = byE[u]
      let P = runners[p0]
      let farthest = 2 * (2 * longest[P.agency]! + Spacing.gapMarginMetres + max(Spacing.reachMetres, brake[P.agency]!))
      for w in (u + 1)..<n {
        let q0 = byE[w]
        let Q = runners[q0]
        if Q.agency != P.agency || Q.e - P.e > farthest { break }
        if hypot(Q.e - P.e, Q.n - P.n) > 2 * Spacing.comingOf(P, Q) { continue }
        // p before q by id.
        let (p, q) = rank[p0] < rank[q0] ? (p0, q0) : (q0, p0)
        if let link = pair(runners, p, q, &next) { links.append(link) }
      }
    }
    orders = next
    // Leaders first (Kahn's algorithm, ready vehicles in id order). Any such order gives the same
    // result: a vehicle's place depends only on its own motion and its leaders' places.
    links.sort { x, y in rank[x.follow] != rank[y.follow] ? rank[x.follow] < rank[y.follow] : rank[x.lead] < rank[y.lead] }
    var leaders = [[Int]](repeating: [], count: n)
    var followers = [[Int]](repeating: [], count: n)
    for (i, k) in links.enumerated() {
      leaders[k.follow].append(i)
      followers[k.lead].append(i)
    }
    var waiting = leaders.map(\.count)
    var done = [Bool](repeating: false, count: n)
    var order: [Int] = []
    var ready = byId.filter { waiting[$0] == 0 }
    var head = 0
    while order.count < n {
      if head == ready.count {
        // Leaders in a ring: orders decided at different times along different stretches disagree.
        // Break it at the lowest id left; it is worked out with the leaders already done.
        let i = byId.first { !done[$0] }!
        ready.append(i)
        waiting[i] = 0
      }
      let i = ready[head]
      head += 1
      if done[i] { continue }
      done[i] = true
      order.append(i)
      for k in followers[i] {
        let f = links[k].follow
        if done[f] { continue }
        waiting[f] -= 1
        if waiting[f] == 0 { ready.append(f) }
      }
    }
    // A ring's broken links stay: their leaders are worked out later, so the follower uses where they were.
    return SpacingPlan(links: links, order: order, leaders: leaders)
  }

  /// Whether runners p and q (p's id first) share a track now and are close enough along it to be a
  /// pair, and if so which leads: the link, with the order recorded in `next`.
  private func pair(_ runners: [SpacingRunner], _ p: Int, _ q: Int, _ next: inout [String: Order]) -> SpacingLink? {
    let P = runners[p]
    let Q = runners[q]
    if P.agency != Q.agency { return nil }
    let far = Spacing.farOf(P, Q)
    guard let on = share(P, P.m, Q, Q.m) else { return nil }
    let run = on.run
    // P ahead of Q by this much (negative: behind). Coming up to a join, the difference of their
    // distances to it: the one nearer goes first.
    let ahead = P.m - on.qOnP
    let gapPLeads = P.tail + Q.nose + Spacing.gapMarginMetres
    let gapQLeads = Q.tail + P.nose + Spacing.gapMarginMetres
    if abs(ahead) > far { return nil }
    let key = "\(P.id) \(Q.id)"
    let old = orders[key]
    let lead: String
    if let old, old.a === P.key, old.b === Q.key, old.ea == P.epoch, old.eb == Q.epoch {
      lead = old.lead
    } else if P.shown != Q.shown {
      // The one not drawn there yet (new, or landing) goes in front only if it fits there.
      let fresh = P.shown ? Q : P
      let fits = (P.shown ? -ahead : ahead) >= (P.shown ? gapQLeads : gapPLeads)
      lead = fits ? fresh.id : (P.shown ? P : Q).id
    } else {
      lead = ahead > 0 ? P.id : ahead < 0 ? Q.id : P.id  // level: the lower id leads
    }
    let kept = old != nil && old!.lead == lead
    next[key] = Order(lead: lead, a: P.key, b: Q.key, ea: P.epoch, eb: Q.epoch, since: kept ? old!.since : nil, from: kept ? old!.from : nil)
    return lead == P.id ? Spacing.linkOf(runners, p, q, run, flip: false) : Spacing.linkOf(runners, q, p, run, flip: true)
  }

  /// Whether P, `pm` metres along its track, and Q, `qm` along its, are on one track, or close enough
  /// to a stretch their two tracks share to be a pair there: if so, where Q is along P's track, and
  /// the run (nil on one track). Nil if not.
  private func share(_ P: SpacingRunner, _ pm: Double, _ Q: SpacingRunner, _ qm: Double) -> (run: SharedRun?, qOnP: Double)? {
    if P.lt === Q.lt { return (nil, qm) }
    let reach = Spacing.reachOf(P, Q)
    let coming = Spacing.comingOf(P, Q)
    for r in shared.runs(P.lt, Q.lt) {
      let a0 = r.a[0]
      let a1 = r.a[r.a.count - 1]
      let q1 = mapAlong(r.b, r.a, qm)
      // Both on the run; or one on it and the other coming onto it or just gone off it; or both
      // coming up to it. A train waits short of a junction for the one in front to clear it, and
      // that one's rear is still on the shared track a train's length after its lead car has turned
      // off. Coming up to it, they are a pair from as far out as the one behind needs to stop.
      let pIn = pm >= a0 && pm <= a1
      let qIn = qm >= r.b[0] && qm <= r.b[r.b.count - 1]
      let both = pm < a0 && qm < r.b[0]
      if (pIn || qIn || both) && pm >= a0 - coming && pm <= a1 + reach && q1 >= a0 - coming && q1 <= a1 + reach { return (r, q1) }
    }
    return nil
  }

  /// The link for runner `lead` holding `follow` back, over `run` (nil on one track). `flip`: the run
  /// has its `a` side on the follower's track, not the leader's.
  private static func linkOf(_ runners: [SpacingRunner], _ lead: Int, _ follow: Int, _ run: SharedRun?, flip: Bool) -> SpacingLink {
    let L = runners[lead]
    let F = runners[follow]
    let gap = L.tail + F.nose + gapMarginMetres
    guard let run else { return SpacingLink(lead: lead, follow: follow, xs: nil, ys: nil, gap: gap, from: -.infinity) }
    let (xs, ys) = flip ? (run.b, run.a) : (run.a, run.b)
    return SpacingLink(lead: lead, follow: follow, xs: xs, ys: ys, gap: gap, from: xs[0] - (L.nose + L.tail))
  }

  /// After the frame's places are worked out: followers to let past their leaders. A follower goes
  /// past when its plan (where its fix and stops have it now, `planned`, metres along its track) has
  /// had it far enough past the leader to fit there, with slack, for swapSec, while the leader has
  /// stood still (within stillMetres) and is not itself held by one in front. Returns the runners to fade across (VehicleMotion.jump): once they
  /// have, each is landing where its plan has it, and the pair's order is decided afresh from there.
  func settle(_ runners: [SpacingRunner], _ plan: SpacingPlan, at: [Double], planned: [Double?], held: [Bool], now: Double) -> [Int] {
    var jump: [Int] = []
    // Where each is this frame, and where each let past this frame lands.
    var place = at
    for k in plan.links {
      let L = runners[k.lead]
      let F = runners[k.follow]
      let key = idBefore(L.id, F.id) ? "\(L.id) \(F.id)" : "\(F.id) \(L.id)"
      guard let o = orders[key], let goal = planned[k.follow], !L.landing, !F.landing else { continue }
      // Far enough past the leader where its plan has it, and where it would land: other vehicles
      // up ahead may hold it back from there, short of room past the leader.
      let past = F.tail + L.nose + Spacing.gapMarginMetres + Spacing.swapSlackMetres
      var land = goal
      var room = toLeader(k, goal) - place[k.lead] >= past
      if room {
        land = landAt(runners, k.follow, goal, place)
        room = toLeader(k, land) - place[k.lead] >= past
      }
      if !room || held[k.lead] {
        o.since = nil
        continue
      }
      // The leader must be stopped: if it has moved on since the wait began, the wait starts again.
      if o.since == nil || abs(at[k.lead] - o.from!) > Spacing.stillMetres {
        o.since = now
        o.from = at[k.lead]
      }
      if now - o.since! < Spacing.swapSec || jump.contains(k.follow) { continue }
      o.since = nil
      jump.append(k.follow)
      place[k.follow] = land
    }
    return jump
  }

  /// Where follower `f` lands if it fades across now, its plan having it `goal` metres along its
  /// track. As once it has landed (plan()), it goes in front of a vehicle there only if it fits a gap
  /// ahead of it, and otherwise behind it, held a gap back (holdAt); being held back may bring it down
  /// behind another. Each other runner is where `place` has it.
  private func landAt(_ runners: [SpacingRunner], _ f: Int, _ goal: Double, _ place: [Double]) -> Double {
    let F = runners[f]
    let p = groundPoint(F.lt.ground, goal)
    /// Each vehicle sharing a track with it there: where it is along F's track, its link were it to lead F, and where it is.
    var there: [(on: Double, link: SpacingLink, m: Double, nose: Double)] = []
    for v in runners.indices {
      let V = runners[v]
      if v == f || V.agency != F.agency { continue }
      let q = groundPoint(V.lt.ground, place[v])
      if hypot(q.e - p.e, q.n - p.n) > 2 * Spacing.comingOf(F, V) { continue }
      if let on = share(F, goal, V, place[v]) { there.append((on.qOnP, Spacing.linkOf(runners, v, f, on.run, flip: true), place[v], V.nose)) }
    }
    var land = goal
    var moved = true
    while moved {
      moved = false
      for t in there {
        if land - t.on >= F.tail + t.nose + Spacing.gapMarginMetres { continue }  // in front of it
        let cap = holdAt(t.link, t.m)
        if cap < land {
          land = cap
          moved = true
        }
      }
    }
    return land
  }
}
