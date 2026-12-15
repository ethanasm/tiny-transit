import Foundation
import Testing

@testable import TinyTransit

struct SurfaceRailTests {
  @Test func shippedPortalsAndVisibleLanes() throws {
    guard (try? Repo.data("web/public/map/occlusion.json")) != nil else { return }
    let m = try Repo.decode(MapManifest.self, "web/public/map/manifest.json")
    let geo = MapGeometry(manifest: m, staticData: try Repo.recordedStatic)
    let drawn = try #require(parseExtent(try Repo.data("web/public/map/extent.json"), width: m.width, height: m.height))
    let map = Repo.root.appending(path: "web/public")
    let mask = try #require(TunnelFadeParts.load(
      json: map.appending(path: "map/occlusion.json"), file: { map.appending(path: $0) }, mapWidth: m.width, mapHeight: m.height)?.mask)
    let rails = SurfaceGeometry(tracks: Tracks(geometry: geo), drawn: drawn, mask: mask)
    // One common Duboce mouth, one at Embarcadero, one on 4th and a seaward Tube cutaway.
    // The Sunset Tunnel entrance is beyond this map's painted edge.
    #expect(rails.portals.count == 4)
    #expect(rails.portals.contains { !$0.tube && hypot($0.at.x - 10556, $0.at.y - 6327) < 8 })
    #expect(rails.portals.contains { !$0.tube && hypot($0.at.x - 7740, $0.at.y - 23718) < 8 })
    #expect(rails.portals.contains { $0.tube && hypot($0.at.x - 9829, $0.at.y - 24903) < 140 && cos($0.angle) > 0.8 })
    let mouth = try #require(rails.portals.first(where: { $0.tube }))
    for y in stride(from: -50.0, through: 50, by: 2) {
      #expect(stride(from: -50.0, through: 50, by: 2).allSatisfy { !mask.hidden(x: mouth.at.x + $0, y: mouth.at.y + y, z: 0) })
    }
    #expect(rails.lanes.map(\.line).sorted() == ["J", "J", "N", "N", "T", "T"])
    let ramp = try #require(rails.portals.first { hypot($0.at.x - 4865, $0.at.y - 17560) < 8 })
    #expect(!ramp.tube && sin(ramp.angle) < -0.98) // left, in SpriteKit
    for lane in rails.lanes where lane.line == "T" {
      let points = lane.runs.flatMap { $0 }
      let edge = try #require(points.map(\.x).max())
      #expect(abs(edge - ramp.at.x) < 0.5)
      #expect(points.contains { hypot($0.x - 3327, $0.y - 17566) < 25 })
      #expect(lane.runs.contains { $0.count > 80 && $0.contains { $0.x > ramp.at.x - 5 } })
    }
    for lane in rails.lanes {
      #expect(!lane.runs.isEmpty)
      for run in lane.runs {
        #expect(run.allSatisfy { isDrawn(drawn, $0) && !mask.hidden(x: $0.x, y: $0.y, z: 0) })
        #expect(zip(run, run.dropFirst()).allSatisfy { hypot($0.x - $1.x, $0.y - $1.y) <= mask.scale + 0.01 })
      }
    }
  }
}
