import Foundation
@testable import TinyTransit

/// Files from the repo checkout, read in place: the Simulator can read the Mac's file system, so the
/// tests use the same fixtures and golden files as the TypeScript side without copying them.
enum Repo {
  static let root = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()  // TinyTransitTests
    .deletingLastPathComponent()  // ios
    .deletingLastPathComponent()  // repo

  static func data(_ path: String) throws -> Data {
    try Data(contentsOf: root.appending(path: path))
  }

  static func decode<T: Decodable>(_ type: T.Type, _ path: String) throws -> T {
    try JSONDecoder().decode(T.self, from: data(path))
  }

  static var recordedStatic: StaticData { get throws { try decode(StaticData.self, "shared/data/static.json") } }
  static var recordedSnapshot: Snapshot { get throws { try decode(Snapshot.self, "shared/fixtures/snapshot.recorded.json") } }
  static var sampleStatic: StaticData { get throws { try decode(StaticData.self, "shared/fixtures/static.sample.json") } }
  static var sampleSnapshot: Snapshot { get throws { try decode(Snapshot.self, "shared/fixtures/snapshot.sample.json") } }
  static var placeholderManifest: MapManifest { get throws { try decode(MapManifest.self, "shared/fixtures/manifest.sample.json") } }

  /// The fixture pair the golden files call `name`.
  static func fixture(_ name: String) throws -> (staticData: StaticData, snapshot: Snapshot) {
    switch name {
    case "recorded": (try recordedStatic, try recordedSnapshot)
    case "sample": (try sampleStatic, try sampleSnapshot)
    default: throw CocoaError(.fileNoSuchFile)
    }
  }
}
