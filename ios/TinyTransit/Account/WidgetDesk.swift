import Foundation
import WidgetKit

/// The app's side of the departures widget: what it may show, and what it asks the server with. Nothing leaves the
/// app until a stop is on a widget, and no screen puts one there yet.
@MainActor
final class WidgetDesk {
  private let store: WidgetStore
  private let reload: () -> Void
  /// What opened the live map last, for a stop that is saved after that.
  private var opened: (key: WidgetKey, pass: String)?

  init(store: WidgetStore = .shared, reload: @escaping () -> Void = { WidgetCenter.shared.reloadTimelines(ofKind: WidgetStore.kind) }) {
    self.store = store
    self.reload = reload
  }

  var stops: [WidgetStop] { store.stops }
  func stop(for url: URL) -> WidgetStop? { WidgetStop.id(in: url).flatMap { id in stops.first { $0.id == id } } }

  /// Every stop that a widget may show. Without any, the widget has nothing to ask with either.
  func save(_ stops: [WidgetStop]) {
    guard stops != store.stops else { return }
    store.stops = stops
    store.boards = store.boards.filter { stops.contains($0.stop) }
    if stops.isEmpty { store.lock() } else { share() }
    reload()
  }

  func open(_ key: WidgetKey, pass: String) {
    opened = (key, pass)
    guard !store.stops.isEmpty else { return }
    let locked = store.key != key
    share()
    // One that had stopped asking starts again.
    if locked { reload() }
  }

  private func share() {
    guard let opened else { return }
    // Times that someone else paid for aren't this rider's.
    if let key = store.key, key != opened.key { store.boards = [] }
    store.key = opened.key
    store.pass = opened.pass
  }

  /// The subscription is over. The stops stay for when there is one again.
  func lock() {
    opened = nil
    let had = store.key != nil || !store.boards.isEmpty
    store.lock()
    if had { reload() }
  }

  /// Someone signed out, or this is a new install, whose keychain is the old one's.
  func forget() {
    opened = nil
    let had = store.key != nil || !store.stops.isEmpty
    store.stops = []
    store.lock()
    if had { reload() }
  }
}
