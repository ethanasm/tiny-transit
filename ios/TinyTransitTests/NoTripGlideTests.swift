import Foundation
import Testing
@testable import TinyTransit

// A vehicle with no stops ahead on its track glides on at its recent pace between fixes instead of
// standing at each fix and sliding to the next (Fleet glide(), VehicleMotion.pace). The same cases as
// the page's vehicle-motion.test.ts and fleet-glide.test.ts: one vehicle on a straight track, the
// made-up `spacing` world of the motion golden file (every track here runs north, up the screen), and
// the live Metro recording on the corridor.

@Suite("A vehicle with no stops ahead glides on at its pace")
struct NoTripGlideTests {
  private static let t0 = 1_797_128_400.0
  /// A fix reaches the app this many seconds after its time, as Muni's typically do.
  private static let late = 20.0
  /// A straight 5 km track up the screen with no ground points, so one pixel is one metre.
  private static let straight = Track([Pt(x: 0, y: 0), Pt(x: 0, y: -5000)])

  // MARK: - One vehicle

  @Test func paceFromTheLastTwoFixes() throws {
    let m = VehicleMotion(Self.straight, .metro)
    m.setFix(1000, 0)
    #expect(m.pace == nil)
    m.setFix(1600, 90)
    var pace = try #require(m.pace)
    #expect(abs(pace.mps - 600.0 / 90) < 1e-9 && pace.sec == 90)
    m.setFix(1600, 90)  // the same fix again changes nothing
    pace = try #require(m.pace)
    #expect(abs(pace.mps - 600.0 / 90) < 1e-9)
    m.setFix(1800, 190)  // only the last two count
    pace = try #require(m.pace)
    #expect(abs(pace.mps - 2) < 1e-9 && pace.sec == 100)
  }

  @Test func noPaceBackwardsTooSoonTooLateOrOverTheCap() throws {
    func paced(_ mode: Mode, _ d: Double, _ sec: Double) -> (mps: Double, sec: Double)? {
      let m = VehicleMotion(Self.straight, mode)
      m.setFix(1000, 0)
      m.setFix(1000 + d, sec)
      return m.pace
    }
    #expect(paced(.metro, -40, 90)?.mps == 0)
    #expect(paced(.metro, 20, 4) == nil)
    #expect(abs(try #require(paced(.metro, 20, 5)).mps - 4) < 1e-9)
    #expect(abs(try #require(paced(.metro, 600, 300)).mps - 2) < 1e-9)
    #expect(paced(.metro, 600, 301) == nil)
    // 19.4 m/s is a Metro train's cap and over a bus's (11.1 m/s): a jump, not a run.
    #expect(abs(try #require(paced(.metro, 1750, 90)).mps - 1750.0 / 90) < 1e-9)
    #expect(paced(.bus, 1750, 90) == nil)
  }

  /// Gliding at 6.7 m/s on a guess, then a fix at 90 s, in at 110 s, 350 m behind where it is shown.
  private static func glided(guess: Bool, reducedMotion: Bool = false) -> VehicleMotion {
    let m = VehicleMotion(straight, .metro, reducedMotion: reducedMotion)
    m.setFix(1000, -90)
    m.setFix(1000, 0)
    m.setPlan([PlanStop(s: 1840, arrive: 140, depart: 140, cruise: 6, guess: guess)])
    for i in 0...1100 { _ = m.at(Double(i) / 10) }
    m.setFix(1300, 90)
    m.setPlan([PlanStop(s: 1300 + 300.0 / 90 * 140, arrive: 230, depart: 230, cruise: 300.0 / 90, guess: guess)])
    return m
  }

  @Test func heldNeverBackAfterAGuessThenOnAgain() {
    let m = Self.glided(guess: true)
    let before = m.at(110).s
    #expect(before - (1300 + 300.0 / 90 * 20) > VehicleMotion.fadeMetres)
    var rs: [(t: Double, s: Double, speed: Double, alpha: Double)] = []
    for i in 0...1200 {
      let t = 110 + Double(i) / 10
      let r = m.at(t)
      rs.append((t, r.s, r.speed, r.alpha))
    }
    for k in 1..<rs.count { #expect(rs[k].s >= rs[k - 1].s - 1e-9, "at \(rs[k].t)") }
    #expect(rs.allSatisfy { $0.alpha == 1 })
    let off = rs.first { $0.s > before + 1e-9 }!
    let held = rs.filter { $0.t > 110.05 && $0.t < off.t - 0.15 }
    #expect(Double(held.count) * 0.1 > 60)
    #expect(held.allSatisfy { $0.s == before && $0.speed == 0 })
    #expect(abs(off.t - (90 + (before - 1300) / (300.0 / 90))) < 0.5)
    #expect(rs.last!.s > before + 50)
  }

  /// at() every 0.05 s from 110 s to `to`, with where its plan has it.
  private static func from110(_ m: VehicleMotion, to: Double) -> [(t: Double, s: Double, speed: Double, alpha: Double, plan: Double)] {
    (0...Int((to - 110) * 20)).map { i in
      let t = 110 + Double(i) / 20
      let r = m.at(t)
      return (t, r.s, r.speed, r.alpha, m.plannedAt(t)!)
    }
  }

  @Test func setsOffFromRestOnceItsPlanComesUpToItNeverAheadOfIt() {
    let rs = Self.from110(Self.glided(guess: true), to: 240)
    // Held from the frame after the fix comes in (that frame still eases it on a little).
    let before = rs[1].s
    let k = rs.firstIndex { $0.s > before + 1e-9 }!
    for i in 1..<rs.count { #expect(rs[i].s >= rs[i - 1].s - 1e-9, "at \(rs[i].t)") }
    // Never ahead of its plan: the same motion, rebuilt from the fix at 110 s and never drawn after.
    let twin = Self.glided(guess: true)
    _ = twin.at(110)
    for i in k..<rs.count { #expect(rs[i].s <= twin.plannedAt(rs[i].t)! + 0.01, "at \(rs[i].t)") }
    #expect(rs[k + 1].speed < 300.0 / 90 / 2)
    #expect(abs(rs.first { $0.t >= 230 + 300.0 / 90 / VehicleMotion.braking }!.s - (1300 + 300.0 / 90 * 140)) < 1e-3)
  }

  @Test func heldAtMostHoldAheadSecThenEasedBackNoFasterThanEaseBackMps() {
    // Its new fix 1560 m at 90 s, and on at 0.5 m/s: its plan would come up to it after 250 s.
    let m = Self.glided(guess: true)
    m.setFix(1560, 90)
    m.setPlan([PlanStop(s: 1700, arrive: 370, depart: 370, cruise: 0.5, guess: true)])
    let rs = Self.from110(m, to: 260)
    let before = rs[1].s
    #expect(90 + (before - 1560) / 0.5 > 110 + VehicleMotion.holdAheadSec)
    #expect(rs.allSatisfy { $0.alpha == 1 })
    #expect(rs.filter { $0.t > 110.05 && $0.t < 110 + VehicleMotion.holdAheadSec - 0.05 }.allSatisfy { $0.s == before })
    #expect(rs.first { $0.t >= 110 + VehicleMotion.holdAheadSec + 20 }!.s < before - 1)
    for i in 1..<rs.count { #expect((rs[i - 1].s - rs[i].s) * 20 <= VehicleMotion.easeBackMps + 1e-3, "at \(rs[i].t)") }
    let gap = before - rs.first { $0.t >= 110 + VehicleMotion.holdAheadSec }!.plan
    #expect(gap > 5)
    let on = 110 + VehicleMotion.holdAheadSec + 1.5 * gap / VehicleMotion.easeBackMps
    for r in rs where r.t > on + 0.05 { #expect(abs(r.s - r.plan) < 1e-3, "at \(r.t)") }
  }

  @Test func heldHoldAheadSecEvenByAPlanThatWillNeverComeUpToItThenBack() {
    let hold = VehicleMotion.holdAheadSec
    let near = Self.glided(guess: true)
    let before = near.at(110).s
    near.setFix(before - 100, 90)
    near.setPlan([])
    let rs = Self.from110(near, to: 110 + hold + 160)
    #expect(rs.allSatisfy { $0.alpha == 1 })
    #expect(rs.filter { $0.t < 110 + hold - 0.05 }.allSatisfy { $0.s == before })
    for i in 1..<rs.count { #expect((rs[i - 1].s - rs[i].s) * 20 <= VehicleMotion.easeBackMps + 1e-3, "at \(rs[i].t)") }
    #expect(abs(rs.last!.s - (before - 100)) < 1e-3)
    let far = Self.glided(guess: true)
    far.setFix(1300, 90)
    far.setPlan([])
    let fs = Self.from110(far, to: 110 + hold + 2)
    let shown = fs[0].s
    #expect(shown - 1300 > VehicleMotion.fadeMetres)
    #expect(fs.filter { $0.t < 110 + hold - 0.05 }.allSatisfy { $0.s == shown && $0.alpha == 1 })
    #expect(fs.filter { $0.alpha < 1 }.allSatisfy { $0.t >= 110 + hold - 0.05 })
    #expect(fs.contains { $0.alpha < 1 })
    #expect(abs(fs.last!.s - 1300) < 1e-3)
  }

  @Test func withReducedMotionHeldAndBroughtBackJustTheSame() {
    func slow(_ reduced: Bool) -> [(t: Double, s: Double, speed: Double, alpha: Double, plan: Double)] {
      let m = Self.glided(guess: true, reducedMotion: reduced)
      m.setFix(1560, 90)
      m.setPlan([PlanStop(s: 1700, arrive: 370, depart: 370, cruise: 0.5, guess: true)])
      return Self.from110(m, to: 260)
    }
    let rs = slow(true)
    let ns = slow(false)
    let before = rs.first { $0.t >= 111 }!.s
    #expect(before > 1560 + 0.5 * 21)
    #expect(rs.filter { $0.t >= 111 && $0.t < 110 + VehicleMotion.holdAheadSec - 3 }.allSatisfy { $0.s == before })
    for (i, r) in rs.enumerated() where r.t > 110 + VehicleMotion.holdAheadSec + 45 {
      // To within the 1.5 m its plan moves in a step of reducedStepSec.
      #expect(abs(r.s - ns[i].s) < 0.5 * VehicleMotion.reducedStepSec + 0.01, "at \(r.t)")
    }
  }

  @Test func fadesBackWhenItsTripNotAGuessRanItOnFurtherThanHoldTripMetres() {
    let rs = Self.from110(Self.glided(guess: false), to: 112)
    #expect(rs[0].s - (1300 + 300.0 / 90 * 20) > VehicleMotion.holdTripMetres)
    #expect(rs.contains { $0.alpha < 1 })
  }

  /// A fix every 90 s at 1000 m, the train standing there. Each fix comes with a plan that has it
  /// leave `dep` s after the fix for a stop 800 m on, so between fixes its plan runs it on. Each fix
  /// then puts it back within holdTripMetres of the station, not held far past it.
  private static func standingAtAStation(leavingAfter dep: Double) {
    let m = VehicleMotion(straight, .metro)
    var rs: [(t: Double, s: Double, fix: Double)] = []
    for k in 0..<8 {
      let t = 90 * Double(k)
      m.setFix(1000, t)
      m.setPlan([PlanStop(s: 1000, arrive: t, depart: t + dep), PlanStop(s: 1800, arrive: t + dep + 120, depart: t + dep + 150)])
      for i in 0..<(90 * 20) { rs.append((t + Double(i) / 20, m.at(t + Double(i) / 20).s, t)) }
    }
    #expect(rs.map { $0.s - 1000 }.max()! > VehicleMotion.holdTripMetres)
    for r in rs where r.t >= r.fix + 1 && r.t < r.fix + dep { #expect(r.s - 1000 <= VehicleMotion.holdTripMetres, "at \(r.t)") }
  }

  /// A fix every 90 s at 1000 m, the train standing there, each plan having it leave 75 s after the
  /// fix for a stop 800 m on. By each fix its plan has run it about 100 m on: held there from 90 s,
  /// eased back from 180 s, and its plan sets off again during the ease.
  private static func easingBackWhileItsPlanSetsOff(reducedMotion: Bool = false) -> [(t: Double, s: Double, alpha: Double, plan: Double)] {
    let m = VehicleMotion(straight, .metro, reducedMotion: reducedMotion)
    var rs: [(t: Double, s: Double, alpha: Double, plan: Double)] = []
    for k in 0..<6 {
      let t = 90 * Double(k)
      m.setFix(1000, t)
      m.setPlan([PlanStop(s: 1000, arrive: t, depart: t + 75), PlanStop(s: 1800, arrive: t + 145, depart: t + 175)])
      for i in 0..<(90 * 20) {
        let at = t + Double(i) / 20
        let r = m.at(at)
        rs.append((at, r.s, r.alpha, m.plannedAt(at)!))
      }
    }
    return rs
  }

  @Test func easingBackItNeverMovesOnWhileAheadOfItsPlanAndNeverFades() {
    let rs = Self.easingBackWhileItsPlanSetsOff()
    #expect(rs.allSatisfy { $0.alpha == 1 })
    #expect(rs.first { $0.t >= 120 }!.s - 1000 > 50)
    #expect(rs.first { $0.t >= 250 }!.s < rs.first { $0.t >= 180 }!.s - 10)
    // (From the frame after each fix: the frame a fix comes in still shows it on its old plan.)
    for i in 1..<rs.count where rs[i].t.truncatingRemainder(dividingBy: 90) != 0 {
      if rs[i].s > rs[i].plan + 1e-6 { #expect(rs[i].s <= rs[i - 1].s + 1e-9, "at \(rs[i].t)") }
      // And once its plan comes up to it, it goes on with it, not left behind it.
      #expect(rs[i].s > rs[i].plan - 2, "at \(rs[i].t)")
    }
  }

  @Test func withReducedMotionHeldAgainByAFixBehindItSoonAfterJumpingBack() {
    // Run on by a guess, then fixed 100 m behind where it is drawn, standing: held holdAheadSec from
    // 110 s, then jumped back to its fix at 200 s. Its fix from 210 s is 20 m behind that.
    let m = Self.glided(guess: true, reducedMotion: true)
    let before = m.at(110).s
    m.setFix(before - 100, 90)
    m.setPlan([])
    for i in 0...2000 { _ = m.at(110 + Double(i) / 20) }
    #expect(abs(m.at(210).s - (before - 100)) < 1e-3)
    m.setFix(before - 120, 210)
    m.setPlan([])
    let rs = (0...Int((VehicleMotion.holdAheadSec - VehicleMotion.reducedStepSec) * 20)).map { m.at(210 + Double($0) / 20).s }
    #expect(rs.allSatisfy { abs($0 - (before - 100)) < 1e-3 })
  }

  @Test func standingAtAStationLeaving40sAfterEachFixIsNotHeldFarPastIt() { Self.standingAtAStation(leavingAfter: 40) }

  @Test func standingAtAStationLeaving50sAfterEachFixIsNotHeldFarPastIt() { Self.standingAtAStation(leavingAfter: 50) }

  /// As 2088 was: standing at its trip's stop at 2060 m from 36 s. At 46 s its trip drops out and a
  /// fix from 25 s has it at 1801.5 m, gliding on at 3.11 m/s to 2080 m: about 190 m behind where it
  /// is drawn, further than fadeMetres, and its plan gets there after 62 s, longer than absorbSec.
  private static func ranOnByItsTrip(reducedMotion: Bool) {
    let pace = 3.11
    let m = VehicleMotion(straight, .metro, reducedMotion: reducedMotion)
    m.setFix(1700, 0)
    m.setPlan([PlanStop(s: 2060, arrive: 36, depart: 400)])
    for i in 0...460 { _ = m.at(Double(i) / 10) }
    m.setFix(1801.5, 25)
    let arrive = 25 + (2080 - 1801.5) / pace
    m.setPlan([PlanStop(s: 2080, arrive: arrive, depart: arrive, cruise: pace, guess: true)])
    let rs = (0...Int(154 * 20)).map { i in
      let t = 46 + Double(i) / 20
      let r = m.at(t)
      return (t: t, s: r.s, alpha: r.alpha)
    }
    // Held from the frame after the fix comes in (that frame still eases it on a little).
    let before = rs[1].s
    #expect(abs(before - 2060) < 1)
    let gap = before - (1801.5 + pace * (46 - 25))
    #expect(gap > VehicleMotion.fadeMetres && gap < 200)
    #expect(rs.allSatisfy { $0.alpha == 1 })
    for k in 1..<rs.count { #expect(rs[k].s >= rs[k - 1].s - 1e-9, "at \(rs[k].t)") }
    let off = rs.first { $0.s > before + 1e-9 }!
    #expect(off.t - 46 > Double(VehicleMotion.absorbSec))
    #expect(off.t - 46 < VehicleMotion.holdAheadSec)
    #expect(abs(rs.last!.s - 2080) < 1e-3)
  }

  @Test func ranOnByItsTripAndFixedBehindItIsHeldNotFaded() { Self.ranOnByItsTrip(reducedMotion: false) }

  @Test func ranOnByItsTripAndFixedBehindItIsHeldNotFadedWithReducedMotion() { Self.ranOnByItsTrip(reducedMotion: true) }

  /// Standing at 0 m, its one fix from 100 s before. At 15 s a fix at `fix` from `fixTime`, and a
  /// glide plan to `to` at `arrive`.
  private static func behind(_ fix: Double, _ fixTime: Double, _ to: Double, _ arrive: Double) -> VehicleMotion {
    let m = VehicleMotion(straight, .metro)
    m.setFix(0, -100)
    for i in 0...300 { _ = m.at(Double(i) / 20) }
    m.setFix(fix, fixTime)
    m.setPlan([PlanStop(s: to, arrive: arrive, depart: arrive, cruise: 7, guess: true)])
    return m
  }

  @Test func drawnBehindAGlidePlanItGlidesFromWhereItIsDrawn() {
    // 630 m on, 10 s before: 7 m/s. 1100 m from where it stands to 1100 m at 130 s: 9.6 m/s, under
    // twice 7 m/s.
    let m = Self.behind(630, -10, 1100, 130)
    var rs: [(t: Double, s: Double, speed: Double, alpha: Double)] = []
    for i in 0...2700 {
      let t = 15 + Double(i) / 20
      let r = m.at(t)
      rs.append((t, r.s, r.speed, r.alpha))
    }
    #expect(rs.allSatisfy { $0.alpha == 1 })
    #expect(rs.map(\.speed).max()! < VehicleMotion.glideCatchUp * 7 + 1e-6)
    let moving = rs.filter { $0.t > 15 && $0.t < 129.5 }
    for k in 1..<moving.count { #expect(moving[k].s > moving[k - 1].s, "at \(moving[k].t)") }
    #expect(abs(rs.first { $0.t >= 130 }!.s - 1100) < 1e-3)
    #expect(abs(rs.last!.s - 1100) < 1e-3)
  }

  /// Runs `m` from `from` to `to` seconds at 20 frames a second.
  private static func run(_ m: VehicleMotion, _ from: Double, _ to: Double) -> [(t: Double, s: Double, speed: Double, alpha: Double)] {
    var rs: [(t: Double, s: Double, speed: Double, alpha: Double)] = []
    for i in 0...Int((to - from) * 20) {
      let t = from + Double(i) / 20
      let r = m.at(t)
      rs.append((t, r.s, r.speed, r.alpha))
    }
    return rs
  }

  @Test func drawnBehindAGlidePlanItGetsThereLateAtTwiceItsPaceAtMost() {
    // 1610 m in 115 s would take 15.4 m/s: at 14 m/s it gets there about 10 s late, with no fade.
    let rs = Self.run(Self.behind(630, -10, 630 + 980, 130), 15, 160)
    #expect(rs.allSatisfy { $0.alpha == 1 })
    #expect(rs.map(\.speed).max()! < VehicleMotion.glideCatchUp * 7 + 1e-6)
    let there = rs.first { $0.s > 1610 - 1e-3 }!
    #expect(there.t > 131 && there.t < 130 + Double(VehicleMotion.absorbSec))
  }

  @Test func moreThanAbsorbSecLateAtTwiceItsPaceItGoesFasterUpToItsCap() {
    // Its fix 1630 m on, so its glide to 2610 m at 130 s: 2610 m from where it stands. At 14 m/s about
    // 70 s late, at its 19.4 m/s cap about 20 s late.
    let rs = Self.run(Self.behind(1630, -10, 2610, 130), 15, 200)
    #expect(rs.allSatisfy { $0.alpha == 1 })
    #expect(rs.map(\.speed).max()! > VehicleMotion.glideCatchUp * 7 + 0.5)
    let there = rs.first { $0.s > 2610 - 1e-3 }!
    // absorbSec after its plan gets there: 130 s, and the 6.4 s that plan takes to set off from rest
    // and brake.
    #expect(there.t > 130 && there.t < 136.4 + Double(VehicleMotion.absorbSec) + 0.05)
  }

  @Test func aBusAt06OfItsCapDrawnBehindItsGlidePlanSlidesThereAtItsCap() {
    // 6.7 m/s, 0.6 of its 11.1 m/s cap. 1500 m from where it stands to its stop at 130 s takes 13 m/s;
    // at its cap it gets there about 20 s late, within absorbSec, so it slides, with no fade.
    let m = VehicleMotion(Self.straight, .bus)
    m.setFix(0, -100)
    for i in 0...300 { _ = m.at(Double(i) / 20) }
    m.setFix(500, 5)
    m.setPlan([PlanStop(s: 1500, arrive: 130, depart: 130, cruise: 6.7, guess: true)])
    let rs = Self.run(m, 15, 170)
    #expect(rs.allSatisfy { $0.alpha == 1 })
    let there = rs.first { $0.s > 1500 - 1e-3 }!
    #expect(there.t > 130 && there.t < 130 + Double(VehicleMotion.absorbSec))
  }

  @Test func drawnBehindAGlidePlanItStillFadesIfTheCapGetsItThereLate() {
    // 2000 m on 5 s ago, and running on at 7 m/s to 2210 m at 40 s: 2210 m in 25 s from where it
    // stands, and even at its cap it would take 115 s: more than absorbSec late.
    let m = Self.behind(2000, 10, 2210, 40)
    var faded = false
    for i in 0...40 { faded = faded || m.at(15 + Double(i) / 20).alpha < 1 }
    #expect(faded)
  }

  // MARK: - The fleet on the spacing world

  private static func spacing() throws -> (tracks: Tracks, modeOf: @Sendable (Vehicle) -> Mode) {
    let golden = try JSONDecoder().decode(MotionGolden.self, from: Repo.data("shared/fixtures/golden/motion.json"))
    let w = try #require(golden.worlds["spacing"])
    let staticData = try #require(w.staticData)
    return (Tracks(geometry: MapGeometry(manifest: w.manifest, staticData: staticData)), modeLookup(staticData))
  }

  /// A vehicle with no trip on `line` at (x, y) metres on the spacing map, its fix at `fix` seconds.
  private static func vehicle(_ id: String, _ line: String, _ x: Double, _ y: Double, fix: Double, cars: Int, tracks: Tracks) -> Vehicle {
    let p = fromMetres(tracks.geometry.manifest.origin, x, 2000 - y)
    return Vehicle(
      id: "muni:\(id)", agency: .muni, line: line, headsign: "", label: id, direction: .outbound, bearing: nil, cars: cars, source: .gps,
      fixTime: t0 + fix, tripId: nil, lat: p.lat, lon: p.lon)
  }

  /// One vehicle with no trip whose fixes, every 90 s from -late, are at heights `ys`.
  private static func every90(_ id: String, _ line: String, _ x: Double, _ ys: [Double], cars: Int, tracks: Tracks) -> (Double) -> Vehicle {
    { dt in
      let k = min(ys.count - 1, Int((dt / 90).rounded(.down)))
      return vehicle(id, line, x, ys[k], fix: -late + 90 * Double(k), cars: cars, tracks: tracks)
    }
  }

  private static let fps = 20.0

  /// Plays the fleet: a snapshot from `feed` every 15 s, fps frames a second. Live items by id, each frame.
  private static func play(_ tracks: Tracks, _ modeOf: @escaping @Sendable (Vehicle) -> Mode, seconds: Double, feed: (Double) -> [Vehicle]) -> [(t: Double, live: [String: FleetItem])] {
    let fleet = Fleet(tracks, modeOf: modeOf)
    var frames: [(t: Double, live: [String: FleetItem])] = []
    for n in 0..<Int(seconds * fps) {
      let dt = Double(n) / fps
      if n % Int(15 * fps) == 0 {
        var snap = Snapshot.empty
        snap.generatedAt = t0 + dt
        snap.vehicles = feed(dt)
        fleet.update(snap)
      }
      let items = fleet.frame(t0 + dt).filter { !$0.ghost }
      frames.append((dt, Dictionary(items.map { ($0.vehicle.id, $0) }, uniquingKeysWith: { a, _ in a })))
    }
    return frames
  }

  private static func along(_ i: FleetItem) -> Double { i.track!.metresAt(i.s!) }
  private static func y(_ i: FleetItem) -> Double { i.placement.y / 2 }

  @Test func twoFixes90sAnd600mApartGlideOn() throws {
    let (tracks, modeOf) = try Self.spacing()
    let feed = Self.every90("1", "M", 200, [1800, 1200], cars: 2, tracks: tracks)
    let frames = Self.play(tracks, modeOf, seconds: 180) { [feed($0)] }
    let after = frames.filter { $0.t >= 90 }
    // From where it stands it sets off for where its pace runs out, 933 m on from its fix, and when,
    // 140 s after it: up to a steady speed below its cap, not a run at the cap and a crawl.
    var steady: Double?
    for k in 1..<after.count {
      let v = (Self.along(after[k].live["muni:1"]!) - Self.along(after[k - 1].live["muni:1"]!)) * Self.fps
      #expect(v > 0, "at \(after[k].t)")
      if after[k].t > 120 {
        steady = steady ?? v
        #expect(abs(v - steady!) < 1e-3, "at \(after[k].t)")
      }
    }
    #expect(steady! > 600.0 / 90 && steady! < 70 / 3.6 - 2)
    #expect(Self.along(after.last!.live["muni:1"]!) - Self.along(after[0].live["muni:1"]!) > 600)
  }

  @Test func anOlderFixThanTheOneItHasIsIgnored() throws {
    let m = VehicleMotion(Self.straight, .metro)
    m.setFix(1000, 0)
    m.setFix(1600, 90)
    m.setFix(1000, 0)
    let pace = try #require(m.pace)
    #expect(abs(pace.mps - 600.0 / 90) < 1e-9)
  }

  @Test func carriesOnGlidingWhenTheFeedSendsItsPreviousFixAgain() throws {
    let (tracks, modeOf) = try Self.spacing()
    // Fixes at y 1800 and 1200, 90 s apart; the snapshot at 150 s has the one at y 1800 again.
    let feed = Self.every90("9", "9", 150, [1800, 1200], cars: 1, tracks: tracks)
    let frames = Self.play(tracks, modeOf, seconds: 240) { dt in [dt >= 150 && dt < 165 ? feed(0) : feed(dt)] }
    let plain = Self.play(tracks, modeOf, seconds: 240) { [feed($0)] }
    for (k, f) in frames.enumerated() { #expect(abs(Self.y(f.live["muni:9"]!) - Self.y(plain[k].live["muni:9"]!)) < 1e-6, "at \(f.t)") }
  }

  @Test func standsWhereItsGPSWandersAFewMetresBetweenFixes15sApart() throws {
    let (tracks, modeOf) = try Self.spacing()
    // 9 m on, then back, then on again, every 15 s: 0.6 m/s each way on, over glideMinMps.
    let frames = Self.play(tracks, modeOf, seconds: 240) { dt in
      let k = Int((dt / 15).rounded(.down))
      return [Self.vehicle("9", "9", 150, k % 2 == 0 ? 1200 : 1191, fix: -Self.late + 15 * Double(k), cars: 1, tracks: tracks)]
    }
    #expect(frames.map { Self.y($0.live["muni:9"]!) }.min()! > 1191 - 1)
  }

  @Test func firstPaceWhileDrawn800mBehindSpeedsUpJustEnough() throws {
    let (tracks, modeOf) = try Self.spacing()
    // An M standing at y 1800, its fix from 100 s before: no pace. From 15 s a fix 630 m on, at y
    // 1170, 10 s before: 7 m/s, its plan 805 m ahead of where it is drawn. Chased at the cap, 65 s.
    let frames = Self.play(tracks, modeOf, seconds: 150) { dt in
      [dt < 15 ? Self.vehicle("1", "M", 200, 1800, fix: -100, cars: 2, tracks: tracks) : Self.vehicle("1", "M", 200, 1170, fix: -10, cars: 2, tracks: tracks)]
    }
    // Its glide aims for glideMaxMetres on from that fix: 1230 m from where it is drawn. In time, 76 s
    // after the fix, that would take 20 m/s; at no more than 14 m/s it gets there later.
    #expect(frames.allSatisfy { $0.live["muni:1"]!.alpha == 1 })
    let end = 630 + Fleet.glideMaxMetres
    let start = Self.along(frames[0].live["muni:1"]!)
    let there = frames.first { Self.along($0.live["muni:1"]!) - start > end - 0.01 }!
    #expect(there.t > 90 && there.t < -10 + Fleet.glideMaxMetres / 7 + Double(VehicleMotion.absorbSec))
    let run = frames.filter { $0.t >= 15 }
    for k in 1..<run.count {
      let v = (Self.along(run[k].live["muni:1"]!) - Self.along(run[k - 1].live["muni:1"]!)) * Self.fps
      #expect(v < VehicleMotion.glideCatchUp * 7 + 0.01, "at \(run[k].t)")
      if run[k].t < there.t - 0.5 { #expect(v > 0, "at \(run[k].t)") }
    }
    #expect(abs(Self.along(frames.last!.live["muni:1"]!) - start - end) < 0.5)
  }

  @Test func heldWhereItsGlideTookItWhenAFixLandsFarBehind() throws {
    let (tracks, modeOf) = try Self.spacing()
    // A 9 bus that runs 600 m in 90 s, then stands most of the next 90 (200 m in all), then runs on.
    // Its fix from 160 s, in at 180 s, is behind where its old pace has run it.
    let feed = Self.every90("9", "9", 150, [1800, 1200, 1000, 400], cars: 1, tracks: tracks)
    let frames = Self.play(tracks, modeOf, seconds: 285) { [feed($0)] }
    let ys = frames.map { Self.y($0.live["muni:9"]!) }
    for k in 1..<ys.count { #expect(ys[k] <= ys[k - 1] + 1e-6, "at \(frames[k].t)") }
    // Where it is held: from the frame after the fix comes in (that frame still moves it on a little).
    let at180 = ys[frames.firstIndex { $0.t >= 181 - 0.01 }!]
    #expect(1000 - 200.0 / 90 * 20 - at180 > 50)
    #expect(frames.filter { $0.t >= 180 }.allSatisfy { $0.live["muni:9"]!.alpha == 1 })
    let off = frames.first { $0.t > 181 && Self.y($0.live["muni:9"]!) < at180 - 1e-6 }!
    let held = frames.filter { $0.t >= 180.1 && $0.t < off.t - 0.1 }
    #expect(Double(held.count) / Self.fps > 30)
    #expect(held.allSatisfy { abs(Self.y($0.live["muni:9"]!) - at180) < 1e-6 })
    #expect(off.t < 270)
    #expect(abs(off.t - (160 + (1000 - at180) / (200.0 / 90))) < 5)
  }

  /// A 9 bus: fixes at y 1800 and then y 1200, 90 s apart, so it glides 600 m on to y 600. Then it
  /// stands at y 1150, reporting every 90 s, as at a layover, for 10 minutes.
  private static func glideThenStand(reducedMotion: Bool) throws {
    let (tracks, modeOf) = try Self.spacing()
    let ys = [1800.0, 1200] + Array(repeating: 1150.0, count: 8)
    let feed = Self.every90("9", "9", 150, ys, cars: 1, tracks: tracks)
    let fleet = Fleet(tracks, modeOf: modeOf, reducedMotion: reducedMotion)
    var at: [(t: Double, y: Double, alpha: Double)] = []
    for n in 0..<Int(720 * fps) {
      let dt = Double(n) / fps
      if n % Int(15 * fps) == 0 {
        var snap = Snapshot.empty
        snap.generatedAt = t0 + dt
        snap.vehicles = [feed(dt)]
        fleet.update(snap)
      }
      let item = try #require(fleet.frame(t0 + dt).first { !$0.ghost })
      at.append((dt, Self.y(item), item.alpha))
    }
    func fixAt(_ dt: Double) -> Double { ys[min(ys.count - 1, Int((dt / 90).rounded(.down)))] }
    let settled = 180 + VehicleMotion.holdAheadSec + 1.5 * VehicleMotion.fadeMetres / VehicleMotion.easeBackMps
    for a in at { #expect(fixAt(a.t) - a.y < Fleet.glideMaxMetres + 1, "at \(a.t)") }
    for a in at where a.t >= settled { #expect(abs(a.y - 1150) < 1, "at \(a.t)") }
    // Its plan will never get to where it is drawn: held there all the same, with no fade, until
    // holdAheadSec is up, and no longer.
    let held = at.filter { $0.t >= 181 && $0.t < 180 + VehicleMotion.holdAheadSec - 0.05 }
    #expect(1150 - held[0].y > VehicleMotion.fadeMetres)
    #expect(held.allSatisfy { $0.y == held[0].y && $0.alpha == 1 })
    for a in at where a.t >= 180 + VehicleMotion.holdAheadSec + 4 { #expect(abs(a.y - 1150) < 1, "at \(a.t)") }
    if reducedMotion { return }
    #expect(at.contains { $0.alpha < 1 })
    #expect(at.filter { $0.alpha < 1 }.allSatisfy { $0.t >= 180 + VehicleMotion.holdAheadSec })
    #expect(Double(at.filter { $0.alpha < 1 }.count) / fps < 1)
    for k in 1..<at.count where at[k].alpha == 1 && at[k - 1].alpha == 1 {
      #expect((at[k].y - at[k - 1].y) * fps <= VehicleMotion.easeBackMps + 1e-3, "at \(at[k].t)")
    }
  }

  @Test func glidesOnThenStandsTenMinutesDrawnBackWhereItsFixesHaveIt() throws { try Self.glideThenStand(reducedMotion: false) }

  @Test func glidesOnThenStandsTenMinutesDrawnBackWhereItsFixesHaveItWithReducedMotion() throws { try Self.glideThenStand(reducedMotion: true) }

  /// The 9 bus of glideThenStand on art that ends at y 1000: its glide takes it off the top, to about
  /// y 860 by 180 s. Its fix at 160 s, in at 180 s, has it at y 1150, about 290 m behind where it is
  /// drawn and on the art, gliding on at 50 m in 90 s. It comes back into sight there at once, not
  /// held out of sight, and is never drawn going back.
  private static func glideOffTheArtThenBack(reducedMotion: Bool) throws {
    let (tracks, modeOf) = try Self.spacing()
    let feed = Self.every90("9", "9", 150, [1800, 1200, 1150, 1150], cars: 1, tracks: tracks)
    let fleet = Fleet(tracks, modeOf: modeOf, reducedMotion: reducedMotion, drawn: [ImageRect(x0: 0, y0: 1000 * 2, x1: 1e6, y1: 1e6)])
    var frames: [(t: Double, item: FleetItem?)] = []
    for n in 0..<Int(240 * fps) {
      let dt = Double(n) / fps
      if n % Int(15 * fps) == 0 {
        var snap = Snapshot.empty
        snap.generatedAt = t0 + dt
        snap.vehicles = [feed(dt)]
        fleet.update(snap)
      }
      frames.append((dt, fleet.frame(t0 + dt).first { !$0.ghost }))
    }
    #expect(frames.filter { $0.t >= 176 && $0.t < 180 }.allSatisfy { $0.item == nil })
    let back = frames.filter { $0.t >= 180 && $0.item != nil }
    let first = try #require(back.first)
    #expect(first.t < 180 + VehicleMotion.fadeSec)
    #expect(abs(Self.y(first.item!) - (1150 - 50.0 / 90 * 20)) < 5)
    if !reducedMotion { #expect(first.item!.presence < 0.2) }
    for k in 1..<back.count { #expect(Self.y(back[k].item!) <= Self.y(back[k - 1].item!) + 1e-6, "at \(back[k].t)") }
  }

  @Test func glidesOffTheArtThenAFixOnItBringsItBackIntoSightAtOnce() throws { try Self.glideOffTheArtThenBack(reducedMotion: false) }

  @Test func glidesOffTheArtThenAFixOnItBringsItBackIntoSightAtOnceWithReducedMotion() throws { try Self.glideOffTheArtThenBack(reducedMotion: true) }

  @Test func aGlidingFollowerIsHeldTheGapBehindItsLeader() throws {
    let (tracks, modeOf) = try Self.spacing()
    let gap = tailMetres(.metro, 2) + noseMetres(.metro, 2) + Spacing.gapMarginMetres
    let follower = Self.every90("2", "L", 200, [1700, 1300], cars: 2, tracks: tracks)
    let frames = Self.play(tracks, modeOf, seconds: 240) { dt in [Self.vehicle("1", "M", 200, 1000, fix: dt - 5, cars: 2, tracks: tracks), follower(dt)] }
    let sep = frames.map { Self.y($0.live["muni:2"]!) - Self.y($0.live["muni:1"]!) }
    #expect(sep.min()! > gap - 0.01)
    #expect(abs(sep.last! - gap) < 0.1)
    #expect(frames.allSatisfy { abs(Self.y($0.live["muni:1"]!) - 1000) < 0.5 })
  }

  // MARK: - Missing from one snapshot near the cut its track goes out at

  /// The U, outbound (north) with no trip, on the turned world: at y 1700, then 600 m on at y 1100
  /// 90 s later, gliding on to 933 m on from there at 210 s. At 195 s, within reach of the cut at
  /// y -300, it is missing from a snapshot and runs on out; from 210 s the feed has it again with
  /// the fix it had before.
  @Test func backWithItsOldFixAfterRunningOutItKeepsGoing() throws {
    let golden = try JSONDecoder().decode(MotionGolden.self, from: Repo.data("shared/fixtures/golden/motion.json"))
    let w = try #require(golden.worlds["turned"])
    let staticData = try #require(w.staticData)
    let tracks = Tracks(geometry: MapGeometry(manifest: w.manifest, staticData: staticData))
    let fleet = Fleet(tracks, modeOf: modeLookup(staticData))
    let fps = 60.0
    var frames: [(t: Double, live: FleetItem?, ghost: Bool)] = []
    for n in 0..<Int(270 * fps) {
      let dt = Double(n) / fps
      if n % Int(15 * fps) == 0 {
        var snap = Snapshot.empty
        snap.generatedAt = Self.t0 + dt
        if dt < 195 || dt >= 210 {
          snap.vehicles = [dt < 70 ? Self.vehicle("1", "U", 300, 1700, fix: -20, cars: 2, tracks: tracks) : Self.vehicle("1", "U", 300, 1100, fix: 70, cars: 2, tracks: tracks)]
        }
        fleet.update(snap)
      }
      let items = fleet.frame(Self.t0 + dt)
      frames.append((dt, items.first { !$0.ghost }, items.contains { $0.ghost }))
    }
    let drawn = frames.filter { $0.live != nil }
    for k in 1..<drawn.count {
      #expect(Self.along(drawn[k].live!) >= Self.along(drawn[k - 1].live!) - 1e-6, "back at \(drawn[k].t)")
      if drawn[k].t >= 210 && drawn[k - 1].t >= 210 { #expect(Self.along(drawn[k].live!) > Self.along(drawn[k - 1].live!), "standing at \(drawn[k].t)") }
    }
    #expect(frames.filter { $0.ghost }.isEmpty)
    #expect(frames.last!.live == nil)
  }

  /// The U as above, with fixes at y 1700, 1100 and 500, 90 s apart: from the last, at 160 s, it
  /// glides on at 6.7 m/s and is still on its way, within reach of the cut, when it is missing at
  /// 195 s. Back at 210 s with the fix it had.
  @Test func runningOutWhileGlidingItNeverBrakesToAStopOnTheWay() throws {
    let golden = try JSONDecoder().decode(MotionGolden.self, from: Repo.data("shared/fixtures/golden/motion.json"))
    let w = try #require(golden.worlds["turned"])
    let staticData = try #require(w.staticData)
    let tracks = Tracks(geometry: MapGeometry(manifest: w.manifest, staticData: staticData))
    let fleet = Fleet(tracks, modeOf: modeLookup(staticData))
    var drawn: [(t: Double, m: Double)] = []
    var gone = false
    for n in 0..<Int(270 * Self.fps) {
      let dt = Double(n) / Self.fps
      if n % Int(15 * Self.fps) == 0 {
        var snap = Snapshot.empty
        snap.generatedAt = Self.t0 + dt
        let k = min(2, Int((dt / 90).rounded(.down)))
        if dt < 195 || dt >= 210 { snap.vehicles = [Self.vehicle("1", "U", 300, [1700, 1100, 500][k], fix: -20 + 90 * Double(k), cars: 2, tracks: tracks)] }
        fleet.update(snap)
      }
      let live = fleet.frame(Self.t0 + dt).first { !$0.ghost }
      if let live, dt >= 190 { drawn.append((dt, Self.along(live))) }
      gone = live == nil
    }
    #expect(gone)
    #expect(Double(drawn.count) > 5 * Self.fps)
    let v = (1..<drawn.count).map { (drawn[$0].m - drawn[$0 - 1].m) * Self.fps }
    #expect(v.min()! > 5)
    #expect(v.max()! < Fleet.runOutShare * 70 / 3.6 + 0.1)
  }

  /// A T train outbound (north) on the turned world at y 1500, then 500 m on at y 1000 90 s later,
  /// its trip still predicting South, at y 1750: behind it. Gliding, it is drawn well on by 160 s.
  @Test func aTripWhoseOnlyStopOnItsTrackIsBehindItGlidesOn() throws {
    let golden = try JSONDecoder().decode(MotionGolden.self, from: Repo.data("shared/fixtures/golden/motion.json"))
    let w = try #require(golden.worlds["turned"])
    let staticData = try #require(w.staticData)
    let tracks = Tracks(geometry: MapGeometry(manifest: w.manifest, staticData: staticData))
    let fleet = Fleet(tracks, modeOf: modeLookup(staticData))
    let trip = TripPrediction(
      tripId: "trip", agency: .muni, line: "T", headsign: "", direction: .outbound, vehicleId: "muni:1", vehicleOnTrip: true,
      stops: [TripStop(stopId: "muni:south", placeId: "south", arrive: Self.t0 - 60, depart: Self.t0 - 50)])
    var ys: [(t: Double, y: Double)] = []
    for n in 0..<Int(200 * Self.fps) {
      let dt = Double(n) / Self.fps
      if n % Int(15 * Self.fps) == 0 {
        var snap = Snapshot.empty
        snap.generatedAt = Self.t0 + dt
        var v = dt < 90 ? Self.vehicle("1", "T", 200, 1500, fix: -20, cars: 2, tracks: tracks) : Self.vehicle("1", "T", 200, 1000, fix: 70, cars: 2, tracks: tracks)
        v.tripId = "trip"
        snap.vehicles = [v]
        snap.trips = [trip]
        fleet.update(snap)
      }
      let live = try #require(fleet.frame(Self.t0 + dt).first { !$0.ghost })
      ys.append((dt, Self.y(live)))
    }
    #expect(ys.first { $0.t >= 160 }!.y < 1000 - 100)
    let still = (1..<ys.count).filter { ys[$0].t >= 100 && ys[$0].t < 190 && abs(ys[$0].y - ys[$0 - 1].y) < 1e-6 }.count
    #expect(Double(still) / Self.fps < 3)
  }

  // MARK: - A T train with no trip on the real tracks

  private static func corridor() throws -> (tracks: Tracks, modeOf: @Sendable (Vehicle) -> Mode) {
    let golden = try JSONDecoder().decode(MotionGolden.self, from: Repo.data("shared/fixtures/golden/motion.json"))
    let w = try #require(golden.worlds["corridor"])
    let staticData = try JSONDecoder().decode(StaticData.self, from: Repo.data(try #require(w.staticFile)))
    return (Tracks(geometry: MapGeometry(manifest: w.manifest, staticData: staticData)), modeLookup(staticData))
  }

  /// A T train with no trip at `m` ground metres along `lt`, its fix from `fix` seconds.
  private static func train(_ tracks: Tracks, _ lt: LineTrack, _ m: Double, fix: Double) -> Vehicle {
    let g = tracks.groundAt(lt, lt.track.sAt(m))
    return Vehicle(
      id: "muni:1", agency: .muni, line: "T", headsign: "", label: "1", direction: lt.direction, bearing: nil, cars: 2, source: .gps,
      fixTime: t0 + fix, tripId: nil, lat: (g.lat * 1e6).rounded() / 1e6, lon: (g.lon * 1e6).rounded() / 1e6)
  }

  /// Plays the fleet on the real tracks, a snapshot every 15 s, and gives where muni:1 is drawn along `lt`.
  private static func playReal(_ tracks: Tracks, _ modeOf: @escaping @Sendable (Vehicle) -> Mode, _ lt: LineTrack, seconds: Double, feed: (Double) -> [Vehicle]) throws -> [(t: Double, m: Double, alpha: Double)] {
    let fleet = Fleet(tracks, modeOf: modeOf, drawn: [ImageRect(x0: -1e7, y0: -1e7, x1: 1e7, y1: 1e7)])
    var out: [(t: Double, m: Double, alpha: Double)] = []
    for n in 0..<Int(seconds * fps) {
      let dt = Double(n) / fps
      if n % Int(15 * fps) == 0 {
        var snap = Snapshot.empty
        snap.generatedAt = t0 + dt
        snap.vehicles = feed(dt)
        fleet.update(snap)
      }
      let item = try #require(fleet.frame(t0 + dt).first { $0.vehicle.id == "muni:1" && !$0.ghost })
      #expect(item.lineTrack === lt, "at \(dt)")
      out.append((dt, lt.track.metresAt(item.s!), item.alpha))
    }
    return out
  }

  @Test func knowsTheStationsOnItsTrackOnePlaceForTheTwoPlatformsOfEach() throws {
    let (tracks, _) = try Self.corridor()
    let tOut = try #require(tracks.all.first { $0.line == "T" && $0.direction == .outbound })
    let stops = tracks.lineStops(tOut)
    // Union Square / Market Street and Yerba Buena / Moscone. (The golden file's corridor map measures
    // the track a few metres shorter than the page's shipped one.)
    #expect(stops.contains { abs($0 - 875) < 10 })
    #expect(stops.contains { abs($0 - 1579) < 10 })
    for k in stops.indices.dropFirst() { #expect(stops[k] - stops[k - 1] >= Tracks.stopGroupMetres) }
  }

  @Test func neverGlidesPastTheNextStopOnItsTrack() throws {
    let (tracks, modeOf) = try Self.corridor()
    let tOut = try #require(tracks.all.first { $0.line == "T" && $0.direction == .outbound })
    // Fixes at 1000 and 1300 m, 90 s apart: 3.3 m/s, a glide 470 m on to 1770 m, past Yerba Buena at 1579 m.
    let ms = try Self.playReal(tracks, modeOf, tOut, seconds: 250) { dt in
      [dt < 90 ? Self.train(tracks, tOut, 1000, fix: -Self.late) : Self.train(tracks, tOut, 1300, fix: -Self.late + 90)]
    }
    let yb = try #require(tracks.lineStops(tOut).first { $0 > 1300 + 15 })
    #expect(abs(yb - 1579) < 10)
    #expect(ms.map(\.m).max()! < yb + 0.5)
    #expect(abs(ms.last!.m - yb) < 0.5)
  }

  @Test func drawnNoMoreThan200mAheadThroughADwellItsFixesSayNothingOf() throws {
    let (tracks, modeOf) = try Self.corridor()
    let tIn = try #require(tracks.all.first { $0.line == "T" && $0.direction == .inbound })
    // 7 m/s from 300 m on T inbound, 70 s at a stop from 100 s, then on; a fix every 90 s, in 20 s late.
    func trueAt(_ t: Double) -> Double { t < 100 ? 7 * t : t < 170 ? 700 : 700 + 7 * (t - 170) }
    let ms = try Self.playReal(tracks, modeOf, tIn, seconds: 330) { dt in
      let ft = max(0, ((dt - 20) / 90).rounded(.down) * 90)
      return [Self.train(tracks, tIn, 300 + trueAt(ft), fix: ft)]
    }
    let fix0 = ms[0].m
    let lead = ms.filter { $0.t >= 20 }.map { $0.m - (fix0 + trueAt($0.t)) }
    #expect(lead.max()! < 200)
    // Never drawn going back, nor faded: held where it is drawn from its fix from 180 s (in at
    // 210 s), whose pace will never get it there, until its fix from 270 s (in at 300 s) shows it
    // moving on, and then on with that.
    for k in 1..<ms.count { #expect(ms[k].m >= ms[k - 1].m - 1e-6, "at \(ms[k].t)") }
    #expect(ms.allSatisfy { $0.alpha == 1 })
    func inAt(_ ft: Double) -> Double { ((ft + 20) / 15).rounded(.up) * 15 }
    let held = ms.filter { $0.t >= inAt(180) + 1 && $0.t < inAt(270) }
    #expect(Double(held.count) / Self.fps > 80)
    #expect(held.allSatisfy { $0.m == held[0].m })
    #expect(ms.first { $0.t >= inAt(270) + 10 }!.m > held[0].m + 10)
  }

  // MARK: - The T trains with no trip in the live Metro recording

  @Test func liveTTrainsNeitherStandNorRunAtTheirCapWhileTheirFixesSayTheyMove() throws {
    let golden = try JSONDecoder().decode(MotionGolden.self, from: Repo.data("shared/fixtures/golden/motion.json"))
    let w = try #require(golden.worlds["corridor"])
    let staticData = try JSONDecoder().decode(StaticData.self, from: Repo.data(try #require(w.staticFile)))
    let tracks = Tracks(geometry: MapGeometry(manifest: w.manifest, staticData: staticData))
    let snaps = try JSONDecoder().decode([Snapshot].self, from: Repo.data("web/src/test/metro-live.json"))
    // All of the map counted as drawn, so that trains off the art are in the frames too.
    let fleet = Fleet(tracks, modeOf: modeLookup(staticData), drawn: [ImageRect(x0: -1e7, y0: -1e7, x1: 1e7, y1: 1e7)])
    let start = snaps[0].generatedAt
    let ids = ["muni:2078", "muni:2133"]
    var last: [String: (m: Double, track: Int)] = [:]
    var still: [String: Double] = [:]
    var longest: [String: Double] = [:]
    var capped: [String: Double] = [:]
    var longestCapped: [String: Double] = [:]
    var k = 0
    for n in 0..<Int(182 * Self.fps) {
      let t = start + Double(n) / Self.fps
      while k < snaps.count && snaps[k].generatedAt <= t {
        fleet.update(snaps[k])
        k += 1
      }
      let items = fleet.frame(t)
      for id in ids {
        let item = try #require(items.first { $0.vehicle.id == id && !$0.ghost })
        let m = Self.along(item)
        let p = last[id]
        let index = item.lineTrack!.index
        last[id] = (m, index)
        // From its second fix, in at 46 s, on.
        guard t - start >= 46, let p, p.track == index else { continue }
        still[id] = (m - p.m) * Self.fps < 0.1 ? (still[id] ?? 0) + 1 / Self.fps : 0
        longest[id] = max(longest[id] ?? 0, still[id]!)
        // Nor run at its speed cap to catch up with a fix.
        capped[id] = (m - p.m) * Self.fps > 70 / 3.6 - 0.5 ? (capped[id] ?? 0) + 1 / Self.fps : 0
        longestCapped[id] = max(longestCapped[id] ?? 0, capped[id]!)
      }
    }
    for id in ids { #expect((longest[id] ?? 0) < 3, "\(id) stood \(longest[id] ?? 0) s") }
    for id in ids { #expect((longestCapped[id] ?? 0) < 3, "\(id) at its cap \(longestCapped[id] ?? 0) s") }
  }
}
