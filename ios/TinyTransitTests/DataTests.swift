import Foundation
import Synchronization
import Testing
@testable import TinyTransit

/// A settable pair of clocks, in seconds.
private final class FakeTime: Sendable {
  let mono = Mutex(50.0)
  let wall: Mutex<Double>
  init(wall: Double) { self.wall = Mutex(wall) }
  func advance(_ s: Double) {
    mono.withLock { $0 += s }
    wall.withLock { $0 += s }
  }
  var clock: ServerClock {
    ServerClock(monotonic: { self.mono.withLock { $0 } }, wall: { self.wall.withLock { $0 } })
  }
}

@Suite("Server clock")
struct ServerClockTests {
  @Test func countsFromGeneratedAtNotThePhoneClock() {
    let generatedAt = 1_797_129_000.0
    let t = FakeTime(wall: generatedAt + 600)  // phone clock 10 minutes fast
    var clock = t.clock
    clock.sync(generatedAt)
    #expect(clock.now() == generatedAt)
    t.advance(42.5)
    #expect(abs(clock.now() - (generatedAt + 42.5)) < 1e-6)
  }

  @Test func ignoresThePhoneClockBeingChanged() {
    let t = FakeTime(wall: 1000)
    var clock = t.clock
    clock.sync(1000)
    t.advance(10)
    t.wall.withLock { $0 -= 3600 }
    #expect(abs(clock.now() - 1010) < 1e-6)
  }

  @Test func restartsFromEachSnapshot() {
    let t = FakeTime(wall: 1000)
    var clock = t.clock
    clock.sync(1000)
    t.advance(15)
    clock.sync(2000)
    t.advance(1)
    #expect(abs(clock.now() - 2001) < 1e-6)
  }

  @Test func aLateSnapshotDoesNotSetTheClockBack() {
    // One on time, then one generated 3 s before it arrived: the server's clock stays where the
    // first put it, less the first one's lead fading by 0.01 s for each of the 15 s between them,
    // instead of going back 3 s.
    let t = FakeTime(wall: 1000)
    var clock = t.clock
    clock.sync(1000)
    t.advance(15)
    clock.sync(1012)
    #expect(abs(clock.now() - (1015 - 0.15)) < 1e-6)
    // A snapshot that puts it further on does move it on.
    t.advance(15)
    clock.sync(1030.5)
    #expect(abs(clock.now() - 1030.5) < 1e-6)
  }

  @Test func anEarlyLookingSnapshotsLeadFadesSlowly() {
    // One reply 2 s fresher than all the ones after it: its lead shrinks by 0.01 s for each second
    // since, a little at each snapshot, until the later ones win. Never a step back of a second.
    let t = FakeTime(wall: 1000)
    var clock = t.clock
    clock.sync(1002)
    var last = clock.now()
    for i in 1...14 {
      t.advance(15)
      clock.sync(t.wall.withLock { $0 })
      let wall = t.wall.withLock { $0 }
      let lead = max(0, 2 - ServerClock.leadDecay * 15 * Double(i))
      #expect(abs(clock.now() - (wall + lead)) < 1e-6, "after \(i) snapshots")
      #expect(clock.now() - last > 15 - 0.2, "the clock went back")
      last = clock.now()
    }
  }

  @Test(arguments: [240.0, 300.0])
  func goesBackAtMostHalfASecondAfterAGap(gap: Double) {
    // On-time polls 0.3 s late, then the app in the background for minutes (no polls, the monotonic
    // clock still counting), then a reply 3.5 s late on a cold radio.
    let t = FakeTime(wall: 1000)
    var clock = t.clock
    for _ in 0..<20 {
      clock.sync(t.wall.withLock { $0 } - 0.3)
      t.advance(15)
    }
    t.advance(gap - 15)
    let before = clock.now()
    clock.sync(t.wall.withLock { $0 } - 3.5)
    let step = before - clock.now()
    #expect(step >= 0)
    #expect(step <= ServerClock.maxLostPerSnapshot + 1e-9, "stepped back \(step) s")
  }

  @Test func fallsBackToThePhoneClockBeforeAnySnapshot() {
    #expect(FakeTime(wall: 1234).clock.now() == 1234)
  }

  @Test func turnsServerTimesIntoPhoneDates() {
    let t = FakeTime(wall: 5000)  // phone clock 1000 s ahead of the server
    var clock = t.clock
    clock.sync(4000)
    #expect(clock.wallTime(forServerTime: 4060) == 5060)
  }
}

@Suite("Fixture replay")
struct FixtureReplayTests {
  @Test func shiftsEveryTimeSoTheFixtureWasGeneratedNow() throws {
    let raw = try Repo.recordedSnapshot
    let wall = 1_900_000_000.0
    let s = FixtureReplay(raw: raw, wallNow: { wall }).snapshot()
    let shift = (wall - raw.generatedAt).rounded()
    #expect(s.generatedAt == wall)
    #expect(s.vehicles[0].fixTime == raw.vehicles[0].fixTime + shift)
    #expect(s.trips[0].stops[0].arrive == raw.trips[0].stops[0].arrive + shift)
    #expect(s.fetchedAt.muniPositions == raw.fetchedAt.muniPositions.map { $0 + shift })
  }

  @Test func replaysTheSameRunAsTimeMovesOnThenStartsAgain() throws {
    let raw = try Repo.recordedSnapshot
    let wall = Mutex(1_900_000_000.0)
    let replay = FixtureReplay(raw: raw, wallNow: { wall.withLock { $0 } })
    let first = replay.snapshot()
    wall.withLock { $0 += 100 }
    let later = replay.snapshot()
    #expect(later.generatedAt == first.generatedAt + 100)
    #expect(later.vehicles[0].fixTime == first.vehicles[0].fixTime)
    wall.withLock { $0 += 330 }  // 430 s in: the 420 s run has restarted
    let again = replay.snapshot()
    #expect(again.vehicles[0].fixTime == first.vehicles[0].fixTime + 420)
  }
}

/// A source that serves queued results, one per call.
private final class ScriptedSource: TransitSource {
  struct Failed: Error {}
  let results: Mutex<[Result<Snapshot, Failed>]>
  let calls = Mutex(0)
  let staticResult: Result<StaticData, Failed>
  init(_ results: [Result<Snapshot, Failed>], staticResult: Result<StaticData, Failed>) {
    self.results = Mutex(results)
    self.staticResult = staticResult
  }
  func loadStatic() async throws -> StaticData { try staticResult.get() }
  func loadSnapshot() async throws -> Snapshot {
    calls.withLock { $0 += 1 }
    return try results.withLock { r in r.isEmpty ? .failure(Failed()) : r.removeFirst() }.get()
  }
}

/// A source whose static data never comes.
private struct SlowSource: TransitSource {
  let snapshot: Snapshot
  func loadStatic() async throws -> StaticData {
    // Doesn't stop when cancelled, like a request that is waiting for a subscription pass.
    await withUnsafeContinuation { (_: UnsafeContinuation<Void, Never>) in }
    throw CancellationError()
  }
  func loadSnapshot() async throws -> Snapshot { snapshot }
}

@MainActor
@Suite("Transit store")
struct TransitStoreTests {
  @Test func keepsTheLastSnapshotWhenAFetchFails() async throws {
    let snap = try Repo.sampleSnapshot
    let source = ScriptedSource([.success(snap), .failure(.init())], staticResult: .success(try Repo.sampleStatic))
    let store = TransitStore(source: source)
    await store.loadStatic()
    await store.tick()
    #expect(store.status == .ok)
    #expect(store.snapshot == snap)
    await store.tick()
    #expect(store.status == .reconnecting)
    #expect(store.snapshot == snap)
  }

  @Test func syncsTheServerClockFromEachSnapshot() async throws {
    let snap = try Repo.sampleSnapshot
    let t = FakeTime(wall: 10)
    let store = TransitStore(source: ScriptedSource([.success(snap)], staticResult: .success(try Repo.sampleStatic)), clock: t.clock)
    await store.tick()
    #expect(store.serverNow == snap.generatedAt)
  }

  @Test func fallsBackToBundledStaticDataWhenTheServerHasNone() async throws {
    let fallback = try Repo.sampleStatic
    let store = TransitStore(source: ScriptedSource([], staticResult: .failure(.init())), fallbackStatic: fallback)
    await store.loadStatic()
    #expect(store.staticData == fallback)
  }

  @Test(.timeLimit(.minutes(5)))
  func aSlowServerGetsTheBundledStaticDataAndDoesNotHoldUpTheFirstSnapshot() async throws {
    let fallback = try Repo.sampleStatic, snap = try Repo.sampleSnapshot
    let store = TransitStore(source: SlowSource(snapshot: snap), fallbackStatic: fallback, patience: .milliseconds(1))
    store.start()
    while store.status == .loading { try await Task.sleep(for: .milliseconds(5)) }
    #expect(store.staticData == fallback && store.snapshot == snap)
    await store.stop()?.value
  }

  // The poll loop's sleep is stepped by hand, so the test does not depend on wall-clock timing
  // or on how busy the main actor is with other tests. The time limit turns a hang into a failure,
  // and is long because the wait for the main actor behind every other test counts too.
  @Test(.timeLimit(.minutes(5)))
  func pollsWhileStartedAndStopsWhenStopped() async throws {
    let snap = try Repo.sampleSnapshot
    let source = ScriptedSource(Array(repeating: .success(snap), count: 10), staticResult: .success(try Repo.sampleStatic))
    let sleeper = ManualSleeper()
    let store = TransitStore(source: source, interval: .seconds(15), sleep: sleeper.sleep)
    var sleeps = sleeper.sleeps.makeAsyncIterator()

    store.start()
    store.start()  // a second start while running does nothing
    // The loop polls at once, then sleeps for the interval.
    #expect(await sleeps.next() == .seconds(15))
    #expect(source.calls.withLock { $0 } == 1)
    #expect(store.staticData != nil)
    for n in 2...3 {
      sleeper.wake()
      #expect(await sleeps.next() == .seconds(15))
      #expect(source.calls.withLock { $0 } == n)
    }
    #expect(store.revision == 3)

    // stop() cancels the sleep; once the loop has ended there are no more polls.
    await store.stop()?.value
    sleeper.wake()
    #expect(source.calls.withLock { $0 } == 3)
    #expect(sleeper.pending == 0)
  }
}

/// A sleep that returns only when the test calls wake(), and throws when its task is cancelled.
/// Each sleep that starts is announced on `sleeps`.
private final class ManualSleeper: Sendable {
  private struct State {
    var waiting: [CheckedContinuation<Void, any Error>] = []
    var cancelled = false
  }
  private let state = Mutex(State())
  let sleeps: AsyncStream<Duration>
  private let announce: AsyncStream<Duration>.Continuation

  init() {
    (sleeps, announce) = AsyncStream.makeStream()
  }

  var pending: Int { state.withLock { $0.waiting.count } }

  @Sendable func sleep(_ duration: Duration) async throws {
    try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, any Error>) in
        let cancelled = state.withLock { s in
          if !s.cancelled { s.waiting.append(c) }
          return s.cancelled
        }
        if cancelled { c.resume(throwing: CancellationError()) } else { announce.yield(duration) }
      }
    } onCancel: {
      let waiting = state.withLock { s in
        s.cancelled = true
        defer { s.waiting.removeAll() }
        return s.waiting
      }
      waiting.forEach { $0.resume(throwing: CancellationError()) }
    }
  }

  /// Ends the oldest sleep in progress, if any.
  func wake() {
    let next = state.withLock { s in s.waiting.isEmpty ? nil : s.waiting.removeFirst() }
    next?.resume()
  }
}

@Suite("Live source")
struct LiveSourceTests {
  @Test func buildsTheWorkerURLs() throws {
    let s = LiveSource(baseURL: URL(string: "http://localhost:8787")!)
    #expect(s.url("snapshot").absoluteString == "http://localhost:8787/api/snapshot")
    let t = LiveSource(baseURL: URL(string: "https://example.test/tiny/")!)
    #expect(t.url("static").absoluteString == "https://example.test/tiny/api/static")
  }

  @Test func defaultsToTheDeployedWorker() {
    // A TestFlight build has no dev Worker on localhost to talk to.
    #expect(AppConfig.defaultBaseURL.absoluteString == "https://tiny-transit.ethanasm.me")
    #if DEBUG
    #expect(AppConfig.baseURL(stored: nil) == AppConfig.defaultBaseURL)
    #expect(AppConfig.baseURL(stored: "") == AppConfig.defaultBaseURL)
    #expect(AppConfig.baseURL(stored: "  ") == AppConfig.defaultBaseURL)
    #expect(AppConfig.baseURL(stored: " \n") == AppConfig.defaultBaseURL)
    #expect(AppConfig.baseURL(stored: "http://192.168.1.20:8787").absoluteString == "http://192.168.1.20:8787")
    #else
    #expect(AppConfig.baseURL == AppConfig.defaultBaseURL)
    #endif
  }

  @Test func allSFIsFirstUnlessOpeningACorridorTripOrReplay() {
    func city(_ launch: [String: String] = [:], fixture: FixtureKind? = nil, tracking: Bool = false, selection: String? = nil) -> Bool {
      AppConfig.opensAllSF(launch: launch, fixture: fixture, tracking: tracking, selection: selection)
    }
    #expect(city())
    #expect(!city(["from": "powell"]))
    #expect(!city(["to": "embarcadero"]))
    #expect(!city(tracking: true))
    #expect(!city(fixture: .recorded))
    #expect(!city(fixture: .sample))
    #expect(city(fixture: .recorded, selection: "1"))
    #expect(!city(selection: "0"))
  }

  @Test func theNewHomeIsFirstUnlessTheMapMenuAsksForTheOneBefore() {
    #expect(AppConfig.phoneHome(old: false, launch: nil))
    #expect(!AppConfig.phoneHome(old: true, launch: nil))
    #expect(!AppConfig.phoneHome(old: false, launch: "old"))
    #expect(AppConfig.phoneHome(old: true, launch: "phone"))
  }

  @Test func savedFixturePreferencesAreForDebugOnly() throws {
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    defaults.set("recorded", forKey: "fixture")
    defaults.set(120, forKey: "fixtureAt")
    #if DEBUG
    #expect(AppConfig.fixtureValue("fixture", defaults: defaults) == "recorded")
    #expect(AppConfig.fixtureValue("fixtureAt", defaults: defaults) == "120")
    #else
    #expect(AppConfig.fixtureValue("fixture", defaults: defaults) == nil)
    #expect(AppConfig.fixtureValue("fixtureAt", defaults: defaults) == nil)
    #endif
  }

  #if DEBUG
  @Test func ignoresASavedLocalhostOnAPhone() {
    // Earlier builds could save the old localhost default; nothing listens there on a phone.
    #expect(AppConfig.baseURL(stored: "http://localhost:8787", onDevice: true) == AppConfig.defaultBaseURL)
    #expect(AppConfig.baseURL(stored: "http://127.0.0.1:8787", onDevice: true) == AppConfig.defaultBaseURL)
    #expect(AppConfig.baseURL(stored: "http://localhost:8787", onDevice: false).absoluteString == "http://localhost:8787")
    #expect(AppConfig.baseURL(stored: "http://192.168.1.20:8787", onDevice: true).absoluteString == "http://192.168.1.20:8787")
  }
  #endif

  @Test func rejectsAnErrorResponse() async throws {
    let s = LiveSource(baseURL: URL(string: "http://127.0.0.1:9")!, session: .shared, timeout: 2)
    await #expect(throws: (any Error).self) { try await s.loadSnapshot() }
  }
}
