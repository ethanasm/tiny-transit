import Foundation
import Testing

@testable import TinyTransit

struct SurfaceRailTests {
  @MainActor @Test func strokesKeepCornersAndRemoveRedundantStraightJoins() {
    let a = Pt(x: 0, y: 0)
    let b = Pt(x: 8, y: 2)
    let c = Pt(x: 8, y: 10)
    let run = [a, Pt(x: 4, y: 1 + 1e-11), b, Pt(x: 8, y: 6), c, b]
    #expect(SurfaceRails.strokePoints(run) == [a, b, c, b])
  }

  @Test func shippedPortalsAndContinuousLanes() throws {
    let m = try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json")
    let geo = TunnelPaths.alignWaterfront(MapGeometry(manifest: m, staticData: try Repo.recordedStatic))
    let drawn = try #require(parseExtent(try Repo.data("web/public/lidar/extent.json"), width: m.width, height: m.height))
    let tracks = Tracks(geometry: geo)
    let deck = FourthStreetDeck(tracks)
    let parts = try Repo.railLayers(geo, drawn: drawn, tracks: tracks, deck: deck)
    let mask = try #require(parts.mask)
    let rails = try #require(parts.surface)
    // Only the three Muni portals. BART stays underground across the bay.
    // The Sunset Tunnel entrance is beyond this map's painted edge.
    #expect(rails.portals.count == 3)
    #expect(rails.portals.contains { hypot($0.at.x - 10556, $0.at.y - 6327) < 8 })
    let waterfront = try #require(rails.portals.first { hypot($0.at.x - 7724, $0.at.y - 23755) < 8 })
    for lane in rails.lanes where lane.line == "N" {
      let approach = lane.runs.flatMap { $0 }.filter { hypot($0.x - waterfront.at.x, $0.y - waterfront.at.y) < 90 }
      #expect(approach.count > 10)
      // Both lanes must continue along the median right up to the mouth.
      for (a, b) in zip(approach, approach.dropFirst()) {
        #expect(abs(b.y - a.y) < 0.5 * abs(b.x - a.x))
      }
    }
    #expect(rails.lanes.map(\.line).sorted() == ["J", "J", "N", "N", "T", "T"])
    let ramp = try #require(rails.portals.first { hypot($0.at.x - 4865, $0.at.y - 17560) < 8 })
    #expect(sin(ramp.angle) < -0.98) // left, in SpriteKit
    // Get each cutoff independently from its rendered lane. Step from the street
    // to the covered side and back, where an across-lane latitude check was wrong.
    #expect(deck.spans.count == 2)
    for lt in tracks.all where lt.line == "T" && lt.agency == .muni {
      let mouth = lt.track.locate(ramp.at).s
      let towardDeck = lt.direction == .outbound ? -1.0 : 1.0
      var behind = Behind(reducedMotion: true, deck: deck)
      for delta in [-8.0, 8.0, -8.0] {
        let s = mouth + towardDeck * delta
        let pt = lt.track.pointAt(s)
        #expect(tracks.levelAt(lt, s) == .street)
        #expect(!mask.hidden(x: pt.x, y: pt.y))
        let item = BehindItem(key: "T", id: "T", ghost: false, street: true, point: pt, track: lt.index, s: s)
        let values = behind.step([item], mask: mask, now: 0)
        #expect(values == [delta > 0 ? 1.0 : 0.0])
      }
    }
    for lane in rails.lanes where lane.line == "T" {
      let points = lane.runs.flatMap { $0 }
      let edge = try #require(points.map(\.x).max())
      #expect(abs(edge - ramp.at.x) < 0.5)
      #expect(points.contains { hypot($0.x - 3327, $0.y - 17566) < 25 })
      #expect(lane.runs.contains { $0.count > 80 && $0.contains { $0.x > ramp.at.x - 5 } })
    }
    let church = try #require(geo.staticData.places.first { $0.id == "church-16th" })
    let station = project(m, church)
    var coveredJ = 0
    for lane in rails.lanes {
      // Only N has two separate street stretches, one on each side of the subway.
      #expect(lane.runs.count == (lane.line == "N" ? 2 : 1))
      for run in lane.runs {
        #expect(run.allSatisfy { isDrawn(drawn, $0) })
        #expect(zip(run, run.dropFirst()).allSatisfy { hypot($0.x - $1.x, $0.y - $1.y) <= mask.scale + 0.01 })
        let covered = run.filter { mask.hidden(x: $0.x, y: $0.y, z: 0) }
        #expect(covered.allSatisfy {
          let k = Int($0.y / parts.cellPx) * parts.width + Int($0.x / parts.cellPx)
          return (UInt8(TunnelFade.overBuildings)..<255).contains(parts.strength[k])
        })
        if lane.line == "J" {
          // Both directions cross Church & 16th in a single run, even under the roofs.
          #expect(run.contains { hypot($0.x - station.x, $0.y - station.y) < 40 })
          #expect(run.contains { $0.x < station.x - 300 })
          #expect(run.contains { $0.x > station.x + 300 })
          coveredJ += covered.count
        }
      }
    }
    #expect(coveredJ > 0)
  }
}

extension Repo {
  /// Build the shipped layers synchronously so scene tests never race a background load.
  static func railLayers(_ geo: MapGeometry, drawn: [ImageRect], tracks: Tracks, deck: FourthStreetDeck?) throws -> TunnelFadeParts {
    let m = geo.manifest
    let map = root.appending(path: "web/public")
    let paths = TunnelPaths(geometry: geo)
    let band = TunnelFadeParts.BandRun(bodies: paths.bodies, half: paths.outlineHalf) { mask in
      SurfaceGeometry(tracks: tracks, drawn: drawn, mask: mask, deck: deck)
    }
    return try #require(TunnelFadeParts.load(
      json: map.appending(path: "lidar/occlusion.json"), file: { map.appending(path: $0) },
      mapWidth: m.width, mapHeight: m.height, band: band))
  }
}
