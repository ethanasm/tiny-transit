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
    #expect(c.count == 8)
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

  /// Along every Muni Metro and BART track on the map, as the fleet lays the cars out, every car
  /// lies inside its train's outline.
  @Test func everyCarIsInsideAlongTheRealTracks() throws {
    let m = try Repo.decode(MapManifest.self, "web/public/map/manifest.json")
    let tracks = Tracks(geometry: MapGeometry(manifest: m, staticData: try Repo.recordedStatic))
    var checked = 0
    for lt in tracks.all where lt.agency == .bart || ["J", "K", "L", "M", "N", "T"].contains(lt.line) {
      let mode: Mode = lt.agency == .bart ? .bart : .metro
      let cars = lt.agency == .bart ? 8 : 2
      var s = lt.track.length
      while s > 0 {
        let p = lt.track.pointAt(s)
        let placement = Placement(x: p.x, y: p.y, screenAngle: lt.track.angleAt(s), view: .tail, level: .metro, lane: 0)
        let t = trainLayout(placement, mode: mode, cars: cars, pxPerMetre: m.pxPerMetre, track: lt.track, s: s)
        let outline = polygon(outlineCorners(t, pad: 0.5))
        for q in carCorners(t) where !inside(outline, q) {
          Issue.record("\(lt.line) at s \(s): car corner \(q) outside \(outlineCorners(t, pad: 0.5).corners)")
          return
        }
        checked += 1
        s -= 40
      }
    }
    #expect(checked > 500)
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
