// The app's data client: static data once, then a snapshot now and every 15 s while active.
// Port of startPolling in web/src/data/client.ts.
import Foundation
import Observation

@MainActor
@Observable
final class TransitStore {
  enum Status: Sendable, Equatable {
    case loading
    case ok
    /// The last fetch failed; the last good snapshot is still shown.
    case reconnecting
  }

  private(set) var staticData: StaticData?
  private(set) var snapshot: Snapshot = .empty
  private(set) var status: Status = .loading
  private(set) var clock: ServerClock
  /// Bumped on every new snapshot, for views that redraw on change.
  private(set) var revision = 0

  /// Waits between polls. Tests replace it to step the loop by hand.
  typealias Sleep = @Sendable (Duration) async throws -> Void

  let source: TransitSource
  let interval: Duration
  private let sleep: Sleep
  private let fallbackStatic: StaticData?
  /// How long to wait for the server before showing the bundled copy.
  private let patience: Duration
  @ObservationIgnored private var task: Task<Void, Never>?

  init(
    source: TransitSource,
    interval: Duration = .seconds(15),
    clock: ServerClock = .system,
    fallbackStatic: StaticData? = nil,
    patience: Duration = .seconds(2),
    sleep: @escaping Sleep = { try await Task.sleep(for: $0) }
  ) {
    self.source = source
    self.interval = interval
    self.sleep = sleep
    self.clock = clock
    self.fallbackStatic = fallbackStatic
    self.patience = patience
  }

  var serverNow: Double { clock.now() }
  var hasSnapshot: Bool { snapshot.generatedAt > 0 }

  /// The free map has no snapshots to set the clock by.
  func heard(_ generatedAt: Double) { clock.sync(generatedAt) }

  /// Loads static data unless it is loaded; falls back to the bundled copy when the server has none
  /// or is slow, so that a weak signal doesn't leave the map blank.
  func loadStatic() async {
    guard staticData == nil else { return }
    let source = source, patience = patience, bundled = fallbackStatic
    let (answers, answer) = AsyncStream.makeStream(of: StaticData?.self)
    // Not a task group: that would also wait for a request that doesn't stop when cancelled.
    let request = Task { answer.yield(try? await source.loadStatic()) }
    let limit = bundled == nil ? nil : Task {
      try? await Task.sleep(for: patience)
      answer.yield(nil)
    }
    // The first to finish decides. The first poll waits for this, so the other one is dropped.
    var loaded: StaticData?
    for await first in answers {
      loaded = first
      break
    }
    request.cancel()
    limit?.cancel()
    if staticData == nil { staticData = loaded ?? bundled }
  }

  /// One poll. A failure keeps the last snapshot and reports reconnecting.
  func tick() async {
    do {
      let s = try await source.loadSnapshot()
      clock.sync(s.generatedAt)
      snapshot = s
      status = .ok
      revision += 1
    } catch is CancellationError {
      return
    } catch {
      status = .reconnecting
    }
  }

  /// Polls now and every `interval` until stop(). Call when the app becomes active; calling it again
  /// while running does nothing.
  func start() {
    guard task == nil else { return }
    task = Task { [weak self, interval, sleep] in
      await self?.loadStatic()
      while !Task.isCancelled {
        await self?.tick()
        do {
          try await sleep(interval)
        } catch {
          return
        }
      }
    }
  }

  /// Stops polling, e.g. when the app goes to the background. Returns the cancelled loop, which
  /// callers may await to know no poll is still in flight.
  @discardableResult
  func stop() -> Task<Void, Never>? {
    defer { task = nil }
    task?.cancel()
    return task
  }
}
