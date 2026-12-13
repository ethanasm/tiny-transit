import Foundation
import Testing
@testable import TinyTransit

// The Swift motion engine (Track, Tracks, VehicleMotion, Fleet, MotionClock) must draw every
// vehicle where the page's TypeScript does. shared/fixtures/golden/motion.json holds the calls the
// TypeScript made and what each returned; MotionGoldenReplay makes the same calls here.

@Suite("Motion engine parity with the TypeScript")
struct MotionGoldenTests {
  private static func replay() throws -> MotionReplay { try MotionReplay(load: Repo.data) }

  /// Runs one part of the golden file and expects no value outside its tolerance.
  private func check(_ name: String, atLeast: Int) throws {
    let replay = try Self.replay()
    let section = try #require(replay.sections.first { $0.name == name }, "no part of motion.json called \(name)")
    let report = try section.run()
    #expect(report.failureCount == 0, "\(name)\n\(report.summary)")
    #expect(report.total >= atLeast, "\(name) compared only \(report.total) values")
  }

  @Test func tracksMatch() throws { try check("tracks", atLeast: 3000) }

  @Test func trackGeometryMatches() throws { try check("track geometry", atLeast: 30) }

  @Test func locateVehicleMatches() throws { try check("locateVehicle", atLeast: 400) }

  @Test func planStopsMatch() throws { try check("planStops", atLeast: 400) }

  @Test func vehicleMotionMatches() throws { try check("VehicleMotion", atLeast: 1500) }

  @Test func motionClockMatches() throws { try check("MotionClock", atLeast: 10) }

  /// Every fleet run in the file: the live Metro recording, the recorded snapshot of every agency,
  /// and the made-up feeds for what those do not reach.
  @Test func fleetMatches() throws {
    let replay = try Self.replay()
    let runs = replay.sections.filter { $0.name.hasPrefix("Fleet: ") }
    #expect(runs.count >= 10)
    var all = MotionReport()
    for run in runs {
      let report = try run.run()
      #expect(report.failureCount == 0, "\(run.name)\n\(report.summary)")
      all.add(report)
    }
    #expect(all.total >= 30_000, "the fleet runs compared only \(all.total) values")
    // Every kind of thing a frame can hold was compared, many times over.
    #expect((all.compared[.px] ?? 0) > 4_000 && (all.compared[.share] ?? 0) > 3_000 && (all.compared[.sumPx] ?? 0) > 5_000)
  }
}
