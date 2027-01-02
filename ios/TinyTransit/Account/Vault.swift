import Foundation
import Security

/// Where the session is kept.
@MainActor
protocol Vault: AnyObject {
  var token: String? { get set }
}

/// On this iPhone only, so a backup or a new phone never carries someone's session.
@MainActor
final class KeychainVault: Vault {
  private let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "me.ethanasm.tinytransit.session",
    kSecAttrAccount as String: "session",
  ]

  var token: String? {
    get {
      #if DEBUG && targetEnvironment(simulator)
      // For pictures only, on a branch that is never merged: an unsigned build has no keychain.
      if let session = UserDefaults.standard.string(forKey: "pictureSession") { return session }
      #endif
      var found: CFTypeRef?
      let ask = query.merging([kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]) { $1 }
      guard SecItemCopyMatching(ask as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
      return String(data: data, encoding: .utf8)
    }
    set {
      SecItemDelete(query as CFDictionary)
      guard let newValue else { return }
      let item = query.merging([
        kSecValueData as String: Data(newValue.utf8),
        kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
      ]) { $1 }
      SecItemAdd(item as CFDictionary, nil)
    }
  }
}
