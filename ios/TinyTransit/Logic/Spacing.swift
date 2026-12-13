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
  /// A follower held behind a leader for this long, while its own plan has it far enough past the
  /// leader to fit there, goes past it: it fades out where it is held and in where its plan has it.
  /// The leader is stuck (an old fix, a layover) or its order was wrong from the start. Muni fixes
  /// come about every 90 s; a leader with a fresh fix moves on well before this.
  static let swapSec = 30.0
  /// Past the leader by this much more than the gap, so the leader does not run into it while it fades.
  static let swapSlackMetres = 20.0
  /// Two vehicles further apart along their shared track than their gap and this are not a pair yet.
  static let reachMetres = 50.0

  /// Which of a pair leads. A class, so that settle() can mark it where plan() kept it.
  private final class Order {
    /// The id of the one in front.
    let lead: String
    /// The two motions it was decided for, the lower id's first, and their counts of fades and jumps then.
    let a: AnyObject
    let b: AnyObject
    let ea: Int
    let eb: Int
    /// When the follower's plan first had it far enough past the leader to fit, while held.
    var since: Double?

    init(lead: String, a: AnyObject, b: AnyObject, ea: Int, eb: Int, since: Double?) {
      self.lead = lead
      self.a = a
      self.b = b
      self.ea = ea
      self.eb = eb
      self.since = since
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
    // By id; then sweep eastward, so only pairs near each other are looked at. Straight-line
    // distance on the ground is never more than distance along a track.
    let byId = runners.indices.sorted { idBefore(runners[$0].id, runners[$1].id) }
    var rank = [Int](repeating: 0, count: n)
    for (r, i) in byId.enumerated() { rank[i] = r }
    let byE = byId.sorted { i, j in runners[i].e != runners[j].e ? runners[i].e < runners[j].e : rank[i] < rank[j] }
    var longest = 0.0
    for r in runners { longest = max(longest, r.nose + r.tail) }
    let farthest = longest + Spacing.gapMarginMetres + Spacing.reachMetres
    var next: [String: Order] = [:]
    var links: [SpacingLink] = []
    for u in 0..<n {
      let p0 = byE[u]
      let P = runners[p0]
      for w in (u + 1)..<n {
        let q0 = byE[w]
        let Q = runners[q0]
        if Q.e - P.e > farthest { break }
        if hypot(Q.e - P.e, Q.n - P.n) > max(P.tail + Q.nose, Q.tail + P.nose) + Spacing.gapMarginMetres + Spacing.reachMetres { continue }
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
    let reach = max(P.tail + Q.nose, Q.tail + P.nose) + Spacing.gapMarginMetres
    var run: SharedRun?
    /// Where Q is, along P's track.
    var qOnP = Q.m
    if P.lt !== Q.lt {
      for r in shared.runs(P.lt, Q.lt) {
        let a0 = r.a[0]
        let a1 = r.a[r.a.count - 1]
        let q1 = mapAlong(r.b, r.a, Q.m)
        // Both on the run, or one on it and the other coming onto it or just gone off it: a train
        // waits short of a junction for the one in front to clear it, and that one's rear is still
        // on the shared track a train's length after its lead car has turned off.
        let pIn = P.m >= a0 && P.m <= a1
        let qIn = Q.m >= r.b[0] && Q.m <= r.b[r.b.count - 1]
        if (pIn || qIn) && P.m >= a0 - reach && P.m <= a1 + reach && q1 >= a0 - reach && q1 <= a1 + reach {
          run = r
          qOnP = q1
          break
        }
      }
      if run == nil { return nil }
    }
    let ahead = P.m - qOnP  // P ahead of Q by this much (negative: behind)
    let gapPLeads = P.tail + Q.nose + Spacing.gapMarginMetres
    let gapQLeads = Q.tail + P.nose + Spacing.gapMarginMetres
    if abs(ahead) > reach + Spacing.reachMetres { return nil }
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
    next[key] = Order(lead: lead, a: P.key, b: Q.key, ea: P.epoch, eb: Q.epoch, since: old != nil && old!.lead == lead ? old!.since : nil)
    let pLeads = lead == P.id
    guard let run else { return SpacingLink(lead: pLeads ? p : q, follow: pLeads ? q : p, xs: nil, ys: nil, gap: pLeads ? gapPLeads : gapQLeads) }
    return pLeads ? SpacingLink(lead: p, follow: q, xs: run.a, ys: run.b, gap: gapPLeads) : SpacingLink(lead: q, follow: p, xs: run.b, ys: run.a, gap: gapQLeads)
  }

  /// After the frame's places are worked out: followers to let past their leaders. A follower goes
  /// past when its plan (where its fix and stops have it now, `planned`, metres along its track) has
  /// had it far enough past the leader to fit there, with slack, for swapSec, and the leader is not
  /// itself held by one in front. Returns the runners to fade across (VehicleMotion.jump): once they
  /// have, each is landing where its plan has it, and the pair's order is decided afresh from there.
  func settle(_ runners: [SpacingRunner], _ plan: SpacingPlan, at: [Double], planned: [Double?], held: [Bool], now: Double) -> [Int] {
    var jump: [Int] = []
    for k in plan.links {
      let L = runners[k.lead]
      let F = runners[k.follow]
      let key = idBefore(L.id, F.id) ? "\(L.id) \(F.id)" : "\(F.id) \(L.id)"
      guard let o = orders[key], let goal = planned[k.follow], !L.landing, !F.landing else { continue }
      let room = toLeader(k, goal) - at[k.lead] >= F.tail + L.nose + Spacing.gapMarginMetres + Spacing.swapSlackMetres
      if !room || held[k.lead] {
        o.since = nil
        continue
      }
      if o.since == nil { o.since = now }
      if now - o.since! < Spacing.swapSec || jump.contains(k.follow) { continue }
      o.since = nil
      jump.append(k.follow)
    }
    return jump
  }
}
