import Foundation
import Testing
@testable import TinyTransit

struct PrivacyManifestTests {
  @Test func appBundleDeclaresPreferencesAndElapsedTime() throws {
    let data = try Data(contentsOf: BundleData.url("PrivacyInfo.xcprivacy"))
    let plist = try PropertyListSerialization.propertyList(from: data, format: nil)
    let manifest = try #require(plist as? [String: Any])
    #expect(manifest["NSPrivacyTracking"] as? Bool == false)
    let entries = try #require(manifest["NSPrivacyAccessedAPITypes"] as? [[String: Any]])
    func reasons(_ category: String) -> [String] {
      let entry = entries.first { $0["NSPrivacyAccessedAPIType"] as? String == category }
      return entry?["NSPrivacyAccessedAPITypeReasons"] as? [String] ?? []
    }
    #expect(reasons("NSPrivacyAccessedAPICategoryUserDefaults").contains("CA92.1"))
    #expect(reasons("NSPrivacyAccessedAPICategorySystemBootTime").contains("35F9.1"))
  }
}
