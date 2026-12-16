import Foundation
import os

/// Files the build phase copies into the app bundle (ios/scripts/copy-bundle-data.sh).
enum BundleData {
  enum Missing: Error { case file(String) }

  static func url(_ path: String) throws -> URL {
    guard let base = Bundle.main.resourceURL else { throw Missing.file(path) }
    let url = base.appending(path: path)
    guard FileManager.default.fileExists(atPath: url.path) else { throw Missing.file(path) }
    return url
  }

  static func decode<T: Decodable>(_ type: T.Type, _ path: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(contentsOf: url(path)))
  }

  static func manifest() throws -> MapManifest { try decode(MapManifest.self, "lidar/manifest.json") }

  static func windows(_ manifest: MapManifest) -> WindowIndex {
    WindowIndex(try? decode(WindowIndex.File.self, "lidar/windows.json"), manifest: manifest)
  }

  /// The bundled extent if the art ships one. Missing means "no extent": the whole map is drawn. So
  /// does a file that can't be used, which is logged, since on a T-shaped map it lets the camera
  /// out over the painted fog.
  static func extent(_ m: MapManifest) -> [ImageRect]? {
    guard let url = try? url("lidar/extent.json") else { return nil }
    guard let data = try? Data(contentsOf: url), let rects = parseExtent(data, width: m.width, height: m.height) else {
      Logger(subsystem: "me.ethanasm.tinytransit", category: "map").error("The bundled map extent is invalid; the camera will use the whole map")
      return nil
    }
    return rects
  }

  /// Only the continuous Market spine is navigable in the corridor view.
  /// Keep the source coverage intact for geometry checks and other maps.
  static func marketExtent(_ m: MapManifest) -> [ImageRect]? {
    let coverage = extent(m)
    let market = ImageRect(x0: 7872, y0: 260, x1: 12800, y1: 25200)
    guard m.width == 14443, m.height == 25253, coverage?.contains(market) == true else { return coverage }
    return [market]
  }

  static func staticData(_ fixture: FixtureKind = .recorded) throws -> StaticData {
    try decode(StaticData.self, fixture == .sample ? "Data/static.sample.json" : "Data/static.json")
  }

  static func snapshot(_ fixture: FixtureKind) throws -> Snapshot {
    try decode(Snapshot.self, fixture == .sample ? "Data/snapshot.sample.json" : "Data/snapshot.recorded.json")
  }
}
