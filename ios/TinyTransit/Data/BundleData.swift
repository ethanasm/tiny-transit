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

  static func staticData(_ fixture: FixtureKind = .recorded) throws -> StaticData {
    try decode(StaticData.self, fixture == .sample ? "Data/static.sample.json" : "Data/static.json")
  }

  static func snapshot(_ fixture: FixtureKind) throws -> Snapshot {
    try decode(Snapshot.self, fixture == .sample ? "Data/snapshot.sample.json" : "Data/snapshot.recorded.json")
  }
}
