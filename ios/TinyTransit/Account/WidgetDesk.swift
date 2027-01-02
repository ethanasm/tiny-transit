import Foundation
import WidgetKit

/// The app's side of the departures widget: what it may show, and what it asks the server with. Nothing leaves the
/// app until a stop is on a widget (UI/WidgetSetup.swift).
@MainActor
final class WidgetDesk {
  private let store: WidgetStore
  private let reload: () -> Void
  /// What opened the live map last, for a stop that is saved after that.
  private var opened: (key: WidgetKey, pass: String)?
  /// For the preview, which asks as the widget does and leaves it the answer.
  private let feed: WidgetFeed

  init(store: WidgetStore = .shared, reload: @escaping () -> Void = { WidgetCenter.shared.reloadTimelines(ofKind: WidgetStore.kind) }) {
    self.store = store
    self.reload = reload
    feed = WidgetFeed(store: store, read: DepartureScript.read)
  }

  var hidesWhenLocked: Bool {
    get { store.hidesWhenLocked }
    set {
      store.hidesWhenLocked = newValue
      reload()
    }
  }

  var isFull: Bool { stops.count >= WidgetStore.most }

  /// Goes up when someone's stops are forgotten.
  private(set) var era = 0

  /// The stop as it is kept: the one that was there already, or nil when it couldn't be. `asked` is the era that the
  /// rider chose it in, as the next one must not get it.
  func add(_ stop: WidgetStop, in asked: Int) -> WidgetStop? {
    guard asked == era else { return nil }
    if let same = stops.first(where: { $0.isSame(as: stop) }) { return same }
    guard !isFull else { return nil }
    save(stops + [stop])
    return stops.first { $0.id == stop.id }
  }

  func remove(_ stop: WidgetStop) { save(stops.filter { $0.id != stop.id }) }

  /// What the widget would say now.
  func answer(for stop: WidgetStop) async -> WidgetFeed.Answer { await feed.answer(for: stop.id) }

  /// An update can move the map's stops a little, and the widget looks for them where they were.
  func settle(_ known: [CityRail.Stop]) {
    save(stops.map { stop in
      func far(_ other: CityRail.Stop) -> Double { hypot(other.x - stop.x, other.y - stop.y) }
      let named = known.filter { $0.name == stop.name }, serving = named.filter { Set(stop.lines ?? []).isSubset(of: $0.lines) }
      // Where buses stop beside trains, the map's stop only has the trains.
      guard let now = (serving.isEmpty ? named.filter { far($0) < WidgetStop.near } : serving).min(by: { far($0) < far($1) }) else { return stop }
      var stop = stop
      (stop.x, stop.y) = (now.x, now.y)
      return stop
    })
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
    era += 1
    let had = store.key != nil || !store.stops.isEmpty
    store.stops = []
    store.hidesWhenLocked = true
    store.lock()
    if had { reload() }
  }
}
