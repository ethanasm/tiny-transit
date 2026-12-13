import Foundation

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

  static func manifest() throws -> MapManifest { try decode(MapManifest.self, "map/manifest.json") }

  /// map/extent.json if the art ships one. Missing or malformed means "no extent": the whole map is drawn.
  static func extent(_ m: MapManifest) -> [ImageRect]? {
    guard let url = try? url("map/extent.json"), let data = try? Data(contentsOf: url) else { return nil }
    return parseExtent(data, width: m.width, height: m.height)
  }

  static func staticData(_ fixture: FixtureKind = .recorded) throws -> StaticData {
    try decode(StaticData.self, fixture == .sample ? "Data/static.sample.json" : "Data/static.json")
  }

  static func snapshot(_ fixture: FixtureKind) throws -> Snapshot {
    try decode(Snapshot.self, fixture == .sample ? "Data/snapshot.sample.json" : "Data/snapshot.recorded.json")
  }
}
