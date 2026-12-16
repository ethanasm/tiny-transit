import CoreGraphics
import Foundation
import Testing
@testable import TinyTransit

/// The map scene frame by frame, on the clocks the app gives it: the device's own clock for the
/// motion clock, and the server clock synced from each snapshot's whole-second generatedAt when the
/// snapshot arrives, late by however long the request took. Vehicles must move a little every
/// frame, at any frame rate, and update() must stay a small part of a frame.
@MainActor
@Suite("Vehicles frame by frame")
struct MapSceneFrameTests {
  /// The device's monotonic clock, moved by the test.
  private final class Clock: @unchecked Sendable {
    var t = 1000.0
  }

  /// The server clock as the app's TransitStore keeps it.
  private final class Server: @unchecked Sendable {
    var clock: ServerClock?
    func now() -> Double { clock?.now() ?? 0 }
  }

  /// What a run saw, frame by frame.
  struct Run {
    /// Map px each vehicle moved since the frame before, while fully shown in both.
    var steps: [String: [Double]] = [:]
    /// How many vehicles moved in each frame, after the first two seconds, while they fade in.
    var moving: [Int] = []
    /// Milliseconds each update() took.
    var updateMs: [Double] = []
    var pxPerMetre = 1.0

    /// Frames in which a vehicle stood still between two frames in which it moved: a stutter.
    var stalls: Int {
      steps.values.reduce(0) { n, s in
        n + (s.count < 3 ? 0 : (1..<(s.count - 1)).filter { s[$0] <= 1e-6 && s[$0 - 1] > 1e-6 && s[$0 + 1] > 1e-6 }.count)
      }
    }

    /// Frames in which under a third of the usual number of vehicles moved: the whole fleet froze.
    var frozenFrames: Int {
      let sorted = moving.sorted()
      guard !sorted.isEmpty else { return 0 }
      let usual = sorted[sorted.count / 2]
      return moving.filter { $0 * 3 < usual }.count
    }

    /// The seconds, after the first two, in which the fleet froze.
    func frozenSeconds(fps: Double) -> [Int] {
      let sorted = moving.sorted()
      guard !sorted.isEmpty else { return [] }
      let usual = sorted[sorted.count / 2]
      return Array(Set(moving.indices.filter { moving[$0] * 3 < usual }.map { Int(Double($0) / fps) + 2 })).sorted()
    }

    /// The largest step of any vehicle, in metres.
    var largestStepMetres: Double { (steps.values.compactMap { $0.max() }.max() ?? 0) / pxPerMetre }
  }

  /// Runs the recorded snapshot, replayed as the app's fixture mode replays it, for `seconds` at
  /// `fps`. A snapshot comes every 15 s; each one's request takes the next of `latencies` seconds.
  /// It yields every 60 frames, so other main-actor tests are not held up for the whole run.
  private func run(fps: Double, seconds: Double, latencies: [Double] = [0.3], reduceMotion: Bool = false) async throws -> Run {
    let f = try Repo.fixture("recorded")
    let manifest = try Repo.decode(MapManifest.self, "web/public/lidar/manifest.json")
    let device = Clock()
    let start = device.t
    let wall0 = f.snapshot.generatedAt
    let replay = FixtureReplay(raw: f.snapshot, wallNow: { [device] in wall0 + device.t - start })
    device.t += 10  // so the first request, sent before now, is still inside the replay's first run
    let server = Server()
    let scene = MapScene(
      geometry: MapGeometry(manifest: manifest, staticData: f.staticData), size: CGSize(width: 390, height: 844),
      realClock: { [device] in device.t }, reduceMotion: reduceMotion)
    scene.serverNow = { [server] in server.now() }
    var clock = ServerClock(monotonic: { [device] in device.t }, wall: { [device] in wall0 + device.t - start })
    var polls = 0
    func poll() {
      // Generated when the request reached the Worker, in whole seconds; taken when it arrives.
      let late = latencies[polls % latencies.count]
      polls += 1
      device.t -= late
      var snap = replay.snapshot()
      device.t += late
      snap.generatedAt = snap.generatedAt.rounded(.down)
      clock.sync(snap.generatedAt)
      server.clock = clock
      scene.take(snap)
    }
    poll()
    var out = Run()
    out.pxPerMetre = manifest.pxPerMetre
    var last: [String: (at: Pt, show: Double)] = [:]
    let perPoll = Int((15 * fps).rounded())
    let timer = ContinuousClock()
    for i in 1...Int(seconds * fps) {
      if i % 60 == 0 { await Task.yield() }
      device.t += 1 / fps
      if i % perPoll == 0 { poll() }
      let began = timer.now
      scene.update(device.t)
      let took = timer.now - began
      out.updateMs.append(Double(took.components.seconds) * 1000 + Double(took.components.attoseconds) / 1e15)
      let now = scene.drawnVehicles
      var moved = 0
      for (id, p) in now {
        guard let was = last[id], was.show >= 0.999, p.show >= 0.999 else { continue }
        let d = hypot(p.at.x - was.at.x, p.at.y - was.at.y)
        out.steps[id, default: []].append(d)
        if d > 1e-6 { moved += 1 }
      }
      if Double(i) > 2 * fps { out.moving.append(moved) }
      last = now
    }
    return out
  }

  /// BART's speed cap, the fastest anything here goes, in metres per second.
  private let fastest = VehicleMotion.speedCapKmh(.bart) / 3.6

  @Test(arguments: [60.0, 120.0])
  func trainsAdvanceEveryFrame(fps: Double) async throws {
    let r = try await run(fps: fps, seconds: 40)
    #expect(r.steps.count > 20, "only \(r.steps.count) vehicles drawn")
    #expect(r.stalls == 0, "\(r.stalls) frames where a moving vehicle stood still for one frame")
    #expect(r.frozenFrames == 0, "\(r.frozenFrames) frames where the fleet stood still; in seconds \(r.frozenSeconds(fps: fps))")
    // No step bigger than the fastest vehicle covers in a frame, with room for easing a correction.
    #expect(r.largestStepMetres <= fastest / fps * 1.05, "a vehicle jumped \(r.largestStepMetres) m in one frame")
  }

  /// A snapshot whose request took seconds (the Worker fetching a feed first) set the server clock
  /// back by that much. The fleet must not freeze, or skip ahead when the next one is on time. The
  /// last case is one fast reply and then two minutes of slow ones (Wi-Fi to weak cellular): the
  /// fast one's lead must be let go of without a step. At 30 frames a second, which is enough to see
  /// a freeze or a jump and halves the cost.
  @Test(arguments: [
    (latencies: [0.2, 0.4, 3.5, 0.3], seconds: 64.0),
    (latencies: [0.1, 5.0], seconds: 64.0),
    (latencies: [0.1] + Array(repeating: 3.5, count: 11), seconds: 170.0),
  ])
  func aLateSnapshotDoesNotFreezeTheFleet(latencies: [Double], seconds: Double) async throws {
    let fps = 30.0
    let r = try await run(fps: fps, seconds: seconds, latencies: latencies)
    #expect(r.frozenFrames == 0, "\(r.frozenFrames) frames where the fleet stood still; in seconds \(r.frozenSeconds(fps: fps))")
    #expect(r.largestStepMetres <= fastest / fps * 1.05, "a vehicle jumped \(r.largestStepMetres) m in one frame")
  }

  /// update() for the whole recorded fleet, 117 vehicles: about 0.3 ms in a release build and 4 to
  /// 6 ms in a debug one (since #68 keeps vehicles a length apart). The numbers always print. The
  /// bounds are checked only with TT_PERF=1 (`TEST_RUNNER_TT_PERF=1 xcodebuild test ...`), best on a
  /// release build: a debug build on a shared CI runner is too noisy for them.
  @Test func updateStaysWithinAFrameBudget() async throws {
    let r = try await run(fps: 120, seconds: 20)
    let sorted = r.updateMs.sorted()
    let p50 = sorted[sorted.count / 2]
    let p95 = sorted[Int(Double(sorted.count) * 0.95)]
    print("update() ms: p50 \(p50), p95 \(p95), max \(sorted.last ?? 0)")
    guard ProcessInfo.processInfo.environment["TT_PERF"] == "1" else { return }
    #expect(p50 < 8, "update() p50 \(p50) ms")
    #expect(p95 < 16, "update() p95 \(p95) ms")
  }

  /// With Reduce Motion on, as on the page, a vehicle jumps to where it should be at most once
  /// every 3 s (VehicleMotion.reducedStepSec) and stands still in between: by design, it does not glide.
  @Test func reduceMotionStepsEveryThreeSeconds() async throws {
    let r = try await run(fps: 60, seconds: 30, reduceMotion: true)
    let frames = r.moving.count
    let movingFrames = r.moving.filter { $0 > 0 }.count
    #expect(movingFrames > 0)
    #expect(movingFrames <= frames / 60, "vehicles moved in \(movingFrames) of \(frames) frames")
  }

  /// 120 Hz on ProMotion, but 60 with Reduce Motion on (vehicles step every 3 s and the water holds
  /// still, so more frames show nothing) and while the phone is hot.
  @Test func framesPerSecond() {
    #expect(MapScene.framesPerSecond(reduceMotion: false, thermal: .nominal) == 120)
    #expect(MapScene.framesPerSecond(reduceMotion: false, thermal: .fair) == 120)
    #expect(MapScene.framesPerSecond(reduceMotion: true, thermal: .nominal) == 60)
    #expect(MapScene.framesPerSecond(reduceMotion: false, thermal: .serious) == 60)
    #expect(MapScene.framesPerSecond(reduceMotion: false, thermal: .critical) == 60)
  }
}
