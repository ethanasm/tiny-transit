// What the app leaves for its widget: the stops, a key of its own for asking the server, and the last answers.
import Foundation
import Security

/// A few named values. Nil removes one.
protocol Shelf: Sendable {
  func read(_ name: String) -> Data?
  @discardableResult func write(_ name: String, _ data: Data?) -> Bool
}

/// What a widget asks for passes with: whichever of the two last opened the app.
struct WidgetKey: Codable, Sendable, Equatable {
  enum Proof: Codable, Sendable, Equatable {
    /// The token of whoever is signed in.
    case session(String)
    /// The App Store's signed record of the subscription on this iPhone.
    case record(String)
  }
  let server: URL
  let proof: Proof
}

struct WidgetStore: Sendable {
  /// The same as in both entitlements files. A build signed without it has no shared folder and no shared keychain, so
  /// nothing is ever saved.
  static let group = "group.me.ethanasm.tinytransit"
  static let most = 10
  /// The widget's name in WidgetKit.
  static let kind = "Departures"

  let files: any Shelf
  let secrets: any Shelf

  static let shared = WidgetStore(files: GroupFiles(), secrets: GroupKeychain())

  private func get<T: Decodable>(_ shelf: any Shelf, _ name: String) -> T? {
    shelf.read(name).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
  }
  private func put<T: Encodable>(_ shelf: any Shelf, _ name: String, _ value: T?) {
    shelf.write(name, value.flatMap { try? JSONEncoder().encode($0) })
  }

  var stops: [WidgetStop] {
    get { get(files, "stops") ?? [] }
    nonmutating set { put(files, "stops", newValue.isEmpty ? nil : Array(newValue.prefix(Self.most))) }
  }
  var boards: [StopBoard] {
    get { get(files, "boards") ?? [] }
    nonmutating set { put(files, "boards", newValue.isEmpty ? nil : newValue) }
  }
  /// Whether the widget only says to unlock the iPhone while that is locked.
  var hidesWhenLocked: Bool {
    get { get(files, "hides") ?? true }
    nonmutating set { put(files, "hides", newValue ? nil : false) }
  }
  var key: WidgetKey? {
    get { get(secrets, "key") }
    nonmutating set { put(secrets, "key", newValue) }
  }
  var pass: String? {
    get { secrets.read("pass").map { String(decoding: $0, as: UTF8.self) } }
    nonmutating set { secrets.write("pass", newValue.map { Data($0.utf8) }) }
  }

  /// Everything that needs a subscription goes. The stops stay, for when there is one again.
  func lock() {
    key = nil
    pass = nil
    boards = []
  }
}

/// Files that only the app and its widget can open. Not in UserDefaults, which the whole group's settings would share.
struct GroupFiles: Shelf {
  private var folder: URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: WidgetStore.group)?.appending(path: "widget", directoryHint: .isDirectory)
  }

  func read(_ name: String) -> Data? { folder.flatMap { try? Data(contentsOf: $0.appending(path: name + ".json")) } }

  func write(_ name: String, _ data: Data?) -> Bool {
    guard let folder else { return false }
    let file = folder.appending(path: name + ".json")
    guard let data else { return (try? FileManager.default.removeItem(at: file)) != nil }
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      // A locked iPhone still updates its widgets, once it has been unlocked since it started.
      try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      var kept = folder
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try kept.setResourceValues(values)
      return true
    } catch {
      return false
    }
  }
}

/// On this iPhone only, like the app's own session (Account/Vault.swift).
struct GroupKeychain: Shelf {
  private func query(_ name: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "me.ethanasm.tinytransit.widget",
     kSecAttrAccount as String: name, kSecAttrAccessGroup as String: WidgetStore.group]
  }

  func read(_ name: String) -> Data? {
    var found: CFTypeRef?
    let ask = query(name).merging([kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]) { $1 }
    return SecItemCopyMatching(ask as CFDictionary, &found) == errSecSuccess ? found as? Data : nil
  }

  func write(_ name: String, _ data: Data?) -> Bool {
    let gone = SecItemDelete(query(name) as CFDictionary)
    guard let data else { return gone == errSecSuccess }
    let item = query(name).merging([kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 }
    return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
  }
}
