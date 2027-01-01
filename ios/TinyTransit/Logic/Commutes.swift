import Foundation

/// The rider's saved commutes on this iPhone, as the text that `readCommutes` in shared/src/commutes.ts
/// reads. Nothing is sent to the server. No screen uses them yet.
enum Commutes {
  static let key = "commutes"

  static func load(_ store: KeyValueStore) -> String? { store.string(forKey: key) }
  static func save(_ store: KeyValueStore, _ text: String) { store.set(text, forKey: key) }
  static func clear(_ store: KeyValueStore) { store.set(nil, forKey: key) }
}
