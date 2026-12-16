import CoreGraphics
import Foundation
import SpriteKit
import Testing

@testable import TinyTransit

/// Vehicles behind buildings: OcclusionMask and Behind (Logic/Occlusion.swift), a port of
/// web/src/vehicles/occlusion.ts, pinned to the same cases as occlusion.test.ts.
struct OcclusionTests {
  /// A 4x4-px mask (scale 10, so 40x40 map px): one 20 m building in mask px (1, 1), the rest open.
  private func tinyMask() -> OcclusionMask {
    var h = [UInt8](repeating: 0, count: 16)
    h[1 * 4 + 1] = 20
    return OcclusionMask(heights: h, width: 4, height: 4, scale: 10, kPxPerMetre: 2)!
  }

  @Test func hidesAPointWhenTheBuildingInFrontOfItIsTaller() {
    // z = 1.5 m shifts the lookup up 3 map px: (15, 18) reads mask (1, 1).
    #expect(tinyMask().hidden(x: 15, y: 18))
    #expect(!tinyMask().hidden(x: 15, y: 25))  // mask (1, 2): open ground
    #expect(!tinyMask().hidden(x: 25, y: 18))  // mask (2, 1)
  }

  @Test func looksHigherForAHigherPointAndNothingHidesAPointAboveTheRoof() {
    #expect(tinyMask().hidden(x: 15, y: 25, z: 3))  // up 6 px: mask (1, 1)
    #expect(!tinyMask().hidden(x: 15, y: 15 + 20 * 2, z: 20))  // level with the roof
  }

  @Test func hidesNothingOutsideTheMask() {
    for (x, y) in [(-1.0, 15.0), (15, -50), (45, 15), (15, 45)] { #expect(!tinyMask().hidden(x: x, y: y)) }
  }

  @Test func readsPaddedRowsAndRefusesTooFewPixels() throws {
    var padded = [UInt8](repeating: 99, count: 6 * 4)
    for j in 0..<4 { for i in 0..<4 { padded[j * 6 + i] = 0 } }
    padded[1 * 6 + 1] = 20
    let m = try #require(OcclusionMask(heights: padded, width: 4, height: 4, rowBytes: 6, scale: 10, kPxPerMetre: 2))
    #expect(m.hidden(x: 15, y: 18) && !m.hidden(x: 25, y: 18) && !m.hidden(x: 35, y: 35))
    #expect(OcclusionMask(heights: [UInt8](repeating: 0, count: 15), width: 4, height: 4, scale: 10, kPxPerMetre: 2) == nil)
  }

  @Test func readsTheHeightScaleFromOcclusionJson() throws {
    let meta = try #require(parseOcclusionMeta(try Repo.data("web/public/lidar/occlusion.json")))
    #expect(meta.path == "lidar/occlusion.png" && meta.scale == 4 && meta.kPxPerMetre > 0)
    #expect(parseOcclusionMeta(Data(#"{"path":"lidar/occlusion.png","scale":4}"#.utf8)) == nil)
  }

  // MARK: The art's own mask

  private func shippedMask() throws -> (mask: OcclusionMask, manifest: MapManifest) {
    let m = try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json")
    let map = Repo.root.appending(path: "web/public")
    let parts = try #require(
      TunnelFadeParts.load(
        json: map.appending(path: "lidar/occlusion.json"), file: { map.appending(path: $0) }, mapWidth: Double(m.width), mapHeight: Double(m.height)))
    return (try #require(parts.mask), m)
  }

  /// The share of a line's street track, every 5 m, that is behind a building.
  private func share(_ lines: [String], _ mask: OcclusionMask, _ m: MapManifest) throws -> (n: Int, share: Double) {
    let tracks = Tracks(geometry: MapGeometry(manifest: m, staticData: try Repo.recordedStatic))
    // Only where the art is drawn: off it the app shows fog, and the data's box takes in stretches
    // of Powell St north of the art (the waterfront ends widened it) that the art never drew.
    let drawn =
      (try? Repo.data("web/public/lidar/extent.json")).flatMap { parseExtent($0, width: Double(m.width), height: Double(m.height)) }
      ?? [ImageRect(x0: 0, y0: 0, x1: Double(m.width), y1: Double(m.height))]
    var n = 0
    var hidden = 0
    for lt in tracks.all where lt.agency == .muni && lines.contains(lt.line) {
      for st in lt.stretches where st.level == .street {
        var at = st.from
        while at <= st.to {
          let p = lt.track.pointAt(lt.track.sAt(at))
          at += 5
          if !drawn.contains(where: { p.x >= $0.x0 && p.x <= $0.x1 && p.y >= $0.y0 && p.y <= $0.y1 }) { continue }
          n += 1
          if mask.hidden(x: p.x, y: p.y) { hidden += 1 }
        }
      }
    }
    return (n, Double(hidden) / Double(max(n, 1)))
  }

  /// A shifted or flipped mask, or the wrong height scale, would hide Market Street's streetcars and
  /// leave the cable cars in the open (the page measures 0.3% of the F, 58-83% of the cable cars).
  @Test func theShippedMaskLeavesTheFInTheOpenAndHidesTheCableCars() throws {
    let (mask, m) = try shippedMask()
    #expect(abs(Double(mask.width) * mask.scale - Double(m.width)) <= mask.scale)
    let f = try share(["F"], mask, m)
    #expect(f.n > 1000)
    #expect(f.share < 0.01, "\(f.share) of the F hidden")
    for line in ["PM", "PH", "CA"] {
      let c = try share([line], mask, m)
      #expect(c.n > 40)
      #expect(c.share > 0.5, "\(line): \(c.share) hidden")
    }
  }

  @Test func the30PassesBehindTheGarageBetweenJessieAndStevenson() throws {
    let (mask, m) = try shippedMask()
    // Outbound lane on 3rd Street, in the same order as the web regression.
    let fixes = [
      LatLon(lat: 37.786682, lon: -122.402536),
      LatLon(lat: 37.786903, lon: -122.402812),
      LatLon(lat: 37.787049, lon: -122.402995),
    ]
    let hidden = fixes.map { fix in
      let p = project(m, fix)
      return mask.hidden(x: p.x, y: p.y)
    }
    #expect(hidden == [false, true, false])
  }

  // MARK: Behind

  private func item(_ id: String, _ x: Double, _ y: Double, street: Bool = true, track: Int? = 0, ghost: Bool = false, key: String? = nil) -> BehindItem {
    BehindItem(key: key ?? id, id: id, ghost: ghost, street: street, point: Pt(x: x, y: y), track: track)
  }

  // In tinyMask, (15, 18) is behind the building and (35, 35) is in the open.
  @Test func easesAVehicleBehindABuildingOverBehindSecAndBackOut() {
    var b = Behind()
    let m = tinyMask()
    func at(_ t: Double, _ x: Double = 15, _ y: Double = 18) -> Double { b.step([item("muni:1", x, y)], mask: m, now: t)[0] }
    #expect(at(0, 35, 35) == 0)
    #expect(abs(at(behindSec / 2) - 0.5) < 1e-9)
    #expect(abs(at(behindSec) - 1) < 1e-9)
    #expect(at(behindSec * 2) == 1)
    #expect(abs(at(behindSec * 2.25, 35, 35) - 0.75) < 1e-9)
  }

  @Test func putsAVehicleFirstSeenBehindABuildingStraightThere() {
    var b = Behind()
    #expect(b.step([item("muni:1", 15, 18)], mask: tinyMask(), now: 0) == [1])
  }

  @Test func drawsAnUndergroundTrainXRayedWhereverItIsMaskOrNoMask() {
    for (x, y) in [(15.0, 18.0), (35, 35)] {
      var b = Behind()
      #expect(b.step([item("bart:1", x, y, street: false)], mask: tinyMask(), now: 0) == [1])
    }
    var b = Behind()
    #expect(b.step([item("bart:1", 35, 35, street: false)], mask: nil, now: 0) == [1])
  }

  @Test func hidesNoStreetVehicleBeforeTheMaskHasLoaded() {
    var b = Behind()
    #expect(b.step([item("muni:1", 15, 18)], mask: nil, now: 0) == [0])
  }

  @Test func jumpsWithReducedMotion() {
    var b = Behind(reducedMotion: true)
    _ = b.step([item("muni:1", 35, 35)], mask: tinyMask(), now: 0)
    #expect(b.step([item("muni:1", 15, 18)], mask: tinyMask(), now: 0.01) == [1])
  }

  /// A vehicle onto another track starts afresh where it is; the copy left fading on the old track
  /// (the scene's first ghost key, ghostKey(id, 0)) keeps the easing it had.
  @Test func aTrackSwitchLeavesTheEasingWithTheCopyLeftBehind() {
    var b = Behind()
    let m = tinyMask()
    _ = b.step([item("muni:1", 35, 35, track: 1)], mask: m, now: 0)
    let out = b.step(
      [item("muni:1", 15, 18, track: 2), item("muni:1", 15, 18, track: 1, ghost: true, key: ghostKey("muni:1", 0))], mask: m, now: behindSec / 2)
    #expect(out[0] == 1)  // new on its track: straight to where it is
    #expect(abs(out[1] - 0.5) < 1e-9)  // the ghost carries on from the open
  }

  @Test func outOfSightTheCarsKeep45PercentButNoLessThanTheFloor() {
    #expect(carStrength(fresh: 1, behind: 0) == 1)
    #expect(abs(carStrength(fresh: 1, behind: 1) - 0.45) < 1e-9)
    #expect(carStrength(fresh: 0.45, behind: 1) == behindFloor)  // a faded one stops at the floor
    #expect(carStrength(fresh: 0.2, behind: 1) == 0.2)  // already fainter than the floor: left as it is
  }
}

/// The map scene reads the art's mask and dims what is behind it, as the page does.
@MainActor
@Suite("Vehicles behind buildings on the map")
struct MapSceneOcclusionTests {
  @Test func streetVehiclesBehindBuildingsAndTrainsUndergroundAreDrawnOutOfSight() throws {
    let f = try Repo.fixture("recorded")
    let manifest = try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json")
    let geometry = MapGeometry(manifest: manifest, staticData: f.staticData)
    var t = f.snapshot.generatedAt
    let scene = MapScene(geometry: geometry, size: CGSize(width: 390, height: 844), realClock: { t })
    scene.serverNow = { t }
    // The scene reads the mask off the main thread, which can take a while with the other suites
    // running beside it: hand it the same parts, read here, the way that read does.
    let map = Repo.root.appending(path: "web/public")
    let parts = try #require(
      TunnelFadeParts.load(
        json: map.appending(path: "lidar/occlusion.json"), file: { map.appending(path: $0) }, mapWidth: Double(manifest.width),
        mapHeight: Double(manifest.height)))
    #expect(parts.mask != nil)
    scene.take(f.snapshot)
    t += 1
    scene.update(0)
    #expect(!scene.vehicleBehind.isEmpty)
    #expect(scene.vehicleBehind.values.allSatisfy { $0 == 1 })
    scene.receive(parts)
    t += 0.01
    scene.update(0.01)
    let behind = scene.vehicleBehind
    // All of BART on the map is underground; buses and cable cars are always on the street.
    let modes = Dictionary(f.staticData.lines.map { ("\($0.agency.rawValue):\($0.line)", $0.mode) }, uniquingKeysWith: { _, b in b })
    let byId = Dictionary(f.snapshot.vehicles.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    let under = behind.filter { byId[$0.key]?.agency == .bart }
    let street = behind.filter { id, _ in
      guard let v = byId[id] else { return false }
      let mode = modes["\(v.agency.rawValue):\(v.line)"]
      return mode == .bus || mode == .cablecar
    }
    #expect(!under.isEmpty && under.values.allSatisfy { $0 == 1 })
    #expect(street.values.contains(0), "every street vehicle drawn behind a building")
    #expect(street.values.contains(1), "no street vehicle behind a building in the recorded snapshot")
  }

  @Test func aFailedMaskLeavesTheTunnelSubdued() throws {
    let f = try Repo.fixture("recorded")
    let manifest = try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json")
    let geometry = MapGeometry(manifest: manifest, staticData: f.staticData)
    let scene = MapScene(geometry: geometry, size: CGSize(width: 390, height: 844))
    let tunnel = try #require(scene.childNode(withName: "//tunnel"))
    #expect(tunnel.alpha == 0)
    scene.receive(nil)
    #expect(abs(tunnel.alpha - CGFloat(TunnelFade.overBuildings) / 255) < 1e-6)
  }

  /// Nothing in the map scene is drawn off screen: SpriteKit sizes a crop or effect node's pass by
  /// all it holds, and the veil's crop node, with the whole band in view, killed the app on a phone
  /// at 3.5 GB (v0.15.0). The scene itself is an SKEffectNode, with its effects off.
  @Test func theMapSceneHasNoCropOrEffectNodes() throws {
    let f = try Repo.fixture("recorded")
    let manifest = try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json")
    let geometry = MapGeometry(manifest: manifest, staticData: f.staticData)
    let t = f.snapshot.generatedAt
    let scene = MapScene(geometry: geometry, size: CGSize(width: 390, height: 844), realClock: { t })
    scene.serverNow = { t }
    let map = Repo.root.appending(path: "web/public")
    let parts = try #require(
      TunnelFadeParts.load(
        json: map.appending(path: "lidar/occlusion.json"), file: { map.appending(path: $0) }, mapWidth: Double(manifest.width),
        mapHeight: Double(manifest.height)))
    // This synchronous main-actor test controls delivery. The detached read cannot call
    // receive on the main actor until this test returns.
    let tunnel = try #require(scene.childNode(withName: "//tunnel"))
    #expect(tunnel.children.count == 5)
    scene.update(0)
    #expect(tunnel.alpha == 0)
    scene.receive(parts)
    #expect(tunnel.alpha == 1)
    scene.take(f.snapshot)
    scene.update(0)
    #expect(!scene.shouldEnableEffects)
    // The veil is in the scene, so the walk below meets it.
    var veils = 0
    var seen = 0
    var stack = scene.children
    while let n = stack.popLast() {
      seen += 1
      if n.zPosition == TunnelVeil.z, !n.children.isEmpty { veils += 1 }
      #expect(!(n is SKCropNode), "a crop node in the map scene: \(n.name ?? String(describing: type(of: n)))")
      #expect(!(n is SKEffectNode), "an effect node in the map scene: \(n.name ?? String(describing: type(of: n)))")
      stack += n.children
    }
    #expect(seen > 50)
    #expect(veils == 1, "the veil's layer, with its copies, is in the scene")
  }

}
