import CoreGraphics
import Foundation
import Testing

@testable import TinyTransit

/// The outline round a train (Logic/TrainOutline.swift): it follows the cars round a curve, where
/// one straight box along the lead's direction cut across them (the estimated train at Van Ness).
struct TrainOutlineTests {
  private let pxPerMetre = 4.0

  /// A quarter circle of `radius` px, the way a track bends into a portal.
  private func arc(radius: Double) -> Track {
    Track((0...90).map { i in
      let a = Double(i) * Double.pi / 180
      return Pt(x: 1000 + radius * sin(a), y: 1000 - radius * cos(a))
    })
  }

  private func layout(_ track: Track, s: Double, mode: Mode = .metro, cars: Int = 2) -> TrainLayout {
    let p = track.pointAt(s)
    let placement = Placement(x: p.x, y: p.y, screenAngle: track.angleAt(s), view: .tail, level: .street, lane: 0)
    return trainLayout(placement, mode: mode, cars: cars, pxPerMetre: pxPerMetre, track: track, s: s)
  }

  /// Each car's four corners in the outline's frame: the lead car's centre at the origin, its travel
  /// up. `inset` px inside the car, since where two cars meet a car's end may lie on the outline.
  private func carCorners(_ t: TrainLayout, inset: Double = 0.05) -> [Pt] {
    let lead = t.cars[0]
    let f = t.forward
    return t.cars.flatMap { car -> [Pt] in
      let v = Pt(x: car.centre.x - lead.centre.x, y: car.centre.y - lead.centre.y)
      let c = Pt(x: v.x * -f.y + v.y * f.x, y: -(v.x * f.x + v.y * f.y))
      let a = (car.turn - lead.turn) * Double.pi / 180
      let d = Pt(x: sin(a), y: -cos(a))
      let l = (t.look.side ? car.width : car.height) / 2 - inset
      let w = (t.look.side ? car.height : car.width) / 2 - inset
      return [(1.0, 1.0), (1, -1), (-1, 1), (-1, -1)].map { (u, v) in
        Pt(x: c.x + d.x * l * u + d.y * w * v, y: c.y + d.y * l * u - d.x * w * v)
      }
    }
  }

  private func polygon(_ ring: OutlineRing) -> CGPath { outlinePath(ring, radius: 0) }

  /// The straight box the scene used to draw: t.length by t.width along t.forward, round t.middle,
  /// in the same frame as carCorners.
  private func oldBox(_ t: TrainLayout, pad: Double) -> CGPath {
    let lead = t.cars[0].centre
    let f = t.forward
    let v = Pt(x: t.middle.x - lead.x, y: t.middle.y - lead.y)
    let m = Pt(x: v.x * -f.y + v.y * f.x, y: -(v.x * f.x + v.y * f.y))
    let (w, h) = (t.width + pad, t.length + pad)
    return CGPath(rect: CGRect(x: m.x - w / 2, y: m.y - h / 2, width: w, height: h), transform: nil)
  }

  private func inside(_ path: CGPath, _ p: Pt) -> Bool { path.contains(CGPoint(x: p.x, y: p.y)) }

  @Test func onAStraightItIsTheBoxRoundTheTrain() {
    let straight = Track([Pt(x: 100, y: 2000), Pt(x: 100, y: 0)])
    let t = layout(straight, s: 1500, cars: 3)
    let pad = 6.0
    let c = outlineCorners(t, pad: pad).corners
    #expect(c.count == 4)  // the joins on a straight are dropped: they don't step out
    let xs = c.map(\.x)
    let ys = c.map(\.y)
    #expect(abs((xs.max()! - xs.min()!) - (t.width + pad)) < 1e-6)
    #expect(abs((ys.max()! - ys.min()!) - (t.length + pad)) < 1e-6)
    // The nose is ahead of the lead car's centre by its front and half the pad.
    #expect(abs(ys.min()! + t.front + pad / 2) < 1e-6)
  }

  @Test func onACurveEveryCarIsInsideAndTheOldBoxCutAcrossThem() {
    let track = arc(radius: 150)  // a tight curve: 37 m at 4 px a metre
    let t = layout(track, s: track.length * 0.8, cars: 2)
    #expect(abs(t.cars[1].turn - t.cars[0].turn) > 10, "the cars should bend round the curve")
    let outline = polygon(outlineCorners(t, pad: 0.5))
    let corners = carCorners(t)
    for p in corners { #expect(inside(outline, p), "car corner \(p) outside the outline") }
    #expect(corners.contains { !inside(oldBox(t, pad: 0.5), $0) }, "the straight box held every car")
  }

  /// Round a street corner the cars stand at right angles: the outline is the hull round them all.
  @Test func roundAStreetCornerItIsTheHullRoundEveryCar() {
    let corner = Track([Pt(x: 1000, y: 2000), Pt(x: 1000, y: 1000), Pt(x: 2000, y: 1000)])
    let t = layout(corner, s: 1000 + 40, cars: 2)
    #expect(abs(t.cars[1].turn - t.cars[0].turn) > outlineCornerTurn)
    let ring = outlineCorners(t, pad: 0.5)
    #expect(ring.ends.count == ring.corners.count)
    for p in carCorners(t) { #expect(inside(polygon(ring), p)) }
  }

  /// It hugs the cars: no corner of the outline is further from the nearest car than the pad
  /// (more only at a mitre on the outside of a bend).
  @Test func itHugsTheCars() {
    let track = arc(radius: 150)
    let t = layout(track, s: track.length * 0.8, cars: 2)
    let pad = 6.0
    let c = outlineCorners(t, pad: pad).corners
    let carPts = carCorners(t)
    for p in c {
      let near = carPts.map { hypot($0.x - p.x, $0.y - p.y) }.min()!
      #expect(near < pad * 1.5 + 4, "outline corner \(p) is \(near) px from the cars")
    }
  }

  /// Whether two segments cross at a point inside both.
  private func crosses(_ a: Pt, _ b: Pt, _ c: Pt, _ d: Pt) -> Bool {
    func side(_ o: Pt, _ p: Pt, _ q: Pt) -> Double { (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x) }
    let (d1, d2, d3, d4) = (side(c, d, a), side(c, d, b), side(a, b, c), side(a, b, d))
    return d1 * d2 < -1e-9 && d3 * d4 < -1e-9
  }

  /// The first two edges of a ring that cross, if any: a stroke round it would draw a bow tie.
  private func selfCrossing(_ ring: [Pt]) -> (Int, Int)? {
    let n = ring.count
    for i in 0..<n {
      for j in (i + 2)..<max(i + 2, n) where !(i == 0 && j == n - 1) {
        if crosses(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n]) { return (i, j) }
      }
    }
    return nil
  }

  /// The first car edge that a ring edge runs through, if any, each car's box given as its four
  /// corners in carCorners' order (front-left, front-right, back-left, back-right): a car can have
  /// all its corners inside while the outline cuts across it.
  private func cutThrough(_ ring: [Pt], _ corners: [Pt]) -> (car: Int, edge: Int)? {
    for c in 0..<(corners.count / 4) {
      let q = Array(corners[(c * 4)..<(c * 4 + 4)])
      let box = [q[0], q[1], q[3], q[2]]
      for e in 0..<4 {
        for k in ring.indices where crosses(box[e], box[(e + 1) % 4], ring[k], ring[(k + 1) % ring.count]) { return (c, e) }
      }
    }
    return nil
  }

  /// A car's four corners, `inset` inside it, in carCorners' order.
  private func boxCorners(_ car: OutlineBox, width: Double, inset: Double = 0.05) -> [Pt] {
    let a = car.angle * Double.pi / 180
    let (d, l, w) = (Pt(x: sin(a), y: -cos(a)), car.length / 2 - inset, width / 2 - inset)
    return [(1.0, 1.0), (1, -1), (-1, 1), (-1, -1)].map { u, v in
      Pt(x: car.centre.x + d.x * l * u + d.y * w * v, y: car.centre.y + d.y * l * u - d.x * w * v)
    }
  }

  /// Along every Muni Metro and BART track on the map, as the fleet lays the cars out, at the pads
  /// the scene draws (3, 6 and 8 points) and three zooms: every car lies inside its train's outline,
  /// corners and edges, and the outline never crosses itself. Every 40 px (13 px on the J, N and T,
  /// where a car's corner can land inside the next car), and every 3 px where the N and the J have
  /// kinks that once put two cars side by side and the outline across them.
  @Test func everyCarIsInsideAndTheOutlineIsSimpleAlongTheRealTracks() throws {
    let m = try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json")
    let tracks = Tracks(geometry: MapGeometry(manifest: m, staticData: try Repo.recordedStatic))
    let pads = [3.0, 6, 8].flatMap { pt in [0.4, 1, 2.5].map { pt / $0 } }
    let kinks: [ClosedRange<Double>] = [2200...2400, 4900...5100, 8600...8850, 20150...20400, 28550...28700, 35250...35450]
    var checked = 0
    for lt in tracks.all where lt.agency == .bart || ["J", "K", "L", "M", "N", "T"].contains(lt.line) {
      let mode: Mode = lt.agency == .bart ? .bart : .metro
      let cars = lt.agency == .bart ? 8 : 2
      var places = Array(stride(from: lt.track.length, to: 0, by: ["J", "N", "T"].contains(lt.line) ? -13 : -40))
      if ["J", "N"].contains(lt.line) { places += kinks.flatMap { Array(stride(from: $0.lowerBound, through: $0.upperBound, by: 3)) } }
      for s in places where s > 0 && s < lt.track.length {
        let p = lt.track.pointAt(s)
        let placement = Placement(x: p.x, y: p.y, screenAngle: lt.track.angleAt(s), view: .tail, level: .metro, lane: 0)
        let t = trainLayout(placement, mode: mode, cars: cars, pxPerMetre: m.pxPerMetre, track: lt.track, s: s)
        for pad in pads {
          let ring = outlineCorners(t, pad: pad)
          if let (i, j) = selfCrossing(ring.corners) {
            Issue.record("\(lt.line) \(lt.direction) at s \(s), pad \(pad): edges \(i) and \(j) cross in \(ring.corners)")
            return
          }
          let outline = polygon(ring)
          for q in carCorners(t) where !inside(outline, q) {
            Issue.record("\(lt.line) \(lt.direction) at s \(s), pad \(pad): car corner \(q) outside \(ring.corners)")
            return
          }
          if let cut = cutThrough(ring.corners, carCorners(t)) {
            Issue.record("\(lt.line) \(lt.direction) at s \(s), pad \(pad): an edge through car \(cut.car) in \(ring.corners)")
            return
          }
          checked += 1
        }
      }
    }
    #expect(checked > 5000)
  }

  /// The peer review's case: a kink in the N's track, at 2.5 points per image px, where the chord
  /// between two cars disagrees with both their headings. The joins the sides would take land on
  /// the far side of the train; the outline must neither cross itself nor leave a car out.
  @Test func aKinkThatPutsTwoCarsSideBySideGivesASimpleOutline() throws {
    let m = try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json")
    let k = m.pxPerMetre / spriteUnitsPerMetre * 2.5
    let size = SpriteName.lrv.size
    let cars = [
      OutlineBox(centre: Pt(x: 3406.83, y: 4137.36), angle: 342.41, length: size.height * k),
      OutlineBox(centre: Pt(x: 3392.28, y: 4385.96), angle: 352.67, length: size.height * k),
    ]
    for pad in [3.0, 6, 8] {
      let ring = outlineRing(cars, width: size.width * k, pad: pad)
      #expect(selfCrossing(ring.corners) == nil, "pad \(pad): \(ring.corners)")
      let outline = polygon(ring)
      for car in cars {
        let a = car.angle * Double.pi / 180
        let (d, l, w) = (Pt(x: sin(a), y: -cos(a)), car.length / 2 - 0.05, size.width * k / 2 - 0.05)
        for (u, v) in [(1.0, 1.0), (1, -1), (-1, 1), (-1, -1)] {
          let q = Pt(x: car.centre.x + d.x * l * u + d.y * w * v, y: car.centre.y + d.y * l * u - d.x * w * v)
          #expect(inside(outline, q), "pad \(pad): car corner \(q) outside")
        }
      }
      #expect(cutThrough(ring.corners, cars.flatMap { boxCorners($0, width: size.width * k) }) == nil, "pad \(pad)")
    }
  }

  /// The round-2 review's case: the J outbound at s 28836 on the page, zoom 1, cars turned 11
  /// degrees apart. The car ahead's rear corner lands inside the car behind, and an edge from it cut
  /// across that car with all eight corners still inside.
  @Test func theOutlineDoesntRunThroughTheNextCarAtAJoinOnTheJ() {
    let width = 18.3387
    let cars = [
      OutlineBox(centre: Pt(x: 1231.5441423025945, y: 1525.8131019152588), angle: 303.1941562101356, length: 116.75639),
      OutlineBox(centre: Pt(x: 1318.761677133224, y: 1582.8739534539582), angle: 314.67041471125094, length: 116.75639),
    ]
    let corners = cars.flatMap { boxCorners($0, width: width) }
    for pad in [3.0, 6, 8] {
      let ring = outlineRing(cars, width: width, pad: pad)
      #expect(selfCrossing(ring.corners) == nil, "pad \(pad)")
      for q in corners { #expect(inside(polygon(ring), q), "pad \(pad): car corner \(q) outside") }
      #expect(cutThrough(ring.corners, corners) == nil, "pad \(pad): \(ring.corners)")
    }
  }

  @Test func theEndsAreRoundedAndTheHaloIsACapsule() {
    let straight = Track([Pt(x: 100, y: 2000), Pt(x: 100, y: 0)])
    let t = layout(straight, s: 1500, mode: .bus, cars: 1)
    let pad = 8.0
    let ring = outlineCorners(t, pad: pad)
    let c = ring.corners
    let half = (t.width + pad) / 2
    let capsule = outlinePath(ring, radius: half)
    let box = capsule.boundingBoxOfPath
    #expect(abs(box.width - (t.width + pad)) < 1e-6 && abs(box.height - (t.length + pad)) < 1e-6)
    // A square corner is cut off; the middle of the nose is still on it.
    #expect(!capsule.contains(CGPoint(x: c[0].x + 0.5, y: c[0].y + 0.5)))
    #expect(capsule.contains(CGPoint(x: 0, y: c[0].y + 0.5)))
    // Flipped for SpriteKit: the nose is up.
    #expect(outlinePath(ring, radius: 4, ySign: -1).boundingBoxOfPath.maxY > 0)
  }

  /// The scene draws an outline again only when this changes: never for one car or a straight
  /// train, and as a train bends.
  @Test func theKeyChangesOnlyAsTheTrainBends() {
    let straight = Track([Pt(x: 100, y: 2000), Pt(x: 100, y: 0)])
    #expect(outlineKey(layout(straight, s: 1500, cars: 3), scale: 1) == outlineKey(layout(straight, s: 900, cars: 3), scale: 1))
    #expect(outlineKey(layout(straight, s: 1500, mode: .bus, cars: 1), scale: 1).isEmpty)
    let track = arc(radius: 150)
    #expect(outlineKey(layout(track, s: track.length * 0.5), scale: 1) != outlineKey(layout(track, s: track.length * 0.05), scale: 1))
  }
}
